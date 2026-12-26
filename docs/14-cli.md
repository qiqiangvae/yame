# 模块 14 · yame-cli

`yame-cli` 是 Yame 数据的命令行入口：同一份 `~/.yame`（或 `YAME_HOME`）目录，供脚本、CI 和 agent 读写集合、请求、环境、历史、Git 与更新。它不引入第二套存储格式，直接调用 app 使用的 Rust 模块。

## 1. 目标与非目标

**目标**

- 用显示名路径寻址，不要求调用方预先知道 ID。
- 写操作经过 storage 层：ID、slug、重命名、secret 拆分、原子写与 app 完全一致。
- 用当前环境解析 `{{变量}}`、params 与 auth，真实发送请求并写历史。
- 复用 app 的导入、Git 与更新实现，避免行为漂移。
- 除 `update download` 之外的读取与执行命令都提供 `--json`；见 §9.1 的完整清单。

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
- `ws rename` 走 `storage::rename_workspace`：改 `workspace.yaml` 的 `name`，并让目录 slug 跟着新名字走（新 slug 撞名时由 storage 追加 `-2`），`id` 不变。旧名字/旧 slug 只在这次调用里作为寻址用，之后要按新名字寻址。
- `ws mv <name> <index>` 的 `index` 是 **0-based**，以 `ws list` 的输出顺序为准：`0` 是第一个。语义与 `storage::move_workspace` 完全一致 —— 先把目标从列表里取出，再插入到 `index` 位置；超过末尾的会被夹到最后一个位置。负数与非数字是退出码 3（`positionals` 也会先拦住以 `-` 开头的 token）。成功后输出新的顺序。
- `ws rm` 直接调用 `storage::delete_workspace`：删掉整个 `workspaces/<slug>` 目录与 Cookie，删的是 active 工作区时由 storage 把 active 换成另一个（CLI 会打印换成了谁），删最后一个工作区时 storage 报 `At least one workspace must be kept`（退出码 3）。CLI 不重复实现这两条规则。

## 4. 节点寻址

路径使用显示名，以 `/` 分隔：

```
Collection
Collection/Folder
Collection/Folder/Request
```

- 不带 `/` 的名称在整棵树内查找；恰好一个匹配时使用，多个匹配报错并列出完整路径。
- 名称区分大小写；文件名（slug）不参与寻址。
- `--json` 输出包含 `id`；`ls --json` 的 `NodeSummary` 只给 `type/name/path/id/method/url`，不含 `relPath`（`show --json` 才有）。需要稳定引用时用 `id`。
- 集合、文件夹、请求都可以用 `show`；`ls` 只接受容器（根、集合、文件夹）。

## 5. 命令面

