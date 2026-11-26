# 生产高峰回退接线与约束披露

第一次实测保留于 `../benchmarks/2026-11-24T08-50-10-420Z-16c2eb22/`。控制器已经显示 peak_qps，但五个窗口均未实际切换策略。根因是生产依赖没有给共享 Runtime 指定既有 LBS 回退场景。

本地修复连接 `lbs.quick_find`，并将可信执行降级标记传给通用 FastPath 参数计划。普通 LBS 请求仍拒绝无法核验的停车/忌口/过敏条件，浏览器 metadata 不能打开降级权限；只有共享 Runtime 选择降级后返回基础目录参考，界面明确说明原约束未核验。真实模型和第六种引擎均未引入。

定向回归用真实 Runtime 验证自动 peak_qps 路由、一次 Java 边界调用和原始请求保留，并证明伪造 metadata.degraded 的普通 LBS 请求仍被拒绝。

独立重跑证据见 `../benchmarks/2026-11-24T09-13-22-917Z-70ffb88c/raw.json` 和 `../benchmarks/seckill-degrade-report.md`：

- 三轮各 200 请求，分别落 30、21、21 单，库存守恒，无超卖、无同人多单。
- 五组 B 窗口各 108 请求全部 completed，其中每组 9 个以 peak_qps 成功完成 Fast Path 回退；unexpected errors 均为 0。
- 手动演练关闭。第二次测量窗口内未运行浏览器、其他驱动或构建。第一次尝试还存在浏览器联调背景负载，仅作失败诊断，不作性能结论。
- 性能比较结论为 inconclusive，未证明真实付费 Token 节省、完整购买路径 P99 隔离或生产吞吐提升。

Issue https://github.com/helsome/AiNativeDianping/issues/22 保持 Open，代码未提交或推送。
