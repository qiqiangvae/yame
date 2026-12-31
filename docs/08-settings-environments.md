# 模块 08 · 系统设置、项目设置与环境管理

**Owner**：前端子 agent H
**文件**：`src/components/settings/*`、`src/styles/settings.css`
**冻结**：store / types / api / ui primitives / App.tsx

## 1. 职责

两套设置界面：

1. **系统设置**（⌘, / 左下齿轮 / 命令面板）：General、Appearance、Requests、Agent、Shortcuts、About。
2. **项目设置**（工作空间 `···` / 环境 chip Manage / Git chip）：General、Environments、Cookies、Import、Hooks、Version control、Danger zone。

两套均为居中玻璃窗口 / Sheet，覆盖在应用上；点击遮罩或 Esc 关闭；打开时焦点进入，关闭后恢复。样式参照 `prototype/index.html` 的 `.settings-window` 与 `.project-sheet`。

## 2. 系统设置

窗口 862×612（小屏可 90vw/90vh），左侧分类 224px，右侧内容滚动。
每次打开都落在第一个分区 General（`openSettings` 无参默认 `'general'`）；只有深链显式传 `settingsSection` 才落在别的分区。
所有配置修改立即写 store（乐观更新），`patch_config` 防抖 250ms；底部显示 “Changes saved automatically”。

### General
- Start up：`Reopen last workspace` / `Open a specific workspace`（select）；对应 config.ui / future `startup`；v1 固定恢复上次，可用 toggle 控件展示。
- Data folder：`~/.yame` 路径（mono）+ Reveal in Finder（opener plugin）。
- Default request timeout? 放到 Requests 页。

### Appearance
- Theme：System / Light / Dark 三张预览卡（选中 accent 描边 + check）。修改 `config.theme.mode`。
- Accent：Aurora / Mint / Sunset / Rose / Ocean 圆形色板（含选中环）。
- Glass intensity：range 0–100，实时；显示百分比。
- Background：三选一（极光 / 透明 / 自定义图片）；选图片会弹文件选择，写入 `config.theme.background = 'image'` 与 `backgroundImage`。图片存储、格式与删除行为见 `docs/04-shell-theme.md` §4.1。下方 Scrim（0–100）与 Blur（0–24px）滑杆只改 `config.theme.backgroundScrim` / `backgroundBlur`。
- Aurora background toggle；Reduce motion toggle。
- App icon：象牙白 / 青瓷两张预览卡（选中 accent 描边 + check）。修改 `config.appIcon`，store 随即调用 `set_app_icon`；切换后立即替换 Dock 图标（`NSApplication.setApplicationIconImage`），Finder 中 `.app` 的图标不变，启动时按配置应用。
- 所有修改即时可见（主题/强调色/玻璃/图标）。

### Requests
- Timeout（秒，数字输入 1–300）。
- Follow redirects toggle；Max redirects（1–50，仅开启时可用）。
- Verify TLS toggle（关闭时显示警告：仅用于本地自签证书）。
- 保存到 `config.request`。

### Agent
- CLI：`agent_status` 读取 `~/.local/bin/yame-cli` 是否为带生成标记的启动脚本；安装写入 `exec <app>/Contents/MacOS/yame --cli "$@"`，随 app 更新自动同版本。已有普通文件时拒绝覆盖，旧软链会迁移为脚本；DMG / App Translocation 下禁止安装。
- Skill：目录来自 `config.agent.skillsDir`（默认 `~/.agents/skills`），输入框可改成 `~/...` 或绝对路径，回车或失焦保存；“默认”恢复默认目录。安装把内置 `SKILL.md` 写到 `<目录>/yame-cli/SKILL.md`，内容与内置版本不同时显示“可更新”。
- 状态：两张卡片分别显示已安装 / 未安装 / 可更新、版本与路径；安装、更新、卸载后立即刷新。PATH 提示只提供可复制的命令，不改 shell 配置。
- 只写当前用户目录，不使用管理员权限。

### Shortcuts
- 只读列表：⌘K、⌘↵、⌘S、⌘T、⌘W、⌘⇧L、⌘,、Esc。
- 分组 General / Requests / Tabs / Appearance；使用 Kbd 组件。

