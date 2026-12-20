# 模块 03 · Git 版本管理

> **当前实现（2026-12）**：本模块已按「手动快照」模型重做，以下旧描述中关于自动提交的部分不再生效。
>
> - 关闭了 2 秒自动提交；写入磁盘仍会自动保存，但不会自动生成快照。
> - 快照提交按工作区路径范围执行（`git add/commit -- workspaces/<slug>`），不再全仓提交。
> - 变更、历史、恢复都按工作区过滤；恢复只替换该工作区的已跟踪文件，保留 `.secrets.yaml`、`history.yaml`、`snapshots/`。
> - 敏感值检测在保存快照前执行：命中时返回告警，用户可强制保存。
> - 推送是仓库级操作；仓库包含多个工作区时，前端先列出工作区清单并确认。
> - 获取更新执行仓库级合并（fetch + merge），冲突按实体让用户选择保留本地 / 使用远端 / 合并。
> - `.gitignore` 增加 `**/history.yaml`、`**/snapshots/` 与 `/config.yaml`。
>
> 新的实现主要位于 `src-tauri/src/version.rs` 与 `src/components/version/`。

**Owner**：Rust 子 agent C
**文件**：`src-tauri/src/git.rs`、`src-tauri/src/commands/git.rs`
**依赖**：`models.rs`、`state.rs`、storage 的根路径（冻结接口）

## 1. 职责

把 `~/.yame` 变成一个可用的 Git 仓库：初始化、状态、历史、提交、自动提交。调用系统 `git` CLI，不依赖 libgit2。

## 2. 初始化

`bootstrap` 后调用 `ensure_repo()`：
- 检测 `git --version`；不可用则所有 Git 功能降级（`available:false`），不阻塞应用。
- 根目录无 `.git` 时 `git init -b main`。
- 确保 `.gitignore` 含 `**/.secrets.yaml`、`*.tmp`、`.DS_Store`。
- 若本地无 `user.name` / `user.email`，设置仓库级 fallback：`Yame` / `yame@localhost`（只写本地 config）。
- 若仓库无任何 commit，创建初始提交 `chore: initialize Yame workspace`（autoCommit 开启时）。
- 所有命令使用 `--no-pager`，工作目录固定为 `~/.yame`。

## 3. 命令

### git_status

```ts
interface GitStatus {
  available: boolean;
  initialized: boolean;
  branch: string | null;
  changes: { path: string; status: string; staged: boolean }[];
  clean: boolean;
  ahead: number; behind: number;
  lastCommit: { hash; subject; author; date } | null;
  error: string | null;
}
```

- 使用 `git status --porcelain=v2 --branch`（解析 `# branch.ab +N -M`）或组合：
  - `git rev-parse --abbrev-ref HEAD`
  - `git status --porcelain=v1`
  - `git log -1 --pretty=format:%h%x1f%s%x1f%an%x1f%ar`
- 状态码映射：`M` modified、`A` added、`D` deleted、`R` renamed、`??` untracked。
- staged 判定：XY 中 X 非空格 / `??` 视为未暂存。
- 不显示 `.secrets.yaml`（被 ignore，天然不出现）。
- 错误（无 git、无 repo）不抛 panic；用 `available/initialized/false` + `error`。

### git_log(limit = 30)

`git log -n <limit> --pretty=format:%h%x1f%an%x1f%ar%x1f%s%x1e`，返回 `GitCommit[]`。
空仓库返回 `[]`。

### git_commit(message)

- `git add -A`
- 暂存区无变更时返回 `{committed:false, message:"没有需要提交的更改"}`。
- `git commit -m <message>`（message 为空用 `chore: update workspace`）。
- 返回 `{committed:true, commit:<GitCommit>}`。
- 并发提交：用一个异步 Mutex 串行化；提交失败返回可读错误。

## 4. 自动提交

- 读取 `config.git.autoCommit`。
- storage 的每个写命令完成后调用 `schedule_auto_commit(state, summary)`（在主控的 command wrapper 中统一调用，避免每个模块重复）。**如果主控未接线，git 模块提供公开函数，子 agent 不直接改 lib.rs。**
- 实现：
  - `AtomicU64 generation` 自增；`tokio::spawn` sleep 2000ms，若 generation 未变则执行。
  - 执行前检查 autoCommit；`git add -A` 后 `git diff --cached --quiet`，无变更跳过。
  - commit message：`yame: <summary>`（summary 例如 `update request "Get users"`），截断 72 字符。
  - 不允许自动提交失败阻塞 UI；错误写日志（`eprintln!`）并更新最近错误状态供设置页显示（可选）。
- 用户关闭 autoCommit 后，不再调度新任务；已排队任务检查配置后跳过。
- 手动提交不受 autoCommit 影响。

## 5. 安全与边界

- 所有路径固定在 `~/.yame`；不执行用户输入拼进 shell 的命令（用 `Command::arg`）。
- 不执行 `git reset --hard`、`git clean` 等破坏性操作。
- 文件路径含空格 / 中文时正常。
- 仓库很大时 status/log 仍需在 1s 内返回（限制 log 30 条）。

## 6. 前端展示（供模块 08 使用）

- 项目设置 → Version control：当前分支、状态（clean / N 个变更）、自动提交开关、最近提交列表、提交信息输入 + Commit 按钮、Open in Git / Reveal 数据目录。
- 左栏 git chip：branch + clean/变更数；点击打开项目设置 Version control。
- 自动提交失败要能通过 `git_status.lastError` 展示（可选字段，若无则使用 error）。

## 7. 验收

- 首次启动自动 init + 初始 commit；`git log` 可见。
- 修改请求 2s 后自动产生 commit；关闭 autoCommit 后不再产生。
- 手动提交空变更提示；有变更成功。
- 无 git 环境（PATH 移除）时应用正常启动，设置页显示不可用。
- 单元测试：porcelain 解析、ahead/behind 解析、message 截断。
- `cargo check` 通过。