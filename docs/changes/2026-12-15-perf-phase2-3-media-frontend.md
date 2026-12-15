# 2026-12-15 性能优化 Phase 2 & 3：媒体/上游并发、连接池护栏与前端首屏/包体瘦身

## 模块与职责
- **Phase 2（服务端/媒体/上游/基础运行）**：
  - `src/lib/media/response.ts`：本地文件伺服补充 `ETag` 与 `If-None-Match` → `304 Not Modified`（严格保留私有鉴权先于元数据读取、`cacheVersion` 409、Range 206、下载 `no-store`）。
  - `src/lib/model-config/apimart-preset.ts`：复用已读取的 `fileBuffers`/`maskBuffer`（消除 2× `arrayBuffer()`）；多参考图上传（`/v1/uploads/images`）与多图结果下载升级为 4 路受控并发、严格保序，并由局部 `AbortController` 在任一上传失败时立即取消同组其余上传避免孤儿请求。
  - `src/platform/db/pool.ts`：为业务连接池增加可配置 `idle_in_transaction_session_timeout` 护栏（默认 60s，支持 `NAUMI_DB_IDLE_IN_TX_MS` 覆盖），防范长挂死事务耗尽连接池。
  - `Dockerfile` & `.github/workflows/docker.yml`：运行态默认 `UV_THREADPOOL_SIZE=16`（缓解 Sharp/fs/DNS 争抢 4 线程），CI BuildKit 缓存导出由 `mode=min` 改为 `mode=max`。
- **Phase 3（前端首屏瀑布、Context 稳定化与按需拆包）**：
  - `src/lib/client-config-fetch.ts`（新增）、`src/lib/auth-context.tsx`、`src/lib/image-quality-context.tsx`、`src/lib/feature-access/client.tsx`：合并首屏重复 `/api/config` 请求（按 `currentFeatureCatalogScope()` + headers 隔离，并在所有登出/切号路径显式 `invalidatePublicConfigCache()` 杜绝跨账号缓存串读）；非 Supabase 模式下 `AuthProvider` 并行预拉 `/api/auth/session` 省去 1 次串行 RTT；记忆化 3 个根 Context Provider 值。
  - `src/components/auth-modal.tsx`、`src/components/credits/recharge-modal.tsx`、`src/components/labs/workbench-client.tsx`、`src/components/canvas/canvas-client.tsx`：`next/dynamic` 按需拆分 `AuthPanel`、`AuthForm`、`PayQrModal`、`SharedAssetLibrary`、`CanvasAssistantPanel`（按 `assistantVisible` 门控）、`VideoSettingsDialog`、`MediaActionsDialog`、`VideoHistoryPicker`、`CanvasHelpDialog`；`labs/workbench-client.tsx` 将 `jszip` 改为下载点击时动态 `import("jszip")`。
  - `src/components/home/hero-compare.tsx`：离开视口或标签页隐藏时彻底停止 `requestAnimationFrame`，恢复可见后单循环重启。

## 基线与状态
- **前置提交**：`96a9224a28b5b32c916f7f109b66170d`（Phase 1，基于 `origin/main` `4bc94e74`）
- **分支 / 工作树**：`codex/perf-phase1-core-hotpaths-20261215` @ `E:/Workspace/naumi-perf-phase1-20261215`
- **主工作区保护**：`E:/Workspace/naumi`（`codex/admin-ui-modernization` @ `f45dd9ea`）零改动。

## 验证命令、结果及证据层级
- **静态检查（exit 0）**：全部 12 个新增/修改 TS/TSX 文件 `npx eslint`（0 errors）、`npx tsc --noEmit`（0 errors）。
- **Next.js 生产构建（exit 0）**：`NEXT_DIST_DIR=.next-perf-final npm run build` 成功。
- **专项与回归测试（隔离本地 PostgreSQL 16，全部 exit 0）**：
  - `scripts/verify-media-representation.cjs`：`MEDIA_REPRESENTATION=PASS CHECKS=44`
  - `scripts/verify-private-media-db.ts`：PASS
  - `npm run verify:apimart-preset-entries`：`APIMART_ENTRY_HANDLERS=PASS ... REPEATED_SUBMIT=ONE_JOB REAL_PAID_API_CALLS=0`
  - APIMart 4 路并发上传/下载验证：`uploadInFlight=4 downloadInFlight=4 elapsed=281.5ms`（对比串行 `≥960ms` 提速 **3.4×**，顺序 100% 精确一致）
  - Phase 2 不变量验证：`idle_in_transaction_session_timeout=1min`、私有 `/media/*` `ETag`/`304` + `Range 206` + 下载 `no-store` + 未授权 `401` 全部通过
  - 既有基线失败（`BASELINE FAIL`）：`npm run verify:apimart-preset` 在第 38 行 `validateModelConfig` 校验处属于基线既有失败，未修改该无关模块与断言。
- **真实 Chromium 浏览器验收**：
  - 加载构建产物 `/` 与 `/canvas`（1280×800）：HTTP 200、`PAGE_ERRORS=0`、`/api/config` 在 `/` 与 `/canvas` 均严格合并为 **1 次**请求；双页视觉截图检查布局与内容完整无异常。
- **独立审查（Independent Reviewer）**：首轮检出 3 项阻断与 1 项加固，全部修复并复测后复审结论 **`PASS`**。

## 未完成项与下一步
- **剩余高阶优化（按需启动 Phase 4）**：接入已部署的 Redis 替代进程内限流与 PG 并发配额热行锁（`app_model_provider_budgets`）、`/media/*` 短期签名直链免 DB 鉴权、`probeMedia` 拆离全帧 `ffmpeg -xerror` 解码、运行时 DDL 移出 Web 冷启动、剩余老工具路由异步化。
- **合入与发布**：待用户确认后普通合并入 `main` 并推送；本次未部署至 103 或 47 站。
