# 模块 09 · 命令面板、快捷键与通用反馈

**Owner**：前端子 agent I
**文件**：`src/components/palette/*`、`src/components/ui/ConfirmDialog.tsx`（若主控未提供，则本模块提供）、`src/styles/overlays.css`
**冻结**：store / types / api / 其他 ui primitives / App.tsx

## 1. 命令面板

- 入口：⌘K、TabBar 右上 Quick open chip、无标签空状态按钮。
- 外观：居中 624px 玻璃面板，距顶 102px；遮罩 blur 10px + dim；spring 进入（reduce motion 关闭）。
- 搜索：输入即时过滤；placeholder `Search requests, flows, commands, workspaces…`；Esc 关闭；点击遮罩关闭。
- 分组：
  - **Actions**：New request ⌘T、New workspace ⇧⌘N、Send request ⌘↵、Save request ⌘S、Toggle appearance ⇧⌘L、Open settings ⌘,、Reveal data folder。
  - **Requests**：当前工作空间请求（method 徽标 + 名称 + 路径）；模糊匹配后最多展示 50 条，选中打开标签。
  - **Flows**：当前工作空间流程（流程图标 + 名称 + 路径）；模糊匹配流程名称与父文件夹路径，最多展示 50 条，选中打开流程标签。隐藏文件夹中的请求和流程同样可被搜索到。
  - **Workspaces**：全部工作空间；选中切换。
  - **Environments**：当前工作空间环境；选中切换 active。
- 模糊匹配名称 / URL / 路径 / 流程名；无结果显示空状态。
- 键盘：↑↓ 移动，↵ 执行，Esc 关闭，⌘K 再按关闭；选中项滚动可见。
- 执行后关闭面板；需要 toast 的动作给出反馈。
- 面板打开时禁用背景滚动；焦点进入 input；关闭后恢复到之前的元素。

## 2. 全局快捷键

在 `App.tsx` 统一注册（本模块可导出 `useGlobalShortcuts` 供主控使用；或在 App 中已实现，本模块不重复）。快捷键清单：

| Keys | Action |
| --- | --- |
| ⌘K | 打开 / 关闭命令面板 |
| ⌘, | 打开系统设置 |
| ⌘↵ | 发送当前请求 |
| ⌘S | 立即保存当前请求 |
| ⌘T | 新建请求 |
| ⌘W | 关闭当前标签 |
| ⌃Tab / ⌃⇧Tab | 循环切换标签（首尾回绕） |
| ⌘1–⌘9 | 跳到第 N 个标签；序号超过标签数时不动 |
| ⇧⌘T | 重开最近关闭的标签 |
| ⇧⌘L | 切换深/浅外观 |
| ⇧⌘N | 新建工作空间 |
| ⌘F | 在响应正文中查找（仅正文页签、有文本响应时） |
| Esc | 关闭浮层 / 清空搜索 / 关闭正文查找 |

- 在输入框内 ⌘↵ / ⌘S 仍生效；⌘W 关闭标签（不关闭窗口）；标签导航键同样生效，输入法组合期间不触发。
- ⇧⌘T 只重开请求与流程标签（历史快照不记），按关闭时的位置插回并聚焦；最近关闭栈只保存在内存，切换工作区时清空。
- ⌘F 由响应面板注册（`ResponsePanel`），只在正文页签且响应有文本正文时生效；行为见 [docs/07-response.md](07-response.md)。
- 避免与系统快捷键冲突；不拦截 ⌘Q、⌘H。

## 3. Toast

- 位置：底部居中，距底部 44px；玻璃 pill，图标 + 文本；最多同时 3 条，自动 3s 消失；可手动关闭。
- 类型：success / error / info；错误停留 5s。
- 不阻塞交互；动画 180ms。
- 触发场景：保存失败、发送失败、复制成功、Git 提交结果、删除成功等。

## 4. 确认弹窗

- 共享 `ConfirmDialog`：标题、说明、Cancel / Confirm（危险操作红色）；Esc 取消；焦点在 Cancel；点击遮罩取消。
- 用于删除请求 / 文件夹 / 流程 / 环境 / 工作空间、清空历史。节点类删除的标题按实体类型取名（`删除文件夹“x”？` / `删除流程“x”？` / `删除请求“x”？`）。
- 工作空间删除要求输入名称时，由模块 08 自行实现更严格的确认（可复用 Dialog 样式）。

## 5. 上下文菜单

- 侧栏使用（模块 05）。本模块可提供通用 ContextMenu（若主控未提供）：定位到鼠标，边界翻转，Esc / 点击外部关闭，键盘 ↑↓ Enter。
- 菜单项：图标 + label + 快捷键（可选）；危险项红色。
- 玻璃材质、圆角 10、8px 内边距。

## 6. 空状态与加载

- 无标签、无响应、无搜索结果的空状态使用统一的玻璃卡片样式（与原型一致）。
- 图标使用 lucide-react；尺寸 20–28；颜色三级文本 + accent 柔光。

## 7. 验收

- ⌘K 反复开关、键盘导航、过滤、执行动作都正确；无焦点陷阱。
- 每个快捷键在正确上下文生效；输入法组合期间不误触（`e.isComposing` 检查）。
- Toast 队列、类型、自动消失、手动关闭正确。
- 确认弹窗键盘可达，危险操作必须确认。
- 深/浅主题、reduce motion 下表现正常。
- 无控制台错误。