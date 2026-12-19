# 创作首页运营预设工作流改造与画布一键运行交付记录

日期：2026-12-19  
分支：`codex/home-ops-workflows-20261219`（已普通合并至 `main` 并清理临时工作树与分支）  
工作目录：`E:\Workspace\naumi-home-ops-workflows-20261219`（已清理；共享 checkout `e:\Workspace\naumi` 全程原样保留未触碰）  
基线 SHA：`7368259aa98ee15b691b7ebe3a1fa3abb773b5b0`（`origin/main`）  
发布状态：**已合并 `main`、构建固定镜像并完成 `47.105.59.142` 三锁蓝绿发布（`phase=COMPLETE`）**；未触碰 `103.30.76.93` 或废弃节点，0 次真实供应商付费调用。

---

## 模块与职责

- **运营预设工作流领域目录（`src/lib/canvas/operation-workflows.ts`）**：单一事实源，定义 8 套非服装标品/消费品电商高频预设工作流（新品主图全套、电商详情页模块、爆款主图复刻、主图裂变测款、大促海报套图、SKU 批量换色、小红书种草套图、商品精修提质），包含拓扑结构、坐标布局（自动匹配 `estimateTextNodeHeight` 与输出行高）、预置商业提示词、默认画幅比例、前后对比展示图与对比标签（`beforeImage`/`coverImage`/`beforeTag`/`afterTag`）、新手通俗说明文案（`summary`）及 manifest 状态投影纯函数。
- **定制前后对比展示素材（`public/demos/ops-workflows/*.webp`）**：从 47 服务器只读甄选 8 款公司自有大健康/营养/个护代表产品高清原图（NexFort 复合益生菌粉、ZenithFort 白番茄谷胱甘肽凝胶、Dr.Carey 水飞蓟籽油茶氨酸片、Alpine Vita 胶原蛋白肽胶囊、MAEHUE 茶氨酸黑咖啡葛根片、美德菲勒博士医用远红外理疗凝胶、岡瀧制藥宠物营养补充剂、ApexStam 百合康牌大豆提取物软胶囊），基于真实包装原图构建同机位对齐的 16 张 `900×600`（3:2）轻量化 WebP 前后对比图（总计 567 KB），无服装、无乱码文字、服务器只读零写入。
- **工作流服务端持久化与创建入口（`src/lib/canvas/operation-workflow-create.ts` + `src/app/api/canvas/operation-workflows/route.ts`）**：复用既有 `app_artworks`、`app_canvas_text_nodes`、`app_canvas_node_settings`、`app_canvas_workflow_imports`、`app_project_names` 与 `bindActualCreationProject`，原子事务 + `pg_advisory_xact_lock` + `operationId` 幂等回执，无新表、无 Schema 变更。
- **画布输入槽位原位替换与一键运行（`src/lib/canvas/workflow-asset-fill.ts`、`src/lib/canvas/local-image-edits.ts`、`src/lib/canvas/workflow-document.ts`、`src/lib/canvas/scene-projection.ts`、`src/components/canvas/use-operation-workflow-launch.ts`、`src/components/canvas/workflow-import-nodes.tsx`、`src/components/canvas/nodes/artwork-node.tsx`、`src/components/canvas/nodes/text-node.tsx`、`src/components/canvas/canvas-client.tsx`）**：
  - 预设输入图片节点首次上传后落为 `source = "workflow-input"`，后续替换图片保持原节点 ID 和所有出边连线不变，并保留完整 Undo/Redo；
  - 预设步骤节点展示预设画幅比例、支持直接改提示词、缺初始图时引导上传且拦截误生成、就绪后支持单步「生成此图」与分组顶栏「一键生成全部（N 张）」，完全复用既有画布 `buildTextImageRequests`、`generatePend`、报价/计费/幂等与结果落库链路；
  - 投影层过滤掉预设步骤成品的跨栏直连冗余边，保持「初始商品图 → 提示词步骤 → 成品图」三列清晰流向。
