# Issue 28 实机验收

2026-11-30 在本地隔离 Docker 栈验收应用提交 `b68f158`。验证脚本提交 `5a2e1ec` 修正代理文件路径。运行使用确定性模式，订单、库存、消息和提案由真实 Java、MySQL、Redis、RabbitMQ 和 PostgreSQL 处理。

| 路径 | 结果 |
|---|---|
| 本人退款 | 批准前订单状态为 1，Redis 库存为 0。批准后订单状态为 6，库存为 1。其他账号和已退款订单均无法取得提案。 |
| 核销并转探店 | 批准前订单状态为 1，批准后为 3。回执携带门店与订单 ID，S6 草稿返回 `verifiedPurchase=true`。批准草稿前探店表没有新增记录。 |
| 退款响应丢失 | 代理丢弃 Java 提交后的第二个退款响应。提案进入 `effect_may_have_completed`，重复批准返回 HTTP 409。只读对账返回订单状态 6，MySQL 和 Redis 库存均为 2。代理只收到两次退款请求，分别对应正常退款和故障路径。 |
| 运行与清理 | launch、doctor、Java 基线、AI 内核基线和 cleanup 均返回 0。凭据扫描检查 39 个文件，无匹配项。清理后容器、卷和网络各为 0。 |

订单接口缺少历史实付快照。提案单独展示当前券价，并将历史实付金额标为未知。

[订单与库存实录](order-actions-evidence.json) · [故障代理计数](refund-proxy-evidence.txt) · [退出码](exit-codes.json)
