# 后台人员、组织权限与钉钉自动同步（对标 Naumi 中台）

- 日期：2026-12-29
- 分支：`codex/admin-org-rbac-dingtalk`（隔离工作树 `E:\Workspace\naumi-org-rbac-dingtalk`）
- 基线：`origin/main` (`2984b122d64954659921e89ffb17c729b0aaca9d`)
- 上线状态：**仅完成代码实现、隔离全量验证与主线合并，暂未发布到 47 服务器**（遵循 `AGENTS.md §6` 47 暂缓发布约定；需用户明确授权发布并在管理台填入钉钉 AppKey/AppSecret 后启用同步）

## 1. 模块与职责

新增独立高内聚模块 `src/lib/org-rbac/`，将 Naumi 后台人员权限体系从单维扁平开关升级为对标 **Naumi 中台** 的五层结构：

1. **组织与人员目录**：部门树（`app_org_departments`）、员工组织档案与汇报链（`app_org_directory`）、花名/钉钉映射、白名单豁免标记、新人待审状态（`pending_review`）。
2. **岗位角色模板**：`app_rbac_roles` + `app_rbac_user_roles`，内置 6 个贴合 Naumi 创作业务的角色（`super_admin` / `boss` / `ops_lead` / `design_lead` / `operator` / `designer`），统一控制数据范围、后台菜单树与前台创作功能集，支持自定义角色。
3. **主管分级可见范围策略（对标 V47）**：`app_rbac_visibility_policy` + `app_rbac_data_scopes`，支持主管仅在自身权限上限内为汇报树下属单独切换 `INHERIT` / `ASSIGNED_ONLY`（数据、后台菜单、前台创作功能三维独立），并支持带有效期的跨组协作数据授权。
4. **只读可见范围预览**：`buildVisibilityPreview()` 单一真源计算生效权限，不切换 Cookie/Session、不写入审计，支持一键查看汇报链路、下属、生效菜单、创作功能与协作范围。
5. **钉钉自动组织同步**：`dingtalk-client.ts`（加密凭据落库，原生 `fetch` 限流并发拉取部门/成员/智能人事花名/汇报关系）+ `dingtalk-sync.ts`（Dry-Run 预览、异步进度条、PostgreSQL Advisory Lock 防并发、确定性五级匹配防重复、待审新人安全禁用创建、离职自动停用 + `<10` 人或 `>20%` 骤降熔断 + `auth_revoked_before` 立即踢下旧会话）+ Worker 每 2 小时自动巡检。

## 2. 公共接口、依赖方向与数据/状态/事务归属

- **依赖方向（严格单向）**：
  - `src/app/api/admin/org-rbac/**`（17 个薄路由入口）→ `src/lib/org-rbac/policy.ts` + `service.ts` + `dingtalk-sync.ts` + `dingtalk-client.ts` → `contracts.ts`（纯领域类型/算法/Zod 校验，零 I/O）+ `schema.ts`（PostgreSQL 增量 DDL）。
  - Server Component 页面守卫隔离在 `src/lib/org-rbac/page-guard.ts`（仅页面层引入 `next/headers` 与 `next/navigation`，避免污染 API / `tsx` 运行时边界）。
  - BI 与用户用量通过 `biAuthorizeScoped(request, requiredMenu?)` 消费 `resolveAdminAccess(request)`，保留原有 `biAuthorize(request)` 超级管理员边界 100% 不变。
  - 前台创作权限在 `src/lib/feature-access/repository.ts` 融合 `resolveRbacFeaturePolicy`，完全兼容既有 `app_feature_access` 自定义覆盖。
- **数据/状态/事务归属**：
  - 所有 8 张新增表（`app_org_departments`、`app_org_directory`、`app_rbac_roles`、`app_rbac_user_roles`、`app_rbac_visibility_policy`、`app_rbac_data_scopes`、`app_dingtalk_sync_runs`、`app_rbac_audit_log`）均为纯增量建表，不破坏任何既有表结构或历史用户积分/作品数据。
  - 钉钉 `AppSecret` 经 `encryptAtRest` 加密后存入 `app_settings (k='dingtalk_app_secret_enc')`，公开配置接口仅返回 `hasAppSecret: boolean`。
  - 部门/人员/角色/策略/协作授权变更全部在单个 PostgreSQL 事务内原子提交并同步写入 `app_rbac_audit_log`，且支持乐观锁 `expectedVersion`。

## 3. 本次实现与文件清单

