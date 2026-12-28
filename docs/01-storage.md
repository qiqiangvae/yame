# 模块 01 · 本地存储与数据模型

**Owner**：Rust 子 agent A
**文件**：`src-tauri/src/storage.rs`、`src-tauri/src/commands/storage.rs`
**依赖**：`models.rs`、`state.rs`（冻结，由主控提供）

## 1. 职责

`~/.yame` 下所有 YAML 的读写、目录扫描、树结构维护、环境变量、历史、配置。不得依赖 HTTP / UI。

数据根目录：`std::env::var("YAME_HOME")`，否则 `dirs::home_dir()/.yame`。
首次启动自动创建目录、README、默认工作空间与示例请求；每个工作区的 `.gitignore` 与 Git 仓库由模块 03 初始化。

## 2. 磁盘结构

```
~/.yame/
  config.yaml
  README.md
  backgrounds/               # 自定义背景图（bg_<12 hex>.<ext>，见模块 04）
  test-runs/<ws-id>/         # 测试模式的运行记录 <run-id>.json，每工作区保留 20 条；known.json 是已知问题清单（见模块 22）
  workspaces/<ws-slug>/
    .git/                    # 该工作区独享的仓库
    .gitignore               # 忽略 **/.secrets.yaml、**/history.yaml、**/snapshots/、**/.cookies.yaml、*.tmp、.DS_Store
    workspace.yaml           # id, name, createdAt, order, color, hooks, mark（可空）
    history.yaml             # history: [HistoryEntry]
    snapshots/<hist-id>.json # 已解析请求 + 完整响应（永不进 Git，500MB 上限）
    .secrets.yaml            # envId -> { variableKey: plainValue }；另有 oauth2:<hash> -> token 缓存（永不进 Git）
    .cookies.yaml            # Cookie Jar（永不进 Git，0600）
    tree/<folder-slug>/
      folder.yaml            # id, name, description, order, createdAt
      <folder-slug>/
        folder.yaml          # id, name, description, order, createdAt
        <request-slug>.req.yaml
        <flow-slug>.flow.yaml
      <request-slug>.req.yaml
      <flow-slug>.flow.yaml
    environments/<env-slug>.yaml
```

工作区里只有**一种容器节点：文件夹**。`tree/` 目录下就是根级文件夹，文件夹可无限嵌套，也可以直接放请求与流程；容器既可以在根级也可以在另一个文件夹内部。`tree/` 与 `folder.yaml` 两个名字由 `storage.rs` 的 `TREE_DIR` / `FOLDER_META` 常量定义，代码里不再出现字面量。

- 请求文件名：`slug(req.name) + ".req.yaml"`；流程文件名：`slug(flow.name) + ".flow.yaml"`；改名时重命名文件（冲突自动 `-2`）。
- 文件夹目录：`slug(name)`，同名自动 `-2`。每个文件夹目录必有一个 `folder.yaml`（`ContainerFile`：`id`、`name`、`description`、`order`、`createdAt`）；`description` 可选，新建时写空串，手工删掉该字段按空串读取。
- ID：`dir_/req_/flow_/env_/ws_/hist_` + 12 位 hex；创建后不再变化。容器一律 `dir_` 前缀，与层级无关。
- 排序：每个节点 `order` 数字，新节点为同级最大值 +1。移动后重排为 1..n。
- 所有写文件使用「临时文件 + rename」原子写；YAML 采用 2 空格缩进、`lineWidth: 120`。原子写保证的是**不写出半个文件**，它不解决并发丢更新，见下面的「写入并发模型」。
- 写入并发由一把全局锁加基线校验负责，见「写入并发模型」。
- 旧布局（合并前的根级容器目录与它自己的 meta 文件、旧式容器 id 前缀）**不再读取**：`storage.rs::check_legacy_layout` 在扫描工作区时发现残留就直接报错并提示先跑 `scripts/migrate-tree-layout.mjs`，而不是把工作区当成空树。特征清单见 [模块 19 · 历史迁移](19-migrations.md) 的 M7。

### 2.1 工作区文档与本机状态

