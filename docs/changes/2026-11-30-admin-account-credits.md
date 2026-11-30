# 现有账号积分管理

## 基线、目标与边界

- 基线 `8cd61b9969807cdb5c2792318b07c74a20da11d4`，独立 `codex/admin-account-credits-20261130`。共享根 checkout 的 27 项未提交内容保持不动。
- 平台 BI 与 47 dedicated 企业管理已经有 `adjust` 用例，但藏在资料管理下拉中，成员列表没有余额/积分直接入口；缺少指定目标余额及账号内流水查询。
- 补齐现有账号查看、增加、扣减、设定余额；“删除积分”是有审计的扣减/设为零，不删除账本。保留冻结积分、权限、组织、历史任务、作品和密码。
- 本次只开发、验收和主线整合，不部署、不调整真实账号积分、不调用收费供应商。47 既有发布/历史 UNKNOWN 债务保持原责任人处理。

## 模块与职责、实施计划

1. 基线：原 BI 管理、企业账号维护及实际成员列表浏览器；独立本机 PG，保留原结果。
2. 账务：共享只读钱包投影；目标余额命令在原管理事务、owner 行锁内计算差额，检查 principal/reserved 快照，不让 UI 计算差额冒充固定余额。
3. 接口：复用 `/api/admin/bi/users` 和 `/api/enterprise/members`；GET 是账号钱包/分页流水，POST 保留原幂等、双版本 CAS、授权及 CSRF，企业不调用平台后台。
4. 界面：共享浅色积分面板；平台用户行/企业成员行直接进入；已有资料/开户表单保留。
5. 集中验证：真实隔离 PG 的权限/审计/预占/并发/重试/回滚，实际 React 桌面及移动端交互/视觉；旧回归与类型检查分层记录。

数据归属：账户管理用例拥有授权、管理版本和审计；Billing 拥有积分批次、预占、账本和账务 operation。读取在同一快照中完成；写入继续使用原 `runtime.service.adjustTx`，不直改积分镜像，不新建账务系统。

## 当前验证

