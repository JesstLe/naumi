# GPT-Image-2.6 长图自适应比例修复与 15 比例支持（2026-12-25）

## 模块与职责
- **图片请求尺寸契约**：`src/lib/imagegen/request-size.ts`（`supportsExactImageSize` / `exactRatioPixels`）
- **自适应画幅回退与参数准备**：`src/lib/model-config/frame-fallback.ts`、`src/lib/model-config/image-preparation.ts`
- **47 站模型配置发布**：`apib:gpt-image-2.6-flare` / `apib:gpt-image-2.6-sunburst` 恢复已实测验证的 15 个命名比例（补齐 `9:21`、`3:1`、`1:3` 及实测 `1K/2K/4K` `outputDimensions`）与 `pixelSize=supported`，并同步更新 21 个业务功能项 `gpt-image-2.6` 的 `parameters.ratios`。

## 公共接口、依赖方向、数据/状态/事务归属
- 保持单向依赖：`frame-fallback.ts` / `image-preparation.ts` → `imagegen/request-size.ts`，不引入新状态或跨模块写入。
- 业务级 `option.parameters.ratios` 仍严格拦截被管理员显式移除的已声明命名比例；仅对 `exactRatioPixels()` 覆盖范围内的非命名跟随参考图比例（`1:3..3:1`）放行至 16 像素网格精确尺寸通道。
- 未实测的 `gpt-image-2.6-ext` 与旧模型（如 `gpt-image-1`）仍保持不被 `supportsExactImageSize()` 匹配。

## 根因与上游实测证据（2026-12-25，经用户明确授权）
1. 2026-12-19 切换为仅保留 `GPT-Image-2.6` 后，`supportsExactImageSize()` 仅匹配 `gpt-image-2` 与 `gpt-image-2.5`，未包含 `gpt-image-2.6`；同时 47 站 `gpt-image-2.6` 的 `apimartImages.ratios` 与 `business.*.options.parameters.ratios` 仅保留了 12 个比例（最细长至 `1:2`），且 `frame-fallback.ts` / `image-preparation.ts` 对自定义跟随参考图比例也按 `business.parameters.ratios` 拦截。导致 `790:2259`（`1:2.86`）、`79:256`（`1:3.24`）等超长详情页图全部被强行吸附至 `1:2`（横向拉宽 43%+）。
2. 在 `47.105.59.142` 使用 `apib-image` 加密凭据实测 `api.apib.ai/v1/images/generations` 核验（`quality=low`）：
   - `gpt-image-2.6-flare` `size="560x1456"` → 实出 **`560×1456`**（`task_01MANP6E84AXS4M8T2V3SQ9TXW`）
   - `gpt-image-2.6-sunburst` `size="560x1456"` → 实出 **`560×1456`**（`task_01MANP6E7YNP85JDHD6AQ0HS69`）
   - `gpt-image-2.6-flare` `size="784x2240"` → 实出 **`784×2240`**（`task_01MANP6E817WTPB8QQDYR3SAAR`）
   - `gpt-image-2.6-flare` `size="1:3"`：`1k` → **`512×1536`**（`task_01MANP6E88SKRMSFXKC6PYBB9F`）、`2k` → **`1024×3072`**（`task_01MANP9TY3N9AQP7RF5BSYE10P`）、`4k` → **`1280×3840`**（`task_01MANP9TY2P669XWVQR0W6PX67`）
   - `gpt-image-2.6-flare` `size="9:21"`：`1k` → **`864×2016`**（`task_01MANP6E7ZB7DFTV7YD8HJJCWZ`）、`2k` → **`1152×2688`**（`task_01MANP9TY3PD6H3F95J5YE075Q`）、`4k` → **`1648×3840`**（`task_01MANP9TY9FWMHBMGGWA6KFBAN`）

## 本次实现与迁移状态
- 代码改动（分支 `codex/gpt26-tall-ratios-20261225`，基线 `2de170564e1f0dd5bb17403a53d4a7c0003aecae`）：
  1. `src/lib/imagegen/request-size.ts`：`supportsExactImageSize` 扩展支持已实测的 `gpt-image-2.6` / `gpt-image-2.6-flare` / `gpt-image-2.6-sunburst`（不含未实测的 `gpt-image-2.6-ext`）。
  2. `src/lib/model-config/frame-fallback.ts` 与 `src/lib/model-config/image-preparation.ts`：允许符合 `exactRatioPixels` 契约的非声明自定义跟随参考图比例通过业务级 `parameters.ratios` 枚举检查；仍拒绝被管理员显式排除的已声明命名比例。
  3. `scripts/verify-x6-automatic-parameters.cjs`：新增 `gpt26-adaptive-tall-ratios-use-exact-pixels-and-1-3-fallback` 回归用例（覆盖 `790:2259 → 480x1376`、`5:13 → 560x1456`、`79:256 → 1:3 (512x1536)`、管理员排除命名比例仍拒绝、`gpt-image-2.6-ext` 不越权）。
  4. `src/content/public-release-notes.json`：绑定 `BUILD_VERSION=1798172500` 公开更新说明。

## 验证命令、结果及证据层级
- `node scripts/verify-x6-automatic-parameters.cjs` → `X6_AUTOMATIC cases=42 passed=42 failed=0 REAL_SUPPLIER_CALLS=0 HTTP_CLOSED=true`（exit 0，隔离夹具单测/集成）
- `npx tsx --conditions react-server scripts/verify-exact-image-ratio.ts` → `MODIFIED=PASS CHECKS=62 ... SUPPLIER_CALLS=0 EXIT=0`（exit 0）
- `npx tsx --conditions react-server scripts/verify-image-parameter-contract.ts` → `IMAGE_PARAMETER_CONTRACT=PASS CHECKS=35 ... SUPPLIER_CALLS=0`（exit 0）
- `npx tsc --noEmit` → exit 0（0 错误）
- `node scripts/maintain-public-release-notes.cjs check --version 1798172500` → 待合并前核验
- 47 站模型配置 `v159 → v160` 发布及蓝绿上线验收结果将在发布完成后补充回执。

## 未完成项与下一步
- 合并至 `main` 并推送 `origin/main` → 47 站三锁发布模型配置 `v160` + 蓝绿部署 `BUILD_VERSION=1798172500` → 线上端到端核验。
