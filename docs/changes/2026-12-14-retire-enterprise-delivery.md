# 原协作交付入口退役与中央职务维护（候选，未上线）

专属站 `/enterprise` 曾把包括 `?view=identity` 在内的请求重写到旧工作台 HTML。原页面显示“协作交付 / 归属规则”，不属于独立协作中心。移除静态产品、导航、旧工作流转发路由、页面专用权限配置和构建工具；旧书签在专属站进入 `/admin`，人员管理保留 `view=identity`。共享站 `/enterprise` 继续提供企业管理。未更改登录鉴权、创作、组织素材及使用中的人员管理 API。

原岗位的历史列不删除；已有站点配置仍按原始结构校验并透传。独立维护服务保留迁移、导入和历史资料校验，移除旧 Web 组合及预览依赖。服务包 format 2 仅包含服务及其迁移，按清单和 releaseId 校验，不能用旧 format 1 的网页包直接替换。此次不部署该独立服务。

中央组织职务兼容运营主管、运营组长、运营经理；必须为运营归属、无设计委托、审核组或制作能力。只有明确选中“审核运营需求”时才同时授予运营及审核角色；允许撤回审核但保留原职务。沿用原组织及产品版本、审计与事件事务。业务范围仍由独立协作中心按稳定成员 ID 限制，不能在旧站仍以全运营范围审核时提前开通。

回归入口：`scripts/verify-enterprise-delivery-retired.ts`、`scripts/verify-enterprise-navigation.ts`、`scripts/test-enterprise-proxy-contract.mjs`、`scripts/verify-enterprise-integration.mjs`、隔离库 `scripts/verify-central-identity.ts`、`scripts/verify-site-control.ts`、`scripts/verify-saas-enterprise.ts`。本地验证不能代替生产授权读回、登录及正式发布。发布前须处理原站未结束的发布状态，不触发重复切流、不覆盖在线数据。

## 2026-12-14 本地记录

- 起点及刷新后的 origin/main 均为 `4bc94e74ee0e9dbababff61d2f18526e055b9141`。旧缓存验证曾返回 1,790,938 字节页面。独立检查发现保留服务打包仍需旧 HTML，已解除。旧页面和接口不再列在实际 Next 路由清单。`node scripts/audit-admin-read-inventory.mjs` 更新并复核通过，274 个入口，保留原服务的 111 个直连条目。
- 上列回归均 exit 0，中央隔离授权 16 项。根目录 `npm run build`（有原项目 lint 提示）、`node node_modules/typescript/bin/tsc --noEmit --incremental false` 均 exit 0。实跑 standalone 专属站，三个旧入口及未登录回跳共 4 项 307 符合预期。合成数据浏览器测试验证独立审核勾选、撤销、调度修改不增授可选角色、版本冲突关闭旧表单，无页面异常。未完成全站视觉回归。后台管理变化不进入公开更新说明。
- 独立服务单独安装依赖，`npm run typecheck`、`node build.mjs`、`node verify-import.mjs`、设置 `RUNTIME_BUNDLE_DIR` 为本地 dist 后 `node verify-runtime.mjs` 均 exit 0；后两项使用隔离 PG。真实时钟用例的固定截止期已过，改用不早于次日的期限，业务截止期校验未改。Windows 文件符号链接子项因权限跳过。根与服务各自安装的 pg 类型不同，根检查使用根依赖，服务按自身锁文件验证。
- `node scripts/verify-rate-limit-callers.mjs` 在起点就因历史快照与当前 ComfyUI 分支不符失败，未更改历史限流门禁。47 现行发布记录仍有前驱退役未证及历史已受理任务未决，未改线上角色、数据库、进程或路由。需按现网维护方的身份授权和排空流程继续。
