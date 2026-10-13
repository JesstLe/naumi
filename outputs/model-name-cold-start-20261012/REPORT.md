# 首次进入模型显示名称不一致：只读排查

日期：2026-10-12（Asia/Shanghai）。本次只核查与复现，不修改产品、配置、价格、数据库或发布镜像，不调用真实模型。

## 当前事实与来源

- 开工 fetch 后 origin/main：8c34c589681ecb3857839f5e4f5b01394017b065。共享 checkout：afadc138986d2758f8d2606a0d0853429327e8a5，分支 codex/admin-model-mvp；没有切分支、reset 或覆盖未跟踪目录。
- 公网只读 /api/version：e04ce4bcd218bc464889bb64dea61071d1c67b3d，版号1791710526。/api/health：db.ok=true。
- 120.27.162.85 已按最新迁移交接转发香港，业务写入端为179.236.104.112；本次只访问兼容Web入口，不连接任何服务器SSH，不访问101服务器。
- /api/models?feature=canvas.assistant 与 canvas.text-generate：模型v108，gpt6Astra的label为GPT-6 Astra；canvas.image：gpt-image-2的label为GPT-Image-2.5。
- 当前代码与已运行e04ce4b之间，相关text-model-select.tsx、feature-client.ts、text-model-context.tsx、canvas-client.tsx无差异。数据库配置版本从公开目录读取，没有管理员数据库查询；计费v8来自既有交接，浏览器中的计费数据为fixture，不算真实计费核验。

## 复现结果

使用线上固定前端资源与真实只读模型目录响应，独立Edge无头浏览器上下文；账号、项目、账务均为浏览器内fixture。所有应用API请求被拦截；仅最初目录/配置/版本读取与静态资源访问真实站点。将/api/models响应延迟至观察后释放，不制造实际服务器延迟。

| 情况 | 画布Agent目录返回前 | 返回/失败后 | 画布生图 |
| --- | --- | --- | --- |
| 冷上下文，无保存模型ID | gpt6Astra | GPT-6 Astra | 模型加载中 → GPT-Image-2.5 |
| 保存gpt6Astra的上下文 | gpt6Astra | GPT-6 Astra | 模型加载中 → GPT-Image-2.5 |
| 目录模拟503 | gpt6Astra | gpt6Astra，未显示目录失败 | 模型加载中 → 模型加载失败 |

成功与延迟两轮无客户端异常；失败轮仅预期的模拟503资源错误。以上证明线上前端在目录延迟时有显示问题，不是供应商调用或登录全流程验收，不证明正常网络下每次闪现的持续时间。

## 原因与范围

- src/components/ui/text-model-select.tsx:34-38：catalog未返回时managed=false，切到global.model/global.models；label查不到时直接回退id。未使用featureState.error或全局loaded区分加载与失败。
- src/lib/text-model-context.tsx:26-49：初始默认gpt-5.6-luna，随后从本地存储与/api/text-models读取纯ID清单，未保存label。目录接口先返回而功能目录仍在途时，会显示gpt6Astra。硬编码初始ID也具备更早闪现的代码条件，本次截图未捕捉该更早阶段。
- src/lib/model-config/feature-client.ts:48-70：首次目录为null；模块Map缓存让后续挂载提前取得目录，因此重入较少出现该现象。失败时清除catalog，文字选择器持续退回ID，可能直到focus/visibilitychange/刷新事件成功才恢复。
- 复用范围包括画布文字生成、Agent、OCR及工作台、标题、套图、A+、竞品、提示词助手等文字选择器调用方。这些调用点以源码核对，实际浏览器仅定向复现画布Agent。
- src/components/ui/text-model-select.tsx:119普通按钮tooltip始终使用model ID，即使可见名称已正确也有显示口径差异。
- 画布生图在canvas-client.tsx:8507已有加载/失败文案；工具FeatureModelSelect尚无受管目录时隐藏选择器。本次生图实测未复现ID先闪现。

## 建议与后续边界

后续修复应将未加载、加载成功且明确非受管、受管成功、加载失败区分开。未知状态显示“模型加载中”，失败显示错误与重试入口，不把未知状态自动切到旧模式；受管名称始终取后台label，tooltip同口径。如保留已验证旧名称供刷新期间显示，需要明确版本与失败状态，不能用单独缓存ID替代名称。定向验收冷启动、保存ID、延迟、失败与恢复即可，不重复全量同事验收。

本次确认显示不一致与错误状态遗漏；没有真实执行任务，不能据此声称已经发生路由或扣费错误。后台目录名称正确，无需重写管理员配置。当前仅排查，未实施修复，未发布，也不计成功发布次数。

证据：audit.mjs、result.json、三个场景before/after PNG。早期fixture缺少计费features触发页面异常、以及默认已展开面板被误关闭的观察结果不作为产品问题；fixture修正后最终三场景结果见result.json。diagnostic.png为早期fixture错误截图，不是线上自然异常。最终浏览器及上下文已关闭。
