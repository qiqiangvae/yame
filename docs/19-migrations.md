# 模块 19 · 历史迁移与兼容逻辑清单

本文件登记所有为兼容旧版本数据/安装方式而存在的代码，用来回答两个问题：

1. 哪些逻辑是一次性迁移，未来可以删？
2. 哪些只是缺省值/健壮性处理，应该长期保留？

**维护约定**：新增迁移逻辑时，必须在 §1 登记一行（内容、引入、位置、触发与行为、移除条件）；移除迁移时，同步删除对应测试、fixture 和文档说明，并删掉本文件的对应条目。

## 1. 一次性迁移（有明确移除条件）

| 编号 | 迁移内容 | 引入 | 位置 | 触发与行为 | 移除条件 |
| --- | --- | --- | --- | --- | --- |
| M1 | 当前环境 `activeEnvironmentId` 从 `workspace.yaml` 迁到 `config.yaml` 的 `ui.activeEnvironmentIds` | `e88da3b`（v0.6.1，2026-12-26） | `src-tauri/src/storage.rs`：`WorkspaceFile.active_environment_id`、`bootstrap` 迁移循环、`active_environment_for_ids`、`delete_environment` | `bootstrap` 时若 config 没有该工作区条目、而 `workspace.yaml` 有旧字段：写入 `config.yaml`，并重写 `workspace.yaml` 去掉旧字段（`skip_serializing` 保证后续不再写出）。`delete_environment` 仍会读一次旧字段兜底 | 发布后经过 1–2 个小版本，确认不会再有旧版本直接升级 |
| M2 | 旧 `agent.skillsDir` 默认值 `~/agents/skills` → `~/.agents/skills` | `e8451e7`（2026-12-22） | `src-tauri/src/storage.rs::load_config` | 加载 `config.yaml` 时若 `agent/skillsDir` 精确等于旧默认值，原地改写为新默认值；用户自定义路径不动 | 不再有旧版本直接升级 |
| M3 | 旧工作区缺少 `color` 字段时按 rail 顺序补色 | `78568f7`（2026-12-20） | `src-tauri/src/storage.rs::bootstrap` 颜色补齐循环 | 启动时发现 `workspace.yaml` 的 `color` 为空，按当前排序位置写入调色板颜色 | 所有现存工作区都有颜色且无旧版本直接升级；删除前确认前端对空 `color` 有回退 |
| M4 | 删除旧的单仓库模型 `~/.yame/.git` | `117db4c`（2026-12-20） | `src-tauri/src/git.rs::ensure_repo` / `remove_legacy_repo` | 启动时每个工作区仓库初始化成功后，发现数据根目录有 `.git` 就删除；旧历史不做迁移（见 `docs/03-git.md`） | 不再有旧版本直接升级 |
| M5 | 旧 CLI 软链安装方式迁移为启动脚本 | `054e946` / `1265dea`（2026-12-19） | `src-tauri/src/agent.rs::install_cli_at` / `uninstall_cli_at` 的 symlink 分支 | 用户在设置里安装/更新 CLI 时遇到 `~/.local/bin/yame-cli` 是软链：删除软链并写入启动脚本；卸载时删除软链 | 旧软链安装方式基本不存在；注意删除后安装遇到软链会落入“不是普通文件”错误，需先确认或改为明确提示 |
| M6 | 旧请求文件残留的 `updatedAt` 字段 | `4ec260e`（2026-12-22） | `src-tauri/src/storage.rs::committed_request_text` | 保存请求时，把 HEAD 文本去掉 `updatedAt` 后与当前内容比较；若等价则直接保留 HEAD 原文，避免 Git 出现“只删除 updatedAt”的脏 diff | 所有工作区 HEAD 不再包含带 `updatedAt` 的请求文件；老仓库/老快照可能长期存在，保留成本低 |
| M7 | 集合 / 文件夹合并为单一「文件夹」层（磁盘布局 + id 前缀 + 配置键） | `collection-folder-assets-images-2024-banner-cms` 分支（基于 v0.7.1） | `scripts/migrate-tree-layout.mjs`；拒绝旧布局的守卫在 `src-tauri/src/storage.rs::check_legacy_layout` | 见下方专节 | 不再有旧版本直接升级；届时连同 `check_legacy_layout`、`LEGACY_COLLECTIONS_DIR` / `LEGACY_COLLECTION_META` 常量与 `storage::tests::an_old_layout_is_refused_with_the_migration_script` 一起删 |

