# 商家四角色与人工批准实机验证

2026-11-24，本地未提交实现已在独立 `colima-ainative-dianping` / `ai-native-dianping-verify` 栈跑通。最终全量空卷重放仍以 release run 的退出码为准。

证据见 `live-merchant-evidence.json`，完整上下文保存在 `../runs/20261124-wave3-07/merchant-evidence.json`。已在空卷发布栈再次通过；可重跑 `node .agents/skills/verify-dianping/scripts/drive-merchant-workbench.mjs <verification-run-directory>`。

- 正常验证码登录，服务器授权商家账号 `2003`、门店 `101`。
- 未授权账号运行失败，无提案、无券写入。
- 2 折、1000 张原值触发物理风控，无提案、无券写入。
- 合法方案等待确认时无写入；拒绝后仍无写入。修改活动名称后创建新方案，旧草稿不会被隐式重用。
- PostgreSQL 中四个不同角色任务全部 completed。
- 批准后标准 Java 接口创建券 `205`，MySQL 售价 8000 分、面值 10000 分、库存 3；Redis 库存 3。
- 同一提案再次批准返回 409，未创建第二张券。
- 公共提案端点返回 executed，不含内部租约字段，不以 null 表示缺失的 failureReason。
- Java 券列表可见新券，消费者经过独立 HITL 后落一单，MySQL / Redis 库存均为 2。
- `voucher.changed` 消费后，Wiki 文档包含新券及真实版本哈希。

浏览器另外验证四角色证据、确认前按钮禁用、勾选后批准、Java 创建回执和 X-Ray 深链接，见 `../issue-15/`。

限制：确定性 provider 验证真实服务组合和权限/事务边界，不证明真实模型的经营建议质量。口碑近 30 天覆盖仍是 partial；冷时段、毛利、核销率未推断。传输确认丢失的商家发布分支有定向行为测试，本报告不把消费者故障代理结果算作商家故障实机证明。
