# 模块 05 · 工作空间 Rail、集合树与历史

**Owner**：前端子 agent E
**文件**：`src/components/sidebar/*`、`src/styles/sidebar.css`
**冻结**：store / types / api / ui primitives / App.tsx

## 1. 职责

- 工作空间切换、创建、重命名、删除入口。
- 集合 / 目录 / 请求树：展示、展开、搜索、选择、拖拽、右键菜单、内联重命名、新建。
- Collections / History 两种侧栏模式。
- 底部环境选择器、Git 状态入口、侧栏宽度拖拽。

## 2. Rail（68px）

- 顶部 52px 让位原生红绿灯。
- 工作空间按钮：40×40，圆角 13；字母/首字；每个工作空间固定色相（violet / mint / amber / ocean… 按索引）。
- 当前工作空间：左侧 3px 发光竖条 + 外圈高亮 + `aria-current="page"`。
- `+` 新建工作空间：打开轻量 Dialog（输入名称，Create / Cancel），创建后自动切换并聚焦。
- 底部：主题切换按钮（Sun/Moon）、Settings（打开系统设置）、用户头像占位（Yame 首字母），间距 8。
- 每个按钮 `title` + `aria-label`；键盘可聚焦。
- Rail 为玻璃材质，顶部 `data-tauri-drag-region`（仅空白区域）。

## 3. Sidebar（默认 284px，可 240–420）

### 3.1 结构

- Header：工作空间色块 + 名称 + 副标题 `Personal · local`；右侧 `···` 打开项目设置；右侧 chevron 打开工作空间切换菜单（列出全部工作空间 + 新建）。
- Search：`Search requests and flows` + `⌘K` 提示；输入即时过滤树（匹配请求名、URL、目录名、流程名；大小写不敏感）。Esc 清空。搜索结果平铺展示，带路径面包屑；请求行显示 method 徽标，流程行显示流程图标。隐藏目录中的请求和流程同样会被搜索到。
- Segmented：Collections / History。切换只改变侧栏内容，不改变主区。
- Tree（flex 1，可滚动）：
  - Collections 根标签 + 计数。
  - Collection 行（图标、名称、请求数、hover `···`）。
  - Folder 行（缩进 16、chevron、文件夹图标、名称、子项数）。
  - Request 行（缩进 32、method 徽标 32px、名称、hover `···`）；选中态：渐变底 + 左侧发光条；点击打开标签。
  - 折叠状态保存在组件内存（按 workspace id），不要求落盘。
- Footer：
  - Environment chip：当前环境名 + `N vars` + 绿点 + chevron；点击弹环境菜单（切换 active；Manage environments → 打开项目设置 Environments）。
  - 版本历史入口在底部状态栏，显示当前工作区的变更数；侧栏不再单独显示 Git 分支。
- 宽度拖拽：右边缘 3px 命中区；拖动更新 store.config.ui.sidebarWidth（防抖 patch）；双击恢复 284。

### 3.2 树操作

- 新建：Collection（侧栏 `+` 或空状态按钮）弹出名称 Dialog，输入名称并确认后创建（名称为空时不可确认）；Folder / Request（collection/folder 右键菜单或 hover `···`）直接创建后自动展开父级、进入内联重命名（request 可直接打开）。
- 重命名：双击名称或右键 Rename → 行内 input；Enter 提交，Esc 取消；空名不提交。调用 `renameNode`。
- 复制：请求右键 Duplicate → 在原请求正下方创建内容完整的副本（新 id，名称“原名 副本”，重名递增“（2）”），创建后自动打开副本；调用 `duplicateNode` → `duplicate_request`。
- 删除：右键 Delete → 确认弹窗（共享 ConfirmDialog）；调用 `deleteNode`；若删除的是打开中的请求，closeTabs 由 store 处理。
- 拖拽：
  - 使用 HTML5 drag events（draggable rows）。
  - 可放置目标：collection / folder 行（移入末尾）、同级行之间（排序，v1 简化为移到末尾）。
  - 视觉：拖拽行 40% 透明；目标行 accent 内描边；禁止拖入 request。
  - 放下后调用 store.moveNode；失败 toast 并刷新树。