### M7 · 集合 / 文件夹合并

旧布局（`collections/` 还存在的版本）有四个可识别特征：

| 特征 | 旧 | 新 |
| --- | --- | --- |
| 根级容器目录 | `workspaces/<ws>/collections/<slug>/` | `workspaces/<ws>/tree/<slug>/` |
| 容器 meta 文件 | `collections/<slug>/collection.yaml`；嵌套层才是 `folder.yaml` | 任意层级的文件夹都只有 `folder.yaml` |
| 容器 id 前缀 | 根级 `col_*`，嵌套 `dir_*` | 一律 `dir_*` |
| 配置键 | `ui.lastCollectionId` | `ui.lastFolderId` |

迁移脚本 `scripts/migrate-tree-layout.mjs` 对每个工作区依次执行：

1. `git mv collections tree`（工作区自带仓库，重命名进历史；不是仓库时退化为普通 rename）。
2. 每个含 `collection.yaml` 的目录 `git mv collection.yaml folder.yaml`；已有 `folder.yaml` 时报错交人工处理。
3. `tree/` 下所有 YAML 的 `id: col_*` 改写成 `id: dir_*`（只匹配 `id:` 行，避免碰到名称与 URL）。
4. `config.yaml`：`ui.lastCollectionId` → `ui.lastFolderId`，并把 `ui.treeExpanded` / `ui.hiddenCaseFolderIds` 里的 `col_` id 键同步改写。
5. 校验：迁移前后 `yame-cli ls -r --json` 的路径集合与请求数必须一致（脚本最后会再扫一遍残留，发现 `collections/` 或 `collection.yaml` 就以非 0 退出）。

用法：`node scripts/migrate-tree-layout.mjs [--home DIR] [--dry-run]`；脚本幂等，重跑找不到可迁移内容就直接成功退出。迁移必须在启动新版本之前完成。

**不做兼容读取**：`storage::check_legacy_layout` 在 `bootstrap` 扫描每个工作区前执行，发现 `collections/` 或任何 `collection.yaml` 就返回错误、指明该跑哪个脚本，而不是把工作区当空树读。代价是升级必须执行迁移，收益是磁盘上只有一种合法结构、读取路径没有 `if legacy` 分支。测试用的临时工作区副本不必迁移，直接重建即可。

因这次合并而**失效**、已从代码与本文 §1/§2 删掉的兼容条目：

- `FolderDoc` 与「集合 meta / 文件夹 meta 两份读法」的兜底 —— 现在只有 `ContainerFile` + `folder.yaml` 一份。
- `CollectionFile` 结构、`scan_collections()` 的根级扫描、`reorder_collections()` 的根级重排 —— 根级与内层共用同一套递归与 `reorder_children`。
- 版本历史里「`level == "collection"` 且无父集合」判定整块删除的分支 —— 换成 `finalize()` 基于 `container_dir` 与「该目录下是否还有存活节点」的判定。
- 旧 `ui.lastCollectionId` 缺失时回退到「第一个集合」的前端兜底 —— 键本身已改名，`lastFolderId` 失效时回退到第一个根级文件夹。

### 移除 M1 的检查清单

- 删除 `WorkspaceFile.active_environment_id` 字段及 `#[serde(skip_serializing)]`
- 删除 `bootstrap` 里的迁移循环
- 删除 `active_environment_for_ids` 的 `legacy` 参数，简化为只读 `config.ui.active_environment_ids`
- 删除 `delete_environment` 里读取旧 `workspace.yaml` 字段的兜底
- 删除测试 `storage::tests::legacy_workspace_active_environment_migrates_to_config`
- 删除 `docs/01-storage.md` 中“旧版本 `workspace.yaml` 里的 `activeEnvironmentId` 仅作兼容读取……”的说明

### 移除 M2 的检查清单

- 删除 `load_config` 里的旧路径判断与原地改写
- 删除测试 `storage::tests::legacy_default_skills_dir_is_migrated`

### 移除 M3 的检查清单

- 删除 `bootstrap` 里的颜色补齐循环
- 删除测试 `storage::tests::bootstrap_assigns_colors_to_legacy_workspaces`

### 移除 M4 的检查清单

