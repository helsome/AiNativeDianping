# 秒杀与自动降级本地验证

性能比较结论：**inconclusive**。功能执行状态：**functional_passed_performance_inconclusive**。

这些数据只适用于本机专用隔离栈。确定性 provider 的 Token 字段不代表真实模型账单；零对零没有节省比例。

- Run: 2026-11-25T08-18-59-719Z-d65e6897
- HEAD: 01258d876f3964b0c3b964692f52ab766b0c1e2c
- Dirty: true (coordinator assertion; harness does not invoke git)
- Source SHA-256: af5c03e8d9742c659c153d4f77e480b51404d76c56450ec19b463d797cd6ae87
- 瓶颈：未知；未进行独立 CPU/I/O profiler 运行。真实拒绝分类和服务器令牌桶快照写入原始数据，不能据此推断宿主 CPU 瓶颈。
- [原始样本、环境、路由与账单](./2026-11-25T08-18-59-719Z-d65e6897/raw.json)

| Pair/Side | AI requests | P50 ms | P95 ms | P99 ms | Unexpected errors | Java duplicate-path P99 ms | Ledger input/output |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1/A | 5 | 91.00 | 174.44 | 174.44 | 0 | 17.68 | 30 / 30 |
| 1/B | 108 | 1349.72 | 2208.87 | 2216.83 | 0 | 15.13 | 594 / 594 |
| 2/A | 5 | 74.97 | 116.48 | 116.48 | 0 | 8.32 | 30 / 30 |
| 2/B | 108 | 1545.96 | 2336.51 | 2348.88 | 0 | 13.47 | 594 / 594 |
| 3/A | 5 | 89.08 | 99.97 | 99.97 | 0 | 8.32 | 30 / 30 |
| 3/B | 108 | 1323.71 | 2199.14 | 2230.72 | 0 | 14.50 | 594 / 594 |
| 4/A | 5 | 76.34 | 88.14 | 88.14 | 0 | 7.18 | 30 / 30 |
| 4/B | 108 | 1190.72 | 2111.45 | 2123.91 | 0 | 11.20 | 594 / 594 |
| 5/A | 5 | 75.22 | 109.57 | 109.57 | 0 | 8.02 | 30 / 30 |
| 5/B | 108 | 1304.89 | 2223.79 | 2240.31 | 0 | 12.85 | 594 / 594 |

P50/P95/P99 使用 nearest-rank，包含失败和超时。成功请求分布与错误类别另列于 raw.json。计时覆盖完整 SSE 读取；随后独立读取 run 状态验证工作完成，后者不计入响应延迟但构成额外服务器负载。

A 为串行低负载，B 为固定并发真实高峰，顺序为 A/B × 5。两侧输入与场景相同，B 按实际策略分别汇总；初始重推理请求仍计入 B，不因较慢而删除。Token 总量受请求数影响，raw.json 同时记录每完成请求的 Token。

Java A/B 样本只验证已有订单的重复购买拒绝路径。三轮新券 200 并发交易另列原始数据，不能宣称已测得完整购买路径的 AI 隔离 P99。

## 三轮库存一致性

- Round 1, voucher 208: passed; orders=28, MySQL stock=22, Redis stock=22, response classes={"limiter":170,"accepted":28,"duplicate":2}
- Round 2, voucher 209: passed; orders=21, MySQL stock=29, Redis stock=29, response classes={"limiter":179,"accepted":21}
- Round 3, voucher 210: passed; orders=21, MySQL stock=29, Redis stock=29, response classes={"limiter":179,"accepted":21}

## 结论限制

- One burst of 200 requests is a correctness experiment, not sustained throughput capacity.
- A/B changes offered load as well as observed route; this is not a controlled strategy speedup comparison.
- No separate CPU/I/O profiler run: bottleneck remains unknown and performance verdict is inconclusive.
- Java A/B probes repeat an already persisted purchase; their P99 measures the duplicate-order path only.
- No live/billed inference is supported. Self-check ledger tokens are synthetic provider accounting, never billable savings.
- The shipped production AI image runs tsx; compiled-release parity with a tuned production deployment is unverified.
- Generated users, vouchers and orders are retained in the disposable verification stack; no DELETE or direct DB/Redis writes.
- CPU/I/O/load-generator bottleneck not profiled in a separate run
- deterministic self-check: functional evidence only, billable token savings unverified
- fallback work equivalence not established

## 复现

先由 verify-dianping 启动并验证专用栈。禁止与其他驱动或评测窗口重叠。

```sh
BENCH_SOURCE_DIRTY=true node scripts/load-test/seckill-degrade.mjs <verification-run-directory>
node --test scripts/load-test/stats.test.mjs
```

预期 3–8 分钟，硬上限 15 分钟；每个 HTTP 请求最多 30 秒、Docker 子命令最多 20 秒、每轮异步订单最多等待 90 秒。无付费调用、无服务重启、无直接数据库/Redis 写入。