### About
- 顶部关于卡片之后是「更新」分区：`自动下载更新` 开关（`config.updates.autoDownload`）与「当前版本」一行（行为见下面 Updates）。
- 「详情」分区只有四行：运行时 Tauri 2、界面 React 19、后端 Rust、平台（静态），不再写说明小字；当前版本只出现在顶部关于卡片（`__APP_VERSION__`，构建时从 `package.json` 注入）。
- 页尾一行隐私说明“所有数据都保存在这台 Mac 上…”。数据目录卡片只在 General 出现，这里不重复；没有项目主页占位行。

#### Updates
- 检查：启动时与每 6 小时请求 GitHub Releases 列表，按 SemVer 比较当前版本（包含 `-beta` 等预发布版本，`0.6.1-beta < 0.6.1`）；只有存在匹配当前架构（aarch64 / x86_64 / universal）的 `.dmg` 且带 `.dmg.sig` 签名的 Release 才纳入候选。`update_check` 同时带回该 release 的 markdown 正文（`notes`），供更新日志与下载复用。
- 设置：本页提供 `自动下载更新`（`config.updates.autoDownload`，默认关闭）与「当前版本」一行。当前版本行只有一行说明 + 右侧控件，不另设状态 pill，说明与控件随 `update.phase` 切换：
  - `idle`：`Yame 0.8.x · 已是最新版本`，控件 `检查更新`（btn-subtle）。
  - `checking`：`检查中…`，控件为同文案的禁用按钮。
  - `available`：`Yame 0.8.3 → v0.8.4 可用`，控件 `下载更新`（btn-ghost）。
  - `downloading`：`正在下载 v0.8.4 · 3.4 / 8.4 MB`，控件是进度条（116×6 轨道 + 渐变填充 + 等宽百分比）加 `取消`（btn-subtle）。
  - 停滞（下载中超过 10 秒没有新 progress 事件）：说明换成 warning 色 `网络较慢，已 12 秒没有新数据 · 3.4 / 8.4 MB`，进度条与百分比转琥珀并停在最后的值，控件换成进度条 + `继续下载`（btn-ghost，再次走下载以续传）。
  - `downloaded`：`v0.8.4 已下载 · 点一次就安装并回到当前标签页`，控件 `重启更新`（btn-primary）+ `稍后`（btn-subtle，只关闭设置）。
  - `installing`：`正在安装…`，控件为同文案的禁用按钮（挂载 DMG、替换 app 要几秒，期间不接受重复点击）；安装失败或回退为手动安装时回到 `downloaded`。
  - `error`：说明行 danger 色显示具体失败原因，进度条退回空轨道，控件 `重试下载`（btn-ghost）。
  说明行末尾始终跟一个小号虚线文字链接（`· GitHub 发布页 ↗` / `· 从 GitHub 下载 ↗`）：有目标版本时指向 `https://github.com/qiqiangvae/yame/releases/tag/v<version>`，版本未知（如检查失败）时指向 `https://github.com/qiqiangvae/yame/releases`，经系统浏览器打开；`error` 与下载停滞时文案是「从 GitHub 下载」，其余状态是「GitHub 发布页」。检查与下载遵循系统代理（见 [模块 02 · HTTP 引擎](02-http-engine.md) §4）。
  大小格式化在组件内完成（B / KB / MB，KB 以上保留一位小数）。
