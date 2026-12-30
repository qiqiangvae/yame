# 模块 06 · 多标签与请求构建器

**Owner**：前端子 agent F
**文件**：`src/components/request/*`、`src/styles/request.css`
**冻结**：store / types / api / ui primitives（含 CodeArea、EditableTable、Dropdown、Modal）

## 1. 职责

- 多标签条：显示、切换、关闭、拖拽重排、新建。
- 请求面板：名称、方法、URL、发送/取消、Params、Headers、Body、Auth、Hooks、Assertions、Docs。
- 自动保存、脏状态、环境变量高亮、缺变量警告、请求校验。
- 不实现响应面板、侧栏、设置。

## 2. TabBar

- 高度 52px；标签 34px 高，圆角 11，最多显示 220px（名称省略）。
- 内容：方法徽标（8px mono）、名称、关闭 ×（hover / active 显示）。
- Active：玻璃高光 + 1px 描边 + 阴影。点击切换；中键关闭。
- 拖拽重排：使用 Motion `Reorder.Group` 或 HTML5 drag；更新 store 标签顺序并持久化。
- `+`：新建请求到 `ui.lastFolderId`（失效则第一个根级文件夹；一个根级文件夹都没有时先创建一个 `My Folder`），打开新标签并聚焦名称。
- 右侧：`⌘K Quick open` chip（调用 store.openPalette）——由本模块渲染也可，样式与原型一致。
- 标签过多时横向滚动，滚轮可横向滚动；不要挤压主区。
- 关闭 active 标签后激活右邻，否则左邻；没有标签显示 EmptyState。
- 历史快照标签：id 使用 `hist_`，显示方法徽标 + 名称 + 时钟「快照」标记；点击历史记录时新开标签，同一历史已打开则聚焦已有标签，不定位到原请求。
- 快照标签按 pinned 打开（不走 preview），随 `ui.tabs` 持久化；启动/切换工作区时只恢复历史仍存在且 `hasSnapshot` 为真的标签。
- 关闭标签或切换工作区时删除该标签的 `responses`、`hookRuns`、`sending`、`snapshotRequests` 与 `historyTabs` 条目；内存只保留当前打开标签的数据，磁盘快照不受影响。
- 键盘导航：⌃Tab / ⌃⇧Tab 循环，⌘1–⌘9 跳转，⇧⌘T 按原索引重开最近关闭的请求或流程标签（历史快照不记）；快捷键清单见 [docs/09-palette-shortcuts.md](09-palette-shortcuts.md)。

## 3. 请求面板

### 3.1 头部

- 左侧：可编辑请求名（input，无边框，hover 显示底色）14px semibold；右侧面包屑是请求在树里的祖先链，形如 `Folder / Folder`（11px 三级文本）；请求直接放在根级时面包屑为空、不渲染。
- 右：请求超时字段（时钟图标 + 秒数输入；留空继承全局，占位显示当前全局秒数，显式值以强调色胶囊显示，可放大也可收紧）、复制为 cURL 按钮（终端图标）、收藏按钮（星标图标，`aria-pressed` 表示当前是否已收藏，样式与语义见 [05-sidebar-tree.md](05-sidebar-tree.md) 3.2）、`···` 菜单（仅 Delete request）。保存是自动的，头部、标签栏和项目设置页脚都不显示任何保存状态（未保存点、`Saving…`/`Saved`、`正在保存更改…` 都没有）：写盘结果只在失败时 toast，冲突才弹对话框；`⌘S` 仍可手动立即保存。`dirty` 只留在 store 里（合并外部改动时挂起正在编辑的请求、`flushSaves`、冲突判断用），不画到界面上。
- 头部下方：URL 行。

### 3.2 URL 行

- Method 自定义下拉：GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS；触发器含状态色圆点 + mono 字重；菜单高度 34/项，键盘 ↑↓ Enter。
- URL 输入：mono 12.5；`{{var}}` 以紫色背景高亮（覆盖层或 contenteditable；推荐用透明 textarea + 高亮层，需正确对齐、支持选中与光标）。
  - 若引用的变量不存在或 disabled：内容区右上角悬浮警告药丸 `Unknown variable "x"`（不占布局、不阻止发送；样式同 JSON 警告条）。
  - Enter 发送（非输入法组合中）。
  - 粘贴带 `?k=v` 的 URL 时拆成 Params：查询串按 `&`、`=` 拆行（值解码一次，`{{var}}` 与重复 key 原样保留），追加在已有 Params 之后，URL 只留 `?` 之前的部分，保证发送的 wire URL 不变；含 fragment、只有 `?` 无参数、或某段不带 `=` 时整条 URL 原样粘贴不拆。