判据：**两台机器看到不一致，会不会有人觉得坏了？** 会 → 写进工作区目录，随工作区 Git 提交；不会（视图、选中、本机环境选择）→ `~/.yame/config.yaml` 的 `ui`，或 gitignore 的文件。

- 工作区文档（提交）：`workspace.yaml`、`tree/**/folder.yaml`、`*.req.yaml`、`*.flow.yaml`、`environments/*.yaml`。`name`、`order`、`createdAt`、`color`、`mark`、`hooks`、`assertions`、`disabledGlobalHookIds`、`useCookieJar`、`timeoutMs`、环境变量的 `enabled` 与非 secret 的 `value` 都算这一类——它们是这个工作区的排列方式与执行约定，不是某台机器的临时选择。
- 本机状态（不提交）：`config.yaml` 整个文件（`activeWorkspaceId`、主题、`request` 默认值，以及 `ui` 下的标签页、展开/折叠、固定、隐藏文件夹、`activeEnvironmentIds`、侧栏宽度与折叠、换行开关、调试/测试模式）与 `backgrounds/`；加上 gitignore 的 `.secrets.yaml`、`.cookies.yaml`、`history.yaml`、`snapshots/`（忽略项怎么维护见 [模块 03 · Git](03-git.md)）。
- 容易写错的一处是当前环境：它是每个使用者的选择，只存 `config.yaml`，`WorkspaceMeta.activeEnvironmentId` 由存储层注入（见 §4 `config.yaml`）；`workspace.yaml` 里的旧字段仅兼容读取，见 [模块 19 · 历史迁移](19-migrations.md) M1。

## 3. 写入并发模型

app 与 `yame-cli` 同时读写同一个数据根目录，两边都是直接写文件，没有把 CLI 请求转发给 app 的中间层。丢更新由两层机制挡住：一把全局锁保证一次只有一个写者，基线校验保证写者手里的是它读过之后没被改过的文件。

### 3.1 全局写锁

- 锁文件：`<data-root>/.write.lock`，原子写从不碰它。
- 为什么锁独立文件而不是目标文件：`atomic_write` 用 rename 落盘，rename 换掉 inode，锁在一个已被替换的 inode 上等于没锁。
- 为什么是一把全局锁而不是文件级：一次写往往不止一个文件——移动节点要改两个文件夹的 `folder.yaml` 和目标目录里的 `order`，删除节点连带删文件，恢复快照整棵工作区一起动。文件级锁下这些跨文件操作会互相穿插，留下半移动的树。锁的粒度与「一次命令」对齐，而不是与「一个文件」对齐。
- 位置：数据根目录下、所有工作区之外，任何工作区的 Git 仓库都不会看到它。
- 实现：进程内用 `Mutex`，跨进程用 `flock(LOCK_EX)`。`write_guard(root)` 返回 `WriteGuard`，`Drop` 时释放，错误路径同样释放。
- 进程内重入：`write_guard` 在同一线程上维护嵌套计数，只有最外层才真正去拿 mutex 和 flock。这样外层已经持锁时，内层的写入口不会自锁死。同一线程记录的锁文件路径也让它能安全地跨数据根目录嵌套。
- 谁持锁：每个写入口（`update_request_with_hint`、`move_node`、`save_environment`、`create_node`、删除/重命名、`version::restore`、OAuth 令牌刷新、cookie jar）各自用 `lock_fs(state)` 或 `with_write_lock` 包住整段逻辑。锁包住的是命令，不是 `atomic_write`。

### 3.2 基线校验

