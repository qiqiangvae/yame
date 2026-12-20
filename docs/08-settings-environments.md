# 模块 08 · 系统设置、项目设置与环境管理

**Owner**：前端子 agent H
**文件**：`src/components/settings/*`、`src/styles/settings.css`
**冻结**：store / types / api / ui primitives / App.tsx

## 1. 职责

两套设置界面：

1. **系统设置**（⌘, / 左下齿轮 / 命令面板）：General、Appearance、Requests、Git、Agent、Shortcuts、About。
2. **项目设置**（工作空间 `···` / 环境 chip Manage / Git chip）：General、Environments、Import、Version control、Danger zone。

两套均为居中玻璃窗口 / Sheet，覆盖在应用上；点击遮罩或 Esc 关闭；打开时焦点进入，关闭后恢复。样式参照 `prototype/index.html` 的 `.settings-window` 与 `.project-sheet`。

## 2. 系统设置

窗口 862×612（小屏可 90vw/90vh），左侧分类 224px，右侧内容滚动。
所有配置修改立即写 store（乐观更新），`patch_config` 防抖 250ms；底部显示 “Changes saved automatically”。

### General
- Start up：`Reopen last workspace` / `Open a specific workspace`（select）；对应 config.ui / future `startup`；v1 固定恢复上次，可用 toggle 控件展示。
- Data folder：`~/.yame` 路径（mono）+ Reveal in Finder（opener plugin）。
- Default request timeout? 放到 Requests 页。
- Git repository status 摘要（branch、clean/changes）+ 打开 Version control。

### Updates
- 检查：启动时与每 6 小时请求 GitHub Releases `latest`，与当前版本比较；只有存在匹配当前架构（aarch64 / x86_64 / universal）的 `.dmg` 时才视为可用。
- 设置：本页提供 `自动下载更新`（`config.updates.autoDownload`，默认关闭）、当前版本、状态与手动按钮；按钮随状态切换为 `检查更新` / `下载更新` / `安装并重启`。
- 下载：`update_download` 写入 `~/.yame/updates/<version>/`；已下载的安装包在下次启动时仍能被识别。
- 入口：有新版本或安装包已下载时，rail 在收起 / 展开按钮上方显示更新按钮；可更新时点击下载，已下载时点击进入安装确认。
- 安装：`update_install` 挂载 DMG，用 `ditto` 暂存新包并替换当前 `.app`，成功后 `update_restart` 重启；开发态、App Translocation 或只读位置无法替换时，回退为打开 DMG 让用户拖入 Applications。
- 失败：后台检查失败静默；手动检查、下载或安装失败以 toast 提示。

### Appearance
- Theme：System / Light / Dark 三张预览卡（选中 accent 描边 + check）。修改 `config.theme.mode`。
- Accent：Aurora / Mint / Sunset / Rose / Ocean 圆形色板（含选中环）。
- Glass intensity：range 0–100，实时；显示百分比。
- Aurora background toggle；Reduce motion toggle。
- App icon：象牙白 / 青瓷两张预览卡（选中 accent 描边 + check）。修改 `config.appIcon`；切换后立即替换 Dock 图标（`NSApplication.setApplicationIconImage`），Finder 中 `.app` 的图标不变，启动时按配置应用。
- 所有修改即时可见（主题/强调色/玻璃/图标）。

### Requests
- Timeout（秒，数字输入 1–300）。
- Follow redirects toggle；Max redirects（1–50，仅开启时可用）。
- Verify TLS toggle（关闭时显示警告：仅用于本地自签证书）。
- 保存到 `config.request`。

### Git
- Auto-commit toggle（`config.git.autoCommit`）。
- 当前分支、最近状态、最近一次提交。
- 打开数据目录 / 在 Finder 显示。
- 提示：secrets 文件已被忽略。

### Agent
- CLI：`agent_status` 读取 `~/.local/bin/yame-cli` 是否为带生成标记的启动脚本；安装写入 `exec <app>/Contents/MacOS/yame --cli "$@"`，随 app 更新自动同版本。已有普通文件时拒绝覆盖，旧软链会迁移为脚本；DMG / App Translocation 下禁止安装。
- Skill：目录来自 `config.agent.skillsDir`（默认 `~/agents/skills`），输入框可改成 `~/...` 或绝对路径，回车或失焦保存；“默认”恢复默认目录。安装把内置 `SKILL.md` 写到 `<目录>/yame-cli/SKILL.md`，内容与内置版本不同时显示“可更新”。
- 状态：两张卡片分别显示已安装 / 未安装 / 可更新、版本与路径；安装、更新、卸载后立即刷新。PATH 提示只提供可复制的命令，不改 shell 配置。
- 只写当前用户目录，不使用管理员权限。

