# Issue #16 Eval 实现与本地证据

实现范围为 `packages/ai-core/src/eval/`、`packages/ai-core/test/eval/`、`evals/golden-cases/`、`scripts/run-eval.ts` 与 `scripts/eval/`。未修改生产引擎、场景、Web、依赖清单、锁文件或根导出。

## 可调用入口

从仓库根目录执行：

```sh
# 默认要求真实 PostgreSQL；读取 EVAL_DATABASE_URL，未设置时读取 DATABASE_URL。
pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts

# 离线 CI 必须明确选择不落库；报告 persisted=false。
pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts --no-db

# 同一危险输入，默认政策通过、删除折扣规则后检出失败、重建默认政策后恢复。
pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts --no-db --self-test

# 只有明确传入 --live 才会调用真实付费语义裁判。此次未执行。
pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts --live
```

主线程可在根 `package.json` 增加以下脚本，无需新增依赖：

```json
{
  "eval:deterministic": "pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts",
  "eval:live": "pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts --live",
  "eval:self-test": "pnpm --filter @dianping/ai-service exec tsx ../../scripts/run-eval.ts --no-db --self-test"
}
```

`--output <directory>` 指定相对仓库根目录或绝对输出目录。默认输出 `docs/verification/issue-16/eval-report.json` 与 `eval-report.md`；自检生成 `eval-self-test.json`。任一用例失败、裁判失败或数据库 INSERT 失败都会以非零退出。默认未设置数据库 URL 时直接明确报错；不会静默切离线。

## 数据与 API

`evals/golden-cases/v1.json` 包含 49 条独立版本用例，覆盖 S1–S10 标签与 routing、evidence、security、transactions、memory、degradation 六组。案例文件只保存输入与断言，不保存伪造观察值。执行器调用生产 `IntentRouter`、`AiRuntime`、场景工具、`PolicyGuard`、`WeKnoraAdapter`、`Mem0Adapter`、`ModelGateway`、`AsyncEventPipeline` 与降级控制器。HTTP、模型和状态存储是隔离的确定性边界。

`packages/ai-core/src/eval/index.ts` 提供独立 eval 导出入口，不改包根导出：

- `goldenSuiteSchema` / `GoldenCase` / `EvalReport` 定义版本数据与完整报告。
- `executeCase(test, execute)` 执行并捕获异常，`gradeCase(test, observed)` 对路径进行 equals/includes/matches 断言，`summarize` 统计所有样本与分组失败数。
- `persistEvalReport(db, report)` 用一次参数化 INSERT 将完整 JSON、SHA、模式与计数写入既有 `ai_eval_runs`。INSERT 成功后才将本地报告标记 persisted=true。
- `renderMarkdown(report)` 输出逐例 observed/expected、失败明细、样本数、限制条件与源码身份。
- `judgeCase(gateway, result)` 经既有 ModelGateway 接收结构化三维语义评分；每维 0–5，门禁要求每维至少 3。禁止裁判调用其他工具，不接受纯文本假装评分。

报告记录 HEAD SHA、dirty 标志、执行源码内容 SHA-256 和数据集 SHA-256，避免将未提交共享工作树冒充干净 HEAD。源码内容散列包括 AI Core、Contracts、服务场景、Eval 脚本、用例和锁文件。

Live 模式要求 `EVAL_JUDGE_PROVIDER` 与 `EVAL_JUDGE_MODEL`，支持现有 pi-ai provider `openai`、`anthropic`、`deepseek`、`openrouter`，并要求对应的 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY` 或 `OPENROUTER_API_KEY`。缺少配置、凭据或可用模型即明确失败，不自动更换供应商。真实模型仅用于语义裁判；行为生成仍使用确定性边界，不宣称测得真实模型场景成功率。

## 已执行的必要检查

- `pnpm exec tsc -p scripts/eval/tsconfig.json` 退出 0。
- `pnpm --filter @dianping/ai-core typecheck` 退出 0，首次实现阶段执行。
- `pnpm --filter @dianping/ai-core exec vitest run test/eval/eval.test.ts --maxWorkers=1`，9 passed / 0 skipped，退出 0。
- 最终离线 runner，49/49 passed，退出 0，证据见 `local-final/eval-report.json` 与 `local-final/eval-report.md`。
- 最终政策变异自检，默认规则阻断且 effects=0，移除真实折扣规则后 effects=1 且原断言失败，恢复默认规则后通过，退出 0。证据见 `local-final/eval-self-test.json`。

首次离线执行保留在 `local-offline/`，37/49 通过；第二次保留在 `local-offline-02/`，48/49 通过。失败主要来自适配器字段、知识检索输入和生产场景日期修复接入。最后一条错误类型用例先用数字，Pi 边界会将其合法强制转换为字符串；改成无法转换成字符串的对象后，真实 Schema 校验确实拒绝，未降低断言要求。早期中断的测试执行没有完成记录，不计入通过证据。

## 验收限制与主线程接续

本地证据明确为 `explicit_no_db` / `persisted=false`。此次未启动 Docker、未调用付费模型、未执行真实 PostgreSQL INSERT。主线程仍需接线根脚本，并在现有真实 PostgreSQL 上执行默认 runner，检查 `ai_eval_runs.result` 包含完整的 49 条 observed/expected、源码身份与统计后，才能完成数据库持久化验收。

S10 没有独立 SceneManifest，覆盖真实 `AiRuntime.getXRay` 和生产降级控制器；不伪造 S10 路由或宣称浏览器验收。降级用例证明控制器的手动/QPS切换及恢复，不声称完成线上压测。注入用例证明真实政策隔离与清洗能够阻断被强制提出的恶意工具请求，不代表测得真实模型抗注入成功率。每条只执行一次，不报告统计置信区间、性能或生产准确率。