- 核心底座：`src/lib/org-rbac/{contracts,schema,dingtalk-client,dingtalk-sync,policy,page-guard,service,http}.ts`
- API 路由：`src/app/api/admin/org-rbac/{me,departments,departments/[id],users,users/[email],roles,roles/[id],subordinates,policies/[email],preview/[email],scopes,scopes/[id],reporting-tree,audit,dingtalk/config,dingtalk/sync}/route.ts`
- 既有链路集成：`src/lib/worker/scan.ts`、`src/lib/feature-access/repository.ts`、`src/lib/admin-navigation.ts`、`src/lib/bi/{access,repository,usage-repository}.ts`、`src/app/api/admin/bi/{route,usage/route,media/route,conversation/route,trace/route}.ts`、`src/app/admin/{page,center/page,usage/page}.tsx`
- 管理台导航与三页界面：`src/components/admin/{navigation,center-shell,page-search}.tsx`、`src/components/admin/org-rbac/{org-rbac.module.css,api.ts,dingtalk-sync-bar.tsx,visibility-preview-drawer.tsx,org-users-manager.tsx,org-permissions-manager.tsx,org-reporting-tree.tsx}`、`src/app/admin/org/{users,permissions,reporting-tree}/page.tsx`、`prototypes/admin-console/coverage.json`
- 验证脚本：`scripts/verify-org-rbac-dingtalk.ts`、`scripts/verify-org-rbac-ui.mjs`

## 4. 验证记录、独立审查与证据层级

（全部在隔离本机 PostgreSQL 16 + 本机 Mock 钉钉 HTTP 服务 + 无头浏览器中实测，零外部调用、零生产修改）：

- `npx tsc --noEmit` → exit 0（全仓零类型错误）
- `node scripts/verify-admin-ui-integration.cjs` → `ADMIN_UI_INTEGRATION=PASS CHECKS=16 PAGEERROR=0 EXTERNAL_REQUESTS=0 EXIT=0`
- `npx tsx --conditions react-server scripts/verify-admin-access.ts` → `ADMIN_ACCESS=PASS`（exit 0，完整保留管理员密码门禁与旧 Cookie 拒绝）
- `npx tsx --conditions react-server scripts/verify-feature-access.ts` → `FEATURE_ACCESS=PASS`（exit 0，完整保留既有功能权限与 Agent 工具门禁）
- `npx tsx --conditions react-server scripts/verify-org-rbac-dingtalk.ts` → `ORG_RBAC_DINGTALK_VERIFY=PASS`（exit 0，13 组端到端与对抗验证全部通过：纯算法、加密存储、官方 `https://*.dingtalk.com` 域名白名单、Dry-Run 预览、花名精确匹配与重名冲突拦截、待审新人审核强密码/角色门禁、`super_admin` RBAC 角色不得绕过 `nv_admin` 二次密码门禁、`boss` 越权提权/篡改超管密码或策略拦截、`dept_and_sub` 同级只读不越权写、`position()` 精确汇报链防 `_` 通配符越界、BI/用量/媒体/对话/证据按 `visibleEmails` 隔离、主管上限拦截、`ASSIGNED_ONLY` 与 `userFeaturePolicy` 融合且版本解耦、只读预览、汇报环路拦截、汇报树对非老板屏蔽 `lastSync`、离职 `<10`/`>20%` 熔断、正常离职停用与角色变更/离职后旧会话立即失效）
- `node scripts/verify-org-rbac-ui.mjs` → `ORG_RBAC_UI_VERIFY=PASS SCREENSHOTS=10 PAGEERROR=0 CONSOLE_ERROR=0`（覆盖 1440px/1024px/390px 响应式无溢出、三页交互、预览抽屉、策略配置抽屉、钉钉预览弹窗、待审启用弹窗、`ops_lead` 动态侧边栏裁剪与隐藏超管退出按钮，全部截图经人工目视复核）
- `npx next build` → exit 0（全站生产构建通过）
- Gate 7 独立代码与安全审查（Independent Reviewer 两轮复审）：首轮检出 3 CRITICAL / 5 HIGH / 7 MEDIUM / 5 LOW 及复审 1 HIGH / 1 MEDIUM / 1 LOW 已逐项修复并补齐回归用例，最终结论 **`PASS`（0 CRITICAL / 0 HIGH / 0 MEDIUM / 0 LOW）**。

## 5. 未完成项与上线前待办

1. 本次变更尚未部署到 `47.105.59.142`，待用户确认发布窗口后按蓝绿流程发布。
2. 47 上线后，由超管进入 `/admin/org/users` →「钉钉配置」填入钉钉 `AppKey` / `AppSecret` 与根部门 ID，先点击「同步预览」核对全部花名绑定与重名冲突，再执行首次同步并开启每 2 小时自动同步。
3. 首次同步完成后，为老板/运营主管/设计主管分配对应岗位角色即可启用分级管理台。