| 命令 | `--json` | 作用 |
| --- | --- | --- |
| `ws list` | ✓ | 列出工作区，标出 active |
| `ws current` | ✓ | 输出当前生效的工作区（受 `--workspace` 覆盖） |
| `ws create <name>` | ✓ | 新建工作区（含默认环境） |
| `ws use <name\|id>` | ✓ | 设为 active 工作区 |
| `ws rename <old> <new>` | ✓ | 重命名工作区（同时改目录 slug，id 不变） |
| `ws rm <name> --yes` | ✓ | 删除工作区目录；不带 `--yes` 退出码 3 |
| `ws mv <name> <index>` | ✓ | 调整顺序；index 是 `ws list` 顺序里的 0-based 位置 |
| `ls [path] [-r]` | ✓ | 列出根集合或某个容器的子节点；`-r` 递归输出整棵子树 |
| `show <path>` | ✓ | 输出节点；默认 YAML，`--json` 输出节点 JSON |
| `col create <name>` | ✓ | 在根创建集合 |
| `folder create <path>` | ✓ | 创建文件夹，父路径必须存在 |
| `req create <path> [--method M] [--url U]` | ✓ | 创建请求，可同时写入方法与 URL |
| `req update <path> --patch <json\|@file\|->` | ✓ | 按 `RequestPatch` 更新请求 |
| `req duplicate <path> [--name NEW]` | ✓ | 在原位置复制请求；省略 `--name` 时名为 `{name} copy` |
| `rename <path> <new-name>` | ✓ | 重命名集合 / 文件夹 / 请求 / 流程（走 `rename_node`） |
| `mv <path> <parent-path>` | ✓ | 移动文件夹、请求或流程到目标容器末尾（集合固定在根） |
| `rm <path>` | ✓ | 删除节点；集合/文件夹递归删除 |
| `run <path> [--env NAME] [--timeout MS] [--no-follow-redirects] [--no-cookie-jar]` | ✓ | 解析并发送请求，写历史；`<path>` 是流程时等价于 `flow run` |
| `assert list <path>` | ✓ | 列出请求的断言；文本模式带 1-based 序号 |
| `assert add <path> --expr E --op OP [--expected V] [--name N]` | ✓ | **追加**一条断言；写入前校验表达式、operator、expected |
| `assert rm <path> <selector>` | ✓ | 按 id / 名称 / 序号删除一条断言 |
| `assert toggle <path> <selector> [--enable\|--disable]` | ✓ | 翻转（或强制指定）断言的启用状态 |
| `assert suggest <path> [--env NAME] [--depth N] [--limit N]` | ✓ | 发一次请求（不写历史），输出候选断言；只读不写 |
| `flow create <parent>/<name> [--steps id,id]` | ✓ | 在容器下创建流程；步骤接受请求 id 或显示名路径（先解析后建节点） |
| `flow update <path> --patch <json\|@file\|->` | ✓ | 按 `FlowPatch` 更新名称与步骤 |
| `flow step add <flow-path> <request> [--index N]` | ✓ | 插入一步（1-based，省略 `--index` 追加到末尾） |
| `flow step rm <flow-path> <index>` | ✓ | 删除一处步骤 |
| `flow step mv <flow-path> <from> <to>` | ✓ | 移动步骤位置 |
| `flow run <path> [--env NAME] [--timeout MS] [--no-follow-redirects] [--no-cookie-jar] [--continue-on-error]` | ✓ | 顺序执行流程步骤，默认遇错即停 |
| `history [--limit N]` | ✓ | 最近的请求历史（默认 20） |
| `history show <id>` | ✓ | 读历史快照：实际发出的请求 + 响应 |
| `history clear --yes` | ✓ | 清空该工作区全部历史与响应快照；不带 `--yes` 退出码 3 |
| `env list [--show-secrets]` | ✓ | 环境列表；secret 默认掩码 |
| `env show <name> [--show-secrets]` | ✓ | 环境变量；secret 默认显示 `********` |
| `env set <name> KEY=VALUE... [--secret\|--no-secret] [--disabled\|--enabled]` | ✓ | 按 key 更新变量；不带的 flag 保留原有状态 |
| `env unset <name> KEY...` | ✓ | 按 key 删除变量；不存在的 key 只报告不失败 |
| `env create <name> [--use]` | ✓ | 新建空环境；同名已存在则退出码 3；`--use` 同时设为活动环境 |
| `env rm <name> --yes` | ✓ | 删除环境；不带 `--yes` 退出码 3 |
| `env use <name\|id\|null>` | ✓ | 设置活动环境；`null` 取消 |
| `hook ls [<request-path>] [--scope workspace]` | ✓ | 请求级或（`--scope workspace`）工作区级钩子 |
| `hook add [<request-path>] [--scope workspace] --json <hook\|@file\|-> \| --file <path\|->` | ✓ | **追加**一个钩子；只需 `name` 与 `type`，写入前校验 |
| `hook rm <selector> [<request-path>] [--scope workspace]` | ✓ | 按 id / 名称 / 1-based 序号删除钩子 |
| `hook toggle <selector> [<request-path>] [--scope workspace] [--enable\|--disable]` | ✓ | 翻转或强制指定钩子的启用状态 |
| `auth status <path> [--env NAME]` | ✓ | 令牌缓存状态，不触网 |
| `auth token <path> [--env NAME]` | ✓ | 输出有效 access token；无 `--json` 时只打印令牌本身 |
| `cookies ls [--show-secrets]` | ✓ | 工作区 Cookie 列表；值默认掩码 |
| `cookies rm <name> [--domain D] [--path P]` | ✓ | 删除匹配的 Cookie |
| `cookies clear [--domain D]` | ✓ | 清空工作区（或某个域）的 Cookie |
| `import <file>` | ✓ | Apifox / Postman v2.1 / OpenAPI 3 / Swagger 2.0 |
| `git status` | ✓ | 当前工作区仓库的 Git 状态 |
| `git commit [-m msg]` | ✓ | 提交当前工作区 |
| `version changes` | ✓ | 未提交变更实体 + 敏感值检测（`{changes, sensitive}`） |
| `version snapshots [--limit N] [--path REL]` | ✓ | 快照列表，默认 30 条最新在前 |
| `version show <hash>` | ✓ | 该快照相对父提交改动的实体 |
| `version diff [<hash>] [--entity ID]` | ✓ | 字段级 diff：不带 hash 看未提交变更，带 hash 看该快照 |
| `version restore <hash> [--force]` | ✓ | 恢复到快照；有敏感值命中时默认拒绝（退出码 4） |
| `update check` | ✓ | 查询 GitHub 最新 Release |
| `update download [version asset-name asset-url]` | ✓ | 下载匹配架构的 DMG；无参数时先检查 |
| `update install <dmg>` | ✓ | 挂载并安装 DMG |

