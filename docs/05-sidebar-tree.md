# 模块 05 · 工作空间 Rail、文件夹树与历史

**Owner**：前端子 agent E
**文件**：`src/components/sidebar/*`、`src/styles/sidebar.css`
**冻结**：store / types / api / ui primitives / App.tsx

## 1. 职责

- 工作空间切换、创建、重命名入口；删除入口在项目设置的危险区（见 [08-settings-environments.md](08-settings-environments.md)）。
- 文件夹树：展示、展开、搜索、选择、拖拽、右键菜单、内联重命名、新建。树里只有一种容器——**文件夹**，根级和嵌套层级用同一套规则与同一套视觉。
- Requests / History 两种侧栏模式。
- 底部环境选择器、Git 状态入口、侧栏宽度拖拽。

## 2. Rail（56px）

- 顶部 52px 让位原生红绿灯。
- 工作空间按钮：未选中 36×36（圆角 11）、hover 38×38、选中 44×44（圆角 13）；rail 宽 56，所以选中态左右各留 6px，hover 与选中之间只差 6px，点下去没有跳跃。`+` 新建按钮固定 36×36，跟未选中态对齐。
- 标记（`workspaces/<slug>/workspace.yaml` 的 `mark`）：1–2 个字素，留空回退到名字首字。渲染规则只有一处（`src/components/sidebar/WorkspaceMark.tsx`）：单字素 15px、双字素 12.5px、单个 emoji 19px（rail 44 的选中态用同一组值），侧栏头部 28px 方块里是 13 / 11 / 16px；字号写在 `src/styles/sidebar.css` 的容器规则里，组件不写魔法数字。
- 当前工作空间的两层信号：**尺寸**（36 → 44，差约 22%）与**亮度**（未选中 `opacity .62` + `saturate(.74)`，hover 回到 .84，选中回满并加深投影）。不留任何装饰件——环、竖条、贴边灯都试过并去掉了。
- 为什么不用环和贴边灯：中性白环压在彩色渐变上只会读成「灰框」，与图标色相直接冲突；贴边灯既不是工作空间的颜色，又被窗口边缘切掉一半；rail 里侧的 3px 细线也仍然是图标旁的第二个物件。这三种都不承载信息，「当前」由尺寸与亮度已经说得清楚，第二次强调只会制造噪音。
- 色相：任意色相。`workspace.yaml` 的 `color` 存五个常用的名字（violet / mint / amber / ocean / rose，创建时按索引分配），或任意 `#rrggbb`；编辑入口见下面「标记与颜色」一条。渐变不在 CSS 里手调，由色相算出：`workspaceGradient(color)`（`src/components/sidebar/workspacePalette.ts`）用亮档 `hsl(H 88% 76%)`、深档 `hsl(H+6 68% 52%)` 拼一条 145° 线性渐变。两档的饱和度与明度固定，所以白字在任意色相下都可读，rail 上不再需要按颜色逐个配投影。
- `+` 新建工作空间：打开轻量 Dialog（输入名称，Create / Cancel），创建后自动切换并聚焦。
- 工作空间按钮右键（或 ContextMenu 键 / ⇧F10）：`Switch to workspace`（仅非当前工作空间）+ `Rename`；不含删除，删除统一走项目设置危险区。
- 标记与颜色的编辑入口只有一个：工作区设置 → 常规，紧跟「名称」——「名称」行最前面就是 44px 的选中态预览方块（与 rail 同尺寸，换标记/颜色时当场变），下面一行「标记与颜色」是 64px 标记框 + 五个身份色圆点，输入框与名称框同一套（`project-input`）。表单组件是 `src/components/settings/WorkspaceIdentityFields.tsx` 的 `WorkspaceMarkField` / `WorkspaceColorField`，没有第二份实现，也没有 rail 右键浮层。
- 色板末尾是一个描边的「+」：打开颜色面板（`WorkspaceColorPanel.tsx`）。当前 color 不在这五个名字里时，「+」前面多一个带选中环的圆点代表它，否则用户看不出自己已经离开了五个预设。面板内容自上而下：26px 预览方块（当前渐变 + 标记）与「颜色」标题、一条高 14px 的色相条（白把手拖动，位置 = 色相 / 359）、16 个预设色块（两行八列）、可输入的 HEX 框。拖动色相条时只移动本地预览，松手才写一次盘；点预设与输入 hex（认 `#rgb` / `#rrggbb`，输入中途不合法就不提交）同样落到一处 `commit(hue)` → `updateWorkspaceAppearance(id, { color })`。面板 portal 到 body、`position: fixed` 贴着「+」右下、越界时夹回窗口内，点外部或 Esc 关闭；Esc 在捕获阶段被吃掉，不会连带关掉背后的设置面板。
- 底部：主题切换按钮（Sun/Moon）、Settings（打开系统设置）、用户头像占位（Yame 首字母），间距 8。
- 每个按钮 `title` + `aria-label`；键盘可聚焦。
- Rail 为玻璃材质，顶部 `data-tauri-drag-region`（仅空白区域）。