- Send 按钮：
  - Send 渐变（accent1→accent2），文字深色，含纸飞机图标。
  - loading 态：按钮变为 `Cancel`（红色调或描边）、内嵌 spinner；再次点击调用 cancel。
  - 禁用条件：URL 为空（仍允许点击但 toast 提示）；发送中禁用重复发送。
- 复制为 cURL：头部右侧「`···` 菜单」左边的终端图标按钮，不需要先发送。内容用 `buildWireRequest` 按当前激活环境解析出的 URL、headers（含 auth 生成的 `Authorization` / API key）、body 拼装；三条边界必须在提示里说明清楚，不能让人误以为等同于响应栏那份：
  - 预请求钩子不执行，脚本对 header / body 的改动不体现在这里（有钩子时按钮 title 追加「不含预请求钩子的改动」）。
  - Cookie jar 只有该请求此前发送过、且 `scope !== 'off'` 时才带上首跳的 `Cookie` 头；没发过则不带。
  - OAuth 2.0 的令牌由后端换发，复制出来不含 `Authorization`，toast 提示令牌需自行补上。
  - 变量未解析完时照常复制，toast 里列出未解析的变量名。
  - 响应栏的 Copy cURL 是另一回事：它取本次实际发出的 wire 请求（`sentRequest`），钩子与 jar 的最终结果都在里面，见 `docs/07-response.md`。
- 自动保存：输入后 600ms 落盘（超过 500 KB 的请求体延后到 2s，避免反复序列化大 body）；点发送（`⌘↵`）时不等定时器，立即把当前请求落盘；保存失败时 toast 并保持 dirty。同一请求的保存按顺序排队，`flushSaves` 会等排队中的写盘完成；写盘返回的节点只在保存期间没有新输入时替换前端状态，否则保留较新的本地编辑并再排一次保存（保存途中敲的字不会被旧快照回退）。

### 3.3 子标签

Params (count) / Headers (count) / Body (dot if body.type!=none) / Auth (dot if auth.type!=none) / Hooks (count) / Assertions (count) / Docs。
- 顺序按三段：组装（Params→Headers→Body→Auth）→ 行为（Hooks→Assertions）→ 说明（Docs，点得最少放最后）。
- 计数只计 enabled 且 key 非空。
- 下划线使用共享指示器（Motion layoutId）。
- 标签栏右侧不放置任何控件；各区块自己的工具栏位于内容区顶部。
  - Params / Headers：底部 `+ Add` 按钮（见 3.4）。
  - Body：类型 Segmented（内容区首行）+ `Format`（JSON 格式化）；代码区的格式化 / 换行 / 查找共用右上角一颗悬浮药丸，见 [docs/15-ui-design.md](15-ui-design.md) 4.9。
  - Auth：类型 Segmented（内容区首行）。
  - Headers 顶部常驻 Cookie Jar 条（见 3.3.1）。
- 内容区高度自适应；请求面板整体高度由主控 split 控制（`base.css` 最小 230px）。
- 响应区折叠成 41px 细条时（无响应、或用户手动折叠），请求面板占满剩余高度，正文区不再被空态挤占；Hooks / Assertions 子标签的「加高」规则（`max(--split, .58)`）只在响应区展开时生效。

### 3.3.1 Cookie Jar 条

- 位置：Headers 子标签顶部，紧贴 header 表格；Manage 打开项目设置的 Cookies 页。
- 开关写 `request.useCookieJar`（缺省视为开）；关闭时整条显示灰色 `Cookie Jar is off`，仍可打开 Manage。
- 请求里有 enabled 的 `Cookie` 头时显示 `manual override` 提示：本次请求既不发送也不写入 jar，开关隐藏。
- URL 未解析完（仍含 `{{var}}`）时显示等待提示；预览为空时整条隐藏。
- 有匹配 cookie 时显示将发送的 `Cookie` 头（secret 值掩码，可一键揭示）与条数；点开 popover 分「发送 / 不发送」两组，不发送组标注原因（domain / path / secure / expired / invalid-char）。预览走 `preview_cookie_header`，与真正发送使用同一套匹配规则。

