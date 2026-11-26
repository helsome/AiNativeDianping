# 秒杀与自动降级本地验证

性能比较结论：**inconclusive**。功能执行状态：**failed**。

这些数据只适用于本机专用隔离栈。确定性 provider 的 Token 字段不代表真实模型账单；零对零没有节省比例。

- Run: 2026-11-24T08-50-10-420Z-16c2eb22
- HEAD: 01258d876f3964b0c3b964692f52ab766b0c1e2c
- Dirty: true (coordinator assertion; harness does not invoke git)
- Source SHA-256: 35d1f84c0413c584a0bb0ddadcb5c4677bb0565b6ab53b1864b137dbe2554b36
- 瓶颈：未知；未进行独立 CPU/I/O profiler 运行。真实拒绝分类和服务器令牌桶快照写入原始数据，不能据此推断宿主 CPU 瓶颈。
- [原始样本、环境、路由与账单](./2026-11-24T08-50-10-420Z-16c2eb22/raw.json)

| Pair/Side | AI requests | P50 ms | P95 ms | P99 ms | Unexpected errors | Java duplicate-path P99 ms | Ledger input/output |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1/A | 5 | 73.58 | 85.09 | 85.09 | 0 | 7.95 | 30 / 30 |
| 1/B | 108 | 1174.56 | 2053.52 | 2065.57 | 0 | 7.25 | 648 / 648 |
| 2/A | 5 | 63.88 | 95.65 | 95.65 | 0 | 6.07 | 30 / 30 |
| 2/B | 108 | 1243.90 | 2232.29 | 2255.15 | 0 | 8.47 | 648 / 648 |
| 3/A | 5 | 66.08 | 85.13 | 85.13 | 0 | 7.05 | 30 / 30 |
| 3/B | 108 | 1346.39 | 2332.19 | 2347.21 | 0 | 9.64 | 648 / 648 |
| 4/A | 5 | 60.47 | 82.32 | 82.32 | 0 | 6.32 | 30 / 30 |
| 4/B | 108 | 1327.00 | 2306.42 | 2318.17 | 0 | 15.17 | 648 / 648 |
| 5/A | 5 | 66.36 | 92.15 | 92.15 | 0 | 6.68 | 30 / 30 |
| 5/B | 108 | 1138.24 | 2126.82 | 2148.34 | 0 | 6.29 | 648 / 648 |

P50/P95/P99 使用 nearest-rank，包含失败和超时。成功请求分布与错误类别另列于 raw.json。计时覆盖完整 SSE 读取；随后独立读取 run 状态验证工作完成，后者不计入响应延迟但构成额外服务器负载。

A 为串行低负载，B 为固定并发真实高峰，顺序为 A/B × 5。两侧输入与场景相同，B 按实际策略分别汇总；初始重推理请求仍计入 B，不因较慢而删除。Token 总量受请求数影响，raw.json 同时记录每完成请求的 Token。

Java A/B 样本只验证已有订单的重复购买拒绝路径。三轮新券 200 并发交易另列原始数据，不能宣称已测得完整购买路径的 AI 隔离 P99。

## 三轮库存一致性

- Round 1, voucher 206: passed; orders=23, MySQL stock=27, Redis stock=27, response classes={"limiter":177,"accepted":23}
- Round 2, voucher 207: passed; orders=22, MySQL stock=28, Redis stock=28, response classes={"accepted":22,"limiter":178}
- Round 3, voucher 208: passed; orders=21, MySQL stock=29, Redis stock=29, response classes={"accepted":21,"limiter":179}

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
- automatic fallback not demonstrated in every B window

## 复现

先由 verify-dianping 启动并验证专用栈。禁止与其他驱动或评测窗口重叠。

```sh
BENCH_SOURCE_DIRTY=true node scripts/load-test/seckill-degrade.mjs <verification-run-directory>
node --test scripts/load-test/stats.test.mjs
```

预期 3–8 分钟，硬上限 15 分钟；每个 HTTP 请求最多 30 秒、Docker 子命令最多 20 秒、每轮异步订单最多等待 90 秒。无付费调用、无服务重启、无直接数据库/Redis 写入。
