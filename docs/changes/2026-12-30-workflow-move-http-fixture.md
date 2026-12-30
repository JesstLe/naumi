# 企业工作流排期移动验收

2026 年 12 月 30 日，核心回归在 `enterprise-workflow-runtime` 收到 HTTP 409 和 `INVALID_DEADLINE`。真实服务要求任务截止时间晚于命令执行时间，原用例固定使用 2026 年 11 月 30 日。隔离 PostgreSQL 环境复现了相同错误。

`tests/plan-move-http.ts` 在一次调用内读取一次 UTC 日期，选取下一周的周一和周二，再将两天的排期向后移动一周。任务截止时间相对原周一推后六周。用例继续验证预览、仅变更排期、版本递增、幂等重放以及过期版本返回 409。服务端校验和生产数据保持原样。

运行 `node services/enterprise-workflow/verify-runtime.mjs` 后，45 项进程检查通过，64 次请求无错误，隔离容器已清理。整套核心回归以 GitHub Actions 对当前合并候选的结果为准。