- 进度与停滞：`update_download` 通过 `yame://update-progress`（payload `{ downloaded, total }`，`total` 未知时为空）上报字节数，store 在 `boot` 时订阅一次并把 `update.progress` 写进状态、同时清掉 `stalled`；停滞检测用一个 module 级定时器，每个 progress 事件重排 10 秒倒计时，超时且仍在 `downloading` 时置 `stalled = true` 并记下静默秒数。
- 取消与续传：`update_cancel` 打断下载流，下载的 Promise 以含 `cancel` 的错误被拒绝；store 把它当作「停止」而不是失败——不弹错误 toast、不留错误文案，phase 回到 `available`、清空 progress，并 toast `已取消下载 · 已下载的部分会保留，下次接着下`。已下载的字节留在 `~/.yame/updates/<version>/`，下次下载（`下载更新` / `继续下载` / 菜单）从断点续传。
- 一次点击安装：`installUpdate` 不再弹确认框。点击后 phase 立刻切到 `installing`，先把当前打开的请求的待写入改动 flush 完、持久化配置，再调 `update_install`（挂载 DMG，用 `ditto` 暂存新包并替换当前 `.app`）。开发态、App Translocation 或只读位置无法替换时 `update_install` 返回 `installed: false`，回退为打开 DMG 并提示把 Yame 拖入 Applications。安装成功后 `update_restart`：macOS 上不调 `app.restart()`（它会用 `open -n -g` 在老进程还没退出时强开第二个实例，导致两个窗口、Dock 两个图标），而是起一个脱离的 `/bin/sh` 等当前 pid 消失（最多 6 秒）再 `open <bundle>`，出栈后的 `exit(0)`；不在 app bundle 里运行时退回 `app.restart()`。重启后回到原来的标签页。
- 更新日志面板：`ChangelogPanel`（`src/components/update/ChangelogPanel.tsx`）用通用 `Modal` 呈现单个版本的 release notes，标题 `Yame <version>`，宽度 396。正文按 markdown 子集渲染成「新功能 / 优化 / 修复」三组（`##` 标题精确匹配这三者，其它章节如「安装」整段丢弃；`- ` 开头的行是条目，缩进续行拼到上一条），行内支持 `**加粗**`、`` `code` `` 与 `[文字](链接)`，全部渲染成 React 节点，不使用 `dangerouslySetInnerHTML`。底部左侧是「在 GitHub 上看完整更新日志」（`https://github.com/qiqiangvae/yame/releases/tag/v<version>`，经 `tauri-plugin-opener` 打开，浏览器预览退化为 `window.open`），右侧 `开始使用` 关闭面板。读取中显示 spinner，读取失败就地显示错误，GitHub 链接仍然可用。解析器是纯函数 `src/lib/releaseNotes.ts`（用例：`npm run test:notes`）。
- 打开时机：`openChangelog(version?)` 先看内存——`update_check` 已经带回该版本的 notes 时直接用，否则调 `update_notes`（后端先读缓存再拉 GitHub tag body）。`boot` 完成后若 `__APP_VERSION__` 与 `config.updates.lastSeenVersion` 不同，就自动打开当前版本的更新日志并把 `lastSeenVersion` 写回（写回失败只打日志，不影响启动），所以同一次更新只会自动弹一次；副标题在自动弹出时是「刚刚更新完成，这版改了这些」，从菜单再次打开则是「这版改了这些」。
- 入口：rail 在收起 / 展开按钮上方显示更新按钮——可更新（下载箭头，`更新到 v0.8.4`）、下载中（转圈，`正在下载 41%`）、待重启（对勾 + 实心底，`点一下重启更新`）、安装中（转圈，`正在安装…`，禁用）；可更新时点击下载，待重启时点击走一次点击安装。
- Yame 菜单（Rust 侧构建，前端只响应事件）：`设置…`（`⌘,`，事件 `yame://menu/settings`，打开设置并保持默认分区；前端不再自己拦 `⌘,`）、`检查更新…`（事件 `yame://menu/check-update`：已下载则安装，否则重新检查）、`查看更新日志`（事件 `yame://menu/view-changelog`：打开当前版本的更新日志）。`检查更新…` 的文案与禁用由前端在 phase 变化时调 `update_menu_state` 同步：`检查中…`、`正在下载 41%…` 与 `正在安装…` 为禁用态，`重启更新到 0.8.4…` 为已下载，其余是 `检查更新…`。
- 失败：后台检查失败静默；手动检查、下载或安装失败以 toast 提示，下载失败同时把原因留在设置页说明行。

## 3. 项目设置

窗口 940×760（小屏 90vw/90vh）；Header 52px：工作空间色块 + 名称 + 路径（与名称同一行）+ Local pill + 关闭；左 nav 198px；右内容；底部只有 YAML 说明与 Done，不显示保存状态（修改自动保存，失败才 toast）。

### General
- Workspace name（input，失焦/Enter 保存，调用 renameWorkspace）。
- 数据路径、创建时间、请求 / 文件夹计数（只读，文案 `N 个文件夹`）。
- Active environment select（调用 setActiveEnvironment；保存在本机 `config.yaml`，不随工作区 Git 同步）。
- 删除工作空间入口在 Danger zone。