### 3.3.2 历史快照面板

- 请求区只读：名称、方法、URL 静态显示；无保存/删除/更多操作。
- 子标签为 Params / Headers / Body，均为只读表格或代码区；右侧显示锁标记与「只读」。
- 「重发」使用快照内已解析的完整请求再次发送；成功后当前标签就地切换到最新历史 id，响应与时间更新，旧快照仍可从历史重新打开。
- 快照文件缺失时响应区显示错误态；有 `snapshotRequests` 时重试走重发，否则重新读取快照文件。

### 3.4 EditableTable（共享组件使用）

- 每行：启用 checkbox（自定义 14px）、key input、value input、行删除（hover）。
- 末尾自动追加空行：输入后自动新增下一空行并聚焦？简化：底部 `+ Add` 按钮。自动空行可提升体验，实现为“最后一行始终空，输入时创建新行”需要谨慎；v1 使用底部 Add。
- 支持 Tab 在单元格间移动、Enter 新增一行。
- key/value 均为 mono 11.5；placeholder 分别 `Key` / `Value`。
- 空状态：一行提示 “No params yet. Add one below.”（不阻止 Add）。
- 多行粘贴：`KeyValueTable` 在可编辑（非 `readOnly`）、焦点不在单元格 input/textarea/contenteditable 内（表格容器或空白区，容器 `tabIndex=-1` 可聚焦）、且剪贴板文本含换行时接管粘贴，把解析出的行追加到已有行之后，不覆盖已有行，不解析 cURL（cURL 见 `src/lib/curl.ts`），不做续行。
  - 解析规则（`src/lib/kvPaste.ts`）：按 `\r\n` / `\r` / `\n` 分行；跳过空白行与首个非空白字符为 `#` 的注释行；每行取最先出现的 `:`、`=` 或 `\t` 作分隔符，分隔符及其后的空白不进入 key/value，key 与 value 各自 trim，值里后续的冒号、等号、制表符原样保留；分隔符前为空或找不到分隔符的行视为无法识别，行号按粘贴文本的 1-based 原始行计（注释与空行也占行号）。
  - 全有或全无：所有有效行都能解析才一次 `onChange` 追加全部行，并弹出 Toast 药丸「已追加 N 行」+「撤销」动作；点一次撤销把整份 rows 恢复为粘贴前的数组，药丸按 Toast 动作的 8s 超时自动消失。任一行无法识别则一行都不写，Toast 提示「第 k 行无法识别」且不 `preventDefault`，退回原生粘贴。
  - 单元格 input/textarea 内粘贴不接管，原生粘贴逐字节不变；不含换行、或跳过注释/空行后没有有效行的粘贴不接管；只读表格（历史快照）不接管。
  - 用例：`npm run test:kvpaste`。

### 3.5 Body

- 类型：None / JSON / Text / XML / Form URL-encoded / Form Data / Binary，以一行 Segmented 全部平铺在工具栏左侧，窄宽度时横向滚动，右侧 `Wrap`/`Format` 不被挤压。
  - None：空状态文案。
  - JSON/Text/XML：`CodeArea`（共享）with line numbers, syntax highlight (JSON only), wrap toggle, format button（三者收在右上角悬浮药丸里，见 [docs/15-ui-design.md](15-ui-design.md) 4.9）。JSON 非法时显示黄色警告条，不阻止发送。
  - URL-encoded：EditableTable（key/value），Content-Type 由 wire builder 设置。
  - Form Data：表格，每行可切换 text/file；file 行显示 Choose File 按钮（`@tauri-apps/plugin-dialog` open），显示文件名；调用 `send` 时 Rust 读取 path。
  - Binary：Choose File 按钮 + 文件名 + 清除；无文件时禁用发送并提示。
- 代码区滚动与行号同步；Tab 键插入两个空格（不逃逸焦点）。
- Format：JSON 解析成功后 2 空格美化；失败 toast。

### 3.6 Auth