- **创作首页改造（`src/components/home/creation-discovery.tsx`、`src/components/home/creation-workbench.tsx`、`src/components/home/creation-workbench.module.css`）**：
  - 移除首页底部全部案例/模板瀑布流（左侧栏「模板中心」`/templates` 入口与独立页完全保留）；
  - 顶部公告条移除「服装上身」，改为非服装标品电商场景文案；
  - 常用入口升级为 **8 张完全等大的 4×2 规整画廊网格**（桌面 `>1200px` 为 4×2，平板/移动端 `<=1200px` 为 2×4，无一大一小落差、无单张落单；每张采用 `3:2` 定制成片封面 + 左上角轻量化「原图」缩略提示，悬停或键盘聚焦时自动播放平滑「原图 ↔ 成片」动态擦除对比，顶部展示对应场景输入/输出标签，底部无位移平滑展开新手一句话介绍，且完整兼容 `prefers-reduced-motion` 静态 50/50 对比；点击直达 `/canvas?workflow=<presetId>`）。

## 公共接口、依赖方向、数据/状态/事务归属

- 依赖单向：`creation-discovery.tsx` / `canvas-client.tsx` / `operation-workflow-create.ts` → `operation-workflows.ts`（纯领域模块，零 React/Next/DB 依赖）。
- `POST /api/canvas/operation-workflows` & `GET /api/canvas/operation-workflows?operationId=...`：走 `withCreationRoute` / `withCreationReceiptRoute`、`authenticatedEmail`、`checkRateLimit`、`withCreationOperation("workflow-import", ...)`（显式不计费创建）。
- 普通画布图片节点的「替换图片」继续走不可变衍生版本 `saveCanvasLocalEdit`，既有稿定工作流粘贴导入继续保持 `workflow-import` / `workflow-decoration` 语义不变。

## 本次实现与迁移状态

- 无数据库迁移，零表结构变更，历史项目/草稿/任务与既有工作流导入完全向后兼容。
- 兼容验证：`verify-workspace-contract.cjs`、`verify-creation-to-bottom.cjs`、`verify-canvas-scene.cjs`、`verify-canvas-image-ux.cjs`、`verify-main-sync-canvas-owners.cjs`、`verify-canvas-local-image-edits.cjs` 全部通过。

## 验证命令、结果及证据层级

1. 类型检查（静态层）：`npx tsc --noEmit` — exit 0，0 错误（独立审查者另行执行 `npx tsc --noEmit --incremental false` 复验 exit 0）。
2. 领域与既有回归（单元/契约层，无真实供应商调用）：
   - `node scripts/verify-operation-workflows.cjs` → `OPERATION_WORKFLOWS=PASS CHECKS=168 PRESETS=8 SUPPLIER=0`（exit 0，含 16 张前后对比素材存在性与标签/文案完整性断言）
   - `node scripts/verify-workspace-contract.cjs` → `WORKSPACE_CONTRACT={"mode":"MODIFIED","checks":48,"failed":0,"canvas":"legacy-preserved"}`（exit 0）
   - `node scripts/verify-creation-to-bottom.cjs` → `CREATION_TO_BOTTOM={"checks":31,"failed":0}`（exit 0）
   - `node scripts/verify-canvas-scene.cjs` → `CANVAS_SCENE=PASS mode=MODIFIED cases=30 checks=108`（exit 0）
   - `node scripts/verify-canvas-image-ux.cjs` → `CANVAS_IMAGE_UX=PASS CHECKS=49758`（exit 0）
   - `node scripts/verify-main-sync-canvas-owners.cjs` → `MAIN_SYNC_CANVAS_OWNERS=PASS CASES=7 CHECKS=44`（exit 0）
   - `node scripts/verify-canvas-local-image-edits.cjs` → `CANVAS_LOCAL_IMAGE_EDITS=PASS CASES=23 CHECKS=68`（exit 0）