### Environments（默认选中）
- 布局：内容区不整体滚动。标题 / 描述 / 分组 tab / 环境胶囊固定在顶部，环境胶囊最多占两行，超出自己滚动；卡片吃掉剩余高度，卡片内的变量表与说明块自己滚动，卡片头与列头始终可见。
- 分组 tabs：分组名取环境名里第一个 `-` 之前的前缀，原样显示（`TEST-CN` → `TEST`），不做任何翻译；没有前缀的归「其他」。组按环境数量降序排列（同数量按名字），「其他」和末尾固定的「全部」永远排最后。tab 上的数字是组内环境数，搜索时为 `命中/总数`，无命中的 tab 置灰。当前 active 环境所在的组带一个绿点，首次进入默认选中该组。
- 搜索框：同时匹配环境名与变量名；开始输入时自动切到「全部」把所有命中一次性列出，之后手动点 tab 以用户选择为准。变量命中的环境在名称后显示命中的变量名；当前组没有命中时自动落到第一个有命中的组，全无命中显示「没有匹配…」。
- 环境条目：固定宽度 150px 的卡片，名称左对齐省略、变量数右对齐贴边；当前编辑的环境高亮；末尾 `+` 与 `New environment`。
- 环境卡片：
  - 名称 input（失焦保存）
  - Active pill + 文件路径
  - 变量表：Variable / Value / Secret / On；行内编辑；secret 行 value 掩码，眼睛按钮切换显示；secret 开关切换后把值移入/移出 `.secrets.yaml`（后端处理）。
  - secret 标记按 key 跨环境生效，不随环境本地变化：标记存在变量 key 上，所以切换任一环境中的开关，其余含同名 key 的环境同步切换；在已有环境中新增 key 时，若该 key 在别处已标记 secret 则自动继承（存储层的归一化规则见 [模块 01 · 存储](01-storage.md)）。正因为一处改动会影响其他环境，**secret 标记发生变化（含新建环境）时保存后重新加载整份工作区数据**，让其他环境立即反映；仅改值时只本地更新当前环境，不触发全量 reload。
  - secret 的掩码规则与 CLI 侧 `env set` 的 flag 语义见 `skills/yame-cli/references/environments.md`；secret 值写入 `.secrets.yaml`、环境 YAML 只留空值这条落盘规则见 [模块 01 · 存储](01-storage.md)。
  - Add variable；行操作在 hover 时出现：同步本行到其他环境、删除变量。
  - Import .env：卡片底部「Add variable」右侧。弹窗粘贴后实时预览，列出识别到的变量、重名数量与忽略行数；确认后把变量合并进当前环境并走正常的 600ms 保存：同名 key 只覆盖值，保留该行原有的 Secret / On 开关；新 key 追加并默认启用、非 secret；取消不写盘。解析规则：每行 `KEY=VALUE`，可选 `export` 前缀，值两端成对的单/双引号剥除，注释与空行忽略，值内的 `=` 保留；无法识别为键值对的行计入「忽略」。（解析器：`src/lib/dotenv.ts`，用例：`npm run test:dotenv`；CLI 侧的 `env import` 使用同一套解析与合并规则，命令形态见 `skills/yame-cli/references/environments.md`）
  - 所有修改防抖 600ms 调用 `saveEnvironment`；新环境首次创建后替换临时 id。保存撞到基线冲突（例如 CLI 此时 `env set` / `env rename` 改过环境文件或 `.secrets.yaml`）时弹出与请求保存相同的二选一：「保留我的修改」整份覆盖磁盘并丢弃对方这次写入；「重新加载并放弃我的修改」把面板换成磁盘内容。两种选择都回到已保存且不需要关闭面板，等待选择期间不重排期保存，提示只弹一次。
  - 同步变量：卡片头「同步变量…」打开同步弹层（默认勾选全部变量），每行 hover 的同步按钮打开同一个弹层（只同步该行，变量固定不可改）。目标范围三选一：同组（按环境名分组的其他环境）、所有环境（除当前外的全部）、指定环境（勾选任意其他环境）；当前环境永不作为目标。弹层底部实时显示将同步的变量数、目标环境数、新增与覆盖条数（按目标是否已有同名 key 计）。
  - 同步语义：确认后先落盘当前环境的待保存修改，再依次对每个目标调用 `saveEnvironment`——目标没有的 key 追加在末尾，已有的同名 key 原地覆盖 `value` / `enabled`（`secret` 随 key 走），目标环境独有的变量不动，不删除任何变量。任一目标保存失败时 toast 提示成功数 / 总数，其余目标继续。同步计算在 `src/lib/environmentSync.ts`（用例：`npm run test:envsync`）。
  - 删除环境按钮（确认，若为 active 提示将切换）。
- 机密提示与 Resolved preview 跟在变量表之后、同在卡片的滚动区里；Resolved preview 使用当前 active env + 示例 `{{baseUrl}}` 显示解析结果（可静态示例，或读取最后一个请求的真实 URL；优先真实请求）。
- 环境切换（active）即时影响请求发送与 URL 解析。

