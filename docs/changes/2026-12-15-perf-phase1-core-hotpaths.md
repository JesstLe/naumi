# 2026-12-15 性能优化 Phase 1：核心热路径、图像处理与 SSR/Canvas 零回归加速

## 模块与职责
- **图像处理管线**：`src/lib/imagegen/chroma.ts`（Chroma 抠图逐像素管线）、`src/lib/media-variants.ts`（缩略图/预览图派生）。
- **配置与计费读热路径**：`src/lib/model-config/repository.ts`、`src/lib/billing/catalog.ts`、`src/lib/billing/wallet-balance.ts`、`src/lib/persistence/hot-path-indexes.ts`。
- **请求鉴权、Body 解析与代理传输**：`src/lib/native-auth.ts`、`src/lib/admin-auth.ts`、`src/lib/feature-access/server.ts`、`src/lib/request-body-cache.ts`、`src/lib/canvas/generation-parameters.ts`、`src/lib/billing/synchronous.ts`、`src/lib/model-config/requests.ts`、`src/lib/model-config/transport.ts`。
- **SSR 布局与前端/Canvas 零回归优化**：`src/lib/settings.ts`、`src/lib/brand-runtime.ts`、`src/app/layout.tsx`、`src/lib/browser-image-cache.ts`、`src/components/canvas/video/use-video-assets.ts`、`src/components/canvas/canvas-client.tsx`。

## 公共接口、依赖方向、数据/状态/事务归属
- 全部公共函数签名、HTTP 契约、权限语义、计费幂等性、冻结快照和历史任务兼容保持不变。
- `src/lib/request-body-cache.ts` 仅依赖标准 Web `Request`/`FormData`/`WeakMap` API，可安全被客户端与服务端共享模块引用；原 `Request` 流保持未消费状态留给 Route Handler。
- `model-config/repository.ts` 与 `billing/catalog.ts` 的 `current()` 保持每次读取实时数据库版本指针（0ms 跨实例陈旧窗口），命中已提交不可变版本缓存时跳过 JSONB 解压、Zod 校验与 SHA-256，返回 `structuredClone` 副本防止调用方污染缓存。
- `wallet-balance.ts` 的 `refreshBalance()` 采用单快照读探针：当 `credits_total` 与实时本金一致且无待过期批次时跳过 `expireDueBatches` 与 `app_users FOR UPDATE` 写锁；存在漂移或到期批次时完整回落既有事务同步路径。
- `native-auth.ts` / `admin-auth.ts` 去重仅绑定单个 `Request` 实例生命周期（`WeakMap`），不跨请求缓存，封禁/改密立即生效。

## 基线与本次实现状态
- **基线 SHA**：`4bc94e74ee0e9dbababff61d2f18526e055b9141`（`origin/main`）
- **任务分支 / 工作树**：`codex/perf-phase1-core-hotpaths-20261215` @ `E:/Workspace/naumi-perf-phase1-20261215`
- **主工作区保护**：`E:/Workspace/naumi`（`codex/admin-ui-modernization` @ `f45dd9ea`）未做任何改动。
- **不改范围**：未动 103/47 线上环境，未引入 Redis 或运行时 DDL 变更，未修改任何既有业务测试断言。

## 验证命令、结果及证据层级
- **计算与内存微基准（同一台机器修改前后对比）**：
  - `chroma.ts` 4K (3840×2160) RGBA：`991.09ms → 97.67ms`（**10.1× 提速**，输出 SHA-256 逐字节一致 `8e04fdcf...8b314`）
  - `chroma.ts` 1K + `edgeContract=2` + `edgeFeather=1.5`：`186.87ms → 45.18ms`（**4.1× 提速**，输出 SHA-256 逐字节一致 `bb9f8df6...f8`）
  - `media-variants.ts` 24MP (6000×4000) JPEG：`118.74ms → 74.44ms`（**1.6× 提速**），RSS 峰值增量 `+70.2MB → +1.5MB`（**降低 97.9% / 46.8×**）
  - 4MB SHA-256（WebCrypto `crypto.subtle.digest` vs `@noble/hashes`）：`17.22ms` 主线程同步阻塞 → `3.14ms` 异步离主线程（**5.5× 提速**）
- **隔离本地 PostgreSQL 16 基准与回归（全部 exit 0）**：
  - `npm run verify:model-performance`：`c=1` `319.9 → 361.6 TPS`（p50 `2.93→2.60ms`）；`c=10` `831.0 → 1,108.6 TPS`（**+33.4%**，p50 `11.35→8.39ms`）
  - `npm run verify:billing-performance`：PASS（exit 0）
  - `npm run verify:billing-config`、`verify:billing-wallet`、`verify:model-config`、`verify:model-publication`、`verify:admin-access`、`verify:imagegen-postprocess`、`verify:core-schema-lock`、`scripts/verify-media-variants.ts`：全部 PASS（exit 0）
  - 专项不变量验证（EXIF Orientation 6 旋转尺寸、3× 包装器 1× multipart 解析、0 锁钱包快路径 + 漂移/过期回落、同 Request 1× 鉴权 + 跨请求封禁即刻生效）：PASS（exit 0）
- **静态与构建验证（全部 exit 0）**：
  - 20 个改动/新增文件 `npx eslint`：0 errors（exit 0）
  - `npx tsc --noEmit`：0 errors（exit 0）
  - `NEXT_DIST_DIR=.next-perf-verify npm run build`：完整 Next.js 生产构建成功（exit 0）
- **真实浏览器验证**：
  - Playwright Headless Chromium 加载构建产物 `/` 与 `/canvas`（1280×800）：HTTP 200、`PAGE_ERRORS=0`，`/canvas` 界面渲染正常无 Hooks/水合异常。
  - `scripts/verify-browser-image-cache.ts`：前 60 行（冷加载去重、重开/刷新缓存命中、下载、ZIP、批量 ZIP）通过，第 61 行在本地 `127.0.0.1` 触发既有 16ms `storeTimer` 防抖与立即 `page.reload()` 的竞态（源自历史提交 `2549275e`，与本次 `sha256Hex` 改动无关）。
- **独立代码审查（Independent Reviewer）**：首轮拦截 2 项阻断（`canvas-client.tsx` Hooks 顺序、`request-body-cache.ts` `"server-only"` 客户端可达）及 2 项加固项；全部修复并复测后复审结论 **`PASS`**。

## 未完成项与下一步
- **Phase 2（数据库与媒体并发天花板）**：运维执行 `scripts/ops/hot-path-indexes.ts`（含新增 `app_invoices_email_created`）；评估业务池上限、全局超时、`runPostprocess` I/O 移出事务、`/media/*` 签名短期 URL 零 DB 鉴权、`probeMedia` 拆离全帧解码及 Redis 接入。
- **Phase 3（前端首屏与 Canvas 深度减负）**：解除 `AppShell` 3 跳权限阻塞与 `/api/config` 去重、拆分首屏大包（`dict.ts`、`@supabase/supabase-js`、`AuthModal`、`model-brand-icons`、`grok-ball.js`）。
- **合入与发布**：待用户确认是否将 `codex/perf-phase1-core-hotpaths-20261215` 普通合并入 `main` 并推送；本次未触发 103 或 47 站部署。