- 共享根旧 React 依赖首次启动基线失败，原始报错已在本轮工具回执记录（React18 react-server entry point 不支持）；仅重绑本任务 node_modules junction 到已有 React19/Next15.5.28 依赖后再运行。
- `node scripts/verify-capacity-bi-user-mutation.cjs --mode native`：exit0，原平台管理/财务/岗位回归通过。
- `node --conditions=react-server --import tsx scripts/verify-admin-crud-history.ts`：exit0，原企业账号 24 项、真实隔离 PG、供应商调用0。
- 改后同两套入口：真实管理 route/权限与PG通过；共享增量覆盖设99999、清零、预占、到期排除、同ID并发/异载荷、余额变化但管理版本未变的409、不同ID竞争、审计故障整事务回滚、分页以及预占超过本金的补欠审计。企业合计25项顶层检查。
- `node scripts/verify-enterprise-directory-browser.mjs`：exit0。实际 React 平台和企业入口、增加/扣减/指定余额、确认取消、20条分页、390px宽度、已受理失响应→鉴权401→刷新恢复同ID→成功回执通过；HTTP后端是隔离fixture，不冒称生产请求。
- `node --conditions=react-server --import tsx scripts/verify-billing-wallet.ts`：exit0，原钱包预占/结算/UNKNOWN/幂等/并发/事务回滚保持。
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`：exit0。最终固定提交后再次集中复核并生成私有 VERIFICATION.txt。

## 对外接口与并发语义

- 平台：`GET /api/admin/bi/users?email=ACCOUNT&page=1`，原平台管理员授权；private账号仍隐藏。成功查询记录 `view/ledger` 访问审计。
- 企业：`GET /api/enterprise/members?enterpriseId=TENANT&email=ACCOUNT&page=1`，仅本站独立企业负责人/本站管理员、本企业普通成员、非自己/负责人；不借平台cookie扩大权限。
- 返回 `email/name/principal/reserved/available/managementVersion/memberVersion/page/hasMore/ledger` 与当前 `actor`。ledger每页20条，仅返回该账号字段；读快照及有界连接/取消沿用既有基础设施。
- 增减继续原 `action:adjust, delta`；目标余额新增 `action:set-balance, targetBalance, expectedPrincipal, expectedReserved`，另带原用户/成员版本、id、reason和可选months。schema严格拒绝负目标、分数及缺失快照。
- 新目标命令在原owner锁内核对本金/预占再计算 `delta=targetBalance-(principal-reserved)`。任何余额漂移返回409，不按旧页面差值盲补；重复原ID先读原审计，不再次计算/扣账。
- 清零仅减少可用本金，保留任务预占；新增部分按原后台有效期规则发放，不改旧批次期限。0差额不造0元账务流水，但保留管理审计。
- 确认后的原意图在POST之前存入当前tab的sessionStorage；key含服务端确认的actor、企业/平台范围和目标账号。失响应/500后保持UNKNOWN，后续401/403/限流/参数失败不证明首次未受理；仅同ID成功回执清理，刷新沿原payload恢复。

## 独立审查与视觉

- 独立Reviewer发现并已修复：平台积分读取漏访问审计（P2）；UNKNOWN被后续401错误降为明确失败可换号重复赠送（P1）。后者补充真实React刷新+鉴权失败回归；未删权限、冻结保护或幂等规则。
- 本机Edge实际组件截图：原资料下拉入口、改后桌面/移动端积分面板及平台抽屉。已打开检查，浅色、标签/按钮可见，390px下无裁切；新增成员积分列按独立移动表宽处理，未改其他表格规则。
- 修改文件职责：`billing/{credit-management,managed-wallet}`为目标意图/只读钱包；`bi/user-wallet`、`enterprise/member-wallet`为各自授权投影；原两管理用例只扩展命令；共享 `components/admin/credit-manager` 展示/确认/恢复；原平台表格和企业成员表接入口。原管理表单兼容保留。

## 回退与未执行

- 真实生产账号0写入、生产供应商0调用、发布/容器/配置/数据库迁移0操作；文远上一轮授权的余额不再次调整。
- 不删账本或消费历史；如运营需撤销某次已确认调整，应使用新编号及当前版本做反向管理命令，不恢复旧数据库。
- 源码回退只在本地独立副本按基线逐SHA演练；正式实现保持改后状态，原回归再次运行，命令/结果和四件套路径见私有证据。
- NOT TESTED：完整Next生产镜像/线上浏览器/真实生产财务变更。当前是开发和本地验收，不把main整合写成已经上线。


## 47 实际发布（用户后续明确授权，2026-11-30）

- 固定运行源码 `a50f4928868540f52e7ea12e1c5902c9602d61bb`，build `1796011903`，Linux Image `sha256:4e98cb122ccd609a6944f4baaa7ff190e86f62f8852b77d6317eeba95966650e`。本段是首轮开发验收之后的新授权发布，不以之前“未部署”描述覆盖实际上线。
- 本机完整 Next 构建、内置类型、Worker/identity/standalone 包检查 exit0。首次构建 Debian 源连接失败，改用已在线固定镜像中相同原生媒体运行层；275文件逐SHA相同，原sandbox/prepare源码与线上基线一致。应用仍从固定main完整重编译，无线上构建、未跳过类型门禁。
- 与唯一 NAS owner 在已提交批边界自然交接后，publisher `610716` 于04:26:02Z持三部署锁+lifecycle；1,023,256,617B一致数据库备份重新打开通过，导入前校验全部OCI descriptor/config/layer/diffID/env/labels。候选 Web+同Image Worker在13168旁路启动，未叠另一个候选。
- 12:31:37北京时间整站平滑切流。公网 `/api/version` 回读 `1796011903/a50f4928`，新Worker首个实际tick complete、unresolved0。2094次跨切流GET全部200/0错误；旧静态资源联合目录8203项，原消费端include原字节保持。
- 真实公网 `/admin?view=members`（不是协作工作台 `/enterprise`）使用既有负责人会话验收：定位现有成员→打开积分→99,999可用/0预留→目标余额确认预览→返回取消。桌面与390px移动端实际浏览器通过，pageerror0；测试没有提交积分变更，没有收费调用。后台协作presence POST在验收浏览器被拦截，不记为积分变更。
- 真实只读新接口、原会话、DB、画布、项目、目录通过；3张已经NAS就绪的授权原图在旧/新Web逐字节一致。原账本、原计费/供应商和任务身份/冻结绑定逐项保全，允许真实业务自然新增，不把新增行当测试数据。
- 本批main包含已提交媒体改进，额外执行现有remote-first/deferred、recovery真PG/HTTP与eviction44项，均exit0。真实执行归属核实为Web HTTP scanner，不是direct Worker；仅新Web注入 `NAUMI_NAS_BACKFILL_CUTOFF_UTC=2026-11-30T04:08:10.647773Z`，≤cutoff仍归原维护journal，>cutoff由新进程自然扫描。旧Web/Worker不原地改。微秒等值/+1微秒claim回归通过。
- 新lane真实记录有23次media-job与mirror活动finished；原tick结果含已完成时间、lastProcessed0；>cutoff目录快照ready134/pending0。不把调度完成或此时点目录数量说成这些对象全部由本轮上传，更不代替全量NAS迁移验收。verified-remote无wall-clock timeout和旧eviction窄race仍保留原边界。
- publisher于12:37:46自然退锁；真实systemd12:38:31–33 `Result=success/ExecMainStatus=0/MainPID=0`、timer active/enabled；独立postflight持锁核验后退出，canonical revision2977。整个发布未停监督timer。
- 新入口和运行验收 **VERIFIED**；整体仍 `SWITCHED_CLEANUP_PENDING`，不称历史债清零。4e旧槽的media-mirror unknown2/reference-sync unknown1、7ae原已受理tick UNKNOWN及原消费SSE债务保留，没有强退旧槽、清receipt或重放付费任务。旧债/NAS维护已带新runtime完整pins交回原owner，未自行另启迁移。
- 远端私有证据 `/opt/naumi-staging/evidence/release47-admin-credits-20261130-r1/{PUBLICATION_RECEIPT.json,RUNTIME_PINS.json,NEW_MEDIA_LANE_RECEIPT.json,postflight/SUPERVISOR_POSTFLIGHT.json}`。本机构建、制品和真实浏览器证据 `D:/DEV/NaumiRuns/release47-admin-credits-20261130-r1/`，镜像tar SHA `b41fb0d2246f4db7e8461b451d1384693de3278db509630913f4807bebb791a2`，327855616B。
- 本次生产验收没有执行真实加减积分POST；增减/清零/设99999的写入、并发、审计失败回滚由此前同固定源码真实隔离PG验证。公开说明不披露后台管理改造，因此不新增公开条目。
