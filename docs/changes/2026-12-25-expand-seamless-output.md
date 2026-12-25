# 画布扩图去掉硬贴原图覆盖以消除拼缝与重影（2026-12-25）

## 模块与职责
- **画布扩图后处理**：`src/lib/canvas/expand-image.ts`（`composeExpandedImage` / `expansionGeometry`）
- **调用方**：`src/app/api/canvas/expand/route.ts`

## 根因与线上实证（47.105.59.142，2026-12-25）
- 对比 47 站 2026-12-25 14:14–14:24 三次真实扩图任务的上游原始出图与落库成品：
  1. `task_01MANXWJKS9NQFMS8206WR8DFY`（`seedream-5-0-pro`，`14:24`）：上游原图 `1248×832` 无缝自然，但人物略居中；`composeExpandedImage()` 强行将原图贴回右半区导致左右重影切半。
  2. `task_01MANXEA5XKBKYAD1B4YWT3PMT`（`gpt-image-2.6-flare`，`14:16`）：上游原图 `3520×2336` 无缝自然；硬贴原图后在大腿与沙发交界处切出明显竖向拼缝。
  3. `task_01MANXBGCNW8WZWN795E9Q2FBG`（`gpt-image-2.6-sunburst`，`14:14`）：上游原图 `2336×3520` 无缝自然；硬贴原图后在顶部画框绿植与底部咖啡杯处切出两条横向截断线。
- 根因：现代多模态生图模型（`GPT-Image-2.6` 与 `即梦`）扩图时会对整体构图与光影做自然微调（1%–15%），而旧版 `composeExpandedImage()` 无条件将原图逐像素覆盖贴回 `(x, y)`，必然在边界产生硬切线或重影。

## 本次实现与迁移状态
- 修改 `src/lib/canvas/expand-image.ts` 的 `composeExpandedImage()`：
  - 保留原图边界校验（`EXPAND_SOURCE_BOUNDS`）、旋转规范化、目标画幅缩放（`fit: "fill", kernel: "lanczos3"`）及全画布不透明完整性校验（任意像素 `alpha !== 255` 仍抛出 `EXPAND_OUTPUT_INCOMPLETE`）；
  - 移除 `source.data.copy(...)` 逐像素硬贴原图覆盖，直接输出模型生成的完整无缝画面。
  - 函数签名、计费、配额、权限、存储与调用链保持不变。
- 更新 `src/content/public-release-notes.json`（绑定 `BUILD_VERSION=1798182200`）。
- 已知旧测试说明：`scripts/verify-remaining-image-fixes.cjs` 在基线 `9c964b27` 上已因第 59 行预存失败（`BASELINE FAIL`），且其历史第 74/86 行断言针对已废弃的“逐像素硬贴原图”旧行为，本次按用户确认改为保留无缝模型输出。

## 验证命令、结果及证据层级
- 单元验证（直接调用修改后的 `composeExpandedImage` + `expansionGeometry`）：覆盖正常无缝输出（不再被原图矩形硬覆盖）、尺寸规范化、`EXPAND_SOURCE_BOUNDS`、`EXPAND_OUTPUT_INCOMPLETE`（含原图区域内和区域外透明像素均拦截）及损坏流报错。
- `node scripts/verify-canvas-edit-frame-contract.cjs` → `EDIT_FRAME_CONTRACT=PASS CASES=9`
- `node scripts/maintain-public-release-notes.cjs check --version 1798182200` → `PUBLIC_NOTES=PASS`
- `npx tsc --noEmit` → exit 0
- 47 站三锁蓝绿上线与线上核验见交付回执。
