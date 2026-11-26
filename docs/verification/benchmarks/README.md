# Issue #17 bounded local benchmark

本目录存放真实运行生成的原始样本与报告。当前新增的是可复现驱动及统计测试，尚未执行实机 benchmark。不存在可据此引用的吞吐、延迟提升或真实 Token 节省结论。

由协调线程完成 `verify-dianping` 的隔离栈启动、生产镜像构建及 readiness 检查后，执行：

```sh
BENCH_SOURCE_DIRTY=true node scripts/load-test/seckill-degrade.mjs docs/verification/runs/<actual-run>
node --test scripts/load-test/stats.test.mjs
```

需要协调线程在根 `package.json` 接线（不属于本 Issue 的独占修改范围）：

```json
"bench:seckill-degrade": "node scripts/load-test/seckill-degrade.mjs"
```

之后使用 `BENCH_SOURCE_DIRTY=true pnpm bench:seckill-degrade docs/verification/runs/<actual-run>`。

输入目录必须含真实 `run-metadata.json`，其中 `dockerContext` 严格等于 `colima-ainative-dianping`，`composeProject` 严格等于 `ai-native-dianping-verify`。脚本固定访问 `http://127.0.0.1:8081` 与 `http://127.0.0.1:8082`，校验容器 Compose 标签、服务健康状态及端口仅绑定 loopback。冲突的 `DOCKER_CONTEXT`、`COMPOSE_PROJECT_NAME`、`JAVA_BASE_URL`、`AI_BASE_URL` 会直接失败。Docker 子命令始终显式指定专用 context。

所需运行配置与权限：

- Java 镜像是正常 `/app/app.jar` 生产构建，且 `HMDP_DEV_RETURN_CODE=true`；不读取 Redis 登录验证码，不伪造登录 session。
- Java 容器有已配置的 `HMDP_INTERNAL_SECRET`。脚本只在内存读取该值，复用 `packages/ai-core/src/tools/java-bridge-client.ts`，携带正常登录 token 及 HMAC 请求 `POST /voucher/seckill`。不读取或修改现有券，不绕过管理接口策略。
- `ai-service` 必须是 `NODE_ENV=production`、`AI_SERVICE_MODE=self-check`、`AI_MODEL_PROVIDER=deterministic`。**本驱动不支持 live 或任何付费调用，配置为 live 会在登录或压测前失败。**
- `AI_PEAK_QPS` 必须为 10–120 的整数。默认阈值 100 可直接使用；脚本不修改阈值。手工 drill 必须始终关闭。
- 使用既有自动策略：`dining.smart_plan` 允许 `triggerOnPeakQps`，峰值时使用现有 `lbs.quick_find` fallback。容器 AI 源码 SHA-256 必须与当前工作树对应文件一致，否则要求先 rebuild。
- Docker exec 可访问专用 MySQL、Redis DB 6、PostgreSQL。SQL 事务使用 `READ ONLY`，Redis 封装只允许 `GET`、`SCARD`、`ZCARD`。不需要外部服务凭据或 AI admin token。
- 不要与 eval、浏览器旅程或其他压测并行运行。报告会记录宿主负载、核数、版本、镜像 ID、容器资源约束及窗口前后 Docker stats；未知 CPU/I/O 瓶颈仍标记为未知。

每次创建 100 个随机隔离手机号，先只读检查没有命中现有用户，再通过 `/user/code`、`/user/login` 正常注册登录。为避免邮件外发，使用合法手机号格式，不使用邮箱登录。验证码、token、HMAC secret 不写入证据。每轮通过正常已签名管理接口创建一张 `stock=50` 新券（共三张），对 100 名用户各发两次无 idempotency header 的购买请求，总并发 200，分别观察同人重复与不同用户竞争。

