# 模块 03 · Git 版本管理

**文件**：`src-tauri/src/version.rs`、`src-tauri/src/git.rs`、`src/components/version/`、`src/components/settings/WorkspaceSettings.tsx`
**依赖**：`models.rs`、`state.rs`、storage 的工作区目录

## 1. 模型

每个工作区是一个独立的 Git 仓库：

```
~/.yame/
  config.yaml
  workspaces/<slug>/
    .git/                    # 该工作区独享
    workspace.yaml
    tree/…                   # 根级文件夹；每个文件夹目录有 folder.yaml
    environments/…
    history.yaml             # ignored
    .secrets.yaml            # ignored
```

- 仓库根目录就是工作区目录，`git` 命令的路径都是工作区相对路径。
- 历史、提交、远端、备份、更新、恢复全部只作用于当前工作区。
- `~/.yame` 本身不是 Git 仓库。
- 旧的单仓库模型（`~/.yame/.git`）在升级后的第一次启动时删除，旧历史不做迁移。

## 2. 初始化

启动时 `git::ensure_repo(state)` 遍历 `storage::list_workspaces`，对每个工作区执行 `ensure_workspace_repo`：

- 没有 `.git` 时执行 `git init -b main`；之后可以在版本中心切换或新建分支。
- 确保 `.gitignore` 包含 `**/.secrets.yaml`、`**/history.yaml`、`**/snapshots/`、`/config.yaml`、`*.tmp`、`.DS_Store`。
- 本地没有 `user.name` / `user.email` 时写入仓库级 fallback：`Yame` / `yame@localhost`。
- 仓库没有任何提交时创建初始提交 `chore: initialize Yame workspace`。
- 所有命令使用 `Command::arg`，不经过 shell。

所有工作区仓库初始化成功后，删除旧的 `~/.yame/.git`；任何一个工作区初始化失败则保留旧仓库并记录错误。

应用运行期间新建的工作区没有仓库时，第一次版本操作会通过 `ensure_ready` 惰性初始化，不需要重启。

## 3. 快照

快照是手动操作，写入磁盘不会自动提交。

- `version_commit(workspaceId, message, force)`：`git add -A` 后提交当前工作区；message 为空时使用 `保存快照`。
- 提交前执行敏感值检测；命中时返回 `blocked` 和 findings，用户可以选择仍然提交。
- 没有变更时返回 `committed: false`，不产生空提交。
- `version_snapshots(workspaceId, limit, path)`：读取当前仓库的 `git log`；`path` 是工作区相对路径，传入时使用 `--follow` 查看单个接口或流程的历史。
- 历史不跨工作区，A 工作区的快照永远不会出现在 B 工作区。

## 4. 变更与 diff

- `version_changes(workspaceId)`：当前工作区 vs `HEAD` 的变更，映射为请求、流程、文件夹、环境和项目设置实体。`ChangeEntity.level` 为 `request | flow | folder | project`：流程文件是独立实体（`id` 为 `flow:<路径>`），不与文件夹聚合；环境文件与 `workspace.yaml` 都归 `project`（前者 `detail: "environment"`），`container` 里放父文件夹的显示名（根级为 `null`）。`detail` 不再有 `"folder"` 这个取值。
- 流程的标识就是文件路径，所以重命名/移动不产生 `ren` 实体：`split_flow_renames()` 把 Git 的改名拆成旧路径的 `del` 加新路径的 `add`（已知限制）。改名后旧路径不再存在于树中，历史只能从新路径打开。
- 整块删除只报一次：`version.rs::finalize()` 先算出同一次提交里被整体删掉的文件夹目录，把其中的请求、流程与子文件夹折叠进该文件夹实体的 `cascade`，不再逐条列出。
- `version_sensitive(workspaceId)`：扫描当前工作区的请求认证、请求头和环境变量。
- `version_entity_diff(workspaceId, entityId, hash?)`：字段级 diff；无 `hash` 时对比工作区与 `HEAD`，有 `hash` 时对比该快照与其父提交。请求、环境、文件夹、项目设置按字段展开，流程文件按整文件行差异展开（`文件内容`）。
- 敏感字段在 diff 中显示为 `••••`；模板值（包含 `{{`）不当作明文密钥。

## 5. 恢复

- `version_restore_preview(workspaceId, hash)`：列出该快照会恢复的实体和敏感值告警。
- `version_restore(workspaceId, hash, force)`：恢复整个工作区。恢复前先提交当前状态（`恢复前自动保存`），再 `git checkout <hash> -- .`，最后提交 `恢复至 <short>`。
- `version_restore_file(workspaceId, hash, sourcePath, targetPath, force)`：只恢复一个请求或环境文件。`sourcePath` 是快照内的工作区相对路径，`targetPath` 是当前路径；请求被重命名或移动后，内容写回当前路径，不重建旧路径。
- 恢复不会改写历史，每次恢复都会生成新快照；`backupCommit` 用于撤销。
- `.secrets.yaml`、`history.yaml`、`snapshots/` 不参与恢复。

