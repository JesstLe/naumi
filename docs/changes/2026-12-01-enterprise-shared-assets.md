# 企业共享素材库：实现与验收记录

用户于2026-12-01确认2026-11-30设计。修改前基线：`db29f5ba9d09d63f2da56c4ea8d096a49a777255`。
本任务独立分支：`codex/enterprise-shared-assets-20261201`；工作区：`E:/Workspace/naumi-enterprise-shared-assets-20261201`。
共享 `E:/Workspace/naumi` 的后台任务分支及未提交修改保持不动。本文不代表生产上线。

## 1. 用户目标与允许变化

明确入库的企业素材供有效成员搜索、收藏、复用；个人历史、私人画布和聊天附件不自动公开。
新增 `/assets` 页面和画布素材库侧栏；图片、所选作品及文字配方使用同一发布服务。
素材集默认全企业，也可指定中央组织中的组。成员可贡献；创建者、指定维护者与企业负责人按实际能力管理。
指定组的普通创建者调离该组后失去隐式访问；明确维护者授权仍由企业负责人维护。
不新增逐次使用审批、生成任务、收费通道、另一套企业/人员体系。

## 2. 模块与职责

| 所属模块 | 公共入口 / 职责 | 数据与依赖方向 |
|---|---|---|
| shared-assets | `library/getAsset/saveCollection/publishAsset/adoptAssets/changeAsset/favoriteAsset/assetUpdates` | 拥有素材集、素材、固定版本、收藏/最近、操作回执、来源与事件；不穿透生成/账务 |
| enterprise | `withCollaborationScope` 可选 `directory:false` | 同一身份/授权规则。默认仍枚举原有协作目录；缩略图和库访问只校验操作者，不逐图枚举全企业。维护者保存需要真实有效成员目录 |
| media/storage | `prepareImage/stageImage/readAssetBytes` 调用原存储公共口 | 原字节不重编码；独立安全预览。私有 namespace `enterprise-assets/<enterprise>/<version>/`，不使用公开 library/templates |
| Canvas | `insertAssetCopiesTx/readOwnedSharedAssetSourceTx`，`asset-copy-contract.ts` | Canvas拥有节点、项目与图片版本历史；库只编排授权输入。复用Canvas真实祖先项目归属、图片尺寸/网格、creation/no-charge证据 |
| UI | `SharedAssetLibrary/useAssetClient` | 所有入口复用同一界面和请求生命周期。账号/企业/项目切换中止旧请求；StrictMode可重新激活且旧请求代际失效 |

依赖为 HTTP → 素材应用服务 → 企业身份/媒体/Canvas公开端口。Canvas不运行时导入素材域；不拆共享事务。

## 3. 已实现的业务闭环

- 素材集新建、改名、组范围、维护者及CAS；有效成员列表来自企业权威。
- 图片多文件上传、Canvas选中节点菜单入库、作品详情入库；默认只发图片，提示词配方显式勾选。
- 图片/文字配方、名称/标签/素材集搜索、类型过滤、授权后完整计数分页（每页24）、收藏、最近使用。
- 画布单/多选添加；参考选择器直接取用；取用原件复制为接收者受管理私有对象，图片URL和节点ID同时绑定企业创作归属。
- 个人/另一企业画布不静默转租户；可以显式新建企业画布，跳转携带实际workspace。
- 当前显示版本入库，而不是不可变旧 `image_url`；提交前再次核对显示revision/图片/明确配方。
- 固定版本详情、预览、下载、插入保持一致。发布新版不改变旧副本；选中副本可明确更新，写入原生图片版本历史并支持原生撤销。
- 新插入节点按原Canvas尺寸/网格排布，不安排/移动旧节点；插入回执加入既有混合节点撤销历史。
- 撤下/恢复、作者离职/原图删除后组织版本保留；已有合法副本不随撤下失效。
- 取用operation在sessionStorage中固定；超时后“继续原取用”，不把旧请求暗换成新选择。已成功但响应丢失时先恢复原回执，零重复节点。
- 发布/取用先写staging journal，再做字节I/O，最后重新鉴权/CAS并在单事务写节点、来源、creation、usage和回执。
- 24小时未提交attempt被围栏；后续发布/取用机会式清理少量过期暂存。清理先检查版本/媒体引用，不清理committed（含丢ACK成功）；失败保留cleanup_pending，已清理墓碑一周内可复扫迟到字节。