每轮等待最多 90 秒，检查 MySQL 订单不超过 50、一人最多一单、所有已接受订单已持久化、MySQL 库存及 Redis 库存均为 `50 - orders`、Redis 买家集合基数等于订单数、Redis 订单 outbox 和 MySQL domain outbox 清空，并在间隔一秒后复查状态稳定。未实际完成任何订单会失败。没有为了凑满 50 单而补发请求；真实 10 permits/s 令牌桶可能让大部分请求在 Lua 之前拒绝，因此不会把未观察到 `sold_out` 描述为已验证库存耗尽分支。

A/B 前分别执行低负载及高峰 warmup，并排除这些样本。之后固定顺序 `A,B,A,B,A,B,A,B,A,B`，窗口之间等待真实控制器冷却且 QPS 归零。两侧发送相同 `dining.smart_plan` 场景和问题：

```text
帮我规划4人聚餐，人均100元，需要停车，推荐附近门店
```

A 窗口串行请求 5 次；B 窗口并发 `AI_PEAK_QPS + 8` 次（最多 128 次）。B 中阈值前走重推理的请求也完整保留，按实际策略另外汇总。每个请求读取完整 SSE 后停止响应计时，然后读取 run 确认 `completed`、正确 card 类型和实际 tool work；HTTP 200 且 run 失败不会记为成功。需要每个 B 窗口实测到 `peak_qps` 的自动 fallback，手工 drill 不能代替这一证据。

每个 A/B 窗口另发 20 次针对已成功订单用户的直接 Java 重复购买探针。它们不新增券或订单，其 P99 **仅适用于重复下单路径**；本驱动不据此宣称完整 Lua/异步购买链路在 AI 高峰下无性能损失。三轮真实新券购买分布独立保留。

输出：

- `docs/verification/benchmarks/<UTC-run-key>/raw.json`：逐请求原始计时、实际状态与错误分类、策略与降级原因、完成的 card 与 SSE SHA-256、工具次数、库存/outbox 快照、usage ledger 及环境。
- `docs/verification/benchmarks/seckill-degrade-report.md`：最近一次运行摘要；新运行会更新摘要，历史 raw 文件保留。失败运行也会写入报告并返回非零。
- 正常功能验收返回 `functional_passed_performance_inconclusive`。它不会改成生产性能证明或真实模型节省结论。

P50/P95/P99 为 nearest-rank，包含失败、超时和预期拒绝，成功延迟另列。三种已知预期业务拒绝（库存不足、同用户重复、令牌桶忙）与 transport、HTTP、server、未知业务错误分别计数。AI 错误率需 `<1%`，五组均需存在真实自动降级完成样本。

账单对每个 run/scope 只取最后一个 turn 的 cumulative 值再聚合，避免重复累加累计 Token。记录窗口前后全局 ledger 差量及本窗口 run ID 的归属用量，两者可用于识别其他流量污染。A/B 请求数不同，另列每个完成请求的用量。确定性 provider 可能写零 Token，也可能写合成的 self-check usage；它们都不是 billable inference，不可宣称真实节省。零对零不计算节省比例。

工作树 HEAD 从 `.git/HEAD`/refs 只读解析，不运行 git 命令；记录源码文件列表及 SHA-256 树摘要。`BENCH_SOURCE_DIRTY` 是协调线程提供的 dirty 状态，报告明确注明其来源，未提供则为 `unverified`。Java jar 的 SHA-256、镜像 ID 只标识实际二进制，不冒称能从 jar 反推出源码提交。

典型运行约 3–8 分钟，硬上限 15 分钟。单个 HTTP 请求最多 30 秒，Docker 子命令最多 20 秒。退出时仅正常登出本次创建的会话，不删除用户、券或订单，不启动/重启/清理 Docker 服务；最终专用栈清理由协调线程负责。

报告始终将性能比较标为 `inconclusive`，因为没有独立 profiler 运行确定瓶颈，两侧负载量不同、降级后工作内容不同，而且现有生产 AI 镜像以 tsx 运行，没有编译产物性能对等证明。默认降级 card 只提供附近参考，不声称完成停车、忌口、券核验。原始分布用于功能性观察和后续真实容量实验设计。