## 6. 分支

每个工作区仓库可以有多个分支，分支只影响当前工作区。

- `version_branches(workspaceId)`：返回本地分支和已 fetch 的远端分支；当前分支标记为 `current`，远端分支标记为 `remote`。
- `version_switch_branch(workspaceId, branch, force)`：
  - 用 `git check-ref-format --branch` 校验名称。
  - 工作区有未提交更改时先扫描敏感值；命中且未 `force` 时返回 `blocked`，前端弹敏感值确认。
  - 自动保存当前状态（提交 `切换分支前自动保存`），确保工作区干净。
  - 本地已有目标分支：`git switch <branch>`。
  - 只有远端跟踪分支：`git switch -c <branch> --track <remote>/<branch>`。
  - 两边都没有：从当前 `HEAD` 创建新分支，`git switch -c <branch>`。
- 不做 merge、rebase 或冲突处理；Git 拒绝切换时把错误原样返回，工作区不变。
- 切换后，分支、upstream、历史、快照、恢复、备份和获取更新都自动跟随新分支。
- `history.yaml`、`snapshots/`、`.secrets.yaml` 是 ignored 文件，不随分支切换；请求历史、响应快照和敏感值仍是工作区级共享。
- 切换分支不会改变其他工作区。

## 7. 远端与备份

远端按工作区配置，不再有仓库级远端。

- `version_remote_status(workspaceId)`：读取当前仓库的 remote、URL、分支、upstream、ahead/behind、上次备份时间（`.git/yame-last-backup`）。
- `version_set_remote(workspaceId, url)`：写入当前仓库的 `origin`，清空旧的 remote-tracking ref 和上次备份标记。
- `version_push(workspaceId)`：先 `git fetch --prune`，远端领先时返回 `behind` 并阻止推送；首次推送使用 `-u`；成功后写入上次备份时间。
- 没有多工作区确认：推送只涉及当前工作区仓库，其他工作区不会被上传。

## 8. 获取远端更新

- `version_update_preview(workspaceId)`：`fetch` 后比较 `HEAD..upstream`，返回可应用的实体和冲突项；所有路径都是工作区相对路径。
- `version_apply_update(workspaceId, resolutions)`：先自动保存当前工作区（有敏感值时阻止），确认工作区干净后 `merge --no-commit --no-ff`；冲突按实体选择 `mine` / `theirs` / `merge`，最后提交 `获取远端更新`。
- 更新只合并当前工作区仓库，不触碰其他工作区。

## 9. CLI

`yame-cli git status` / `git commit [-m msg]` 使用当前选中的工作区（`--workspace`，否则活动工作区）对应的仓库。CLI 不再有数据目录级 Git 命令。

## 10. 设置入口

- Git 设置只在**项目设置 → 版本控制**中：上方卡片打开版本中心，下方「远程仓库」显示当前工作区的远端地址，未配置时可直接填写，修改后立即生效。
- 更换地址只更新当前工作区仓库的 `origin`，并清空本地跟踪引用与上次备份标记；远端已有历史不受影响。
- 系统设置不再有 Git 页面。
- 版本中心的备份弹层只显示当前工作区的名称、远端、上次备份和待备份快照数。

## 11. 边界

- 工作区重命名会连同 `.git` 一起移动，历史跟随工作区。
- 删除工作区会删除目录及其 `.git`，历史随之删除；这是工作区隔离的代价。
- `.secrets.yaml` 不进入任何仓库。
- 所有 Git 操作限制在当前工作区目录内；路径校验拒绝绝对路径、`..`、非 YAML 文件以及 `.secrets.yaml` / `history.yaml`。
- 没有自动提交；快照只能由用户手动创建。

## 12. 验收

- 首次启动后每个工作区目录都有自己的 `.git` 和初始提交，`~/.yame/.git` 不存在。
- 在 A 工作区保存快照、备份、恢复、获取更新，B 工作区的仓库和远端不受影响。
- 单个接口可以被单独恢复，其他文件不变。
- 远端落后时推送被阻止并提示先获取更新。
- 敏感值在保存、恢复和分支切换前被检测并可强制继续。
- 分支切换后工作区、历史和远端跟随新分支；未提交更改自动保存；远端分支会创建本地跟踪分支。
- `cargo test` 覆盖工作区隔离、分支创建/切换/跟踪、远端 fetch/behind、冲突处理、单文件恢复与仓库初始化。