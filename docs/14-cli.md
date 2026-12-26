# 模块 14 · yame-cli

`yame-cli` 是 Yame 数据的命令行入口：同一份 `~/.yame`（或 `YAME_HOME`）目录，供脚本、CI 和 agent 读写集合、请求、环境、历史、Git 与更新。它不引入第二套存储格式，直接调用 app 使用的 Rust 模块。

## 1. 目标与非目标

**目标**

- 用显示名路径寻址，不要求调用方预先知道 ID。
- 写操作经过 storage 层：ID、slug、重命名、secret 拆分、原子写与 app 完全一致。
- 用当前环境解析 `{{变量}}`、params 与 auth，真实发送请求并写历史。
- 复用 app 的导入、Git 与更新实现，避免行为漂移。
- 所有命令提供 `--json`，作为 agent 的稳定接口。

**非目标**

- 不执行 JavaScript hooks（`pre` / `post` 钩子在渲染进程中运行）；流程运行支持 `extract` / `request` 钩子，`script` 钩子仍需在 app 内运行。
- 不编辑 `config.yaml` 的界面设置；主题、窗口布局等仍由 app 管理。
- 不做多用户或远程协作；`--workspace` 只切换本机工作区。
- 不替代 MCP；CLI 是更轻的进程边界，MCP 可在其上封装。

## 2. 架构

```
yame（唯一可执行文件）
  ├─ argv[0] = yame-cli 或 --cli ──> cli::run_cli()
  └─ 默认 ────────────────────────> Tauri commands
        ├─> storage  ──> ~/.yame YAML
        ├─> http     ──> reqwest
        ├─> git      ──> git CLI
        ├─> importer
        ├─> wire     （变量替换与 wire request）
        └─> update   （GitHub Releases / DMG）
```

- **同一二进制**：CLI 是 `src-tauri/src/cli.rs`，由 `main.rs` 按 `argv[0]` / `--cli` 分发。CLI 与 app 共享同一份存储、HTTP、导入、Git 和更新代码，安装包里只有一个可执行文件；CLI 不额外增加二进制体积。
- **单写者语义**：每个进程内 `storage::fs_lock` 串行化写；跨进程只有原子写（临时文件 + rename）保证文件不写坏，没有跨进程锁。多个写者对同一文件是 last-writer-wins，见 §6。
- **共享 wire 构造**：`wire::build_send_input` 由 CLI 与文件驱动的 e2e 共用；app 自己的 wire 构造在 TypeScript 中，二者保持同一语义。
- **共享更新核心**：`update::{check, download, install}` 由 app 命令与 CLI 共用；Tauri 命令只负责取 `AppHandle` 的版本和状态目录。

## 3. 数据根与工作区

- 根目录：`--home DIR` > `YAME_HOME` > `~/.yame`。
- 启动时调用 `storage::bootstrap`：确保目录、配置与默认工作区存在，并返回工作区列表与 active workspace。
- 工作区选择：`--workspace` 按名称、slug 或 ID 匹配；未指定时用 `config.yaml` 的 `activeWorkspaceId`。
- `ws use` 会写 `config.yaml` 的 `activeWorkspaceId`，与 app 的切换行为一致。
- `ws current` 输出当前生效的工作区；带 `--workspace` 时输出被覆盖后的目标，而不是配置里的 active。

## 4. 节点寻址

路径使用显示名，以 `/` 分隔：

```
Collection
Collection/Folder
Collection/Folder/Request
```

- 不带 `/` 的名称在整棵树内查找；恰好一个匹配时使用，多个匹配报错并列出完整路径。
- 名称区分大小写；文件名（slug）不参与寻址。
- `--json` 输出包含 `id` 与 `relPath`，需要稳定引用时使用它们。
- 集合、文件夹、请求都可以用 `show`；`ls` 只接受容器（根、集合、文件夹）。

## 5. 命令面