### Cookies
- 工作区 Cookie Jar 的管理页；文件位置、字段与合并写规则见 [模块 01 · 存储](01-storage.md) §4「Cookie jar」。
- 顶部说明 jar 路径（可复制）、`Clear all`；按 domain 分组的可折叠列表，显示 name / value / path / 过期时间与 HttpOnly / Secure / SameSite / Secret 标记；`Show all values` 统一揭示 secret。
- 搜索同时匹配 name、domain、path；`Prune expired` 只在有过期项时出现，删除数量即当前过期条数。
- 每条可复制值、单条删除；`Add` 以当前分组 domain 预填，校验 name 非空、domain 形如主机名、path 以 `/` 开头。手工新增的 `source` 为 `manual`。
- 分组头与 `Clear all` 都先确认，确认文案带将删除的条数；清空按 domain 只删该域。
- 底部固定提示每工作区上限（`config.cookies.limitPerWorkspace`，默认 500，超出按最久未用淘汰）与 Secure 的 localhost 例外。

### Import
- 选择 Apifox / Postman v2.1 / OpenAPI 3 / Swagger 2.0 导出文件（`.json` / `.yaml` / `.yml`），后端自动识别格式。
- 选中后显示文件名，可重新选择；点击 `Import` 后在工作区根级新建一个文件夹，并在其中写入文件夹、请求与环境。
- 完成后就地显示请求 / 文件夹 / 环境数量（来自 `ImportSummary.containers`）；失败就地显示错误，不写入部分数据（解析先于写盘）。
- 与工作区已有的同名文件夹自动加后缀，不覆盖已有数据。详见 [模块 13 · 导入](13-import.md)。

### Hooks
- 工作区级钩子的列表与编辑：新增、删除、启停、调整顺序、选择请求范围。字段、脚本沙箱与执行时机见 [模块 12 · 钩子](12-hooks.md)。

### Version control
- 每个工作区是独立 Git 仓库；本页只展示和操作当前工作区，不涉及其他工作区。
- 版本历史卡片打开版本中心；快照、恢复、撤销、备份、获取更新都在版本中心完成。
- 「远程仓库」字段显示当前工作区的远端地址，可直接修改；未配置时显示空状态并可填写。保存后立即更新当前仓库，不影响其他工作区。
- 版本中心头部可切换本地/远端分支、新建分支；切换前自动保存当前状态，切换后刷新工作区与历史，不做合并。
- Git 不可用/未初始化时显示说明，不崩溃；新工作区第一次版本操作时会自动初始化仓库。

### Danger zone
- `Delete workspace` 红色按钮；确认弹窗要求输入工作空间名称（二次确认）；成功切换到下一个工作空间；最后一个工作空间不可删除（按钮禁用 + 说明）。
- 删除后关闭相关标签（store 处理）。

## 4. 状态与动作

通过 store 使用：
- `config`, `patchConfig`
- `workspaces`, `data.workspace`, `data.environments`
- `versionChanges`, `versionSnapshots`, `versionRemote`, actions: `refreshGit`, `renameWorkspace`, `deleteWorkspace`, `saveEnvironment`, `deleteEnvironment`, `setActiveEnvironment`, `importProject`, `toast`, `confirm`
- overlays: `settingsOpen`, `workspaceSettingsOpen`, `closeSettings`, `closeWorkspaceSettings`

不要直接 invoke；环境 secret 的真实值由后端返回并在前端仅用于显示/编辑（掩码逻辑在 UI）。

## 5. 样式

- 玻璃窗口：与原型一致；深/浅主题两套。
- 左侧 nav 选中：accent 渐变 + 内描边；危险项红色。
- 表单控件 28–32px 高；switch 34×20；字段 label 11.5，说明 10.5 三级。
- 内容区滚动条自定义；小高度时 footer 固定。
- 过渡 180–260ms；reduce motion 关闭位移。
- 所有 icon-only 按钮 aria-label。

## 6. 验收

- 系统设置 6 个页签均可切换并正确修改配置；重启后保留。
- 主题/强调色/玻璃强度即时生效；requests 设置影响实际发送。
- 项目设置 5 个页签可用；创建工作空间/环境、编辑变量、secret 掩码与保存正确；从 .env 导入按规则合并并保存；导入成功后树与环境刷新；版本中心可保存快照并按工作区备份。
- 删除工作空间二次确认；最后一个不可删。
- 深/浅主题、最小窗口下布局正常；Esc 关闭、焦点管理正常。
- 无控制台错误。