`import` 总是新建一个集合，没有合并模式。

### 5.1 请求更新

`--patch` 的 JSON 只取 `RequestPatch` 声明的字段，未知字段直接报错（退出码 4），不会静默丢弃。典型工作流是先读、只挑要改的字段、再写回：

```bash
yame-cli --json show "Demo/Login" > /tmp/node.json
jq '{url: "{{baseUrl}}/v2/login"}' /tmp/node.json > /tmp/patch.json
yame-cli req update "Demo/Login" --patch @/tmp/patch.json
```

**不要**把 `show --json` 的整份节点直接当 patch 喂回去：`type`、`id`、`order`、`createdAt`、`relPath` 不在 `RequestPatch` 里，会被判为未知字段而整条命令失败。`RequestPatch` 的字段是 `name`、`method`、`url`、`params`、`headers`、`body`、`auth`、`docs`、`hooks`、`assertions`、`disabledGlobalHookIds`、`useCookieJar`。改 `name` 会触发文件重命名；ID 与 `createdAt` 不可变。

`flow update --patch` 同理，`FlowPatch` 只有 `name` 与 `steps`。

### 5.1.1 断言

以前的唯一入口是 `req update --patch`（整份覆盖 `assertions`，零校验）。现在有了按条操作的命令：

```bash
yame-cli assert suggest "Orders/Create"            # 先看候选
yame-cli assert add "Orders/Create" --expr 'json("$.code")' --op equals --expected 0 --name "code is 0"
yame-cli assert list "Orders/Create"               # 1. [on] code is 0 · json("$.code") equals "0"
yame-cli assert toggle "Orders/Create" "code is 0" --disable
yame-cli assert rm "Orders/Create" 1
```

- **selector 消歧顺序**：断言 `id` → `name` 精确匹配 → 纯数字时的 1-based 序号。三者都不中时报退出码 3，并打印当前断言清单（序号、名称、表达式、启用状态），直接照着挑一个即可。序号匹配是**最后**才试的，所以一条名叫 `2` 的断言不会被当成第二条。
- `assert add` 是追加。实现上读请求、push、只把 `assertions` 写回（`RequestPatch` 里只有 `assertions` 的那一份），其他字段不经过 CLI。
- 写入前的三道校验，全部 exit 4：表达式用 `assertions.rs` 的解析器解析（错误原样带出语法位置）；`--op` 必须是 11 个 operator 之一（错误里列全合法值，大小写不敏感）；除 `exists` / `notExists` 外的 operator 必须给 `--expected`。给 `exists` 传 `--expected` 会被丢弃而不是存下一个永不读取的值。
- `--name` 省略时回退成 `表达式 operator 期望值`，比 storage 的 `Untitled assertion` 更有用，因为随后可以用名字选中它。
- `assert suggest` **只发一次请求、不写历史**，遍历响应 JSON 输出候选：`{path, type, sample, length?, sampled?, suggest[{op, expected?, expression}]}`。默认上限 `--limit 200` 节点 / `--depth 6` 层，超限时最外层加 `"truncated": true`。数组不用 `[*]`（那是"任一元素"），只给 `length(...) gt 0`；数组元素只取 `[0]` 作样本并标 `sampled: true`。响应非 JSON 或传输失败分别 exit 4 / exit 2，且不输出 candidates。
- 候选按**响应体的原始顺序**遍历：本 crate 的 serde_json 没开 `preserve_order`，`Value` 对象的键是字母序，所以 `suggest` 用 `suggestions.rs` 里的小解析器读到有序对象，候选顺序与用户看到的 body 一致。
- `assert suggest` 不会自己写断言，写是 `assert add` 的事。