3. 真实浏览器 E2E 与视觉回归（真实 Next 应用 + Playwright Chromium + 受控本地 API 夹具，无真实付费调用）：
   - `node scripts/verify-operation-workflows-browser.cjs` → `OPERATION_WORKFLOWS_BROWSER={"checks":40,"failed":0,"errors":0,"screenshots":12,"supplierCalls":0}`（exit 0）
   - 覆盖视口与动态悬停：桌面浅色/深色 `1600×1000`、`1280×800`、`1024×900`、移动端 `390×844` 无横向溢出；16 张前后展示图全部解码成功；8 卡尺寸严格等大；静息态「原图」角标可见且介绍收起、悬停态动态擦除线真实位移、前后标签与新手介绍无高度抖动展开；画布工作流全路径（点击首页卡片创建 → 缺图防误生成 → 上传商品图 1 → 修改提示词单步生成并验证拉取商品图 1 → 原位替换为商品图 2 → 一键生成全部 4 张并验证全部拉取商品图 2 及独立 `inputArtworkIds` / 比例 / 数量 1；另覆盖 2 图预设 `bestseller-replicate` 的 `0/2 → 1/2 → 2/2` 全流程）。
4. 独立审查结论：`PASS`（已修复初审指出的 8 项中/低优先级问题并完成复审）。
5. 既有脚本基线说明：
   - `scripts/verify-creation-home-browser.cjs`：`BASELINE FAIL`（第 88 行旧断言未包含 `origin/main` 已新增的「素材库」主导航项）；
   - `scripts/verify-canvas-workflow-paste-ui.mjs`：`BASELINE FAIL`（第 11 行对 `origin/main` 既有无空格写法 `{kind:"workflow-add"` 的静态子串断言）。
6. 未执行项（`NOT TESTED`）：PostgreSQL 真实库集成执行（`createOperationWorkflow` / `readOperationWorkflowReceipt` / 多轮原位替换 `fillWorkflowAsset` + `saveCanvasHistory` Undo/Redo 的真实 PG 执行，本次本地工作区无 PG 测试库配置，已对照 `schema.ts`/`storage-schema.ts` 完成 SQL 审校与受控夹具验证）、线上服务器部署与真实供应商付费调用（未授权）。

## 47.105.59.142 蓝绿上线回执（2026-12-19）

- **Release ID**：`release47-home-ops-workflows-20261219-r1`
- **合并与上线固定提交 SHA**：`e395a5867b4fd090516a57c43fb9725066718ecc`
- **构建版本（`BUILD_VERSION`）**：`1797649879`（已绑定并通过 `maintain-public-release-notes.cjs check --version 1797649879`）
- **固定 Linux 镜像**：`naumi:home-ops47-e395a586`（服务器导入 Image ID `sha256:263e79613d35f4d16b0e06cb4d6c198102f559939f429469e0ac8cbd8f4b4ae9`，传输 tar.gz SHA-256 `94ee5ce0945b20bc891ce6f96a230ca12618d557c4a2cc417b571766a7aa4fd3`）
- **三锁持锁与释放**：全程持有 `/opt/naumi-staging/releases/deploy.lock`、`/opt/naumi-reverse-hub/releases/deploy.lock`、`/opt/reference-workbench/deploy.lock`，发布后均已释放为 `FREE`。
- **数据库备份与回滚材料**：`/opt/naumi-staging/evidence/release47-home-ops-workflows-20261219-r1/db-backup.dump`（`1,129,788,029` bytes，SHA-256 `22ce5a7a656358ae68086f95a6d9249714f5a5708f7dc40d0284ee7fcb36f678`，`pg_restore --list` 可读核验通过）；Nginx/Supervisor 基线备份及仅切流回滚脚本 `ROLLBACK.sh` 已保留于同一证据目录。
- **新旧槽切换与收敛**：
  - 新槽：`naumi47-web-home-ops-20261219-r1`（`127.0.0.1:13173->3000`）+ `naumi47-worker-home-ops-20261219-r1`（同镜像 `263e79613d35`，首个 tick `cf65c20d-937` `httpStatus=200` `dur_ms=927`，`mediaOk=true`）。
  - 静态资源并集目录：`/var/www/naumi-assets-compat/release47-home-ops-workflows-20261219-r1/_next/static`（含历史与新 chunk，`www-data` 可读）。
  - Nginx 主站配置与 `127.0.0.1:13052` 容量回调均已切换至 `13173`（`nginx -t` + `nginx -s reload`，`gatewayDumpSha256=a12a1203ffb125925a6892236912ec412ee4b088290459a433cb46a09fac7ad0`）。
  - 旧槽 `naumi47-web-admin-perf-20261218-r1` 与 `naumi47-worker-admin-perf-20261218-r1` 在 `294.1s`（92 次采样）自然排空至 0 后优雅停止并确认 `restart=no`；`current.json` CAS 推进至 `revision=3045`；`naumi47-recovery.service` 已绑定新 manifest 并通过后置自检（`Result=success`, `ExecMainStatus=0`）。