- `KNOWN_HASHES` 记录每个文件的**基线**：本进程**第一次**读到它时的内容 hash，文件不存在则记为 `None`。
- **后续的读不刷新基线。** 这一条是这套机制的关键：保存一个请求时会先重读它自己的文件，如果那次读能刷新基线，别的进程在这中间的改动就会被当成「自己的副本」而无声地写过去——正是要消除的丢更新。写成功之后基线才更新为新内容，所以连续保存同一个文件不算冲突。
- 写之前重新读一遍磁盘并比对：与基线不一致 → 有别的进程在第一次读之后改了它 → 返回 `WRITE_CONFLICT` 错误，并且**什么都不写**。磁盘上那份内容原样保留。
- 判定为冲突的只有「本进程读过、之后又被改过」这一种。本进程从未读过的文件不校验：那是新建文件，没有我们的副本可丢。
- 改名（重命名请求、流程、环境）写的是新路径，本进程对新路径没有基线，所以写之前单独校验被替换掉的旧路径。这条检查对环境文件放在写 `.secrets.yaml` 之前：一次半途而废的保存比一次冲突更糟。
- 重新加载工作区（`load_workspace`，watcher 发现外部改动和用户手动重新加载都走它）会**清掉该工作区目录下的基线**。重载之后内存里就是磁盘上的内容，没有可丢的副本；清空的范围限于这一个工作区，所以加载另一个工作区不会顺手放宽这里的校验。
- 错误格式：`write-conflict: <绝对路径> was changed by another process since it was read`。调用方用 `is_write_conflict()` / `conflict_path()` 判断和取路径，不要匹配整句。
- 跳过的范围：`WriteScope::Force` 时跳过校验，直接写。这就是用户选择「保留我的修改」和 CLI `--force` 走的那条路。

### 3.3 冲突的两端表现

- CLI：退出码 `5`，stderr 说明哪个文件被别的进程改过、什么都没写。重新 `yame-cli show` 读一遍再改，或者加 `--force` 用自己的版本覆盖。`--json` 下错误对象带 `{"error":"write-conflict","path":…,"hint":…}`。
- app：请求编辑或环境面板的 autosave 撞到冲突时**不弹错误 toast、也不自动重载**，而是停下当前待保存定时器，弹一个选择提示：
  - 「重新加载并放弃我的修改」：从磁盘重读工作区；请求替换 store 里的节点，环境面板换成磁盘内容（含对方的写入），清掉 dirty / 未保存状态。
  - 「保留我的修改」：带 `force` 再写一次，整份覆盖 CLI 那一版（环境不做磁盘合并，CLI 这次写入会丢失），然后走正常保存成功路径。
  提示只出现一次——等待选择期间不会重排期保存，两个选择都会结束这次冲突，不会每 600ms 再弹。
- app 侧其他写入口：`version_restore` / `version_restore_file` 在 force 作用域下执行，因为恢复整片工作区时会重写大量文件，而恢复对话框已经问过用户要不要丢弃当前状态。

### 3.4 为什么不把 CLI 接到 app 里当单一写者

因为数据目录本来就是可读写的工作副本：脚本、`git checkout`、编辑器、CI 都会直接改它。把所有写入收拢到 app 需要 CLI 在 app 没运行时也能工作（否则命令行脚本全废），于是还得留一条 app 不在时的写路径，单一写者就不再成立。锁加基线校验对这条路径和 app 自己的路径一视同仁，也顺带覆盖了「用户手改了 YAML」这种情况。

### 3.5 已知取舍

- **cookie jar 只加锁、不做冲突拦截**：`.cookies.yaml` 每次发送都会整份重写，app 和 CLI 各自读到自己的副本、各自合并自己那次响应带回来的 Set-Cookie。给它加基线校验只会让高频发送互相打断，所以它是有意留在「锁保护、不校验」这一档。
- **环境文件（`environments/*.yaml`）与 `.secrets.yaml`**：编辑环境时 app 每 600ms autosave 一次，保存提交的是面板当前整份环境快照，**不做变量级磁盘合并**；基线校验在写 `.secrets.yaml` 和改名/删除之前完成，冲突时磁盘不会被半途改动。撞到冲突走 §3.3 的二选一：选「保留我的修改」就是整份覆盖，对方（例如 CLI `env set`）那次写入会丢失。
- 锁是阻塞等待，不是「拿不到就报错」：CLI 在 app 写一次期间会等，而不是写坏数据。一次写都很短，实际等待是毫秒级。

## 4. YAML schema

### config.yaml