### Shortcuts
- 只读列表：⌘K、⌘↵、⌘S、⌘T、⌘W、⌘⇧L、⌘,、Esc。
- 分组 General / Requests / Tabs / Appearance；使用 Kbd 组件。

### About
- Yame 0.1.0、Tauri 2、Rust/React 版本（可静态）。
- 数据目录、项目主页占位（不链外网）。
- “All data stays on this Mac.”。

## 3. 项目设置

窗口 884×604；Header：工作空间色块 + 名称 + 路径 + Local pill + 关闭；左 nav 198px；右内容；底部 Saved 状态 + Done。

### General
- Workspace name（input，失焦/Enter 保存，调用 renameWorkspace）。
- 数据路径、创建时间、请求/集合计数（只读）。
- Active environment select（调用 setActiveEnvironment）。
- 删除工作空间入口在 Danger zone。

### Environments（默认选中）
- 环境 tabs：全部环境（名称 + vars 数）+ `+`；当前编辑的环境高亮；右侧 `New environment`。
- 环境卡片：
  - 名称 input（失焦保存）
  - Active pill + 文件路径
  - 变量表：Variable / Value / Secret / On；行内编辑；secret 行 value 掩码，眼睛按钮切换显示；secret 开关切换后把值移入/移出 `.secrets.yaml`（后端处理）。
  - secret 标记按 key 跨环境生效：切换任一环境中的开关，其余含同名 key 的环境同步切换；在已有环境中新增 key 时，若该 key 在别处已标记 secret 则自动继承。secret 标记发生变化（含新建环境）时保存后重新加载整份工作区数据，其他环境立即反映；仅改值时只本地更新当前环境。
  - Add variable；行删除按钮（hover）。
  - 所有修改防抖 600ms 调用 `saveEnvironment`；新环境首次创建后替换临时 id。
  - 删除环境按钮（确认，若为 active 提示将切换）。
- Resolved preview：使用当前 active env + 示例 `{{baseUrl}}` 显示解析结果（可静态示例，或读取最后一个请求的真实 URL；优先真实请求）。
- 环境切换（active）即时影响请求发送与 URL 解析。

### Import
- 选择 Apifox / Postman v2.1 / OpenAPI 3 / Swagger 2.0 导出文件（`.json` / `.yaml` / `.yml`），后端自动识别格式。
- 选中后显示文件名，可重新选择；点击 `Import` 后集合、目录、请求与环境写入当前工作区。
- 完成后就地显示请求 / 目录 / 环境数量；失败就地显示错误，不写入部分数据（解析先于写盘）。
- 同名集合自动加后缀，不覆盖已有数据。详见 [模块 13 · 导入](13-import.md)。

### Version control
- Git 状态：branch、clean/N changes、ahead/behind。
- 自动提交 toggle（与系统设置共享）。
- 变更列表（文件路径 + 状态 badge）。
- 最近提交列表（hash / subject / author / relative time）。
- Commit message input + `Commit changes` 按钮；成功后刷新 status/log + toast。
- `Open data folder` / `Refresh`。
- Git 不可用/未初始化时显示说明，不崩溃。

### Danger zone
- `Delete workspace` 红色按钮；确认弹窗要求输入工作空间名称（二次确认）；成功切换到下一个工作空间；最后一个工作空间不可删除（按钮禁用 + 说明）。
- 删除后关闭相关标签（store 处理）。

## 4. 状态与动作

通过 store 使用：
- `config`, `patchConfig`
- `workspaces`, `data.workspace`, `data.environments`
- `gitStatus`, `gitLog`, actions: `refreshGit`, `gitCommit`, `renameWorkspace`, `deleteWorkspace`, `saveEnvironment`, `deleteEnvironment`, `setActiveEnvironment`, `importProject`, `toast`, `confirm`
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
- 项目设置 5 个页签可用；创建工作空间/环境、编辑变量、secret 掩码与保存正确；导入成功后树与环境刷新；Git 提交可用。
- 删除工作空间二次确认；最后一个不可删。
- 深/浅主题、最小窗口下布局正常；Esc 关闭、焦点管理正常。
- 无控制台错误。