- **线上验收与主机余量**：
  - `/api/version` → `{"version":"1797649879","commit":"e395a5867b4fd090516a57c43fb9725066718ecc"}`
  - `/api/health` → `200`（`db.ok=true`, `videoExecution.ready=true`, `issues=0`）
  - `/api/release-notes?version=1797649879` → `200`（含本版中英文公开更新说明）
  - `/demos/ops-workflows/*-{before,after}.webp`（16/16 旁路核验 + 公网抽检）→ `200`
  - `/` → `302`（未登录跳转登录），`/templates` → `200`，`/canvas` → `200`，`/admin` → `307`，`/api/config` → `200`，`POST /api/canvas/operation-workflows` 未登录 `401`，`/api/billing/catalog` 未登录 `401`，`/api/admin/{settings,bi}` 未登录 `404`，`127.0.0.1:13052/api/internal/model-capacity` → `405`。
  - 空间与内存：`/` 剩余 `25 GiB`（68% 已用），`MemAvailable` `11,115 MiB`，Swap 使用 `0 MiB`。

## 未完成项与下一步

- 生产登录态实机页面浏览、悬停前后对比交互与首次画布真实生成调用待用户在 `https://47.105.59.142` 登录账号后直接核验（本次未借用生产用户凭据，未发起真实供应商付费调用）。

---

## 追加迭代：GPT 图像模型仅保留 2.6 系列 + 首页工作流 v2 升级（2026-12-19）

### 1. 47.105.59.142 模型配置版本化热发布（`v158 → v159`，已在线生效）

- **上游实时核对**：只读查询 `apib-image` 上游 `/v1/models`（HTTP 200，255 个模型），核实 GPT 图像系列包含 `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`、`gpt-image-2.6-ext`（元数据 `capability_state=unknown`，按 `AGENTS.md §8` 保持未配置）、`gpt-image-2.5-*` 及 `gpt-image-2*`。
- **三锁受审发布**：全程持有三把部署锁执行 `PLAN → APPLY → VERIFY`（证据与 `v158` 基线备份归档于 `/opt/naumi-staging/evidence/gpt-image-26-only-20261219-r1/`，发布后三锁均已释放 `LOCKS_RELEASED=3`）。
  - Publication ID：`c9fd9467-5796-4cb8-9ec4-0f83ded29285`，版本 **`159`**，digest `e9d7d905c80f18577a18c757ade72fba007a498cfc2440c07dbd3829580ee505`，`phase: "applied"`。
  - `gpt-image-2`（`GPT-Image-2.5`）置为 `enabled=false, visible=false`，移除其 `supplierRouting` 与 `toolScope.defaultFor`；上游通道 `apib:gpt-image-2.5-flare` / `apib:gpt-image-2.5-sunburst` 置为 `enabled=false`。
  - `gpt-image-2.6`（`GPT-Image-2.6`）启用并保持 `apib:gpt-image-2.6-flare` + `apib:gpt-image-2.6-sunburst` 双通道均衡路由，承接默认项及 `bindings["image.generate"]`/`bindings["image.edit"]` 与 20 项原指向 `gpt-image-2` 的业务默认模型；隐藏透明抠图通道 `image-cutout-verified` 同步迁移至 `apib:gpt-image-2.6-sunburst`（p1）+ `apib:gpt-image-2.6-flare`（p2）（均已核实支持 `transparent: true`）；`image.generate` 业务默认保持 `gemini-3.0-pro-image-three-four`，文本模型 `gpt6Astra` 不受影响。
