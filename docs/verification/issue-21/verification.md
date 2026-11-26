# SSE 跨进程恢复事件缺失

完整工作区测试在真实 PostgreSQL 上复现：另一个进程恢复 Run 时，订阅方的事件页读取与状态读取之间存在窗口。订阅方可能先看到 failed 状态，然后关闭而不发送数据库中已经提交的 run_finished。

本地修复在初始重放与后续轮询两个终态分支关闭前，按持久化游标重新排空已提交事件。新增确定性 PostgreSQL 用例，分别把恢复事务安排在初始状态检查和轮询状态检查之前。

- `workspace-before-fix.log` 保留最初真实失败。
- `workspace-after-fix.log` 证明当时完整 622 项工作区测试通过，其中 ai-core 342 项包含新增的两个竞态回归。
- 后续加入降级回归后，工作区 623 项通过；最终版本的总数另见发布验证记录。

后续浏览器联调还定位到消费端提前停止的独立边界：run.status=failed 先于包含业务原因的 run.failed。消费端现等待语义结束事件，保留审批/重新鉴权等待边界，避免吞掉“秒杀尚未开始”等具体失败信息。该分支增加完整 consumeRun 行为回归；最终重建生产 Web 后，浏览器已验证缺失券 `999999` 的具体业务原因可见，合法购买显示 executed 与真实订单回执。最终 624 项工作区测试通过，完整验收见 [release-acceptance.json](../runs/20261124-release-01/release-acceptance.json)，浏览器结果见 [browser-evidence.json](../runs/20261124-release-01/browser-evidence.json)，清理结果见 [cleanup.txt](../runs/20261124-release-01/cleanup.txt)。

Issue https://github.com/helsome/AiNativeDianping/issues/21 保持 Open，代码未提交或推送。
