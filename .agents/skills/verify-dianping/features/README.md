# AiNativeDianping Feature Verification Map

> Managed by `pstack` Dual-Loop Verification (`create-verification-skill` in Issue `#3`, evolved after every Wave via `/maintain-verification-skill`).  
> Do not weaken a journey to make it pass; log missing prerequisites in that feature's `Gotchas`.

## Planned Feature Coverage Index

| Wave | Feature File | Covered Capabilities / Scenarios | Map Status |
|---|---|---|---|
| **W0 (`#3`)** | `auth-and-rate-limit.md` | 登录/验证码/ZSET 二级限流/登出 | ⬜ Planned (`#3`) |
| **W0 (`#3`)** | `lbs-shop-geo.md` | 商铺缓存穿透/击穿、Redis GEO 附近商铺 | ⬜ Planned (`#3`) |
| **W0 (`#3`)** | `seckill-voucher.md` | 令牌桶 + Lua 原子秒杀 + RabbitMQ 异步落单 | ⬜ Planned (`#3`) |
| **W0 (`#3`)** | `sign-and-feed.md` | Redis Bitmap 签到统计、关注与 ZSet 推送 Feed | ⬜ Planned (`#3`) |
| **W2 (`#7`)** | `ai-kernel-and-mcp.md` | `ai-service` 健康、SSE 断线重放、MCP `tools/list`、降级开关 | ⬜ Planned (`#7`) |
| **W3 (`#8`)** | `scene-lbs-and-checkin.md` | S1 极速 1km 找店 + S4 AI 签到管家（Fast Path） | ⬜ Planned (`#8`) |
| **W3 (`#9`)** | `scene-seckill-and-support.md` | S3 秒杀 HITL 审批/超时不确定态对账 + S9 异常排障 | ⬜ Planned (`#9`) |
| **W3 (`#10`)** | `scene-dining-smart-plan.md` | S2 多约束组局排雷 + Mem0 忌口 + WeKnora 版本哈希/Gap | ⬜ Planned (`#10`) |
| **W3 (`#11`)** | `scene-social-and-ugc.md` | S5 关注 Feed 简报 + S6 真实核销探店副驾驶 | ⬜ Planned (`#11`) |
| **W3 (`#12`)** | `scene-async-governance.md` | S7 RabbitMQ 异步水军风控 + Wiki 刷新 + 离线 Mem0 提炼 | ⬜ Planned (`#12`) |
| **W4 (`#13`)** | `scene-merchant-multi-agent.md` | S8 商家 4-Agent 诊断、资损红线拦截与 HITL 秒杀上架 | ⬜ Planned (`#13`) |
| **W4 (`#14-#15`)** | `web-consumer-merchant-xray.md` | C 端/Mobile 交互、B 端审批台、S10 X-Ray 透视与降级演练 | ⬜ Planned (`#14-#15`) |