**为什么不继续用 `req update --patch` 手写 assertions**：那要自己拼 `json("$.data.items")` 这类表达式（还要处理 JSON 引号转义）、自己选 operator、把整个数组重写回去，且零校验 —— `bogus()` 与 `wat` 都能存进去并 exit 0，错误要等 `run` 才暴露。并发写还会互相覆盖。`assert` 命令只动 `assertions` 一个字段，并在落盘前挡住绝大多数错误。

### 5.2 run 语义

1. 选择环境：`--env` 按名称或 ID 匹配，否则用 active environment，再退回第一个环境。
2. 收集已启用的变量，对 URL、params、headers、body、auth 做 `{{name}}` 替换；未解析的变量保留原样并在 stderr 列出。
3. 合并 enabled 的 params 与 `apiKey` query 参数；注入 Bearer / Basic / API Key 认证。
4. 通过 `http::execute` 发送；超时取 `--timeout`，否则取 config 的 `request.timeoutMs`，限制在 1–300 秒；`--no-follow-redirects` 覆盖 config 的重定向设置。
5. 无论成功或失败，都写入一条历史与 `snapshots/<hist-id>.json` 快照（URL 用最终 URL）。
6. 响应无传输错误时评估请求的 `assertions`（见 [模块 17 · 断言](17-assertions.md)）；断言 `expected` 只用环境变量插值。有失败断言时命令以非零退出码结束，文本模式在响应后打印断言摘要与每条结果；`--json` 在 `HttpResponse` 顶层字段外增加 `assertions` 数组（未配置时为空数组）。
7. 输出：默认打印状态行与文本 body；二进制响应打印大小与 content-type；`--json` 输出完整 `HttpResponse` 字段。

`--no-cookie-jar` 让本次执行既不发送也不记录 Cookie；见 §9.3。

**`run` 执行 oauth pre 钩子**（先工作区全局，再请求自身），让引用 `{{token}}` 的请求头可用；其它钩子类型需要 `flow run` 或 app（`script` 只能在 app 的 Web Worker 里跑）。断言因此只能插值环境变量加上这些钩子写入的变量；依赖 post extract 变量的断言要用流程（见 5.3）。

传输错误（连接失败、DNS、超时、TLS）**退出码 2**，断言失败 **退出码 1**。传输错误时断言根本不会被评估，所以两者不会混淆。

### 5.3 流程运行

流程由 `flow create` / `flow update` / `flow step` 维护，步骤保存为 `requestId` 列表。

`flow step` 是 `flow update --patch '{"steps":[...]}'` 之外的单步入口：

```bash
yame-cli flow step add "E2E/Checkout" "Orders/Pay"            # 追加到末尾
yame-cli flow step add "E2E/Checkout" req_abc --index 1       # 插到最前
yame-cli flow step mv  "E2E/Checkout" 3 1                     # 把第 3 步移到最前
yame-cli flow step rm  "E2E/Checkout" 2                       # 删掉第 2 步
```

索引 1-based；`--index` 省略表示追加。索引越界报退出码 3 并给出当前步数。`<request>` 接受请求 id 或显示名路径，与 `flow create --steps` 用同一套解析。三个命令内部都是"读 steps → 改 → 整份写回"，但对外是单步语义，不需要你读回全部 `requestId`。`--json` 输出更新后的流程节点，与 `flow update` 一致。整份替换仍保留为后门：`flow update --patch`。

