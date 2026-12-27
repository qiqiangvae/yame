# 模块 10 · 集成、QA 与验收

**Owner**：主控 + QA 子 agent J
**目标**：所有模块合并后，交付一个可运行、可打包、视觉与交互达到原型水准的 Tauri 应用。

## 1. 集成检查

- `npm run build`：TS 无错误、Vite 构建成功。
- `cd src-tauri && cargo check`：无错误；关键模块 `cargo test` 通过。
- `npm run tauri:dev`：窗口启动、vibrancy 生效、无白屏。
- `npm run tauri:build`：生成 `.app`；可双击启动。
- 数据目录默认 `~/.yame`；`YAME_HOME=/tmp/yame-qa` 隔离测试。

## 2. 手工验收脚本

### 首次启动
1. 删除/隔离 `~/.yame`，启动。
2. 自动创建 Playground + Examples + Default 环境；标签自动打开第一个请求。
3. 主题、侧栏、请求、响应、状态栏完整；无 console error。

### 请求
1. GET `https://jsonplaceholder.typicode.com/posts?_limit=3` → 200 + JSON Pretty。
2. POST JSON → 201；Headers / Cookies / Timing 正确。
3. URL-encoded / form-data（含文件）/ binary。
4. Bearer / Basic / API Key；验证服务端收到（httpbin）。
5. 超时（httpbin/delay/5，timeout 1s）→ timeout 状态；取消长请求。
6. 重定向（httpbin/redirect/2）；关闭 follow redirects 时显示 302。
7. TLS 校验关闭访问 self-signed（可选，用 localhost 证书）。

### 环境 / 自动保存
1. 切换 Default / Staging，URL `{{baseUrl}}` 解析变化；发送使用新值。
2. 修改请求后 600ms 写盘；强制退出重启，内容保留。
3. secret 变量：UI 掩码；`environments/*.yaml` 不含值；`.secrets.yaml` 含值；Git 不跟踪。
4. 在任一环境把 key 标记 secret，其他环境同名 key 同步变为 secret 且值移出 YAML；取消标记后各环境恢复各自明文值。

### 标签 / 工作空间
1. 打开 5 个标签，拖拽重排，关闭，重启恢复。
2. 新建 / 重命名 / 删除工作空间；删除时标签关闭，切换到下一个。
3. 多工作空间独立树 / 环境 / 历史。

### 树
1. 新建文件夹 / 请求 / 流程；重命名；删除确认。侧栏 `+` 直接得到根级文件夹并进入内联重命名（无命名对话框）。
2. 拖拽请求到任意文件夹；拖拽文件夹到另一文件夹（非自身后代）；刷新后位置保持。
3. 把文件夹拖进自身或后代被拒绝，且有提示；请求 / 流程不能作为放置目标。
4. 根级文件夹与嵌套文件夹行为一致：都能隐藏接口用例、重命名、移动、删除。
5. 隐藏接口用例（含根级）后：树里只剩流程与子文件夹，眼睛锚点常驻；搜索与 ⌘K 仍能找到被隐藏的请求。
6. 搜索过滤；历史记录点击重放 / 清空。

### 设置 / 主题
1. 深浅系统切换；5 套 accent；glass 0/50/100；aurora / motion 开关。
2. 请求超时 / 重定向 / TLS 设置影响发送。
3. 版本中心：保存快照、查看历史、恢复、切换/新建分支；每个工作区独立备份。切换前自动保存，敏感值会先拦截。项目设置 → 版本控制可查看并修改当前工作区的远程仓库地址。
4. 项目设置环境 CRUD、变量启停、secret 切换；危险区删除工作空间二次确认。

### 命令面板 / 快捷键
1. ⌘K 搜索请求、工作空间、环境并执行。
2. ⌘↵ / ⌘S / ⌘T / ⌘W / ⇧⌘L / ⌘, / Esc。
3. 标签键盘导航：⌃Tab / ⌃⇧Tab 循环（首尾回绕）、⌘1–⌘9 跳转（超出不动）、⇧⌘T 重开最近关闭（按原位置插回，历史快照除外）。
4. Toast 与确认弹窗。