```yaml
version: 1
activeWorkspaceId: ws_xxx
theme: { mode: dark, accent: aurora, glass: 72, aurora: true, motion: true }
request: { timeoutMs: 30000, followRedirects: true, maxRedirects: 10, verifyTls: true }
ui:
  sidebarWidth: 286
  split: 0.46
  tabs: {}
  lastFolderId: null
  treeExpanded: {}
  hiddenCaseFolderIds: {}   # workspaceId -> folder ids whose requests are hidden (local view state)
  pinnedNodeIds: {}         # workspaceId -> request/flow ids pinned to the top of the tree
  pinnedCollapsed: false    # pinned block folded
  activeEnvironmentIds: {}  # workspaceId -> envId（本机当前环境，不进 Git）
  editorWrap: {}            # 代码区 key -> 是否换行（本机视图状态，不进 Git）
```

`ui.lastFolderId` 记住「新请求默认落到哪个文件夹」，是纯本机视图状态：文件夹被删除或不复存在时，前端回退到第一个根级文件夹（没有根级文件夹时先建一个）。

`ui.editorWrap` 按代码区记录换行开关，key 固定为 `requestBody`、`responseBody`、`historyBody`、`flowRequestBody`、`flowResponseBody`（定义见 [模块 15 · UI 设计](15-ui-design.md) 4.9）；某个 key 没有记录时用该面板自己的默认（只有历史快照默认开）。

读取时与默认值深合并；未知字段保留（向前兼容）。`patch_config` 接收任意 JSON，深合并后写回。`activeEnvironmentIds` 以整张表写回，删除工作区或环境时对应条目会从磁盘移除。

`workspace.yaml` 的 `mark`（可选，字符串）是 rail 上显示的自定义标记：

- 归一化在存储层做一次（`storage.rs::normalize_mark`）：trim、去掉控制字符、按**字素簇**取前 2 个 —— 一个 emoji ZWJ 组合（`👨‍👩‍👧`）或一面国旗（`🇯🇵`）算一个，不会被切成半个。超过 2 个的在写入前就截断，磁盘上不存在更长的值。
- 空串就是「没有标记」，序列化时整个键消失；因此清空标记会把旧文件里的 `mark:` 行去掉，而没有标记的文件永远不会被加上这个键。
- 旧 `workspace.yaml` 没有该字段时读成空串，加载不会触发重写，旧文件一个字节都不变。
- `color` 有两种写法，读取时都认：五个名字（violet / mint / amber / ocean / rose），或 `#rrggbb`。创建时仍按索引从五个名字里分配；之后由 `update_workspace_style` 改成任意色相。两路输入都过 `normalize_color`：名字原样保留（旧文件不被重写），hex 收大小写混写、`#rgb` 规范成 `#rrggbb`，一律以小写 6 位落盘；其余（`purple`、`#12`、缺 `#` 的六位）一律报错，错误文案同时写明「五个名字之一」和「#rrggbb」两种可接受写法。
- 颜色只是色相，渐变不落盘：前端 `workspaceGradient` 由色相算两档——亮档 `hsl(H 88% 76%)`、深档 `hsl(H+6 68% 52%)`。饱和度与明度固定，因此任意色相下白色标记都可读，也不会出现某个颜色特别脏。改这两个值等于改所有工作区的外观，不是本机偏好。
- 两者都由 `update_workspace_style(state, id, mark, color)` 写：标记与颜色是工作区身份的一部分（随 Git 同步），不放进本机配置；改名不走这条路径，它移动的是目录。

当前环境属于本机选择：每个使用者可以不同，因此只存在 `config.yaml`，不写 `workspace.yaml`。`WorkspaceMeta.activeEnvironmentId` 由存储层从 `config.yaml` 注入，对外接口保持不变。旧版本 `workspace.yaml` 里的 `activeEnvironmentId` 仅作兼容读取，启动时迁移进 `config.yaml`，之后写 `workspace.yaml` 不再输出该字段。该迁移与其他历史迁移的移除条件见 [模块 19 · 历史迁移与兼容逻辑清单](19-migrations.md)。

### 请求文件

