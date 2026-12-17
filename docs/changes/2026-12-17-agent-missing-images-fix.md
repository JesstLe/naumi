# 2026-12-17 Agent 对话已生成图片不显示修复与 47 蓝绿发布记录

## 模块与职责
- **Agent 媒体地址策略（`src/lib/agent/media-policy.ts`）**：归一化 `agentMediaUrl` 的 `origin` 比对（避免 `INTERNAL_APP_ORIGIN` 末尾 `/` 导致所有站内相对 `/media/...` 路径被误拒）；新增线性时间 `extractMarkdownImageDestination`，在不放宽站内白名单与防外链边界的前提下解析标准 Markdown 图片目标（首尾空白、`<url>`、可选 `"title"` / `'title'`，拒绝未引号包裹的尾随内容与未闭合转义引号）。
- **Agent Markdown 图片清洗（`src/lib/agent/markdown-images.ts`）**：在 `sanitizeAgentMarkdownImages` 内联分支复用 `extractMarkdownImageDestination` + `agentMediaUrl`，将合法站内图片规范化输出为 `![alt](url)`；引用式图片与非法/站外 URL 仍降级为 `[alt]`。
- **创作工作台消息渲染（`src/components/home/creation-message.tsx`）**：取消 `step.outputs` 兜底展示仅在 `message.pending === true` 时生效的限制；改为无论流式进行中还是回复完成/历史重开，均对非失败且非只读查询工具（排除 `verify_/inspect_/list_/get_/search_`）产出的合法媒体 URL 做去重补显，复用 `extractMarkdownImageDestination` 与 `mediaDedupeKey` 同时兼容正文行内/块级图片、`视频链接:` 及同源绝对地址去重，并让 `重新编辑` 同步携带恢复后的首张生成图。

## 公共接口、依赖方向、数据/状态/事务归属
- 依赖保持单向：`creation-message.tsx`、`markdown-images.ts` 共同依赖浏览器兼容的纯函数模块 `media-policy.ts`（无 `server-only`、无数据库/路由反向依赖）。
- 不修改数据库表结构、计费、权限、任务提交或历史数据写入逻辑；已有历史会话（如 47 库中的 `ag-12c90c2e-718b-4157-88fb-549746504050`、`ag-01760f78-7864-43be-9090-4e59b0ddc7cc`）凭借已持久化的 `steps[].outputs` 直接恢复显示图片，不重发任何生图请求。

## 本次实现与迁移状态
- 修改文件：
  - `src/lib/agent/media-policy.ts`
  - `src/lib/agent/markdown-images.ts`
  - `src/components/home/creation-message.tsx`
  - `scripts/verify-capacity-agent-streams.cjs`（同步 12,009 样本差分基线至新授权 Markdown 目标契约）
  - `scripts/verify-agent-image-delivery-ui.cjs`（新增域测试 + 12,009 样本差分 + Playwright 真实浏览器与视觉回归脚本）
- 迁移状态：无需数据库迁移，向后完全兼容。

## 验证命令、结果及证据层级
- **基线复现（`aea0e47e78ff991639f64fafd3c3fd6bc6aa3a17`）**：
  - `node scripts/verify-agent-image-delivery-ui.cjs --baseline` → `AGENT_IMAGE_DELIVERY_UI=BASELINE_REPRODUCED domain=2 browser=1 errors=0 supplier_calls=0`（复现 0 图显示与 `pending→false` 消失，保存 `before-case-a.png`）
- **静态检查与回归（隔离工作树 `codex/agent-missing-images-fix-20261217`）**：
  - `node scripts/verify-agent-image-delivery-ui.cjs` → `AGENT_IMAGE_DELIVERY_UI=PASS domain=7 browser=7 errors=0 supplier_calls=0`（真实 `CreationMessage` + `ReactMarkdown` + `CachedImage` + Chromium Playwright，0 供应商调用；视觉对比 `before-case-a.png` / `after-case-a.png`）
  - `npx tsx --conditions react-server scripts/verify-agent-harness.ts` → `AGENT_HARNESS_UNIT=PASS checks=104 legitimate_effects=8 unauthorized_effects=0`
  - `node scripts/verify-agent-math-render.cjs` → `AGENT_MATH_RENDER={"checks":12,"failed":0}`
  - `npx eslint src/lib/agent/media-policy.ts src/lib/agent/markdown-images.ts src/components/home/creation-message.tsx` → exit 0
  - `npx tsc --noEmit` → exit 0
- **基线失败（`BASELINE FAIL`，非本次引入）**：
  - `scripts/verify-capacity-agent-streams.cjs` 的 `routeTests` 桩缺失 `recordTurnCreationSettings` / `getPool`；
  - `scripts/verify-creation-result-stability.cjs` 的 esbuild 缺 KaTeX 字体 loader；
  - `scripts/verify-agent-creation-state.cjs` 断言旧文案 `等待用户验收`。

## 未完成项与下一步
- 完成独立审查最终 `PASS` 后合入 `main`，构建固定 commit 镜像并按 47 蓝绿流程发布与验收。
