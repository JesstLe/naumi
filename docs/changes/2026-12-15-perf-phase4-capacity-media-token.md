# 2026-12-15 性能优化 Phase 4：并发容量租约、通道调度、分布式限流与签名媒体票据

## 模块与职责
- **模型通道容量租约（`src/lib/model-config/capacity.ts`）**：消除每次 AI 调度对 `app_model_provider_budgets` 的死元组写入放大，并将过期租约清理、活跃租约计数与条件插入合并为单条原子 CTE 语句。
- **多供应商通道调度（`src/lib/model-config/channel-scheduler.ts`）**：消除候选通道健康检查 N+1 查询，修复 `finally` 中 `pg_advisory_unlock` 异常导致的连接池泄漏。
- **分布式限流存储（`src/lib/rate-limit-store.ts`）**：通过 `MATERIALIZED SELECT ... FOR UPDATE` 替代热路径 `INSERT ... ON CONFLICT DO UPDATE`，在严格保持锁后评估 `clock_timestamp()` 语义的同时消除双写放大，并在拒绝洪峰且状态未变时跳过冗余 `UPDATE`。
- **原生会话纯解析与短时签名媒体票据（`src/lib/native-session-token.ts`、`src/lib/native-auth.ts`、`src/lib/media/signed-token.ts`、`src/lib/browser-image-manifest.ts`、`src/lib/media/response.ts`）**：将无状态 HMAC cookie 解析拆为无 DB 依赖模块；`/api/media/image-cache` 在完成完整鉴权后为原生 cookie 账户签发 60s 账号绑定 HMAC 媒体票据 `mt`，`/media/*` 核验 cookie 与票据一致后跳过重复 `app_users` 与多表 ACL 查询（本地原图 0 DB 查询，远端/变体仅 1 次主键批查并保留 `409 Media changed`、防泄漏、防换号与本地镜像校验）。

## 公共接口、依赖方向、数据/状态/事务归属
- `src/lib/native-session-token.ts` 仅依赖 `node:crypto` 与 `src/lib/settings-secret.ts`（无数据库/schema 反向依赖）；`src/lib/native-auth.ts` 保持原导出不变（re-export）。
- `src/lib/media/signed-token.ts` 提供 `signMediaTicket` / `verifyMediaTicket`（HMAC-SHA256 + `timingSafeEqual`，域分离前缀 `media-ticket:v1:`，默认 TTL 60s < HTTP `Cache-Control: private, max-age=300`）。
- 权限真源不变：`/api/media/image-cache` 始终走完整 `authenticatedEmail` + `canReadMedia`；`/media/*` 遇到缺失、过期、篡改、异账号 cookie、缺失 cookie、`?download=` 或目录缺失时无缝回落完整 DB 鉴权路径。
- 容量与限流事务边界、行锁粒度与并发不变量不变。

## 本次实现与迁移状态
- 无数据库 schema 变更，无破坏性配置变更，前后端完全兼容。
- 涉及文件：
  - `src/lib/model-config/capacity.ts`
  - `src/lib/model-config/channel-scheduler.ts`
  - `src/lib/rate-limit-store.ts`
  - `src/lib/native-session-token.ts`（新增）
  - `src/lib/native-auth.ts`
  - `src/lib/media/signed-token.ts`（新增）
  - `src/lib/browser-image-manifest.ts`
  - `src/lib/media/response.ts`

## 验证命令、结果及证据层级
- **静态与构建**：
  - `npx eslint src/lib/native-session-token.ts src/lib/native-auth.ts src/lib/media/signed-token.ts src/lib/browser-image-manifest.ts src/lib/media/response.ts src/lib/model-config/capacity.ts src/lib/model-config/channel-scheduler.ts src/lib/rate-limit-store.ts` → exit 0（0 errors, 0 warnings）
  - `npx tsc --noEmit` → exit 0
  - `NEXT_DIST_DIR=.next-perf-p4 npm run build`（无 `DATABASE_URL` 干净环境，同 Dockerfile）→ exit 0
- **隔离 PostgreSQL 功能与不变量验证**：
  - `verify-phase4.ts`：
    - `P4_CAPACITY=PASS budget_ctid_unchanged=(0,1) concurrent_cap=3/8 expired_cte_prune=PASS`
    - `P4_RATE_LIMIT=PASS admitted_tuples_per_hit=1 denied_flood_ctid_unchanged=(0,6)`
    - `P4_MEDIA_TICKET=PASS local_orig_queries=0 local_304_queries=0 variant_queries=1 foreign=404 anon=401 stale_disk=409`
  - `node scripts/verify-distributed-rate-limit.mjs` → exit 0（双进程并发、PG 时钟、锁超时、连接池超时、断线、真实路由、分批清理全部 PASS）
  - `node scripts/verify-media-representation.cjs` → exit 0（`CHECKS=44`）
  - `npm run verify:model-performance`、`npm run verify:billing-performance`、`verify-model-supplier-channels.ts`、`verify-channel-live-guards.ts`、`verify-media-mirror-eviction.ts`（44/44）、`verify-private-media-db.ts` → 全部 PASS
- **独立审查**：Independent Perf Reviewer 审查全部 8 个文件，结论 `PASS`。
- **基线失败（`BASELINE FAIL`，未改动）**：
  - `verify-model-shared-capacity.ts` 前 90 行 Node/PG 容量断言通过，仅第 94 行需外部 Go Router 仓库（`NAUMI_VERIFY_ROUTER_SOURCE`）。
  - `verify-channel-recovery.ts`（`PUBLISH_STALE_DRAFT_BASE`）、`verify-rate-limit-callers.mjs`（`comfyui/run/route.ts`）、`verify-media-proxy-mime.cjs`（旧版未识别 `@/lib/media/response`）均为 `origin/main` 原有基线失败。

## 未完成项与下一步
- 同步最新 `origin/main`，普通 merge 合入 `main` 并推送，随后按 `docs/RELEASE_RUNBOOK.md` 核验并执行 `47.105.59.142` 蓝绿发布与端到端验收。