```yaml
id: req_xxx
name: Create customer
method: POST
url: "{{baseUrl}}/v1/customers"
params:
  - { key: limit, value: "10", enabled: true }
headers:
  - { key: Accept, value: application/json, enabled: true }
body:
  type: json
  raw: |
    {
      "email": "ada@example.com"
    }
  form: []
  filePath: null
auth: { type: none }
docs: ""
order: 1
createdAt: 2026-12-19T00:00:00Z
```

- `params` 是 URL 的附加查询参数（前端合并），`url` 不强制拆分。
- `timeoutMs` 可选，只在该请求覆盖全局超时时写入；缺失、null、0 均按继承全局读取，写回时归一为省略。
- 所有字段读入时做默认值归一化，缺失字段不报错。
- `body.type` 非法时回退 `none`；`auth.type` 非法时回退 `none`。旧请求缺少 `auth.oauth2` 时按默认 OAuth 2.0 配置补齐（`authorization_code`、`client_secret_post`、`http://127.0.0.1:53682/callback`），且默认值不写回磁盘以免产生无意义 diff。

### 钩子

工作空间级钩子保存在 `workspace.yaml` 的 `hooks:`；请求级钩子保存在请求文件的 `hooks:`，
并通过 `disabledGlobalHookIds:` 关闭指定的全局钩子。字段与执行语义见
[模块 12 · 钩子](12-hooks.md)。

### 断言

响应断言保存在请求文件的 `assertions:`（`id`、`name`、`enabled`、`expression`、`operator`、`expected`），缺失时按空数组读取；归一化补齐 id、名称与默认操作符。字段、内置表达式与执行语义见 [模块 17 · 断言](17-assertions.md)。

### 环境文件与 secrets

```yaml
id: env_xxx
name: Default
order: 1
variables:
  - { key: baseUrl, value: http://localhost:8080, enabled: true, secret: false }
```

- `secret: true` 的值写入 `<ws>/.secrets.yaml`，环境 YAML 中 `value` 恒为空字符串。
- secret 是变量 key 的属性，不是单个环境的属性：任一环境把 key 标记为 secret，其余含该 key 的环境同步标记，并把各自的值移入 `.secrets.yaml`；取消标记同样反向同步，值写回环境 YAML。环境间只同步标记，不覆盖各自的值。
- 保存环境时，已存在的 key 以提交的 `secret` 为准；在某个环境新增、而其他环境已标记为 secret 的 key，自动继承 secret 标记。由 `save_environment` 与 `set_environment_variables` 统一归一。
- 读取环境时按 `envId + key` 从 `.secrets.yaml` 合并真实值返回前端；前端负责掩码。
- 删除变量时同时删除对应 secret；其他环境中的同名 key 不受影响。
- `.secrets.yaml` 必须已在工作区仓库的 `.gitignore` 中；仓库初始化时写入，缺失时补写。
- OAuth 2.0 的 access token / refresh token / `expiresAt` 存在 `.secrets.yaml` 的 `oauth2:<配置指纹>` 段，不写入请求 YAML 或 `workspace.yaml`；内存缓存与磁盘缓存同读同写。
- OAuth 2.0 配置新增 `accessTokenPath` / `refreshTokenPath` / `tokenTypePath` / `expiresInPath`（响应字段映射）。旧文件缺少这四个字段时按空字符串补齐，语义等同标准顶层键（`access_token` / `refresh_token` / `token_type` / `expires_in`），且空值不产生额外 diff。
- `oauth` 钩子在 `*.req.yaml` / `workspace.yaml` 的 `hooks:` 里使用同一份 `oauth2:` 配置，另有 `variable:` 指定写入的环境变量；`type: oauth` 的时机固定为 `pre`，`oauth2` 为默认配置时不写回磁盘。

### Cookie jar（.cookies.yaml）

```yaml
version: 1
updatedAt: 2026-12-27T00:00:00Z
cookies:
  - name: session
    value: abc123
    domain: example.com
    hostOnly: true        # 没有 Domain 属性时为 true
    path: /
    expiresAt: null       # null = 会话 cookie
    httpOnly: true
    secure: true
    sameSite: lax         # strict | lax | none | null
    secret: true          # UI 掩码偏好；捕获时取 httpOnly
    source: response      # response | manual | import
    createdAt: 2026-12-27T00:00:00Z
    lastUsedAt: 2026-12-27T00:00:00Z
    origin: { requestId: req_xxx, requestName: "Login" }  # 捕获来源，可缺省
```