`flow create --steps` 先解析步骤、全部成功后才建节点，所以写错 `--steps` 不会留下一个空流程。

`flow run`（或 `run <flow>`）：

1. 用 `--env` 或活动环境的已启用变量初始化本次运行的内存变量集，不写回环境，结束后丢弃。
2. 逐步执行：`pre` 钩子（全局→请求）→ 发送请求 → `post` 钩子（请求→全局）→ 断言评估；每步是请求自身，含请求的 `disabledGlobalHookIds`。
3. 钩子 `script` 类型报错（无 JS 运行时）；`extract` 支持 `jsonPath` 读响应体和 `header` 读响应头，`request` 调用同工作区请求并提取。
4. 钩子 `warn`（提取未命中）或 `error` 且未设 `continueOnError`、传输失败、请求缺失、任一启用断言 `failed` 都判定该步失败。默认（`--mode stop` 语义，即不给 flag）流程停止，后续步骤记为 `skipped`；`--continue-on-error`（别名 `--continue`）对应界面批量运行的「不中断」模式，**断言失败后继续执行后续步骤**，但传输失败、钩子失败、请求缺失仍然停止 —— 后几种情况下后续步骤缺少可依赖的变量。无论哪种模式，只要有任何步骤失败，最终 `status` 仍是 `failed`、退出码仍非零，`steps` 里各步状态如实反映。
5. 不写历史记录。`--json` 输出 `{flowId, flowName, status, mode, steps[], variables}`，`mode` 是 `stop` 或 `continue`；每个步骤带 `requestId`、`status`、`response`、`hooks`、`assertions`、`error`、`durationMs`。
6. 失败时 stderr 给出一行可定位的摘要，含步骤序号、步骤名与原因：
   `Flow failed: E2E/Checkout · step 3 "Orders/Create" · Assertion "code is 0" failed: expected 0, got 1`
7. 退出码：断言失败 1，传输失败 2；两者同时存在时以 2 优先（传输失败意味着断言没有可判断的响应）。
8. 零步骤的流程不再静默成功：文本模式打印 `Flow <name> has 0 steps`，`--json` 的 `status` 仍是 `ok`、`steps` 为空数组。

`--no-cookie-jar` 与 `--no-follow-redirects` 同样适用于 `flow run`。

### 5.4 环境与 secret

- `env set` 走 `set_environment_variables`，只更新指定的 key，不覆盖其他变量。
- `--secret` 把值写入 `.secrets.yaml`，环境 YAML 中只留空值；secret 标记会按 storage 规则同步到其他含同名 key 的环境。
- `env list` 与 `env show` 的掩码规则一致：secret 值替换为 `********`，`--show-secrets` 才输出真实值，`--json` 与文本模式同样遵守。非 secret 变量不受影响。
- **`env set` 的 flag 是"本次调用里这些 key 的目标状态"，不是默认值。** 一对相反 flag 给的是三态：`--secret` / `--disabled` 置真，`--no-secret` / `--enabled` 置假，两个都不给则**保留该变量原有状态**（新变量默认 `secret: false`、`enabled: true`）。所以不带 flag 重写一个 secret 变量不会把它变回明文；要取消机密标记必须显式 `--no-secret`。同一次调用里的多个 `KEY=VALUE` 仍共用同一组 flag（整批语义）。`--secret` 与 `--no-secret` 同时出现是退出码 3。
- `env unset` 用 `remove: true` 增量删除，不动其他变量。**key 不存在不算失败**：文本模式打印 `KEY was not set; nothing to remove`，`--json` 把它放进 `missing` 数组，退出码仍是 0 —— 清理脚本可以重复执行。
- `env create` 调 `save_environment`（`id` 传空，让 storage 生成），同名（大小写不敏感）已存在时退出码 3 并给出已有环境的 id，而不是建第二个。`--use` 对应 `makeActive`。
- `env rm` 调 `delete_environment`；被删的是活动环境时由 storage 选出下一个并在输出里报出来（`activeEnvironmentId` / `activeEnvironmentName`）。不带 `--yes` 退出码 3 并说明会连带删掉多少变量与全部 secret，不交互提问。
- `env use` 走 `set_active_environment`，接受名称或 id；`env use null`（`none`、`-` 同义）把活动环境置空，此时 `run` 回退到第一个环境。