## 3. 视觉验收

- 与 `prototype/shots/` 对照：布局比例、玻璃层级、颜色、字体、圆角、间距。
- 深色与浅色两套；最小窗口 1080×700；最大 1920×1200。
- 文字对比度：正文 ≥ 4.5:1（用脚本或人工核对 token）。
- 无横向滚动、无被裁切的按钮、无重叠。
- 原生红绿灯位置正确；拖拽区域不拦截按钮点击。
- 动效：启动、标签切换、面板展开、发送按钮、响应出现；reduce motion 全部降级。

## 4. 代码质量

- TypeScript strict；无 `any`（例外需注释）。
- Rust `cargo clippy` 无警告（至少无 error）。
- 组件拆分合理；样式 token 化；无硬编码主题色（方法色 / 状态色除外）。
- 错误处理：所有 invoke 都有 try/catch + toast；Rust 不 panic。
- 无 console.log 残留（允许开发日志）。
- 可访问性：icon-only 按钮 aria-label；焦点可见；键盘可完成核心流程。

## 5. 最终交付物

- 完整源码（Tauri + React + Rust）。
- `docs/` 设计文档。
- `prototype/` 交互原型与截图。
- `README.md`：安装、开发、构建、数据目录、快捷键、截图。
- `npm run tauri:build` 产物（`~/.cache/cargo-target/release/bundle/macos/Yame.app`）。
- 最终截图：深色主界面、浅色、命令面板、系统设置、项目设置（放进 `docs/screenshots/`）。

## 6. 已知风险

- Tauri/WKWebView 的 `backdrop-filter` 性能：玻璃层数量受控；低端机可降低 blur（glass slider）。
- 原生 vibrancy 与透明窗口需要 macOS private API 配置；若不生效，兜底 CSS 背景仍保持视觉完整。
- 请求 timing 无 DNS/TLS 分项；UI 已按真实数据设计，不伪造。
- 大响应渲染：10MB 截断；超长行限制。
- Rust 首次编译时间较长（3–10 分钟），验收时预留。
---

## 11. 最终交付验证（2026-12-19）

- 前端：`npm run build` 通过（TypeScript strict + Vite production）。
- Rust：`cargo check` 0 error / 0 warning；`cargo test --lib` **42 passed, 0 failed**
  （storage 13、http 19、git 10）。
- 打包：`npm run tauri:build -- --bundles app` 成功。
  - 产物：`~/.cache/cargo-target/release/bundle/macos/Yame.app`（16.87 MiB）。
- 真实启动：使用全新 `YAME_HOME=/tmp/yame-fresh-final` 启动 release 应用：
  - 自动生成 Playground / Examples / Default 环境；
  - 每个工作区目录初始化独立仓库并产生 initial commit；
  - 真实发送 GET JSONPlaceholder 请求，响应 200 / 954 ms / HTTP/2 正常显示；
  - 失败路径显示网络错误并提供 Retry。
- 真实窗口校验：WKWebView 原生快照确认树、请求/响应、状态栏均正常渲染；
  内容动画不依赖透明动画（关键内容不会因窗口不可见而消失）。
- 视觉截图：`docs/screenshots/` 共 14 张（主界面深/浅色、命令面板、历史、
  系统设置 6 页、项目设置 4 页）。使用浏览器预览 + mock IPC 生成，布局与真实
  Tauri 窗口一致；原生红绿灯不在 webview 截图中。
- 有限但不阻塞的差异：
  - 设置窗口使用应用内浮层模拟独立的 macOS Settings 窗口（红绿灯为装饰，
    关闭按钮可用）；
  - 响应 Timing 仅展示真实可得的 Waiting / Download 两段，不伪造 DNS/TLS；
  - 4xx 在响应状态中使用琥珀色（与共享 statusClass 一致），5xx 使用红色。