- 每个工作区一份，位于 `<ws>/.cookies.yaml`，权限 0600，永不进 Git；启动时若在 `.gitignore` 中缺失会补写。
- 唯一键是 `name + domain + path`；写入时整份原子替换。文件损坏时改名为 `.cookies.yaml.corrupt-<时间戳>` 留档，下次写入从空 jar 开始。
- 保存走「重读磁盘 → 套用本次增量 → 写回」的合并写，整段在全局写锁内，但**不做基线校验**：高频发送不应因另一个进程写过 jar 而互相打断（见 §3.5）。
- 每个工作区上限 `config.cookies.limitPerWorkspace`（默认 500），超出时按 `lastUsedAt` 淘汰最久未用的；淘汰不报错。
- `config.cookies.sessionPolicy` 为 `clearOnQuit` 时，应用启动清掉所有 `expiresAt` 为空的会话 cookie；`keep` 保留。
- 读取时过滤过期项；过期项在下一次写入或手工「清理过期」时从磁盘消失。
- 管理命令 `list_cookies` / `save_cookie` / `delete_cookies` / `clear_cookies` / `preview_cookie_header` 直接读写这份文件；`preview_cookie_header` 用与发送相同的匹配规则返回「将发送 / 被排除」两组，不写盘。

### history.yaml

```yaml
history:
  - {
      id: hist_xxx, at: 2026-12-19T00:00:00Z, method: GET, url: "...",
      status: 200, timeMs: 120, size: 1024,
      requestId: req_xxx, requestName: "List posts", error: null,
      environmentName: "prod",
    }
```

保留条数由 `config.yaml` 的 `history.limit` 控制（默认 150，范围 1–1000），新记录在最前。清空写空数组并删除 `snapshots/` 目录。

`environmentName` 记录解析该次请求时实际使用的环境名，有三种状态：键存在且为名字（用了该环境）、键存在且为 `null`（发送时没有环境）、键缺失（早于该字段的旧记录，未知）。读取时保留三种状态，写回时缺失仍缺失、`null` 仍为 `null`，所以旧记录不会在下次写盘时被误标成「没有环境」。

### snapshots/<hist-id>.json

每次发送完成后，`record_send` 把该次请求的已解析内容（`SendRequestInput`，含 method、最终 URL、headers、body）和完整 `HttpResponse` 写入 `snapshots/<hist-id>.json`，文件名与历史条目 id 一致。历史条目读取时按文件是否存在填充 `hasSnapshot`；文件缺失的旧记录不能打开快照。

- 历史按配置截断、`clear_history` 或文件不再被任何历史条目引用时删除对应快照。
- 每个工作区的快照总量上限为 500MB，超出时从最旧的历史条目开始淘汰并删除文件。
- `snapshots/` 必须加入工作区仓库的 `.gitignore` 与版本变更过滤；快照可能包含已解析的密钥。

## 5. 命令