### 5.4.1 钩子

钩子有两套作用域，是两个不同的文件：请求级在请求节点的 `hooks:` 上，工作区级（全局）在 `workspace.yaml` 的 `hooks:` 上。CLI 不猜：

```bash
yame-cli hook ls "Orders/Create"                       # 请求级
yame-cli hook ls --scope workspace                     # 工作区级（save_workspace_hooks）
yame-cli hook add --scope workspace --json '{"name":"全局令牌","type":"oauth","variable":"token",
  "oauth2":{"grantType":"client_credentials","tokenUrl":"https://auth.example.com/token",
            "clientId":"abc","clientSecret":"shh"}}'
yame-cli hook toggle 全局令牌 --scope workspace --disable
yame-cli hook rm 全局令牌 --scope workspace
yame-cli hook rm pre "Orders/Create"                    # selector 在前，路径在后
```

- **作用域**：给了 `<request-path>` 就是请求级；没有路径时必须 `--scope workspace`。两者都给、都不给，或 `--scope` 给了 `workspace` 以外的值，都是退出码 3 并说明原因。
- **`add` 是追加**：读全量 hooks → push → 整份写回，只动 hooks 一个字段（请求级走 `update_request_with_hint` 的 `hooks` 补丁，工作区级走 `save_workspace_hooks`）。`--json` 接受内联、`@file` 与 `-`（stdin），与 `--patch` 的三种形态一致；`--file <path|->` 是同义写法。
- **只需要 `name` 与 `type`**，其余取默认值：`enabled: true`、`continueOnError: false`、`script: ""`、`requestId: null`、`extractions: []`、`oauth2` 取 `OAuth2Config::default()`。`timing` 按类型取默认，见下表。
- **selector** 与 `assert` 同一套约定：`id` → `name` 精确匹配 → 1-based 序号。匹配不到时退出码 3 并打印当前列表（序号、状态、名称、类型、timing）。`toggle` 不带 flag 是翻转，`--enable` / `--disable` 是幂等的绝对状态。

| type | 允许的 timing | 省略时的默认 | 额外必填 |
| --- | --- | --- | --- |
| `script` | `pre`、`post` | `pre` | — |
| `request` | `pre`、`post` | `pre` | `requestId`，且必须是本工作区里存在的请求 id |
| `extract` | 仅 `post` | `post` | 至少一条带 `variable` 的 extraction |
| `oauth` | 仅 `pre` | `pre` | `variable`（token 写入的环境变量名） |

**写入前校验，全部 exit 4，不静默归一化。** storage 的 `normalize_hooks` 会把不合法值悄悄改成合法值（未知 type 变 `script`、非 `post` 的 timing 变 `pre`、`extract` 强制 `post`、`oauth` 强制 `pre`），错误要拖到 `flow run` 才以「script hooks run in the app」暴露。CLI 在 `add` 之前挡住这几种情况：

- `type` 不是 `script | request | extract | oauth`（大小写不敏感，错误里列全四个合法值）
- `request` 缺 `requestId`，或该 id 在本工作区不存在
- `extract` 的 extraction 全部没有 `variable`（`variable` 为空的行按界面规则丢弃，丢完一条不剩就报错）
- `oauth` 缺 `variable`
- 缺 `name`，或显式给了与类型冲突的 `timing`

这些判断都放在 CLI 层，`normalize_hooks` 的既有行为没有改动 —— 它仍然是 app 的写入契约。

### 5.5 版本中心

版本中心是工作区目录里的一个 Git 仓库（`<workspace>/.git`），界面里的「提交 / 快照 / 恢复 / 敏感值检测」都直接调用 `version.rs`。CLI 只暴露读取与恢复，分支、远端、`push`、应用远端更新留给后面的批次。

