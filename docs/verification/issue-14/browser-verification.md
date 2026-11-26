# C 端浏览器验收

日期：2026-11-24。专用栈：`colima-ainative-dianping` / `ai-native-dianping-verify`，Web `http://127.0.0.1:3000/`。状态：验收进行中。

真实浏览器发现并修复：匿名会话初始化 401、缺失页面图标 404，以及容器内部 URL 与浏览器 Host 不同导致正常登录被同源检查误拒。会话查询用 `{user:null}` 表示匿名，受保护操作仍验证 Java 身份；POST 检查浏览器 Host/Origin 并拒绝 cross-site，不信任外来 x-forwarded-host。新增安全边界回归。

此前失败记录保留，不计入修复后的成功回放。修复后桌面 1280×800 初始页无横向溢出；正常验证码接口取得验证码后经真实 UI 登录，凭据仅在自动化函数内存中传递。点击 1km 找店胶囊，渲染真实排名卡片，Run `7f32da2d-6f3b-482d-80a7-b421ac8c98b3`；此阶段 console error、pageerror、HTTP >=400 均为 0。

组局证据、HITL 购买和移动端旅程尚待完成，不能据此标记 Issue #14 已验收。
