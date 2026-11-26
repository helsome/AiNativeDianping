# 商家工作台与 X-Ray 浏览器验证

2026-11-24，生产 Web 镜像连接独立真实 Java / AI 栈。通过普通验证码登录 fixture 商家 `2003`，验证码和会话凭据仅在驱动内存中使用。

已实机执行：

1. `/merchant` 查询运河门店并选择 `101`，实际运行四角色，等待人工确认。确认框未勾选时批准按钮禁用。证据 `merchant-pending.png`。
2. 勾选核对后批准，页面进入 executed 并显示 Java 发布回执，券 `209`。证据 `merchant-executed.png`。创建接口确认不冒充 Redis 预热完成。
3. 点击实际运行的 X-Ray 深链接，读取 `2b774f7d-99a5-4734-90ac-a905e40a8285` 的 durable 事件及 completed 摘要。证据 `merchant-xray-summary.png`。
4. 同一问题“运河上街找评分最高的人均150元餐厅”分别运行两条真实路径。极速 Run `3b6a27cc-30e3-4636-9e6e-d114cceab38a` completed，fast_tool_route，0 模型回合、1 工具；深度 Run `1ce6a21c-dd26-418b-85e2-442b05094fca` completed，grounded_agent_loop，6 回合、6 工具。证据 `route-comparison-success.png`。
5. 授权运营账号点击 60 秒演练，然后 C 端请求包含停车和海鲜过敏的聚餐需求。服务返回基础找店卡，页面明确声明过敏、忌口、停车和优惠券条件均未核验。证据 `degraded-consumer-warning.png`。演练结束按钮已点击。
6. C 端对已开始的商家新券 `205` 发起独立购买提案，人工批准后显示 executed 及真实订单 `663638658447835208`、未支付状态和已确认落库。见 `../issue-14/final-purchase-pending.png`、`final-purchase-executed.png`。
7. `/mobile` 在 390×844 下签到，返回连续 1 天，页面宽度与滚动宽度均为 390。见 `../issue-14/final-mobile-checkin.png`。

`browser-console-errors.txt` 保留错误级 console 记录，捕获窗口内为 0 errors。浏览器报告 CSS preload 未使用警告；不把零 errors 写成零 warnings。没有在此报告声称全部网络响应均无错误。

保留的非成功路径：默认对比问题带停车条件时，极速查询正确拒绝并报告 failed；记录在 `route-comparison.png`。默认问题随后改为两条路径都支持的查询。消费者购买尚未开始的券被业务预检拒绝；由此发现客户端提前终止事件流会吞掉具体原因，另行按 #21 修复并在发布重放中复验。

最终空卷发布栈又完成一轮完整浏览器验收，保留上述阶段证据。最终商家券为 `210`，批准购买后 MySQL/Redis 库存均由 3 降为 2，落一单；两条路径对比均 completed，缺失券的具体失败原因可见。详见 [browser-evidence.json](../runs/20261124-release-01/browser-evidence.json) 和 [release-acceptance.json](../runs/20261124-release-01/release-acceptance.json)。最终捕获 0 console error、0 page error、0 HTTP 失败；14 次已结束事件流或导航取消单独保留，不计作异常网络失败。专用栈清理后容器、卷、网络均为 0，见 [cleanup.txt](../runs/20261124-release-01/cleanup.txt)。

单次浏览器等待时间只说明这次操作，不能推断吞吐、P95 或真实付费 Token 节省。确定性模型结果不代表真实模型建议质量。浏览器标签已关闭；代码未提交或推送，远端 CI 未触发。