```bash
yame-cli version changes                        # 未提交变更 + 敏感值命中
yame-cli version snapshots --limit 10           # 快照列表
yame-cli version show 73a5f3d                   # 该快照相对父提交改了什么
yame-cli version diff                           # 未提交变更的字段级 diff
yame-cli version diff 73a5f3d --entity request:collections/shop/get.req.yaml
yame-cli version restore 73a5f3d --force
```

- **第一次调用会建仓库并打一个初始提交。** `version::ensure_ready` 在仓库不存在时 `git init -b main` 并执行 `maybe_initial_commit`，把当时已经存在的所有 YAML 一次性提交为 `chore: initialize Yame workspace`。所以新建工作区后第一次 `version changes` 是干净的，这也意味着「初始快照」不是空仓库。
- **`version changes --json` 是 `{changes, sensitive}`**：`changes` 是 `ChangeEntity[]`（`id/level/kind/name/collection/method/detail/cascade/stableId/path/oldPath`），`sensitive` 是 `versionSensitive` 的 `SensitiveFinding[]`（`id/level/name/collection/requestId/field/code/path`）。一次调用给全界面面板要的两半数据，不用分两次查。
- **`version diff` 的两种形态都落到 `version::entity_diff`**：不带 hash 用 `version::changes` 的实体列表，带 hash 用 `version::snapshot_detail` 的实体列表，逐个取 `EntityDiff`。`--json` 输出 `[{entity, diff}]`，`diff` 就是 `EntityDiff{summary, sections[{title, rows[{kind,key,old,new,text,sensitive}]}]}`。`--entity` 接受实体 `id` 或 `stableId`（`req_…`），不匹配时报退出码 3 并列出当前可选的实体 id。
- **恢复是两步提交**：`version::restore` 先打一个 `恢复前自动保存` 备份提交，再 `checkout` 快照内容并提交 `恢复至 <short>`。`--json` 输出 `RestoreOutcome`，其中 `backupCommit` 就是撤销恢复用的那个提交。
- **敏感值拦截与界面弹窗同义**：`version restore` 在 `outcome.blocked` 时以**退出码 4** 结束，stderr 写明命中几处、命中在哪（`名称 · 字段 (code)`，最多列 5 条）以及 `--force` 可以强行恢复 —— 对应界面弹窗里的「仍然恢复」。`--json` 不改变这一点：被拒时 stdout 不输出 `RestoreOutcome`，只走 stderr + 退出码。
- 拦截判据是**当前工作区**的敏感值命中（`version::sensitive_findings`），因为恢复前的自动保存会把它们一起提交。所以工作区干净时 `restore` 永远不会被拦。
- 只读动作（`changes` / `snapshots` / `show` / `diff`）不写仓库；`restore` 是唯一会改工作区文件的命令。恢复单文件（界面里的「恢复单个文件」）不在本批范围。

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
scripts/cargo-target-dir.mjs    解析 cargo 实际产物目录（尊重 CARGO_TARGET_DIR 与全局配置）
skills/yame-cli/SKILL.md        agent 使用说明（索引，编译时嵌入 app）
skills/yame-cli/references/*.md 按模块拆分的 agent 参考，SKILL.md 按需指向
```

`lib.rs` 只把 `cli` 暴露为 `pub`，供 `main.rs` 分发；其余模块在 crate 内可见。

## 9. 输出与退出码

### 9.1 输出

- 默认输出面向人：短行、YAML 或状态摘要。
- `--json` 输出机器可读 JSON；错误仍写 stderr，以 `error: ` 开头。
- `--json` 目前覆盖 §5 表格里标 ✓ 的全部命令。没有人类文本以外的命令，也没有"只有人类文本"的命令。
- 全局选项 `--home`、`--workspace`、`--json` 可以出现在命令的任意位置，解析时先按 token 精确匹配剥离：

  ```bash
  yame-cli ls --json                    # 等价于
  yame-cli --json ls
  yame-cli ls --home /tmp/yame --json   # 混用也可以
  ```

  子命令的 flag（`--env --timeout --patch --steps --method --url --limit --show-secrets --secret --no-secret --disabled --enabled --domain --path --port --role --scope --file --enable --use --yes --force`）与全局选项不重名，不会被抢占；`--patch -` 的 `-` 是独立的 token，不会被当成全局选项。
- **唯一的例外是 `hook add --json '<hook>'`**：`hook` 之后紧跟一个 JSON 对象或数组时，这个 `--json` 留给命令当取值的 flag，而不是全局输出开关。其余情况（`yame-cli --json ls`、`yame-cli ls --json`、`yame-cli hook ls --json`）仍是全局开关；一个不以 `{` / `[` 开头的词不会被它吞掉。

### 9.2 退出码

| 码 | 含义 | 典型来源 |
| --- | --- | --- |
| 0 | 成功 | — |
| 1 | 断言失败 | `run` 有多条 `failed` 断言；`flow run` 某步断言失败 |
| 2 | 传输失败 | 连接失败、DNS 失败、超时、TLS；`run` 与 `flow run` |
| 3 | 用法错误 | 未知命令、未知 flag、缺参数、非法参数值（`Invalid --timeout`、`Expected KEY=VALUE`）、路径找不到 |
| 4 | 数据校验失败 | `Invalid patch JSON`、patch 里的未知字段、断言表达式/operator 非法 |

实现上 `CliError` 带一个 `code`，未分类的字符串错误默认归 3；只有需要区分语义的路径才显式标注 1/2/4。`flow run` 里传输失败优先于断言失败（传输失败时断言没有可判断的响应）。

### 9.3 敏感值

- secret 值除非显式 `--show-secrets`，不会出现在任何输出中：`env show`、`env list`、`cookies ls` 都遵守。
- `cookies ls` 的掩码规则与 env 不同：3 个字符以上的值显示 `••••••`，更短的值原样显示。
- OAuth 的 client secret 与 refresh token 永远不打印，只有 access token 会写 stdout。
- **`history show` 是唯一例外**：它输出的就是「上次实际发出的请求」，`{{变量}}` 已经替换成真实值，所以 Authorization 头里是解析后的 secret。这是快照的本义（排查"到底发出去的是什么"），但不要把它的输出贴进公开记录。`history` 列表与 `version diff` 仍然掩码。

## 9.5 破坏性命令

删除类命令在无人可问的 CLI 里不做交互式确认，必须显式带 `--yes`：

| 命令 | 不带 `--yes` | 带 `--yes` |
| --- | --- | --- |
| `history clear` | 退出码 3，说明会删掉多少条历史与全部响应快照 | 清空 `history.yaml` 与 `snapshots/` |
| `ws rm <name>` | 退出码 3，说明会删掉 `workspaces/<slug>` 目录 | 删目录；目标是最后一个工作区时 storage 报错 `At least one workspace must be kept` |
| `env rm <name>` | 退出码 3，说明会删掉多少变量与全部 secret | 删环境文件与 `.secrets.yaml` 里它那一段；删的是活动环境时由 storage 选出下一个 |

`rm <path>`（删节点）与 `rm` 系列不在其中：它们本来就是明确的单节点删除，与第 1、2 批保持一致。`version restore` 用 `--force` 而不是 `--yes`，因为它的拦截条件是「有敏感值待提交」，语义与界面弹窗的第二个按钮一致，见 §5.5。

### 9.4 Cookie Jar

工作区的 Cookie 存在 `<workspace>/.cookies.yaml`，不进 Git。`run`、`flow run` 与钩子的 `request` 子请求会自动捕获 `Set-Cookie`（含重定向跳转）并在下一次请求时发送。`--no-cookie-jar` 让本次执行既不发送也不记录。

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

开发态用 `npm run cli:install` 构建 debug app 并写入同样的启动脚本，或直接执行 `$(cargo metadata --format-version 1 --no-deps | jq -r .target_directory)/debug/yame --cli`（本机若设置了全局 `build.target-dir`，产物不在 `src-tauri/target`）。

## 12. 后续

- 在 CLI 中执行 hooks，或明确提供跳过/包含开关。
- 用 MCP 封装现有命令，保持 CLI 为唯一实现。
