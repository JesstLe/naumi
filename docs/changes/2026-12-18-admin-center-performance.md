# 管理中心全链路性能优化记录（2026-12-18）

- **分支与工作树**：`codex/admin-perf-20261218`（`E:\Workspace\naumi-admin-perf-20261218`）
- **主线基线 SHA**：`7b58c884a807238e31d6b343985ebd3cc0a470a2`
- **发布状态**：仅隔离分支代码优化与本地隔离数据库/浏览器验收；**尚未合并 `main`、未构建线上镜像、未部署 `47.105.59.142`、未修改线上配置或发起真实供应商调用**。

## 模块与职责

本次优化覆盖管理中心（`/admin` 及全部子页面）的前端导航/渲染链路与后端查询/鉴权/索引链路，所有权限校验、审计日志、隐私隔离（`reportAccountVisibleSql`）、计费与历史兼容语义保持不变：

1. **入口与导航壳层**（`src/app/admin/page.tsx`、`src/app/admin/center/page.tsx`、`src/components/admin/admin-client.tsx`、`src/components/admin/center-shell.tsx`、`src/components/site-version.tsx`、`src/components/announcement-button.tsx`）
   - `/admin`（含 `/admin?view=overview&from=...&to=...`）在已有管理员会话 cookie 时直接服务端 `redirect` 至 `/admin/center` 并保留日期/筛选参数，消除客户端二跳瀑布流与参数丢失。
   - `/admin/center` 统一外层 `<AdminCenterShell active={section}>`，概览与明细区切换不再卸载重建壳层。
   - 为壳层 `/api/admin/billing/pending?view=summary`（30s TTL + 共享 in-flight）、`/api/version`（30s 挂载缓存）及 `/api/release-notes`（按版本缓存 + 共享 in-flight，使用独立超时信号避免首消费者卸载误中止）增加模块级缓存，跨页切换不再重复下载 ~30KB 公告与触发四表计数扫描。

2. **鉴权、系统设置与运行健康**（`src/lib/admin-auth.ts`、`src/lib/settings.ts`、`src/lib/settings/repository.ts`、`src/app/api/admin/settings/route.ts`、`src/app/admin/health/page.tsx`）
   - `admin-auth.ts` 在单次 `Request` 生命周期内以 `WeakMap` 复用 Supabase `emailFromToken`，避免 `requireAdmin` + `resolveUserEmail` 串行重复远端校验。
   - `getAdminView()` 将 ~30 次串行 `getSetting()` 与 3 次重复 `billing.current()` 合并为 1 次批量 `getSettings(ADMIN_VIEW_SETTING_KEYS)` + 1 次 `billing.current()`（实测稳定态 DB 查询 ~30 → 2），路由内与 `modelConfigurationEnabled()` 并行执行。
   - `/admin/health` 缓存 `nonacceptance_at` 列探测并通过 `app_model_config_state` 主键读取当前启用通道。

3. **BI、概览、用户用量、租户与并发索引**（`src/lib/bi/repository.ts`、`src/app/api/admin/bi/route.ts`、`src/lib/bi/usage-repository.ts`、`src/app/api/admin/bi/usage/route.ts`、`src/lib/saas/tenants.ts`、`src/lib/bi/query-indexes.ts`）
   - `bi/repository.ts` 与 `usage-repository.ts` 在无关键词/账号类型/企业筛选时跳过 `account_directory` 与 `matching_accounts` 物化 CTE；`overview()` 将 6 条串行 SQL 合并为 3 条（合并账户+余额并按筛选集聚合批次；单次扫描 `app_image_cost_audit` 同时产出总计与 Top 12 模型，带显式 `jsonb_agg ORDER BY`）。
   - `section=orders` 移除非 sargable `CASE WHEN` 日期条件，改写为可走 `paid_at` / `created_at` 索引的等价分支；移除 `users`/`models` 冗余外层过滤；`logBiAccess` 与查询 `Promise.all` 并行执行（仍保持 fail-closed 审计语义）。
   - `saas/tenants.ts` 在 `tenantList` 的 `count(*)` 中剥离相关子查询 `active_members`（仅对分页结果计算），空搜索跳过 `ILIKE`，按池缓存已存在表探测。
   - `ADMIN_QUERY_INDEXES` 新增 12 条可并发构建（`CREATE INDEX CONCURRENTLY IF NOT EXISTS`）的全局时间/状态索引（共 18 条，仅由 `scripts/ops/admin-query-indexes.ts --apply` 在持锁运维阶段应用，不在请求路径建索引）。