| 命令 | 作用 |
| --- | --- |
| `ws list` | 列出工作区，标出 active |
| `ws current` | 输出当前生效的工作区（受 `--workspace` 覆盖） |
| `ws create <name>` | 新建工作区（含默认环境） |
| `ws use <name\|id>` | 设为 active 工作区 |
| `ls [path] [-r]` | 列出根集合或某个容器的子节点；`-r` 递归输出整棵子树 |
| `show <path>` | 输出节点；默认 YAML，`--json` 输出节点 JSON |
| `col create <name>` | 在根创建集合 |
| `folder create <path>` | 创建文件夹，父路径必须存在 |
| `req create <path> [--method M] [--url U]` | 创建请求，可同时写入方法与 URL |
| `req update <path> --patch <json\|@file\|->` | 按 `RequestPatch` 更新请求 |
| `mv <path> <parent-path>` | 移动文件夹或请求到目标容器末尾 |
| `rm <path>` | 删除节点；集合/文件夹递归删除 |
| `run <path> [--env NAME] [--timeout MS] [--no-follow-redirects]` | 解析并发送请求，写历史；`<path>` 是流程时等价于 `flow run` |
| `flow create <parent>/<name> [--steps id,id]` | 在容器下创建流程；步骤接受请求 id 或显示名路径 |
| `flow update <path> --patch <json\|@file\|->` | 按 `FlowPatch` 更新名称与步骤 |
| `flow run <path> [--env NAME] [--timeout MS]` | 顺序执行流程步骤，输出步骤结果与运行期变量 |
| `history [--limit N]` | 最近的请求历史（默认 20） |
| `env list` | 环境列表 |
| `env show <name> [--show-secrets]` | 环境变量；secret 默认显示 `********` |
| `env set <name> KEY=VALUE... [--secret] [--disabled]` | 按 key 更新变量 |
| `import <file>` | Apifox / Postman v2.1 / OpenAPI 3 / Swagger 2.0 |
| `git status` / `git commit [-m msg]` | 当前工作区仓库的 Git 状态与提交 |
| `update check` | 查询 GitHub 最新 Release |
| `update download [version asset-name asset-url]` | 下载匹配架构的 DMG；无参数时先检查 |
| `update install <dmg>` | 挂载并安装 DMG |

### 5.1 请求更新

`--patch` 的 JSON 与 `show --json` 的请求节点同形，只更新提供的字段。典型工作流：

```bash
yame-cli --json show "Demo/Login" | jq '.url = "{{baseUrl}}/v2/login"' > /tmp/patch.json
yame-cli req update "Demo/Login" --patch @/tmp/patch.json
```

`RequestPatch` 支持 `name`、`method`、`url`、`params`、`headers`、`body`、`auth`、`docs`、`hooks`、`assertions`、`disabledGlobalHookIds`。改 `name` 会触发文件重命名；ID 与 `createdAt` 不可变。

### 5.2 run 语义

1. 选择环境：`--env` 按名称或 ID 匹配，否则用 active environment，再退回第一个环境。
2. 收集已启用的变量，对 URL、params、headers、body、auth 做 `{{name}}` 替换；未解析的变量保留原样并在 stderr 列出。
3. 合并 enabled 的 params 与 `apiKey` query 参数；注入 Bearer / Basic / API Key 认证。
4. 通过 `http::execute` 发送；超时取 `--timeout`，否则取 config 的 `request.timeoutMs`，限制在 1–300 秒；`--no-follow-redirects` 覆盖 config 的重定向设置。
5. 无论成功或失败，都写入一条历史与 `snapshots/<hist-id>.json` 快照（URL 用最终 URL）。
6. 响应无传输错误时评估请求的 `assertions`（见 [模块 17 · 断言](17-assertions.md)）；断言 `expected` 只用环境变量插值。有失败断言时命令以非零退出码结束，文本模式在响应后打印断言摘要与每条结果；`--json` 在 `HttpResponse` 顶层字段外增加 `assertions` 数组（未配置时为空数组）。
7. 输出：默认打印状态行与文本 body；二进制响应打印大小与 content-type；`--json` 输出完整 `HttpResponse` 字段。

单请求 `run` 不执行钩子；需要串联多步、执行 `extract` / `request` 钩子，或让断言引用 post extract 变量时用流程（见 5.3）。

### 5.3 流程运行

流程由 `flow create` / `flow update` 维护，步骤保存为 `requestId` 列表。`flow run`（或 `run <flow>`）：

1. 用 `--env` 或活动环境的已启用变量初始化本次运行的内存变量集，不写回环境，结束后丢弃。
2. 逐步执行：`pre` 钩子（全局→请求）→ 发送请求 → `post` 钩子（请求→全局）→ 断言评估；每步是请求自身，含请求的 `disabledGlobalHookIds`。
3. 钩子 `script` 类型报错（无 JS 运行时）；`extract` 支持 `jsonPath` 读响应体和 `header` 读响应头，`request` 调用同工作区请求并提取。
4. 钩子 `warn`（提取未命中）或 `error` 且未设 `continueOnError`、传输失败、请求缺失、任一启用断言 `failed` 都判定该步失败；流程停止，后续步骤记为 `skipped`，命令以非零退出。
5. 不写历史记录。`--json` 输出 `{flowId, flowName, status, steps[], variables}`，每个步骤带 `requestId`、`status`、`response`、`hooks`、`assertions`、`error`、`durationMs`。