存储相关命令的完整清单见 [模块 00 · IPC 命令清单](00-architecture.md#6-ipc-命令清单)，DTO 见 `models.rs`（已冻结）。下面只写这些命令共用的存储行为。

### 行为细则

树只有一种容器（文件夹），所以下面每条规则都只有一份。

- `bootstrap`：确保根目录、默认工作空间（Playground + Examples 文件夹 + 2 个示例请求）、环境 Default、active workspace；返回最新配置。工作区仓库由模块 03 在启动时初始化。`bootstrap` 对每个工作区、以及每次 `scan_tree` 读取当前工作区前都先跑 `check_legacy_layout`，命中旧布局直接报错而不是继续。
- `create_workspace`：自动 seed 一个 Default 环境（`baseUrl` 指向 `http://localhost:8080`），可选 seed 示例文件夹（v1 首个工作空间即可）。
- `create_node`：
  - `type` 只接受 `folder` / `request` / `flow`，其它取值报 `Unknown node type`。
  - `parentId` 为空表示工作区根（`tree/`）；非空时父节点必须是文件夹，父节点是请求或流程报 `Requests and flows cannot contain other nodes`。
  - 名称 trim；空名回退 `New folder` / `New request` / `New flow`。`folder` 建目录并写 `folder.yaml`（`description` 为空串）。
  - 返回新节点（含 `children: []`）。
- `update_request`：只允许 patch 请求字段；内容无变化时不重写文件；`name` 变化时安全重命名文件；ID / createdAt 不可变。前端传入保存时的 `relPath` 作为定位提示：仍指向同一 ID 的请求文件时直接更新该文件，不再扫描整个工作区；提示失效时才回退到全量扫描。
- `rename_node`：文件夹重命名目录并更新 `folder.yaml`；请求 / 流程走文件重命名（请求同时走 `update_request` 的字段更新）。
- `delete_node`：文件夹递归删除整个目录；请求 / 流程删文件。
- `move_node`：
  - 任何节点都能移动；`parentId` 为空表示移到根级 `tree/`。
  - 唯一限制：文件夹不能移进自身或自身的后代（`path_is_same_or_descendant`）；请求 / 流程不能作为 parent。
  - 同一父级内移动即重排 `order`；跨父级移动先 `rename` 到目标目录，再分别重写源/目标目录的 `order`。
  - 跨父级移动时目标文件名按 `slug` 重新生成，撞名自动 `-2`。
- `save_environment`：无 id 时创建；name 变化时重命名文件；若请求带 `makeActive: true`，更新 `config.yaml` 的 `ui.activeEnvironmentIds`；同步 secret 标记到其他环境并改写受影响的环境文件；`force` 为真时跳过基线校验并整份覆盖；返回完整 Environment（含 secret 真实值）。
- `delete_environment`：删除文件与 secret；若为 active，自动选下一个并写入 `config.yaml`；返回新的 activeEnvironmentId。
- `add_history`：prepend，按 `history.limit` 截断；只写元数据，不生成快照。
- `record_send`（供 `send_request`、CLI、e2e 调用）：写 `snapshots/<hist-id>.json`，prepend 历史并按 `history.limit` 截断，清理不再引用的快照，再按 500MB 上限淘汰最旧记录。
- `read_history_snapshot`：按历史 id 读取快照；id 非法或文件不存在时返回 `None`。取消的请求不写历史与快照。
- 所有命令不得 panic；IO / YAML 错误转为中文或英文的可读错误字符串。
- 互斥：storage 内部用 `Mutex` 保护写操作；读取可并行。

## 6. 示例数据

首次启动的 Playground：
- Examples 文件夹（根级文件夹，`tree/examples/`）：
  - `GET {{baseUrl}}/posts?_limit=8`（URL 带 query 也可以）
  - `POST {{baseUrl}}/posts`，JSON body `{title, body, userId}`，Accept/Content-Type。
- 环境 Default：`baseUrl=http://localhost:8080`。

## 7. 验收

- 冷启动生成完整目录；二次启动不重复 seed。
- 创建 / 重命名 / 删除 / 移动后，磁盘与返回树一致；同名冲突自动编号。
- 根级与嵌套容器走同一套读写：任意层级的文件夹都有 `folder.yaml`，id 都是 `dir_`。
- 移动文件夹进自身或后代被拒绝；请求 / 流程不能作父节点；其余移动路径都成功。
- 工作区仍是合并前的磁盘布局时 `check_legacy_layout` 报错并指出要跑迁移脚本，不返回空树。
- 环境 secret 不出现在环境 YAML，`.secrets.yaml` 被 gitignore。
- secret 标记跨环境一致：任一环境标记后所有含该 key 的环境都隐藏值，取消后恢复明文。
- 用 `YAME_HOME=/tmp/yame-test` 可以完整跑通。
- 单元测试：slug / unique name / 深合并 / secret 拆分 / 树排序 / 移动防环。
- `cargo check` 无 warning（允许 dead_code 已在主控标注）。