- **公网线上验收**：`https://47.105.59.142/api/health` 返回 `modelVersion=159`、`db.ok=true`、`videoExecution.ready=true`、`issues=0`；`/api/models?feature=canvas.image` 与 `tool.retouch` 默认 `gpt-image-2.6` 且 GPT 图像家族仅剩 `GPT-Image-2.6`；`/api/models?feature=image.generate` 保留默认 `gemini-3.0-pro-image-three-four`。

### 2. 首页运营工作流 v2 升级（分支 `codex/home-ops-workflows-v2-20261219`，已合并 `main` 并完成 47 站 r2 蓝绿上线）

- **基线 SHA**：`3a0794adcf88cd3eccb69606bf37a9b5800e188f`（`origin/main`）；隔离工作树 `E:\Workspace\naumi-home-ops-workflows-v2-20261219`（已合并清理；共享 checkout `e:\Workspace\naumi` 未触碰）。
- **核心改动（保持 8 张完全等大 4×2 网格、零服装类目、公司真实产品展示图）**：
  1. 升级 `bestseller-replicate` → **「竞品爆款模仿」**（`2 图 + 卖点 → 3 张`）：新增可选文本输入节点「自家卖点文案（可选）」与第 2 步「2. 竞品版式 + 自家卖点主图」，保留「1. 竞品构图无字复刻」与「3. 同风格延展副图」。
  2. 将 `sku-color-variants` 替换为 **「套版产品替换」**（`product-template-swap`，`2 图 → 3 张换品图`）：输入「原套版 / 成品底图」+「要换入的新商品图」，输出精准换品、适配新包装色调与换品去字底图；配套定制 `DR. Mobil Lerer` 真实产品前后对比 WebP（`19KB` / `20KB`）。
  3. 将 `xiaohongshu-seeding-kit` 替换为 **「包装设计提案」**（`packaging-design-suite`，`1 图 + 信息 → 4 张提案`）：输入「瓶型 / 包装参考图」+「品牌与包装信息（可修改）」，一次输出概念正视图、3D 立体包装样机、外盒+内瓶套装陈列与规范白底图；配套定制 `岡瀧制藥` 同机位像素对齐素胚→印刷包装前后对比 WebP（`7KB` / `38KB`），同时清理已替换的 4 张旧 WebP（总计维持 16 张、515 KB）。
  4. 公开更新说明绑定新构建版本 `BUILD_VERSION=1797655412` 并通过 `maintain-public-release-notes.cjs check --version 1797655412`。
- **本地验证记录（无真实付费调用）**：
  - `npx tsc --noEmit` → exit 0（0 错误）
  - `node scripts/verify-operation-workflows.cjs` → `OPERATION_WORKFLOWS=PASS CHECKS=183 PRESETS=8 SUPPLIER=0`（exit 0）
  - `node scripts/verify-workspace-contract.cjs` → `WORKSPACE_CONTRACT={"mode":"MODIFIED","checks":48,"failed":0,"canvas":"legacy-preserved"}`（exit 0）
  - `node scripts/verify-creation-to-bottom.cjs` → `CREATION_TO_BOTTOM={"checks":31,"failed":0}`（exit 0）
  - `node scripts/verify-operation-workflows-browser.cjs`（真实 Next 15.5.28 + Playwright Chromium）→ `OPERATION_WORKFLOWS_BROWSER={"checks":40,"failed":0,"errors":0,"screenshots":12,"supplierCalls":0}`（exit 0），实机核验 1600 浅/深色、1280、1024、390 移动端、悬停「套版产品替换」「包装设计提案」「竞品爆款模仿」动态擦除对比及画布「竞品爆款模仿」2 图 + 卖点 + 3 步骤节点连线。