## 3. Sidebar（默认 260px，可 220–420）

### 3.1 结构

- Header：工作空间色块 + 名称（没有副标题；未打开工作区时名称下显示 `No workspace open`）。整块按钮带 chevron，打开工作空间切换菜单（列出全部工作空间 + New workspace）；右侧齿轮图标按钮打开工作区设置。
- Search：占位符 `Search requests and flows`，没有快捷键提示（`⌘K` 打开命令面板）；输入即时过滤树（匹配请求名、URL、文件夹名、流程名；大小写不敏感）。Esc 清空。搜索结果平铺展示，带路径面包屑；请求行显示 method 徽标，流程行显示流程图标。隐藏文件夹中的请求和流程同样会被搜索到。
- Segmented：Requests / History。切换只改变侧栏内容，不改变主区。
- 搜索框与 Segmented 是浮在内容区上方的头部：不占布局高度、不画底色；树与历史列表占满整块高度滚动，滚上去的行从它们下面穿过并渐隐（同 [16-flow.md](16-flow.md) 的步骤表头，避免两层玻璃叠出色差）。数值见 §5。
- Tree（flex 1，可滚动；`role="tree"`）：
  - 顶部先是一段**收藏区**（见 3.2），下面才是文件夹列表；收藏区为空时整段不渲染，搜索态下也不显示（搜索结果平铺占满列表）。
  - 根级直接就是文件夹列表，没有额外的分组行，也没有分组计数。
  - Folder 行（缩进 13/层、chevron、`Folder` 图标、名称、子项数、hover `···`）。根级文件夹与嵌套文件夹视觉完全一致，没有根级专用图标，也没有按索引循环的色相。文件夹计数只在项目设置 → General 里显示（`N 个文件夹`）。
  - Request 行（缩进同样按 `depth × 13px`，method 徽标 32px、名称、hover `···`）；选中态：渐变底 + 左侧发光条；点击打开标签。
  - 展开状态按 workspace id 存于 `config.yaml` 的 `ui.treeExpanded`（`{ workspaceId: folderId[] }`），每次展开/折叠都 `patchConfig` 落盘。
- Footer：
  - Environment chip：当前环境名 + `N vars` + 绿点 + chevron；点击弹环境菜单（切换 active；「临时变量」条目带当前数量并打开临时变量弹框；Manage environments → 打开项目设置 Environments）。
  - 版本历史入口是环境 chip 右侧的版本 chip：`版本历史 · N 项更改待快照`（无变更时为 `版本历史 · 没有待保存的更改`），点击打开版本面板；侧栏不单独显示 Git 分支。
- 宽度拖拽：右边缘 3px 命中区；拖动更新 store.config.ui.sidebarWidth（防抖 patch）；双击恢复 260。

### 3.2 收藏区

把常用的请求/流程放到树顶，一条点击直达，不用先展开文件夹。它是**快捷方式列表，不是第二个容器**：节点不会被移动，仍留在原文件夹里，树里对应行显示一颗常亮的小星（`role="img"`，aria `已收藏到顶部`）。

- 两个入口，同一份状态：请求/流程行（含收藏区自己）右键或 hover `···` 菜单的第一项 `收藏` / `取消收藏`；以及请求面板、流程面板标题栏右端的星标按钮（见 [06-tabs-request.md](06-tabs-request.md) 3.1，`aria-pressed` 表示当前状态）。文件夹没有这一项。
- 数据是本地视图偏好，按工作区存于 `config.yaml` 的 `ui.pinnedNodeIds`（`{ workspaceId: nodeId[] }`，顺序即插入顺序，新的追加在末尾），不写入工作区内容、不进入 Git。折叠状态是全局的一个 `ui.pinnedCollapsed`。
- 行：method 徽标（流程为流程图标）+ 名称 + 文件夹路径尾注（`账户 / 子目录`，hover 时让位给右侧的取消收藏按钮）；名称先省略，路径后省略。点击打开标签；右键菜单与树里的行一致。
- 折叠头：`收藏` + 条数，点击折叠/展开，`aria-expanded` 同步。
- 只读：收藏区不接受拖拽落点、不做内联重命名、不能在这里新建；排序就是收藏的顺序，不支持拖动重排。
- 悬空 id（请求被删、被移动成文件夹等）在渲染时静默跳过，配置里留到下一次收藏/取消时被重写。

