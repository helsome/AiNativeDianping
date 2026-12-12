# Issue #39 · Wave 9 全栈 UI/UX 全面升级（Apple 液态玻璃 + 9 项交互工程标准）

本目录保存 [Issue #39](https://github.com/helsome/AiNativeDianping/issues/39) 的静态、构建、结构校验与实机无头浏览器 CDP 验收证据。

## 1. 静态、单元与构建门禁

| 门禁 | 命令 | 结果 |
|---|---|---|
| 全仓 TypeScript 类型检查（4 包） | `pnpm typecheck` | 通过（`contracts` / `ai-core` / `web` / `ai-service` 全绿） |
| Web 单元测试 | `pnpm --filter @dianping/web test` | **6 份文件 63/63 项通过** |
| Web 生产构建（Next.js 16 + Webpack） | `pnpm --filter @dianping/web build` | 通过（8/8 静态与动态路由构建成功） |
| 验证技能结构检查 | `node .agents/skills/verify-dianping/scripts/check-structure.mjs` | 通过（`status: passed`, `featureMaps: 12`） |

## 2. 实机浏览器 UX 验证（真实 Next.js 生产服务 · `drive-web.mjs`）

- **原始运行目录**：`docs/verification/ux-runs/20261210-033753-wave9-web-v2/`（含 10 张 PNG 截图、`cleanup.txt` 中 `evidence_complete=true`）
- **归档报告**：[`web-ux-report.json`](web-ux-report.json)
- **结论**：`ok = true`，**11/11** 检查点通过、**10/10** 断言通过，`consoleErrorCount = 0`、`pageErrorCount = 0`、`hydrationErrorCount = 0`。

关键实测几何与交互指标：

- **Apple 液态玻璃渲染**：桌面左侧悬浮玻璃栏 `backdrop-filter: blur(28px) saturate(1.9)` 实机生效；全量 `1280×800` 与 `390×660` 亮/暗双主题下 `overflowPx = 0`、`clippedControls = []`、可见损坏图片 **0** 张。
- **桌面键盘优先与 LIFO `Esc` 栈**：点击或按 `⌘K` 打开 `.od-cmd-panel`，`Esc` 仅关闭指令面板而不误关底层 `随行 AI` 抽屉；在对话输入框键入 `/` 唤起 `.c-slash-menu` 后按 `Esc`，仅关闭斜杠菜单并保持抽屉打开。
- **移动端 `390×660` 真实 Safari 可用视口预算**：`/mobile` 仅渲染 1 枚活跃 `open-ai` 入口且全部可见表单控件字号 `>= 16px`（`smallMobileInputs = []`）；打开全屏 `随行 AI` 抽屉后 `.c-drawer-results` 高度 **`483px`（占比 `73.2%` ≥ 55%）**、静态 `.c-composer` 高度 **`105px`（≤ 115px）**；展开记忆面板或点菜参数浮层时对话区仍保持 **`483px`** 零挤压，且 `Esc` 按 LIFO 优先收起子浮层。
- **上下文感知工作台登录态**：`/merchant` 展示 `登录商家工作台`、`form[novalidate]` 与 `inputMode="numeric"`；`/xray?runId=00000000-...` 在登录说明中带入待打开的 Run ID 上下文。
- **视觉人工复核闭环**：首次截图审阅发现 `390×660` 下输入框 placeholder 末字“令”与时段推荐芯片末字“店”存在单字折行、移动端打开抽屉焦点环落在“偏好”按钮上；随即微调 `ai-drawer.tsx`、`labels.ts` 与 `consumer.module.css` 并重建复测，复测截图（`04`–`07`）单行排布清爽、无多余焦点圈。

## 3. 展示页 UX 回归检查（`docs/demo/` · `drive-ux.mjs`）

- **原始运行目录**：`docs/verification/ux-runs/20261210-033639-wave9-showcase/`（`evidence_complete=true`）
- **归档报告**：[`showcase-ux-report.json`](showcase-ux-report.json)
- **结论**：`ok = true`，**16/16** 检查点通过、**29/29** 断言通过，`consoleErrorCount = 0`、`pageErrorCount = 0`。

## 4. 复现方式

```bash
pnpm typecheck
pnpm --filter @dianping/web test
pnpm --filter @dianping/web build
node .agents/skills/verify-dianping/scripts/check-structure.mjs

# 真实 Next.js 生产服务 UX 验证（端口 3199 示例）
RUN_DIR="docs/verification/ux-runs/$(date -u +%Y%m%d-%H%M%S)-web"
node .agents/skills/verify-dianping-ux/scripts/launch.mjs "$RUN_DIR" --url "http://127.0.0.1:3199"
node .agents/skills/verify-dianping-ux/scripts/doctor.mjs "$RUN_DIR"
node .agents/skills/verify-dianping-ux/scripts/drive-web.mjs "$RUN_DIR"
node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs "$RUN_DIR"
```

## 5. 诚实边界说明

- 本轮交付严格聚焦纯前端 (`apps/web/`) 与验证地图演化；运行环境未启动 Colima Docker 后端容器（Java / PostgreSQL / Redis / RabbitMQ / `ai-service`），因此实时后端写入（登录验证码、真实秒杀抢购、商家审批上架与运行日志回放）未在本轮单独重启全容器链路重跑，涉及实机全栈副作用的端到端回归仍由 `verify-dianping` Docker 验证地图承担。
- 已在代码级与单测层（`ux-primitives.test.tsx`）验证核心 HITL 红线未回退（未对金融/库存/公开发布引入乐观更新或自动确认，未引入任何 `proposal-consent`、`我已核对` 或 `模拟网络丢响应` 控件）。