- 删除 `git::remove_legacy_repo` 及 `ensure_repo` 中的调用
- 删除测试 `git::tests::initializes_each_workspace_and_removes_the_legacy_root_repository`
- 删除 `docs/03-git.md` 中关于删除旧 `~/.yame/.git` 的说明

### 移除 M5 的检查清单

- 删除 `install_cli_at` / `uninstall_cli_at` 中的 symlink 分支
- 更新 `docs/08-settings-environments.md`、`docs/14-cli.md` 中“旧软链会迁移为脚本”的说明

### 移除 M6 的检查清单

- 删除 `committed_request_text` 中对 `updatedAt` 的处理（以及函数本身，若不再需要“恢复为 HEAD 原文”的行为）
- 删除测试 `storage::tests::reverting_request_to_committed_content_clears_git_diff`

### 移除 M7 的检查清单

- 删除 `storage.rs::check_legacy_layout` 及其在 `bootstrap` / `scan_tree` 中的调用点
- 删除 `LEGACY_COLLECTIONS_DIR` / `LEGACY_COLLECTION_META` 两个常量
- 删除测试 `storage::tests::an_old_layout_is_refused_with_the_migration_script`
- 删除 `scripts/migrate-tree-layout.mjs`，以及本文档 §1 的 M7 条目与专节
- 更新 `docs/01-storage.md` §2 里「旧布局不再读取」的说明

## 2. 长期保留的缺省兼容（不是迁移，不要删）

这些逻辑处理“字段缺失/未知字段/自愈初始化”，新旧文件都可能出现，不是一次性迁移：

- **config.yaml 缺省字段**：`models.rs` 的 `#[serde(default)]` 默认值（`language`、`appIcon`、`theme.background`、`backgroundScrim`、`backgroundBlur`、`ui.*` 等）；`load_config` 与 `default_config_value` 深合并默认值；测试 `models::config_tests::legacy_config_without_*`。新增配置字段时继续沿用。
- **config.yaml 未知字段保留**：`patch_config` 与 `write_config_file` 通过 `deep_merge` 保留未知键，向前兼容；`write_config_file` 对 `ui.activeEnvironmentIds` 整表覆盖，保证删除条目能落盘。
- **文件夹/请求/流程/环境文件缺省字段**：`read_yaml_or_default` + 各 `normalize_*`（`normalize_request`、`normalize_hooks`、`normalize_assertions`、`normalize_body_type`、`normalize_auth_type`、`OAuth2Config::normalized`）；`FolderNode.description` 是所有文件夹的可选字段，缺省按空串读取；旧请求文件缺少 `assertions` / `hooks` / `disabledGlobalHookIds` 按空数组读取（见 `docs/17-assertions.md`）。旧请求缺少 `auth.oauth2` 时由 serde default 补齐默认 OAuth 2.0 配置，默认段不序列化回写；前端由 `src/lib/auth.ts::normalizeAuthConfig` 归一化。`OAuth2Config` 新增的 4 个响应字段路径默认空串，旧文件无需迁移；旧钩子缺少 `oauth2` / `variable` 时按默认值读取，非 `oauth` 钩子的默认 `oauth2` 不写回。
- **YAML 未知字段忽略**：serde 反序列化默认忽略未知字段，因此历史提交/旧文件里的 `updatedAt`、旧 `activeEnvironmentId` 不会报错；这是 serde 行为，无独立代码可删。
- **前端缺省兜底**：`src/store.ts::boot` 对 `boot.config` 缺失的 `language`、`appIcon`、`updates`、`agent` 做默认值兜底；`src/dev/mockBackend.ts` 对旧 fixture 补 `hooks` / `history.hasSnapshot`；`src/i18n/index.ts` 首次渲染前从 `localStorage` 读取语言（config 加载后以 config 为准）。
- **Git 仓库自愈**：`git.rs::ensure_workspace_repo` 每次启动补齐 `.gitignore` 必需条目（`GITIGNORE_ENTRIES`）、缺省 `user.name` / `user.email`、无提交时创建初始提交；`ensure_repo` 对每个工作区重复执行是幂等的。
- **手工文件兜底**：`storage.rs` 对缺少 `id` / `name` 的文件夹、请求、流程生成稳定 fallback（`fallback_id` 按 `dir_` / `req_` / `flow_` 前缀由相对路径派生，另有 `request_name_from_path` 等），避免手工创建或损坏文件导致整棵树读取失败。