## 4. 必须保持的行为

现有聊天双人share/consent、企业任务交付素材页、个人作品可见性、已受理生成/报价/账务身份、供应商适配与生产配置保持。
取用只复用字节/明确参数：供应商调用=0，generation扣款=0，后续显式生成仍走原模型/参数/报价/幂等校验。
不复制私有参考节点/隐藏参考配置、旧operation/quote/task/secret。文字配方使用原生文本节点。

## 5. HTTP与字段

`GET/POST /api/shared-assets`；`POST/PATCH /collections[/id]`；`POST /adopt`；`GET/PATCH /[id]`；`PUT /[id]/favorite`；`GET /[id]/media`；`GET /updates?projectKey=tree:...`。
入口使用真实原生/Supabase会话与同源变更校验，JSON64KiB、图片32MiB、单帧PNG/JPEG/WebP/AVIF，解码像素上限6400万。
私有媒体每次读前/读后校验；响应private/no-store/nosniff，原图attachment。素材版本不注册个人媒体ACL，避免通用/media绕过企业授权。
版本更新只允许原素材取用节点及同企业目标，使用 `expectedImage/expectedRevision`；元数据使用 `expectedVersion`。
所有新节点/更新字节在同事务登记tenant媒体归属，防止同账号在个人或另一企业的创作上下文把URL当无归属素材。

## 6. 验证与独立审查

证据目录：`E:/Workspace/naumi/output/enterprise-shared-assets-20261201`。
修改前持久提示词client20项、旧sharing23项实际通过；旧sharing企业scope为原fixture，不冒充真实企业身份验证。
新 `verify-shared-assets.mjs` 使用隔离PG16/真实企业active membership与组织组关系/真实存储字节/实际HTTP handler，禁止供应商网络。
新增用例登记既有 `scripts/verification/refactor-cases.mjs` 的 `enterprise-shared-assets` group，不另建测试框架。
新服务端真实29项、持久提示词client20项、旧sharing23项、Canvas历史67case/184check通过。优化构建 exit0，实际该构建的Next浏览器11项通过：两账号/组隔离、丢ACK刷新恢复、当前画布插入、参考持久化、所选作品入库、元数据、新旧版本下载、明确更新与原生撤销、撤下恢复、390px无横溢。截图已实际打开检查。
开发服务器冷编译曾耗尽既有Canvas读取deadline，原始失败记录保留；最终验收使用真实优化构建而不是放宽deadline。
浏览器旁路的既有workflow-import读口出现一次40001（enterpriseCreationRead重试耗尽），核心11条功能闭环通过；该读口源码本任务未改，未将旁路异常伪称修复或关闭。
独立审查已实际修复并复测：旧显示版本入库、媒体tenant binding缺失、node-id-only来源归属、lost-ACK回执顺序、账号路径归一化碰撞。
最终实际命令、退出码、Git SHA、源码digest及Reviewer结论以任务证据 `VERIFICATION.txt` / runner `REPORT.json` 为准。

## 7. 未执行与边界

- 真实供应商生成、生产对象存储/R2、生产数据库迁移、生产部署/线上企业业务验收：NOT TESTED，未执行。
- 当前只交付图片和文字配方；视频/音频/原生工作流模板为原设计后续范围。
- 配方不隐式打包私人参考；引用组合工作流不属于首版自动迁移。
- 批量当前页24项与服务端接收保持一致；不为用户加入隐藏20项失败边界。
- 过期暂存为机会式小批清理，无新常驻服务/定时任务；长期完全无写入的实例保留日志，后续写入继续收敛。
- 程序回退只恢复兼容源码；新增企业素材/版本/使用回执保留，不删除数据库/业务媒体，不重放生成。

## 8. 当前状态与下一步

功能切片已实现，服务端/浏览器/构建/邻接验证已实际执行；未发布。固定提交后通过既有runner重跑绑定源码，再独立终审和副本回滚，刷新主线后整合。共享后台工作区与其他任务资源不参与本次提交/清理。