### 3. 47.105.59.142 r2 蓝绿上线回执（2026-12-19）

- **Release ID**：`release47-home-ops-workflows-20261219-r2`（`phase=COMPLETE`）
- **合并与上线固定提交 SHA**：`691dffc8d72f4aedcc3e2c7a72fd8ae419be5b38`（源分支提交 `acb23f8c0071694d86c9f33030f9007231f61bd2`）
- **构建版本（`BUILD_VERSION`）**：`1797655412`
- **固定 Linux 镜像**：`naumi:home-ops47-691dffc8`（服务器导入 Image ID `sha256:fc75f1ba9f5cad6ad5c575e35def1d3a1c97ab1fcd8e8e9a071f91e4e9a83f27`，传输 tar.gz SHA-256 `93fc5ac1178b2cbc5a82ebf92364673280d0258db9a9cca1e2e895192b2e5ee8`）
- **数据库备份与回滚材料**：`/opt/naumi-staging/evidence/release47-home-ops-workflows-20261219-r2/db-backup.dump`（`1,130,757,266` bytes，SHA-256 `1d7b8dba9423c515b9b3f490609725139e4cb16ab7502027996d849a66fb3017`，`pg_restore --list` 可读核验通过），Nginx/Supervisor 基线及 `ROLLBACK.sh` 保留于同一证据目录。
- **新旧槽切换与收敛**：
  - 新槽：`naumi47-web-home-ops-v2-20261219-r2`（`127.0.0.1:13174->3000`）+ `naumi47-worker-home-ops-v2-20261219-r2`（同镜像 `fc75f1ba9f5c`，首个 tick `fc534718-001` `dur_ms=884`，`mediaOk=true`）。
  - 静态资源并集目录：`/var/www/naumi-assets-compat/release47-home-ops-workflows-20261219-r2/_next/static`（`www-data` 可读）。
  - 旧槽 `naumi47-web-home-ops-20261219-r1` 与 `naumi47-worker-home-ops-20261219-r1` 在 `274.2s`（86 次采样）自然排空至 0 后优雅停止并设置 `restart=no`；`current.json` CAS 推进至 `revision=3047`；`naumi47-recovery.service` 已重绑新 manifest 并自检通过（`Result=success`, `ExecMainStatus=0`）；三把部署锁均已释放 `LOCK_FREE`。
- **公网线上验收与主机余量**：
  - `https://47.105.59.142/api/version` → `{"version":"1797655412","commit":"691dffc8d72f4aedcc3e2c7a72fd8ae419be5b38"}`
  - `https://47.105.59.142/api/health` → `200`（`db.ok=true`, `videoExecution.ready=true`, `modelVersion=159`, `issues=0`）
  - `https://47.105.59.142/api/models?feature=canvas.image` → `defaultModelId=gpt-image-2.6`、`GPT_MODELS=['gpt-image-2.6(GPT-Image-2.6)']`；`feature=image.generate` → `defaultModelId=gemini-3.0-pro-image-three-four`、`GPT_MODELS=['gpt-image-2.6(GPT-Image-2.6)']`
  - 公网新增展示图 `product-template-swap-{before,after}.webp`（`19,528` / `20,788` B）与 `packaging-design-suite-{before,after}.webp`（`6,820` / `39,328` B）全部 `200`；`127.0.0.1:13052/api/internal/model-capacity` → `405`；`POST /api/canvas/operation-workflows` 未登录 `401`。
  - 主机余量：`/` 剩余 `21 GiB`（73% 已用），`MemAvailable` `11,748 MiB`，Swap 使用 `0 MiB`。