### 3.3 树操作

- 新建：侧栏 `+`、空状态按钮、文件夹右键菜单或 hover `···` 都走同一个内联入口 —— 直接创建节点后展开父级并进入内联重命名（请求与流程创建后可直接打开）。没有「先弹命名对话框」的路径。
  - 侧栏 `+` 总是新建**根级文件夹**。
  - 文件夹菜单里的 New folder / New request / New flow 建在该文件夹内。
  - 键盘 `⌘T` 新建请求：落到 `ui.lastFolderId`（失效则第一个根级文件夹，一个根级文件夹都没有时先建一个 `My Folder`）。
- 重命名：双击名称或右键 Rename → 行内 input；Enter 提交，Esc 取消；空名不提交。调用 `renameNode`。
- 复制：请求或流程右键 Duplicate → 在原节点正下方创建内容完整的副本（新 id，名称“原名 副本”，重名递增“（2）”），创建后自动打开副本；流程副本保留相同的步骤与 requestId 引用。调用 `duplicateNode` → `duplicate_request` / `duplicate_flow`。
- 删除：右键 Delete → 确认弹窗（共享 ConfirmDialog，标题按实体类型写作「删除文件夹 / 删除流程 / 删除请求」）；调用 `deleteNode`；若删除的是打开中的请求，closeTabs 由 store 处理。
- 拖拽：
  - 使用 HTML5 drag events（draggable rows）。
  - 可放置目标：文件夹行（移入末尾）、同级行之间（排序）。容器可以拖进任何非自身后代的文件夹；拖拽不提供「移到根级」这个落点，根级节点的同级之间仍可排序。
  - 视觉：拖拽行 40% 透明；目标行 accent 内描边；禁止拖入请求或流程。
  - 放下后调用 store.moveNode；失败 toast 并刷新树。
- 右键菜单（调试模式）：New request / New folder / New flow、Run flows（stop / continue，流程数为 0 时禁用）、Hide requests / Show requests、Rename、Move to、Duplicate（请求与流程）、View version history（请求与流程）、Delete；菜单使用共享 ContextMenu 组件，键盘 Esc 关闭。Reveal in Finder 不做。测试模式只留运行类动作，见 [22-test-mode.md](22-test-mode.md) 2。
- 隐藏接口用例：对所有文件夹生效（根级也能隐藏）。隐藏状态是本地视图偏好，按工作区存于 `config.yaml` 的 `ui.hiddenCaseFolderIds`，不写入 `folder.yaml`、不进入 Git。有隐藏请求的文件夹行（含其上级文件夹）常驻一个眼睛关闭图标徽标，tooltip / aria 为 `已隐藏 N 个接口用例`（N 含后代），折叠时仍可见；该徽标是 `role="img"`，只作提示、不可点。被隐藏的文件夹展开后，在子项列表底部追加一行提示：行首是眼睛关闭图标按钮（11px，tooltip / aria `显示隐藏的用例`），后面是纯文本 `已隐藏 N 个接口用例`（N 为该文件夹的直接子请求数）；悬停整行时只有行首图标变亮并出现底色，且只有这个图标可点，点击后该文件夹连同隐藏了它的上级一起恢复显示。隐藏文件夹只影响树视图展示，搜索/命令面板仍可找到并打开隐藏文件夹中的请求和流程；已打开标签不受影响；在隐藏文件夹中新建请求会自动恢复显示。
- 搜索：过滤时隐藏非匹配父级但仍显示匹配路径；无结果空状态；文件夹命中时其下所有请求与流程都会出现在结果里。
- 键盘：↑↓ 移动选中项（可选，尽力），Enter 打开，F2 重命名（可选）。

### 3.4 History

