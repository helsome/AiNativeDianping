# Issue #37 · Wave 8 前端 UX 重做与实机验证证据

本目录保存 Issue #37（Wave 8 前端 UX 全面重做与 Wave 6/7 场景接线）的验证结论与机器可读报告。
仅保留 JSON 报告与说明；截图、Chrome 日志和临时运行目录按仓库纪律不入库。

## 1. 静态与单元门禁

| 门禁 | 命令 | 结果 |
|---|---|---|
| 全仓类型检查 | `pnpm typecheck` | 通过 |
| Web 单元测试 | `pnpm --filter @dianping/web test` | **58/58** 通过 |
| Web 生产构建 | `pnpm --filter @dianping/web build` | 通过 |
| 验证技能结构检查 | `node .agents/skills/verify-dianping/scripts/check-structure.mjs` | 通过 |

## 2. 实机浏览器 UX 验证（真实 Next.js 生产服务）

- 运行目录（原始证据，含截图与日志）：`docs/verification/ux-runs/20261203-124713-real-web-ux-verified/`
- 归档报告：[`real-web-ux-report.json`](real-web-ux-report.json)
- 结论：`ok = true`，**8/8** 旅程通过，`pageErrorCount = 0`，React/水合错误 **0** 条。

覆盖的 8 条真实旅程：

1. `real_desktop_home` — 桌面首页（1280×800，`overflowPx = 0`）
2. `real_mobile_drawer` — 移动端 AI 抽屉布局与控制可见性
3. `real_mobile_memory_overlay` — 移动端记忆面板
4. `real_mobile_orders_overlay` — 移动端订单选择器
5. `real_mobile_menu_note_inputs` — 移动端拍菜单/笔记输入
6. `real_merchant_desktop` — 商家工作台桌面
7. `real_merchant_mobile_retro` — 商家复盘移动版
8. `real_xray_mobile` — X-Ray 移动视图

## 3. 展示页 UX 验证（`docs/demo/`）

- 运行目录（原始证据，含截图与日志）：`docs/verification/ux-runs/20261203-202333-ux-verified/`
- 归档报告：[`showcase-ux-report.json`](showcase-ux-report.json)
- 结论：`ok = true`，**16/16** 检查点通过、**29/29** 断言通过，`consoleErrorCount = 0`、`pageErrorCount = 0`。

## 4. 复现方式

```bash
pnpm typecheck
pnpm --filter @dianping/web test
pnpm --filter @dianping/web build
node .agents/skills/verify-dianping/scripts/check-structure.mjs
# 真实浏览器 UX 门禁
node .agents/skills/verify-dianping-ux/scripts/launch.mjs
node .agents/skills/verify-dianping-ux/scripts/drive-ux.mjs
node .agents/skills/verify-dianping-ux/scripts/cleanup.mjs
```

## 5. 诚实边界

- 上述指标来自本机真实运行，不等价于远端 CI 与人工终验；人工体验终验仍待进行。
- 本目录只归档 JSON 结论，未附带截图，故不能据此单独复算视觉指标，需重跑第 4 节命令。