- 类型：None / Bearer / Basic / API Key / OAuth 2.0，以 Segmented 放在内容区首行、左对齐；普通字段区 440px 宽，OAuth 2.0 面板 480px 宽。
- Bearer：Token 密码输入 + 显示/隐藏。
- Basic：Username / Password（密码可显示）。
- API Key：Key / Value / Add to（Header/Query 下拉）。
- OAuth 2.0：授权类型（`authorization_code` PKCE S256 / `client_credentials` / `refresh_token` / 可选 `password`）、Authorization URL、Token URL、Client ID、Client Secret（密码输入 + 显示/隐藏）、Scope、Redirect URI（默认 `http://127.0.0.1:53682/callback`）与端口、客户端认证方式（`client_secret_post` / `client_secret_basic`）、`refresh_token` 授权类型的刷新令牌输入；「获取 Token」/「刷新」按钮与 token 状态卡片（有效+剩余时间 / 已过期 / 等待浏览器授权+取消 / 刷新失败错误）。
- 响应字段映射（可折叠）：`accessTokenPath` / `refreshTokenPath` / `tokenTypePath` / `expiresInPath` 四个输入，占位符为默认字段名。留空读标准顶层键；非空按 JSON Path 解析。标准响应 `{"access_token":"…","token_type":"Bearer","expires_in":3600}` 用默认即可；嵌套响应如 `{"data":{"accessToken":"…","tokens":{"refreshToken":"…"},"tokenType":"Bearer","expiresIn":"3600"}}` 填 `$.data.accessToken`、`$.data.tokens.refreshToken`、`$.data.tokenType`、`$.data.expiresIn`。`expires_in` 支持数字与字符串数字。该组字段与 OAuth 钩子共用同一组件与后端解析。
- 授权码模式由后端监听本地回环端口并用系统浏览器打开授权页；token 获取/刷新全部经 Tauri 命令，不在前端直接 fetch。
- 字段下方一行简短说明（信息图标 + 实际注入位置），不再是独立卡片。
- 所有字段纳入自动保存；token 只存内存与 `.secrets.yaml`，不进请求 YAML。

### 3.7 Docs（可选，v1 保留）

- 纯文本 textarea，说明该请求。不做 Markdown 渲染。

## 4. 环境解析与发送

- 发送时调用 `buildWireRequest(request, env, config.request)`（`src/lib/wire.ts`，冻结）：
  - 替换 URL / params / headers / body.raw / auth 字段中的 `{{var}}`。
  - enabled params 合并进 URL。
  - auth 注入。
  - 未解析变量保留原文。
- 调用 `store.sendRequest(request.id)`；store 负责 IPC、响应、历史、toast。
- Cookie Jar 由后端在发送时接管：`request.useCookieJar === false` 或已带 enabled 的 `Cookie` 头则本次完全不碰 jar；否则自动附带匹配的 cookie 并记录响应里的 `Set-Cookie`（见 [模块 02 · 请求引擎](02-http-engine.md) §4）。
- 请求记录在历史中的 URL 使用解析后的最终 URL。

## 5. 交互细节

- ⌘↵ 发送当前标签；⌘S 立即保存；⌘W 关闭当前标签；⌘T 新建。
- 切换标签保留未保存输入与响应/加载状态（store 按 requestId 保存）。
- 请求编辑不会因为切换工作空间丢失：store 在切换前 flush。
- 删除当前请求由侧栏触发时，标签自动关闭。
- 显示 `Ln/Col` 上报给状态栏（可选；通过 store.setCursor 或省略）。

## 6. 空状态

- 无标签：居中玻璃卡片，图标 + “Open a request or press ⌘T” + 新建按钮。
- URL 未填：请求面板正常显示，Send 点击 toast “Enter a URL to send”.

## 7. 验收

- 打开 5 个请求标签，切换/关闭/重排/重启恢复正确。
- 修改 URL/headers/body/auth 后 600ms 自动落盘，重启保留。
- 各 body 类型发送结果正确（配合模块 02）。
- 环境切换后 URL 解析即时更新；缺失变量有明确提示。
- 发送中切换标签不中断，回来仍显示 loading / cancel。
- 深/浅主题、5 套 accent 下可读且布局稳定。
- 键盘操作、焦点环、aria-label 完整。