- 列表按时间倒序：method 徽标、URL（单行省略）、状态码、环境名、耗时、相对时间。环境名取自发送时实际解析请求的那份环境，之后切换环境不会改写它；发送时没有环境显示「无环境」，字段出现前的旧记录显示「环境未记录」。
- 点击打开只读快照标签：不定位、不修改原接口用例；同一历史已打开时聚焦已有标签。没有快照的旧记录提示不可用。
- 已打开的记录高亮显示；hover 显示“在新标签打开”箭头。
- 右键记录：`打开快照` / `对比快照`（无快照的记录两项禁用并标注 `无快照`）。选 `对比快照` 后该行显示 `A` 徽标，列表底部出现基准条（时间 + `右键另一条历史快照 →「与 A 对比」`，可 × 取消）；再右键另一条记录选 `与 A 对比` 打开对比面板。基准只存在于 History 面板内，切换分段即清空，不写 store。
- 清除入口在 Requests / History 分段控件同一行的右端：History 模式下显示垃圾桶图标按钮（tooltip / aria `Clear`，无历史时禁用），点击弹确认；清除历史会同时关闭所有快照标签并删除磁盘快照。
- 空状态：时钟图标 + 标题 `No history yet` + 说明 “No requests yet — send one to see it here.”
- 历史条数按 `history.limit` 截断、快照总量 500MB 上限均由后端保证。

## 4. 状态来源

只通过 store：
- `config`（sidebarWidth、ui.lastFolderId、ui.treeExpanded、ui.hiddenCaseFolderIds、ui.pinnedNodeIds、ui.pinnedCollapsed、theme）
- `workspaces`、`data.tree`、`data.environments`、`data.workspace.activeEnvironmentId`
- `tabs`、`activeTabId`
- `versionChanges`（`store.refreshGit()`）
- actions：`switchWorkspace`、`createWorkspace`、`renameWorkspace`、`deleteWorkspace`、`createNode`、`renameNode`、`deleteNode`、`moveNode`、`togglePinnedNode`、`setPinnedCollapsed`、`openRequest`、`setActiveWorkspace`、`setActiveEnvironment`、`openWorkspaceSettings`、`openSystemSettings`、`toast`、`confirm`。

不要直接 `invoke`；不要修改 store/type 文件。

## 5. 样式与动效

- Rail 玻璃：`backdrop-filter: blur(38px) saturate(1.7)`，深色 rgba(255,255,255,.06)，浅色 rgba(255,255,255,.6)。
- Sidebar：玻璃 30px；与 main 之间 1px 发丝线。
- 树行高 26px；选中渐变 `rgba(accent1,.22) → transparent`；左侧 2px 光条。渐变本身不可过渡，所以它画在行内伪元素 `::after` 覆盖层上（`z-index: -1` + 行上 `isolation: isolate`），选中时只把这一层的透明度拉到 1（`--dur-instant`），因此点选仍是即时响应，只是换行时不再硬切。
- 折叠箭头只有一个图标（`ChevronRight`），`aria-expanded='true'` 时转 90°（`--dur-fast`，与子层轨道同长），不再换成第二个字形；固定区表头同理。
- 树首帧之后才挂上的行（新建、从磁盘同步进来）淡入 90ms：`.tree.is-live` 这个类在挂载后一帧加，所以切工作区、重载时整棵树不会一起淡。搜索态的结果行不参与（`.search-row` 排除）。
- 展开/折叠：`grid-template-rows` 0fr → 1fr，`--dur-fast`（150ms）；reduce motion 直接切换。
- 方法徽标颜色使用 `--method-get/post/put/patch/delete` token。
- 搜索 + Segmented 浮在内容区上方（`.sidebar-chrome`，绝对定位、`z-index: 3`、无底色）；树列表 `.tree-scroll` 与历史列表 `.history-list` 占满整块高度，用 `padding-top` 让出头部（`--sidebar-chrome-h: 82px`），并以 `mask-image` 从顶部渐隐到头部下沿 10px 处（0 → .07@26 → .17@54 → .36@82 → 1@93），底部 18px 渐隐；空状态加同样的顶部内边距保持视觉居中。
- 侧栏 hover 才显示 `···`；键盘 focus 时也显示。

## 6. 验收

- 三个工作空间可创建、切换、重命名；Rail 右键菜单不含删除，删除只在项目设置危险区（最后一个不可删）。
- 文件夹 / 请求 / 流程的增删改查与磁盘一致；刷新（bootstrap）后保持。
- 根级与嵌套文件夹行为一致：都能新建、重命名、移动、隐藏接口用例、删除。
- 搜索、历史、环境切换正常。
- 拖拽：请求移入任意文件夹、文件夹移入任意非自身后代的文件夹，失败路径有提示；不出现丢失或重复。
- 侧栏 `+` 直接得到一个新根级文件夹并进入内联重命名，没有额外对话框。
- 最小/最大宽度拖拽正常，布局不破。
- 深/浅主题、5 套 accent 下均正常。
- 无控制台错误；所有按钮有可访问名称。