4. **模型管理、供应商余额、采购成本与权限列表**（`src/lib/model-config/catalog-store.ts`、`src/lib/model-config/management-read.ts`、`src/lib/supplier-models/{quality,resolution,imagegen}-access.ts`、`src/lib/model-config/provider-balance.ts`、`src/lib/supplier-cost/admin.ts`、`src/lib/feature-access/repository.ts`、`src/lib/teams/grants.ts`）
   - `catalog-store.ts` 在 SQL 侧裁剪 `result - 'sourceModels'` 避免传输超大 JSONB 后在 JS 丢弃，并以 `Map` 替代 O(N²) 查找。
   - `management-read.ts` 通过共享 `WeakMap` 将每个上游模型元数据的 `supplierMetadataSchema.parse()` 由 3 次降为 1 次。
   - `provider-balance.ts` 支持批量 `readCaches`（1 次 `balanceRead` 读取全部账户缓存，消除 N+1 事务占用 2-slot 报表队列），并与 `readProviderActivity` 并行执行。
   - `supplier-cost/admin.ts` 在无任何调用级筛选条件时直接使用 `matched` 中的 `max(started_at)` 排序 Top 500，跳过逐操作 `CROSS JOIN LATERAL`。
   - `feature-access/repository.ts` 与 `teams/grants.ts` 在空搜索时跳过前导通配符 `ILIKE '%%'`。

5. **前端各页面瀑布流与渲染卡顿修复**（`src/components/admin/bi/{tooltip,artwork-media,dashboard,user-usage}.tsx`、`src/components/team/{team-manager,team-access-manager}.tsx`、`src/components/admin/feature-access-manager.tsx`、`src/components/admin/admin-settings.tsx`、`src/components/admin/settings/auth-panel.tsx`、`src/components/admin/billing/{billing-manager,supplier-cost-manager}.tsx`、`src/components/admin/model-config/manager.tsx`、`src/components/admin/{admin-templates,admin-artworks}.tsx`、`src/components/admin/usage/member-detail.tsx`）
   - `BiTooltip` 改为 `pointerover`/`pointerout` + `requestAnimationFrame` 节流，消除全页 `pointermove` 强制布局回流。
   - `ArtworkMedia` 增加 4 路并发预览队列，避免 `artworks` 列表瞬间并发 90 个私有媒体请求。
   - `BiDashboard` 同页筛选提交改用 `replaceAdminQuery` 避免触发 `force-dynamic` SSR 往返。
   - `UserUsage` 移除 `requestKey` 中多余的 `ready` 维度，消除本地管理员首次进入双发 `/api/admin/bi/usage`。
   - `TeamManager` 解耦 `teamId` 与 `load` 依赖环，修复首次进入 2-3 倍重复请求及切团队重拉 `/api/admin/teams`。
   - `TeamAccessManager` 后台 30s 轮询增加页面可见性门控、`AbortController` 与静默刷新（不再每 30s 清空整表闪屏）。
   - `FeatureAccessManager` 移除首次挂载与翻页的 200ms 人工延迟（仅保留搜索防抖），翻页保留当前列表。
   - `AdminSettings` 动态懒加载 7 个重型面板；`AdminAuthSettings` 延后 `/api/admin/owner-account` 至首次进入「登录与支付」页签时再拉取，同时保持跨页签未保存草稿不丢失。
   - `BillingManager` / `ModelConfigurationManager` 对大配置 diff 补齐 `useMemo`；`SupplierCostManager` 用 `Map` 替代每行 `accounts.find`；`AdminTemplates` 增加 `useDeferredValue` 搜索防卡顿并将列表小图（模板/作品/成员详情）切换为 `cdnThumb`。

## 公共接口、依赖方向与数据归属

- 无新增或删除 HTTP 路由（不影响既有路由边界）；所有改动均收敛在原所属模块内，未改变 DB 表结构或跨模块依赖方向。
- `getSettings(keys, tx?)` 与 `readCaches`、`parsedCache` 均为向后兼容的可选参数扩展。
- 新增 12 条并发索引全部挂入既有 `ADMIN_QUERY_INDEXES` 清单，由现有运维入口 `scripts/ops/admin-query-indexes.ts --apply` 执行。

## 未完成项与后续建议

- 线上 47 站实际生效需后续单独授权：合并 `main` → 构建固定镜像 → 持 47 三锁执行 `scripts/ops/admin-query-indexes.ts --apply` 与蓝绿发布验收。
- `scripts/audit-admin-read-inventory.mjs` 在 `origin/main` 基线（`7b58c884`）即存在 `BASELINE FAIL`（清单漂移），本任务未新增/删除任何路由文件，未擅自修改清单。
- `/api/admin/creations` 默认 `period='all'` 下的历史 `app_image_jobs` 全表 JSONB 展开与 `/api/admin/bi/usage` 的 `legacy_parent_candidates` 跨窗父任务追溯涉及历史归因语义，未擅自收窄时间窗口；若后续确认允许按日期窗裁剪或完成历史数据回填，可单独作为数据口径任务进一步加速。