### 5.4 环境与 secret

- `env set` 走 `set_environment_variables`，只更新指定的 key，不覆盖其他变量。
- `--secret` 把值写入 `.secrets.yaml`，环境 YAML 中只留空值；secret 标记会按 storage 规则同步到其他含同名 key 的环境。
- `env show` 默认把 secret 值替换为 `********`；`--show-secrets` 才输出真实值。`--json` 同样遵守该规则。

## 6. 一致性与外部变更

### 6.1 写入

- 所有 YAML 写入使用临时文件 + rename 原子替换。
- CLI 的写操作复用 storage 的校验与归一化；直接手改 YAML 会绕过 slug、ID、secret 和排序规则。
- 跨进程没有锁：app 与 CLI 同时写同一文件时后写覆盖先写。这是单机单用户的取舍；原子写保证不会出现半写文件。

### 6.2 app 侧文件监听

app 启动后由 `watcher.rs` 递归监听数据根，外部写入触发前端重载：

- 过滤：只关心 `workspaces/` 与 `config.yaml`；忽略 `.git/`、`updates/` 和 `*.tmp`。
- 去抖：事件后等待 600ms 静默，合并导入等批量写入。
- 自写抑制：`storage::atomic_write` 会记录本进程最后一次写入时间；事件到达时若距该时间不足 1.5 秒则忽略，避免 app 自己的自动保存触发重载。CLI 在另一个进程，不会更新这个时间戳，所以它的写入会正常触发。
- 前端收到 `yame://data-changed` 后调用 `applyExternalChange()`：
  1. `bootstrap()` 取最新的工作区列表与 active 工作区，更新 rail；
  2. active 工作区变化时调用 `switchWorkspace()`，先 `flushSaves()` 再切换；
  3. active 未变化且没有请求处于未保存（`dirty`）或保存中（`saving`）状态时，调用 `reloadWorkspace()` 刷新当前树。

因此 `ws create` 会立即出现在 rail，`ws use` 会让正在运行的 app 跟随切换，切换前先保存本地编辑。工作区未变化时若仍有未保存编辑，只更新 rail，不替换当前数据。

已知限制：CLI 与 app 同时编辑同一请求时仍可能互相覆盖；`config.yaml` 的写入同样是后写覆盖。

## 7. 更新

- 版本源：app 用 `AppHandle::package_info().version`，CLI 用 `CARGO_PKG_VERSION`；两者来自同一 crate 版本。
- 检查：GitHub Releases 列表（`/releases?per_page=100`），按 SemVer 比较 `tag_name`（忽略前导 `v`，支持 `-beta` 等预发布版本）；在已发布且带匹配 DMG 与 `.dmg.sig` 的 Release 中取版本最高者，`draft` 与未签名 Release 跳过。
- 资产选择：优先匹配当前架构（`aarch64` / `arm64`、`x86_64` / `x64` / `amd64`），否则用 `universal` 的 `.dmg`。
- 下载：保存到 `<root>/updates/<version>/<asset>`，同时拉取 `<asset>.sig` 并校验 Ed25519 签名，先写 `.part` 再 rename；已存在但签名无效的会重新下载。
- 安装：校验路径位于 `<root>/updates` 下，再次校验签名，挂载 DMG，把 app bundle 复制到同级暂存目录后替换；失败则回退为打开 DMG 手动拖拽。
- CLI 从 `.app` 内运行时与 app 一样原地替换；从 `target/debug` 等独立路径运行时只打开 DMG。
- 安全边界：资产 URL 必须是 `https://github.com/...`；版本与资产名不能包含路径分隔符或 `..`；安装路径必须 canonicalize 后仍位于 updates 目录；内置 Ed25519 公钥校验 DMG 签名。

## 8. 文件与模块