- 右键菜单：New request / New folder / New flow（collection/folder）、Hide requests / Show requests（仅 folder，隐藏该目录及子目录中的请求节点，只保留流程与子目录）、Rename、Move to、Duplicate（仅请求）、View version history（仅请求）、Delete；菜单使用共享 ContextMenu 组件，键盘 Esc 关闭。Reveal in Finder 不做。
- 隐藏接口用例：隐藏状态是本地视图偏好，按工作区存于 `config.yaml` 的 `ui.hiddenCaseFolderIds`，不写入 `folder.yaml`、不进入 Git。存在隐藏请求的容器行（含上级集合/目录）常驻显示眼睛关闭图标锚点，折叠时仍可见；展开后底部显示“已隐藏 N 个接口用例 · 显示”。隐藏目录只影响树视图展示，搜索/命令面板仍可找到并打开隐藏目录中的请求和流程；已打开标签不受影响；在隐藏目录中新建请求会自动恢复显示。
- 搜索：过滤时隐藏非匹配父级但仍显示匹配路径；无结果空状态；目录命中时其下所有请求与流程都会出现在结果里。
- 键盘：↑↓ 移动选中项（可选，尽力），Enter 打开，F2 重命名（可选）。

### 3.3 History

- 列表按时间倒序：method 徽标、URL（单行省略）、状态码、耗时、相对时间。
- 点击打开只读快照标签：不定位、不修改原接口用例；同一历史已打开时聚焦已有标签。没有快照的旧记录提示不可用。
- 已打开的记录高亮显示；hover 显示“在新标签打开”箭头。
- 顶部：`Recent` 标签 + `Clear` 按钮（确认）；清除历史会同时关闭所有快照标签并删除磁盘快照。
- 空状态：时钟图标 + “No requests yet — send one to see it here.”
- 历史条数按 `history.limit` 截断、快照总量 500MB 上限均由后端保证。

## 4. 状态来源

只通过 store：
- `config`（sidebarWidth、ui.lastCollectionId、theme）
- `workspaces`、`data.tree`、`data.environments`、`data.workspace.activeEnvironmentId`
- `tabs`、`activeTabId`
- `versionChanges`（`store.refreshGit()`）
- actions：`switchWorkspace`、`createWorkspace`、`renameWorkspace`、`deleteWorkspace`、`createNode`、`renameNode`、`deleteNode`、`moveNode`、`openRequest`、`setActiveWorkspace`、`setActiveEnvironment`、`openWorkspaceSettings`、`openSystemSettings`、`toast`、`confirm`。

不要直接 `invoke`；不要修改 store/type 文件。

## 5. 样式与动效

- Rail 玻璃：`backdrop-filter: blur(38px) saturate(1.7)`，深色 rgba(255,255,255,.06)，浅色 rgba(255,255,255,.6)。
- Sidebar：玻璃 30px；与 main 之间 1px 发丝线。
- 树行高 29–30px；选中渐变 `rgba(accent1,.22) → transparent`；左侧 2px 光条。
- 展开/折叠：grid-template-rows 或 height 动画 180ms；reduce motion 直接切换。
- 方法徽标颜色使用 `--method-get/post/put/patch/delete` token。
- 滚动区使用 mask-image 顶部/底部渐隐（可选）。
- 侧栏 hover 才显示 `···`；键盘 focus 时也显示。

## 6. 验收

- 三个工作空间可创建、切换、重命名、删除（最后一个不可删，有提示）。
- 集合/目录/请求的增删改查与磁盘一致；刷新（bootstrap）后保持。
- 搜索、历史、环境切换正常。
- 拖拽移动请求到目录、失败路径有提示；不出现丢失或重复。
- 最小/最大宽度拖拽正常，布局不破。
- 深/浅主题、5 套 accent 下均正常。
- 无控制台错误；所有按钮有可访问名称。