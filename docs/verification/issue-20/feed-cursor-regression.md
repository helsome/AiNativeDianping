# Feed 同时间戳游标回归

日期：2026-11-24。Issue：https://github.com/helsome/AiNativeDianping/issues/20 。状态：本地已验收，待提交。未提交、未推送，Issue 保持 Open。

修复前 `BlogFeedPaginationTest.traversesThreeEqualTimestampPagesAndResetsOffsetForOlderScore` 确定性失败：第二页预期 `offset=4`，实际 `2`。测试调用真实 `BlogServiceImpl.queryBlogOfFollow`，仅以边界替身模拟 Redis ZSET、MyBatis 与作者查询。六篇笔记时间戳为 1000，另有一篇为 999，验证跨三页同分数和切换旧分数的游标。

修复在页末最小时间戳仍等于请求 `max` 时累加请求偏移；切换更旧时间戳时返回当前页该时间戳数量。预期偏移序列为 `2,4,6,1`，全部七个 ID 应按序出现且无重复，最终读空。

专用环境：Docker context `colima-ainative-dianping`，测试容器标记 Compose project `ai-native-dianping-verify`，镜像 `ai-native-dianping-verify-java-feed-tests`。容器均使用 `--rm`。

执行 `mvn -B test` 时新 Feed 回归通过；全套 173 项中 3 项旧 `HmDianPingApplicationTests` 因独立测试容器未配置真实数据库连接而报 ApplicationContext 启动错误，原始失败日志保留。随后显式执行 `mvn -B '-Dtest=*,!HmDianPingApplicationTests' test` 验证不依赖外部服务的单元套件，170 项全部通过，0 failures、0 errors、0 skipped。这不能等同于三个旧集成测试已通过。

新 Java 镜像已部署至第 7 轮专用栈并健康。`drive-feed-pagination.mjs` 通过正常登录、关注和 12 次并发 HTTP 发布，逐页读取真实 Feed，校验新发布 ID 全部出现且跨页无重复，并读取 Redis 实际分数与 MySQL 12 条发布记录。详见 `feed-pagination-evidence.json`、`feed-live-summary.json`、`java-runtime-image.txt`。HTTP 发布使用服务器实际时间，不强制生成时间戳碰撞；跨三页同分数的确定性证明来自服务回归。部署后读取镜像 ID 时曾调用不存在的 shell helper，失败日志保留于后台任务；服务已正常更新，后续使用已确认的精确容器名读取镜像 ID 成功。