```
src-tauri/src/cli.rs            CLI 参数解析、路径寻址、输出
src-tauri/src/main.rs           argv[0] / --cli 分发到 CLI 或 Tauri
src-tauri/src/agent.rs          app 内安装 / 卸载 CLI 与 skill
src-tauri/src/commands/agent.rs Tauri 命令与可执行文件定位
src-tauri/src/update.rs         更新检查、下载、DMG 安装（app + CLI 共用）
src-tauri/src/wire.rs           变量替换、params/auth 注入、SendRequestInput（CLI + e2e）
src-tauri/src/watcher.rs        数据目录监听与 yame://data-changed 事件
src-tauri/src/storage.rs        last_write_ms 自写标记
scripts/install-cli.mjs         开发态构建 app 并写启动脚本
scripts/cli-e2e.mjs             真实二进制的端到端用例
skills/yame-cli/SKILL.md        agent 使用说明（编译时嵌入 app）
```

`lib.rs` 只把 `cli` 暴露为 `pub`，供 `main.rs` 分发；其余模块在 crate 内可见。

## 9. 输出与退出码

- 默认输出面向人：短行、YAML 或状态摘要。
- `--json` 输出机器可读 JSON；错误仍写 stderr。
- 成功退出码 0；任何错误退出码 1，stderr 以 `error: ` 开头。
- secret 值除非显式 `--show-secrets`，不会出现在任何输出中。

## 10. 测试与验证

- `cargo test --manifest-path src-tauri/Cargo.toml`：storage、update、watcher、agent 安装（skill 写入、启动脚本增删）、CLI 参数解析等单元测试。
- `npm run test:cli`：构建 app 二进制，通过 `yame-cli` 启动脚本在临时 `YAME_HOME` 和本地 HTTP server 上跑通工作区、集合、文件夹、请求创建/更新、secret 掩码、发送、历史、移动与删除。
- `npm run test:cli:api`：复制 Public API Lab fixture，用 `yame-cli run` 执行 `e2e/cases.json` 的全部 23 个网络用例（状态、错误类型、body、content-type、大小、超时、重定向）。
- `npm run test:e2e`：公开 API 回归，验证共享的 wire 构造没有偏离原有行为。
- `npm run build`：TypeScript + Vite 构建，覆盖前端监听器。

## 11. 分发与 app 内安装

CLI 不需要单独打包：

- app 只产出一个可执行文件；`main.rs` 按 `argv[0]` 或 `--cli` 进入 CLI 分支。当前 release 包约 19.7 MiB，DMG 约 7.2 MiB。
- `SKILL.md` 用 `include_str!` 编译进 app，安装时直接写入磁盘，不依赖资源文件。

Settings → Agent：

- **CLI**：在 `~/.local/bin/yame-cli` 写入启动脚本：
  ```sh
  #!/bin/sh
  # Generated by Yame
  exec '/Applications/Yame.app/Contents/MacOS/yame' --cli "$@"
  ```
  脚本指向 app 自身，app 更新替换 bundle 后路径不变。目标位置已有普通文件时拒绝覆盖；旧版本留下的软链会被迁移为脚本；从 DMG / App Translocation 运行时禁止安装，提示先移入 Applications。卸载只删除带生成标记的脚本，普通文件保留。
- **Skill**：读取 `config.agent.skillsDir`（默认 `~/.agents/skills`，可在界面改成任意 `~/...` 或绝对路径），写入 `<skillsDir>/yame-cli/SKILL.md`。文件内容与内置版本不同时状态显示“可更新”。卸载只删除该 `SKILL.md`，目录内其他文件保留。
- 不写 `/usr/local/bin`，不修改 shell rc；PATH 提示只提供可复制的命令。
- 状态由 `agent_status` 返回：CLI 启动脚本是否已安装、目标路径、版本，skill 是否安装、是否与当前版本一致。

开发态用 `npm run cli:install` 构建 debug app 并写入同样的启动脚本，或直接执行 `src-tauri/target/debug/yame --cli`。

## 12. 后续

- 在 CLI 中执行 hooks，或明确提供跳过/包含开关。
- 用 MCP 封装现有命令，保持 CLI 为唯一实现。

## 修订记录

- 2026-12-19 · 初版：命令面、寻址、run/secret/更新语义、watcher 与并发约束。
- 2026-12-19 · 外部变更即时同步工作区列表与 active 工作区，切换前保存本地编辑。
- 2026-12-19 · CLI 与 app 合并为单一可执行文件，设置页安装 CLI 启动脚本与可自定义目录的 skill。
- 2026-12-19 · `run` 增加 `--no-follow-redirects`，并用 CLI 执行完整的 23 例 API 回归。
- 2026-12-19 · 增加 `ws current` 与 `ls -r` 递归输出。