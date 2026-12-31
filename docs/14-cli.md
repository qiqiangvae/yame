# 模块 14 · yame-cli

`yame-cli` 是 Yame 数据的命令行入口：同一份 `~/.yame`（或 `YAME_HOME`）目录，供脚本、CI 和 agent 读写文件夹、请求、流程、环境、历史、Git 与更新。它不引入第二套存储格式，直接调用 app 使用的 Rust 模块。

本文写的是**设计与语义**：为什么这样切、执行时内部发生了什么、失败时怎么判。命令的参数、示例、输出字段与逐条校验规则属于用法，定义在 `skills/yame-cli/`，那里是 agent 唯一的自足入口，本文不复述。

## 1. 目标与非目标

**目标**：用显示名路径寻址，不要求调用方预先知道 ID；写操作经过 storage 层（ID、slug、重命名、secret 拆分、原子写与 app 完全一致）；用当前环境解析 `{{变量}}`、params 与 auth，真实发送请求并写历史；复用 app 的导入、Git 与更新实现，避免行为漂移；除 `update download` 之外的读取与执行命令都提供 `--json`（见 §8.1）。

**非目标**：不编辑 `config.yaml` 的界面设置（主题、窗口布局仍由 app 管理）；不做多用户或远程协作（`--workspace` 只切换本机工作区）；不替代 MCP（CLI 是更轻的进程边界，MCP 可在其上封装）。

## 2. 架构

```
yame（唯一可执行文件）
  ├─ argv[0] = yame-cli 或 --cli ──> cli::run_cli()
  └─ 默认 ────────────────────────> Tauri commands
        └─> storage / http / git / importer / wire / update
```

- **同一二进制**：CLI 是 `src-tauri/src/cli.rs`，由 `main.rs` 按 `argv[0]` / `--cli` 分发；CLI 与 app 共享同一份存储、HTTP、导入、Git 与更新代码，安装包里只有一个可执行文件，不额外增加体积。写操作由 `storage::write_guard` 统一串行化（进程内 `Mutex`、跨进程 `<root>/.write.lock` 上的 `flock`），并在写前做内容 hash 的基线校验，冲突以退出码 5 结束（见 §6.1、§8.2）。
- **共享 wire 与更新核心**：`wire::build_send_input` 由 CLI 与文件驱动的 e2e 共用（app 自己的 wire 构造在 TypeScript 中，保持同一语义）；`update::{check, download, install}` 由 app 命令与 CLI 共用，Tauri 命令只负责取 `AppHandle` 的版本和状态目录。
- **容器寻址复用 storage**：`ls` / `show` / `mv` / `rm` / `rename` 都调用 storage 已有的树操作，不在 CLI 里另写一套遍历与落盘逻辑（见 §4）。

## 3. 数据根与工作区

- 根目录：`--home DIR` > `YAME_HOME` > `~/.yame`。启动时调用 `storage::bootstrap`：确保目录、配置与默认工作区存在，并返回工作区列表与 active workspace。
- 工作区选择：`--workspace` 按名称、slug 或 ID 匹配（**单次调用**的覆盖，不写配置）；未指定时用 `config.yaml` 的 `activeWorkspaceId`，只有 `ws use` 会改它。`ws current` 因此输出「覆盖后实际生效」的那个，而不是配置里的 active。
- `ws rename` 走 `storage::rename_workspace`：改 `workspace.yaml` 的 `name`，目录 slug 跟着新名字走（撞名时 storage 追加 `-2`），`id` 不变；旧名字只在这次调用里作为寻址用 —— 重命名是移动文件，不是加别名。
- `ws mv` 的 index 是 **0-based**、与 `ws list` 顺序一致，语义等于 `storage::move_workspace`（先取出再插入，超过末尾夹到末尾）；`ws rm` 直通 `storage::delete_workspace`，删整个 `workspaces/<slug>` 目录与 Cookie，删的是 active 时由 storage 换一个、删最后一个时 storage 拒绝 —— 规则属于 storage，CLI 只透传。
- `ws create --mark/--color` 与 `ws update [--name] [--mark] [--color]` 都落到 `storage::update_workspace_style`，标记与颜色的归一化（字素截断、颜色校验与 hex 规范化）只在存储层实现一次；`ws rename` 保留为 `ws update --name` 的同义入口，因为已有脚本在调它。`--mark ""` 清空标记等价于删掉 `workspace.yaml` 的 `mark` 键，不合法的 `--color`（既不是五个名字也不是 `#rrggbb`）按用法错误退 3（与其它「参数值不在枚举里」一致，不是数据错误），错误文案由存储层给出。两种 `--color` 写法与规范化规则见 `skills/yame-cli/references/io.md`。标记与颜色的字段语义见 [模块 01 · 存储格式](01-storage.md)。

命令形态见 `skills/yame-cli/references/io.md`。

## 4. 节点寻址

路径使用显示名，以 `/` 分隔：`Folder`、`Folder/Folder`、`Folder/Folder/Request`。这是设计契约 —— 磁盘上的 slug、id 与 order 都不进入寻址路径，因为调用方（脚本、agent、人）只知道显示名。

- 不带 `/` 的名称在整棵树内查找：恰好一个匹配时使用，多个匹配报错（exit 3）并逐个列出完整路径与节点 id。带 `/` 的路径同样按完整显示路径匹配，多于一个节点共用同一显示路径时也报歧义（exit 3）并列出各自的 id，不静默取第一条。名称区分大小写。
- 名字/路径解析不到时才把输入当作节点 id 精确匹配（`dir_…` / `req_…` / `flow_…`），覆盖所有以节点为参数的入口；名字优先，一个节点的显示名恰好长得像 id 时仍按名字命中。存量工作区里已经重名的节点靠 id 寻址解套。
- 写操作拒绝在同一个父容器下造出第二个同名兄弟：`folder create` / `flow create` / `req create` / `rename` / `mv` 的目标显示名已被兄弟占用时退出码 4，stderr 给出 `already exists: <path> (<id>); rename it first`，请求与流程再提示 `req duplicate` / `flow duplicate`，文件夹不提；什么都不写。`rename A A` 这类改名回自身不算撞名；`req create --parents` 复用已存在祖先文件夹，只拒末端节点撞名；`req duplicate` / `flow duplicate` 不拒，但没有 `--name` 时默认显示名按 app 的规则递增（`{name} copy`、`{name} copy 2`…），不会造出同名副本。
- `--json` 输出包含 `id`；`ls --json` 的 `NodeSummary` 只给 `type/name/path/id/method/url`，`relPath` 只有 `show --json` 才有。稳定引用要用 `id`：显示名可以被改名，id 不会。
- `show` 接受文件夹、请求与流程；`ls` 只接受容器，即根（不带路径）或任意层级的文件夹，给请求路径报 `is a request, not a container`。
- 容器只有一种，`--json` 的 `type` 因此只有 `folder` / `request` / `flow` 三个取值。
- `mv <path> <parent-path|/>`：目标 `/` 表示根（`tree/`），任何层级的文件夹也可以作为目标。唯一被拒绝的移动是把文件夹移进自身或它的后代 —— 这条限制对所有容器统一生效，没有「某类节点只能待在根」的特例。
- 建节点默认要求父级已存在：`req create` 在父级缺失时报 `Node not found`，不做隐式补建。`--parents` 是显式 opt-in：按路径逐段精确匹配（大小写敏感，无模糊匹配），只补缺失的层级，已存在的层级原样复用，每建一个文件夹在 stderr 报出。之所以不是默认，是因为拼错一段路径会静默变成新建文件夹；`--dry-run` 因此可以先预览要补的整条路径而不落盘。`req create` 的 `--patch` 与 `--method`/`--url` 复用 `req update --patch` 的同一份 `RequestPatch` 解析与字段白名单，不做第二套 schema；解析与 flag 冲突校验全部在第一次写盘之前完成，失败退 4 且磁盘上不产生任何节点或文件夹。两个来源对同一字段给出不同值时退 4 并点名字段，不静默取一个。`--curl` 是另一条一步建请求的路：整条 curl 命令（内联、`@file` 或 `-` 读 stdin）由 `src-tauri/src/curl.rs` 解析成 method / URL / headers / body / Basic 认证，字段与 app「从 cURL 粘贴」（`src/lib/curl.ts`）一致，两边由 `e2e/parity/cases.json` 的同一组 `curl` 用例钉住。它已经代表整条请求，与 `--patch`/`--method`/`--url` 同用退 3；命令里出现不认识的 flag 退 4、点名该 flag 并列出支持范围、提示改用 `--patch`，不静默丢弃也不建节点。`--curl --dry-run` 同样只预览不落盘。

## 5. 命令面

每个命令组一行：做什么，以及参数/示例/输出/校验细节在哪个 reference。

| 命令组 | 做什么 | 细节见 |
| --- | --- | --- |
| `ws list` / `current` / `create` / `use` / `update` / `rename` / `rm` / `mv` | 工作区的列举、切换、创建、改外观（`--mark` / `--color`）、改名字、删除与排序 | `skills/yame-cli/references/io.md` |
| `ls` / `show` | 列举容器子节点（`-r` 递归）、输出单个节点 | `skills/yame-cli/references/addressing.md` |
| `folder create` / `req create` / `rename` / `mv` / `rm` / `req duplicate` | 建文件夹/请求、改名、移动、删除、复制请求；create/rename/mv 撞同父同名兄弟退 4 | `skills/yame-cli/references/addressing.md` |
| `req update --patch` / `--ops` / `--body` / `--method` / `--url` | 按 `RequestPatch` 更新字段，或用增量 ops 增删 headers/params、按谓词替换断言，整份换掉 body，或只改方法与 URL | `skills/yame-cli/references/requests.md` |
| `assert list` / `add` / `rm` / `toggle` / `suggest` | 按条增删改查断言，写入前校验表达式与操作符；`suggest` 现发一次或按 `--from` 读历史快照给候选 | `skills/yame-cli/references/assertions.md` |
| `run <path>...` | 解析并发送一条或多条请求；路径可为文件夹，按树顺序展开请求与流程，默认遇错即停，`--continue-on-error` 跑完汇总 | `skills/yame-cli/references/requests.md` |
| `check [path]` | 只读静态检查整棵子树（默认全工作区）：未定义变量、悬空流程步骤、坏钩子引用、本机缺失的 body 文件、断言表达式 | `skills/yame-cli/references/check.md` |
| `flow create` / `flow update` / `flow duplicate` | 建流程（撞名退 4）、整份改写名称与步骤、连同步骤引用复制一份（默认名自动递增） | `skills/yame-cli/references/flows.md` |
| `flow step add` / `rm` / `mv` | 单步插入、删除、移动（1-based） | `skills/yame-cli/references/flows.md` |
| `flow run` | 顺序执行流程步骤，默认遇错即停 | `skills/yame-cli/references/flows.md` |
| `history` / `history show <id\|last> [--request <path>] [--pick]` / `history diff <a> <b>` / `history diff --request <path>` / `history resend <id>` / `history clear` | 最近的执行历史、读某条快照（`last` 取最新一条带快照的记录，`--request` 取该请求最新一条带快照的记录，`--pick` 按选择器取响应的一段，见 §5.1）、比较两条快照的响应正文（`--request` 直接比该请求最近两条，有差异退 9）、按快照原样重发、清空历史 | `skills/yame-cli/references/io.md` |
| `env list` / `show` / `set` / `unset` / `create` / `rename` / `duplicate` / `import` / `rm` / `use` | 环境与变量（含 secret 标记与掩码、重命名、复制、.env 导入） | `skills/yame-cli/references/environments.md` |
| `hook ls` / `add` / `rm` / `toggle` | 请求级与工作区级钩子，写入前校验类型与必填项 | `skills/yame-cli/references/hooks.md` |
| `auth status` / `auth token` | OAuth 2.0 令牌缓存状态与取 token | `skills/yame-cli/references/oauth.md` |
| `cookies ls` / `rm` / `clear` | 工作区 Cookie jar 的读取与清理 | `skills/yame-cli/references/cookies.md` |
| `version changes` / `snapshots` / `show` / `diff` / `restore` | 版本中心的变更、快照、字段级 diff 与恢复；`show` / `diff` 可用 `--path` 收窄到一个文件、节点或文件夹 | `skills/yame-cli/references/version.md` |
| `import <file>` | 导入 Apifox / Postman v2.1 / OpenAPI 3 / Swagger 2.0 | `skills/yame-cli/references/io.md` |
| `git status` / `git commit` | 当前工作区仓库的状态与提交 | `skills/yame-cli/references/io.md` |
| `update check` / `download` / `install` | 检查、下载、安装更新 | `skills/yame-cli/references/io.md` |

两条跨命令组的固定行为：`import` **总是新建一个根级文件夹**，没有合并模式（导入是「把一份外部 spec 变成一棵新子树」，合并语义会让重名与来源归属不可判定）；按条操作（`assert *`、`hook *`、`flow step *`）对外是单条语义，内部读全量 → 改一条 → 整份写回，而整份覆盖的后门（`req update --patch`、`flow update --patch`）写入前不校验，错了要等 `run` 才暴露。

`req update --patch`、`req create --patch` 与 `flow update --patch` 接受 `show --json` 原样回传：`type` / `id` / `order` / `createdAt` / `relPath` 是节点的只读字段，解析时统一丢弃（白名单只在 `src-tauri/src/cli.rs` 的 `READ_ONLY_PATCH_FIELDS` 定义一处），stderr 打一行 `已忽略只读字段：…`，永不写盘。这样读、改、写回不需要先做投影，改 body / hooks 这类整份写的字段时也不会因为漏删一个键退 4。只有只读字段、也没有 `--method`/`--url` 的 update patch 退 4 并报 `没有可写字段`，不写盘；`req create` 收到同一形态仍建默认请求；白名单之外的未知键（如 `urls`）照旧退 4 点名字段。

`req update` 的几种写法分别面向不同调用：`--patch` 是 `RequestPatch` 的整份字段替换，与界面保存同一契约；`--method`/`--url` 是只改这两个字段的快捷形态，内部同样构造一个只带这两个字段的 `RequestPatch`，走同一把写锁、同一份基线校验、同一套序列化和 `--force`，不新开写入口 —— 其余字段由 patch 的 `Option` 语义保证原样不动。它存在的理由是「改一下重发」是最日常的动作，而 patch 形态要求调用方先 `show` 再把字段塞进 JSON，穿过 shell 时 `{{变量}}`、引号与 `$` 都要手工转义，拼错一次就把请求改坏；flag 直接由 argv 传入，不经过第二层解析。方法名只接受界面可选的七种（`GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`/`OPTIONS`），大小写不敏感，其余退 4 且不写盘：storage 会把拼错的方法原样存下、发送时静默退回 GET，这种「存下来但行为变了」比当场报错更难发现。`--url` 原样写入，不补协议、不去尾斜杠、不解析变量；含 `?` 时退 3 并要求改用 `params`，因为 `wire` 把 params 逐字追加在原样 URL 之后，内联查询串会和 params 叠成两段。`--ops` 是 CLI 专用的增量编辑，只对 `headers` / `params` 追加或按键删除条目，并按谓词替换单条断言，它与 `--patch`（含同时给出的 `--method`/`--url`）及单独的 `--method`/`--url` 互斥（同用退 3）；`--method`/`--url` 可以并入 `--patch`，但同一字段两边给出不同值时退 4 点名字段。分开的理由是一条 300 行 body 的请求加一个请求头，不该把整条请求读出来再逐字抄回去 —— 读、改、回写三步和「抄漏一段就把别处改动改回去」的风险都随 body 长度增长，而增量写法只需要发送那一个条目。`--ops` 复用同一把写锁、同一份基线校验和同一套序列化，落盘结果与等价整份改写逐字节一致；失败（含谓词命中 0 条或多条）时什么都不写。字段形状、匹配规则与退出码 6 见 `skills/yame-cli/references/requests.md`。

`--body` 是「整份换掉请求体」的快捷形态，与 `--patch` / `--ops` 互斥（同用退 3），只改 `body.raw` 和可选的 `type`，不碰 `form` 与 `file_path`。三种写法的分工按替换范围固定：`--body` 换整份 raw body、`--ops` 改 headers/params/assertions 里的一个字段、`--patch` 改任意字段集合。值三态：字面内容、`@文件`、`-` 读 stdin；`@@文本` 是去掉前缀 `@@` 后的字面值，用来写出本身以 `@` 开头或以 `-` 为全文的 body（`@@-` 写入 `-`，`@@@x` 写入 `@x`），任何字面值都能这样加 `@@` 前缀写出，不留下无解情形。读到的字节原样写入，不美化、不裁空白、不改行尾。内容**不做类型校验**，也不因输入形态推导 type：纯文本经管道进来、请求 type 是 json，就仍按 json 存 —— 「原样写、不校验」是契约而非疏漏。`--body-type` 只接受界面可选的七种类型，缺省沿用请求当前 type（请求本没有 body 时用 json）；只给 `--body-type` 时仅切换 type、保留 raw。输入不是合法 UTF-8 时退 4 并说明 `body.raw` 只存文本，绝不静默替换字符；`@-` 按文件名 `-` 读取而不是 stdin 的别名，要读 stdin 用单独一个 `-`。form 与 binary 类型的 body 存的是 form 字段或文件引用而不是 raw，带 `--body` 时退 4 并提示改用 `--patch`，不静默把 type 改成 json。写入沿用 `req update` 既有的写锁、`--force` 与基线校验；基线比的是磁盘上该文件的原始字节（哈希），不是解析后再序列化的结构，所以只改 body 时其他字段逐字节不变。它存在的理由与 `--method`/`--url` 相同：改 body 是最常见的动作，而 patch 形态要把整段 body 塞进 JSON 字符串字段，引号、换行、反斜杠与 `$` 都要手工转义，出错就写坏请求。参数形态与示例见 `skills/yame-cli/references/requests.md`。

### 5.1 `run` 语义

1. 选环境：`--env` 按名称或 ID 匹配，否则 active environment，再退回第一个环境。
2. 用所选环境的已启用变量建立本次运行的**内存变量集**，按与 `flow run` 相同的顺序执行全部 `pre` 钩子（工作区全局→请求自身，尊重请求的 `disabledGlobalHookIds`）：`oauth` / `extract` / `set` / `delay` 与流程步骤一致，`script` 可以改写本次要发的请求（方法、URL、头、body），`request` 钩子按目标请求自己的认证与 `disabledGlobalHookIds` 先发一次并抽取变量。钩子写入只更新这份内存变量集，不写回环境文件，也不把变量值写入 `.secrets.yaml`。`script` 因读取一个没人写过的变量而失败时，错误信息里 `Missing variables: <key>` 点名具体缺哪个变量。`--var KEY=VALUE`（可重复）在每次钩子执行后重放，始终覆盖钩子写入、优先级最高；key 必须已在所选环境中或由启用的钩子写入，否则退出码 3 且不发送。然后对 URL、params、headers、body、auth 做 `{{name}}` 替换，**未解析的变量保留原样**并在 stderr 列出 —— 保留而不是清空，是为了让「变量拼错了」在输出里看得见。以 `$` 开头的是内置生成器（`{{$uuid}}`、`{{$timestamp}}`、`{{$randomInt:1:100}}` 等），优先于同名变量、每次出现重新生成，语法与参数错误见 `skills/yame-cli/references/generators.md`；参数错误或未知生成器按未解析变量处理，不新增退出码。接着合并 enabled 的 params 与 `apiKey` query 参数，注入 Bearer / Basic / API Key 认证；`oauth2` auth 的 token 换取（以及 `oauth` pre 钩子）在 `--no-hooks` 下跳过。`--header "NAME: VALUE"` / `--param KEY=VALUE`（均可重复）是本次运行的一次性覆盖，不写请求文件与环境，并且最后应用：`--header` 同名后值覆盖前值（名字大小写不敏感），并把请求文件、`apiKey` 注入与 `oauth` 注入的同名头**整体替换**为单值（多值头如 `Set-Cookie` 也一样，不留残值）；`--param` 先删除 URL query 与 params 中该 key 的所有出现，再只追加一次，所以不会出现 `page=1&page=2`。缺冒号 / 等号或空名字在发送前退出码 3。
3. 通过 `http::execute` 发送；超时取 `--timeout`，否则请求文件的 `timeoutMs`，否则 config 的 `request.timeoutMs`，夹在 1–300 秒；`--no-follow-redirects` 覆盖 config 的重定向设置，`--no-cookie-jar` 让本次既不发送也不记录 Cookie（见 §8.3）。
4. 响应无传输错误时按与 `flow run` 相同的顺序执行全部 `post` 钩子（请求自身→工作区全局），类型与 pre 相同（`script` 可读响应，`request` 可再发一次并抽取）；post 钩子写入的变量进入同一份内存变量集，`--var` 仍在每次钩子后重放。
5. 发送后无论成功或失败都写一条历史与 `snapshots/<hist-id>.json` 快照（URL 用最终 URL，`script` 钩子改写过的请求按改写后的实发内容入快照）—— 历史回答「我发出去的是什么」，所以失败也要留；但 `pre` 钩子失败不发送、不写历史，`post` 钩子失败时响应与历史照写。该次实际用于解析的环境名一并写入条目（显式无环境记 `null`，早于该字段的旧记录保持缺失），`history show` 的文本输出因此能把环境名与当时的 URL 并排显示。`--var` 覆盖的 secret 键在快照中按 `********` 掩码。「这条请求上次返回了什么」是最常见的排查动作，所以 `history show --request <path>` 直接定位到该请求最新一条带快照的记录（路径解析与过滤口径与列表的 `--request` 同源），不必先 list 再从定宽列里切 id；该请求没有任何带快照的记录退 3 并在 stderr 以 `no snapshot for request:` 开头，与路径错误区分开。形态与退出码见 `skills/yame-cli/references/io.md`。
6. 响应无传输错误时评估请求的 `assertions`（见 [模块 17 · 断言](17-assertions.md)），是在 post 钩子跑完之后，`expected` 使用本次运行内存变量集（环境基线 → 钩子写入 → `--var` 最高）插值。输出默认是状态行 + 文本 body（二进制响应打印大小与 content-type），`--json` 输出完整 `HttpResponse` 外加 `assertions` 与 `hooks` 数组（`hooks` 与 `flow run` 步骤的钩子结果同形状，按执行顺序）。文本输出不打印钩子结果。
7. `--pick <selector>` 把 stdout 的文本输出换成选中值：每个命中打印一个 JSON 字面量（字符串带引号、对象/数组紧凑单行、`null` 打印 `null`），stdout 不打状态行与 body。状态行改走 stderr，字段与顺序和不带 `--pick` 的文本状态行一致（状态码 + 状态文本 + 耗时ms + 响应大小），有断言时 `Assertions: <passed>/<enabled> passed` 也在 stderr；单条输出顺序为状态行 → 命中值 → 断言汇总，多路径每条顺序为 `== <path>` → 状态行 → 值 → 断言汇总。这行只做可见性：不加开关时 HTTP 4xx/5xx 不改变退出码，成败仍由断言判定；要让状态码本身决定成败，用 `--fail-on-http`（见本节末尾）。它只作用于文本输出（与 `--json` 或 `--dry-run` 同用退出码 3），断言照常求值、历史照常写完整快照；断言失败以 1 结束并优先于零命中，合法但零命中以 4 结束，选择器语法错误在发送前按 3 拒绝。`--pick` 可重复，多个选择器共用同一次发送（只发一次请求、只写一条历史），命中按参数顺序输出，同一个选择器的多个命中连续成组。多个 `--pick` 时每行都带 `<选择器原文> = ` 前缀：两个选择器可能命中同一个字面量，不加前缀无法溯源；只有单个 `--pick` 时 stdout 与不支持重复之前逐字节一致。任一选择器零命中即整体按 4 结束，而不是混合退出码：已命中的行照常输出，stderr 逐个点名未命中的选择器（`--pick <selector> 没有命中`，一个选择器时不命中时仍打原来那句原因）。`--pick` 重复与既有拒绝不变：与 `--json`、`--dry-run`、文件夹路径、流程同用仍按 3 拒绝，且一条请求都不发。多路径 `run` 下每个 `--pick` 逐条应用到各自的响应：零命中的条目按 4 计 fail，汇总行在 `passed x/y` 后单列 ` · pick 未命中 N 条`（这些条目已是不通过的一部分，不重复累计），断言失败仍优先并按 1 结束；选择器语法错误仍在校验阶段按 3 整体拒绝，一条都不发送。选择器解析与求值由 `print_request_run` 的调用路径与 `history_show_pick` 共用同一个「选择器 → `Vec<String>`」函数（`src-tauri/src/cli.rs` 的 `pick_values`），`history show --pick` 作用于快照的完整 `response`（无需存储迁移），不发送、不写历史，且只接受一个选择器（重复按 3 拒绝）。

`--pick` 的新旧语法归属固定如下，两套求值器互不混用：

| 选择器形态 | 归属 | 求值对象与语义 |
| --- | --- | --- |
| `$` 开头：`$`、`$.a`、`$['a']`、`$[0]`、`$[*]` | 既有 JSONPath | 只读 `response.body_text`，输出逐字节不变；旧语法错误（如 `$..a`）发送前退出码 3 |
| 断言左值：`status`、`duration`、`size`、`contentType`、`text`、`header("Name")`、`json("$.path")`、`length(...)` | 断言表达式解析与求值器（`src-tauri/src/assertions.rs`） | 对整个 `HttpResponse` 求值，与断言 `eval_expr` 同一处理：`duration` 取 `time_ms`、`size` 取响应 `size` 字节数、`text` 取截断后的 `body_text`、`json(...)` 零命中为 missing。完整语法见 `skills/yame-cli/references/assertions.md` |

只接受单个叶子选择器（一个左值或包住它的 `length(...)`）；出现运算符或组合表达式（`==`、`&&`、`||`、比较）以及无法解析的非左值都在发送前退出码 3。`header("Name")` 大小写不敏感、按响应到达顺序；单值打印一行 JSON 字面量，同名多值打印一行 JSON 数组——这是有意约定，类型不随响应内容静默变化，调用方可以稳定解析。合法选择器没有命中（缺失的头、不存在的键、通配符遇到空数组、无文本 body）退出 4 且 stdout 为空；`json(...)` 遇到非 JSON body 也退出 4，并在 stderr 标明不是 JSON；`text` / `contentType` / `header(...)` 在非 JSON 响应上照常命中。这样设计是因为 agent 读响应通常只要一个字段，整段 body 进上下文既贵又会因截断丢掉关键值，而响应头在文本输出里根本不出现；命中值保持 JSON 字面量而不是裸字符串，调用方才能直接按类型解析；状态行留在 stderr，是为了只读值的调用方仍能看出这条是 500 而不是 200；选择器复用断言左值语法，agent 不必为取值再学第二套写法。命令形态与逐项输出约定见 `skills/yame-cli/references/io.md`。

传输错误（连接失败、DNS、超时、TLS）**退出码 2**，断言失败 **退出码 1**，钩子失败（`error` / `warn` 且 `continueOnError=false`，复用 `fails_step` 判定）**退出码 8**；传输错误时断言根本不会被评估，所以两者不会混淆。`pre` 钩子失败不发送、不写历史、stdout 为空，stderr 一行 `hook "<name>" failed: <error>`；`post` 钩子失败时响应照常输出、历史照写、断言照常评估，仅钩子失败退 8，断言也失败时按 1 退并在 stderr 同时打出钩子失败行与断言摘要。优先级是传输（2）＞断言（1）＞钩子（8）＞ `--fail-on-http`（7）。

单请求 `run` 与 `flow run` 共用同一执行器、同一顺序（pre 全局→请求、post 请求→全局，尊重 `disabledGlobalHookIds`）和同一套钩子类型，**工作区全局钩子也对单条 `run` 生效**；同一个请求在应用、单条 `run` 与流程里行为一致，带 `script` 签名或 `request` 前置取数的请求不必再为它造一次性流程。`--no-hooks` 不跑任何钩子（含 `oauth` pre 与 token 交换），也不睡 `delay`。`--dry-run` 同样不执行钩子、不交换 token、不睡 `delay`。`assert suggest` 的行为不变（现发仍只跑 `oauth` pre）。

`run` 接受多个路径，且任何一个位置参数可以是**文件夹**。所有路径先全部解析并完成文件夹展开，任何解析或用法错误都在发送之前退 3，一条都不发。显式多路径里的流程仍是用法错误（退 3，提示一次只跑一个流程用 `flow run`）；文件夹展开出的流程则与请求按同一顺序逐条执行，走 `flow run` 的同一执行器与输出。

**展开顺序是契约**：先列文件夹的直接子节点中的请求与流程，按 storage 的树顺序（`order` 后名字，大小写不敏感，同名再按原串），再按同一顺序递归每个子文件夹；子文件夹内部仍是「先本层请求与流程，再更深一层」。文件夹节点的位置不影响其子节点的插入点 —— 同级文件夹永远排在同级请求与流程之后。隐藏文件与 `.flow.yaml` / `.req.yaml` 以外的文件不参与展开。

每条请求各发一次、各跑自己的 pre/post 钩子、各写一条历史与快照、各套一次 `--var` / `--env` / `--timeout` 等选项；流程步骤不写历史（同 `flow run`）。**默认第一条失败即停**，后面的条目不再执行；`--continue-on-error` 跑完整个展开列表再汇总，流程内部也改用 `continue` 模式（断言 / HTTP 状态失败后继续步骤，传输、钩子、请求缺失仍停）。两种模式下只要有失败，退出码仍非零。`--no-hooks` 只作用于请求条目；流程按其自身的钩子语义运行。

文本输出在每条前打印 `== <path>`，末尾一行 `passed N/M` 后再逐条列出失败项；`N` 是展开出的计划总数，早停时汇总行追加 ` · 中途停止，已跑 X/N`。失败项按归属分两类，便于区分是文件夹里某条请求挂了，还是某条流程自己跑挂了：

- 请求条目：`  <path>: <reason>`，退出码取该条请求的既有错误码（1 断言 / 2 传输 / 4 数据 / 8 钩子）。
- 流程条目：`  flow <path>: Flow failed: <流程名> · step N "<步骤名>" · <原因>`，退出码取 `flow run` 的同一判定（1 / 2 / 7）。

**退出码取展开顺序中的第一条失败**；全部通过为 0。零路径是用法错误（退出码 3）。空文件夹（展开后没有任何请求或流程）退 0：文本模式在 stdout 打印 `nothing to run`，不发送任何请求。

文件夹是隐式展开，所以必须可见：展开非空时，发送前在 stderr 打印一行 `running N entries from <folder>[, <folder>...]`。

`--json` 仍是单个 batch 文档，`total` 是计划总数，`runs` 只包含实际执行过的条目（早停时少于 `total`），每条带 `path`；dry-run 条目带 `request`。文件夹运行时文档新增 `expandedFrom` 字段（来源文件夹路径数组），每条流程条目的 `flow` 字段就是 `flow run --json` 的完整结果。流程条目同时带 `code` / `error`，与请求条目同形。`expandedFrom` 与流程条目的 `flow` 都是新增字段，不改变既有字段含义；显式多路径、单条路径的 `--json` 不出现 `expandedFrom`。

`--out`、`--pick`、`--dry-run` 都只服务一条响应，与文件夹路径连用一律退 3，并在 stderr 点名是哪个 flag 与哪个文件夹。单条请求路径的输出、退出码与历史写入保持不变。历史上多给的路径被静默丢弃（只跑第一条且退出 0），这是修复；命令形态与输出示例见 `skills/yame-cli/references/requests.md`。

`run <单个请求> --out <file>` 把这次响应的**完整响应体字节**写到 `<file>`，口径与界面响应面板的 Save 一致：有 `bodyText` 按 UTF-8 写入，否则解码 `bodyBase64`；它是响应体字节，不是线上压缩/传输字节。落盘走同目录定长临时文件 `.yame-out-<pid>-<rand>.tmp`（不拼目标全名，避免 `NAME_MAX`）再 `rename` 覆盖目标：同一本地文件系统上 rename 原子可见，**不承诺 fsync / 掉电持久性**；进程被信号杀死可能残留 `.tmp`，成功、写盘失败与传输失败这些可捕获路径都会清理 `.tmp`。只支持 macOS / POSIX。不查目标是否存在、直接覆盖；目标是 symlink 时替换 symlink 本身而不是跟随；新文件按 umask 新建，不保留旧文件权限与属主。发送前做 preflight：`--out` 是目录、父目录不存在或不可写时**退出码 3**，不发请求、不建文件（目录不可写但目标文件可写时 `--out` 退 3，是相对 shell `>` 的有意差异）。收到响应后写盘失败（EACCES / ENOSPC / rename 失败）**退出码 4**，旧文件不变、无 `.tmp`，stderr 给出路径与原因；`truncated` 响应照写截断后的 body 并在 stderr 明示，同样以**退出码 4**结束，不提供 `--allow-truncated`——两者都意味着「请求已经发出、但产物不可信」，**不要盲目重试**（重试会再发一次带副作用的请求）。它只作用于单个请求：与 `--dry-run`、流程路径或多条路径同用都在发送前退出码 3；不带 `--out` 的命令输出逐字节不变。输出约定：文本模式下 stdout 只打状态行与断言行、不回显 body，stderr 一行 `saved N bytes to <path>`；`--json` / `--pick` 的 stdout 与不带 `--out` 时逐字节一致，文件始终是完整 body。与 `>` 重定向的分工：`>` 在发送前就截断目标文件，传输失败会留下空/半截文件，而 `--out` 传输失败时保持旧文件原样、目标不存在就不新建；`>` 跟随 symlink 且沿用旧文件权限，`--out` 都不保留；`--out` 拿走 body 不污染 stdout，脚本按退出码 3 / 4 分支即可。命令形态与示例见 `skills/yame-cli/references/requests.md`。

`--fail-on-http[=CODES]` 让状态码本身参与成败判定，给 CI 与 agent 一个不用读文本的答案：裸开关把 `>=500` 视为失败，显式码表（逗号分隔的 `4xx` / `5xx` 类别或 `404` 这样的具体码）整体替换默认值，所以 `--fail-on-http=4xx,5xx` 才把 4xx 一起算进去。4xx 不默认算失败：401 / 404 / 429 常是断言对象或探测结果。开关关闭时输出、退出码与历史写入逐字节不变。判定的先后是传输（2）→ 断言（1）→ 钩子（8）→ 状态码（7）；只有「其他都没错、仅状态码被拒」才用**新增退出码 7**，同时有传输、断言或钩子失败时照旧报 2 / 1 / 8，并在 stderr 另起一行写明哪个请求返回了什么状态，不吞掉原有失败信息。多路径下 HTTP 失败计入 `passed`，汇总行追加 ` · http 失败 N 条` 并逐条列出命中的路径与状态码；逐条 stdout 正文、`--pick` 输出与 `--json` 文档结构都不变（状态码本来就在 `response` 里）。`run <flow>` 与 `flow run` 用同一套开关，判定接在失败步骤上（见 §5.2）。

`run --dry-run` 在步骤 2 的变量解析与静态 auth 注入之后、任何副作用之前返回：打印 method / URL / headers / body（退出码 0），不调用 `http::execute`、不写历史与快照、不读写 Cookie jar、不执行任何钩子（包括 oauth pre-hook）、不换发 token、也不睡 delay，不向 token 端点发任何请求、不改动 token 缓存文件。未定义变量原样保留为 `{{name}}` 并在 stderr 列出。secret 变量按 `{{name}}` 引用位置掩码（解析时替换成 `********`），不做按值全局替换；Basic 等 base64 派生 header 不在掩码覆盖内，stderr 会说明，`--show-secrets` 才展开真实值并在 stderr 提示。`--json` 输出与历史快照同形状的 `SendRequestInput`（多路径时是包含每条 `request` 的批次文档），受同一掩码规则；`--dry-run` 只预览请求，流程路径（包括多路径列表中的流程）、文件夹路径与不带 `--dry-run` 的 `--show-secrets` 都是用法错误（退出码 3）。`--env` / `--header` / `--param` / `--timeout` / `--no-follow-redirects` / `--no-cookie-jar` 照常生效，因此预览与真实发送的 wire 一致。参数与示例见 `skills/yame-cli/references/requests.md`。

OAuth 请求的预览只读地复用缓存 token：请求用 `oauth2` auth 或带启用的 `oauth` pre-hook 时，用与真实发送同一套缓存键读取 `.secrets.yaml` 里的 token，只要它未过期（与 `ensure_token` 共用一个过期判定），就按真实发送的注入位置放进预览——`oauth2` auth 注入 `Authorization: Bearer`，`oauth` pre-hook 把 token 写进它配置的变量，因此 header 里的 `{{hook变量}}` 也会解析。未命中 `--show-secrets` 时 token 一律走既有掩码分支显示为 `********`（文本与 `--json` 相同），`--show-secrets` 才给真值。命中时 stderr 为 `dry-run: using cached token, expires at <ISO>; a real send may refresh it or get a 401`，未命中（无缓存或已过期）为 `dry-run: no usable cached token; a real send would exchange/refresh one` 并保持无 Authorization。两态都不刷新、不换发、不发请求，所以预览不等于实际发送的剩余差距只有 Cookie jar（真实发送会附加 jar 里的 Cookie）与 hook 的后续副作用。

`assert suggest --from <id|last>` 走快照而不是发送：定位方式与 `history show last` 同源（最新一条带快照的记录，含失败记录，只要它有 body），把快照的 `response.bodyText` 交给与现发完全相同的候选生成器，跳过 `http::execute` 与 oauth pre 钩子，不发请求、不写历史。这样给 POST 建单、退款这类接口加断言不必再打一次。代价是快照可能来自旧环境、也可能早于请求定义的最近改动：候选只对「那次响应」成立，不代表对当前请求定义仍成立，stderr 会打印快照时间与环境。`truncated` 的快照直接拒绝（退出码 4），不拿残缺 JSON 给候选；无文本响应体与非 JSON 体是两条不同的 4。`--env` / `--timeout` / `--var` 只塑造现发，与 `--from` 同用按 3 拒绝。命令形态与输出见 `skills/yame-cli/references/assertions.md`。

`history diff <a> <b>` 取两条快照的 `response.bodyText` 逐行比较，「改一下重发」之后不用把两份 body 拉进上下文再自己比。`a` / `b` 都是历史 id 或 `last`、可混用，两侧属于哪条请求不限（比同一条请求的两个环境、或比两条不同请求都成立）。`history diff --request <path>` 是「改一下重发、看变了什么」的一条命令形态：取这条请求**最近两条带快照的记录**直接比，`a` 固定是旧的那条、`b` 是新的，所以 `added` 行属于刚刚这次。取法是按时间从新到旧扫描、**跳过** `hasSnapshot=false` 的条目再取前两条（不是先取最近两条再截断），失败但有快照的记录照算 —— 与 `history show --request` 同一过滤口径；`--request` 与两个位置参数互斥，在参数解析阶段退 3，一条历史都不读。带快照的记录 0 条退 3 并以 `no snapshot for request:` 开头，只有 1 条退 3 并以 `need two snapshots for request:` 开头：沿用 3 而不新开退出码，靠固定前缀区分；路径不是请求（文件夹、流程、不存在）同样退 3，措辞与 `history --request` / `history show --request` 同源。**它只按请求路径过滤，不区分环境与参数**：同一路径在不同 `base_url` 或变量下跑过的两份快照仍会被比，看到差异先确认这两次是不是同一环境。规范化口径与界面快照对比是同一套：单一事实来源在 `docs/07-response.md` §8（稳定键序 + 2 空格缩进 + 数字按 JSON 数值语义），实现是 `src-tauri/src/text_diff.rs`，与 `src/lib/textDiff.ts` 跑同一份语料 `e2e/parity/cases.json` 的 `diff` 段 —— 跨语言无法共享代码，口径由语料约束而不是靠注释对齐。文本输出是 `N added, M removed, K unchanged` 汇总行加变化块，块内每行形如 `- <左行号> | 原文` / `+ <右行号> | 原文`，块之间空一行，未变行不打印；零差异时只打印 `same`。`--json` 输出 `a`、`b`、`same`、三个计数、`canonical` / `raw` / `coarse` 与 `rows`（`kind` 为 `equal` / `add` / `del` / `change`，行号与文本在 `left` / `right` 里）；`--only-changed` 去掉 `equal` 行，文本模式下连汇总行一起省掉。**有差异时退出码 9**，无差异 0 —— `--json` 的 `same` 与退出码出自同一个结构体字段，不会互相矛盾；差异不是错误，所以 stderr 不打 `error:` 行。快照缺失、读取失败或任一侧是二进制（只有 `bodyBase64`、没有 `bodyText`）退 4 并在 stderr 点名是 `a` 还是 `b`；两个参数都是 `last` 时比较同一条快照、判零差异。超过 1 MB（1 048 576 个 UTF-16 码元，与 `DIFF_RAW_LIMIT` 同值）或任一侧不是 JSON 时按原文逐行比较，stderr 说明这次是原文比较，不做静默截断。正文打的是快照里解析后的真实值，敏感性口径见 §8.3。

`history resend <id>` 不走上面对请求文件的解析链路：它把快照里当时实际发出的 wire 请求（变量已解析、认证头已注入）原样交给 `http::execute` 重放，**不重新解析变量、不跑钩子、不评断言**。输出与退出码对齐 `run`（`--json` 是完整 `HttpResponse` 加空的 `assertions` 数组；传输失败退出码 2，HTTP 4xx/5xx 仍为 0）。非 GET/HEAD 可能重复副作用，必须带 `--yes`，否则退出码 3、不发送、不写历史并提示补 `--yes`；带 `--yes` 时 stderr 先打印脱敏摘要（method、URL 与 body 字节数，不含请求头与 body 内容）。未知 id、`hasSnapshot=false`、快照字段不完整（严格反序列化失败，不降级成残缺重发）或快照引用的本地文件已不存在都按无法重发处理：退出码 3，不发送。发送成功后新增一条历史并继承原 entry 的 `requestId` / `requestName` / `environmentName`；发送成功但历史写入失败时退出非 0，stderr 说明请求已发送、历史写入失败，且不自动重试。命令形态与输出示例见 `skills/yame-cli/references/io.md`。

### 5.2 流程运行

流程由 `flow create` / `flow update` / `flow step` 维护，步骤保存为 `requestId` 列表（数据模型见 [模块 16 · 流程](16-flow.md)）；命令形态见 `skills/yame-cli/references/flows.md`。引擎层语义：

1. 用 `--env` 或活动环境的已启用变量初始化本次运行的**内存变量集**，不写回环境，结束后丢弃。接着逐步执行：`pre` 钩子（全局→请求）→ 发送请求 → `post` 钩子（请求→全局）→ 断言评估；每步是请求自身，含请求的 `disabledGlobalHookIds`。`script` 在内嵌 QuickJS 沙箱里执行（与应用同一引擎，见 [模块 12 · 钩子](12-hooks.md)），`extract` 读响应体或响应头，`request` 调用同工作区请求并提取。
2. 钩子 `warn`（提取未命中）或 `error` 且未设 `continueOnError`、传输失败、请求缺失、任一启用断言 `failed`、以及 `--fail-on-http` 命中的响应状态都判定该步失败。默认（`stop`）流程停止、后续步骤记为 `skipped`；`--continue-on-error` 对应界面批量运行的「不中断」模式，**断言失败或 HTTP 状态失败后继续执行后续步骤**，但传输失败、钩子失败、请求缺失仍然停止 —— 后几种情况下后续步骤缺少可依赖的变量。任何一种模式下只要有步骤失败，最终 `status` 仍是 `failed`、退出码非零。
3. `--from <N>`（1-based）从第 N 步开始：前面的步骤记为 `skipped`、注明起点且不发送；变量基线仍取环境，所以被跳过步骤本该提取的变量在后续步骤里缺失（URL 引用即按未解析变量判定传输失败）。`0` 或超出步骤数是用法错误（退出码 3），并打印步骤总数；可与 `--continue-on-error` 并用。`--json` 结果里的 `fromStep` 是起点。
   `--to <N>`（1-based）跑到第 N 步为止：之后的步骤记为 `skipped`、`skipReason` 为 `after-to`、注明截断步号且不发送；与 `--from` 组成 `[from, to]` 区间，区间前的步骤 `skipReason` 为 `before-from`。`skipReason` 是给下游区分「用户主动截断」与「失败中断」（`aborted`）用的，`status` 取值不变。`--to 0`、`--to` 小于 `--from`、`--to` 超出步骤数一律是用法错误（退出码 3，打印步骤总数），不做静默夹取，也不发送或打印半截结果；`--json` 结果里的 `toStep` 是终点（不带 `--to` 为 `null`）。
4. 不写历史记录（一次流程跑十几个子请求，逐条入历史会让历史面板失去意义）。失败时 stderr 给出一行摘要（步骤序号、步骤名、原因）；退出码断言失败 1、传输失败 2、两者并存以 2 优先；仅因 `--fail-on-http` 状态码失败时为 7，同时另有断言 / 传输失败时仍按 1 / 2 并用 stderr 补一行状态码。零步骤的流程不再是静默成功：文本模式打印提示，`--json` 的 `status` 仍是 `ok`、`steps` 为空数组。文本模式下失败步骤在状态行后固定打印 `final URL`，重定向后到底落在哪一目了然；`--show-response` 再追加该步响应体，但必须**先掩码后截断**：请求实际发出的 `Authorization` / `Proxy-Authorization` 值与凭据、`Cookie` 值、已启用的 secret 环境变量值先替换成 `********`，然后按字符边界保留前 8192 字节，截断时标「已截断，原始长度 N 字节」；二进制或缺 content-type 只打类型与大小。这不是可选的便利：流程不写历史，建单/退款类步骤重跑一次就多一次副作用，所以让失败现场可读，同时保证 stdout/stderr 不出现响应体明文；只有显式开关能打开，没有任何环境变量或配置能隐式启用，`--json` 不受影响（完整响应本来就在里面）。

`--header` / `--param` 在 `run` 与 `flow run` / `run <flow>` 上走同一条合并路径：对流程的**每一步请求**套用同一组覆盖，但不影响 `request` 钩子自己发出的请求（那是钩子的目标，不是这次运行的用户请求）；不写任何请求文件。`--no-cookie-jar` 与 `--no-follow-redirects` 同样适用于 `flow run`；`--fail-on-http[=CODES]` 在 `run` / `run <flow>` / `flow run` 上语义一致（裸开关 `>=500`，码表见 §5.1）；`--show-response` 只在 `flow run` 的文本输出里生效；`--var` 在 `run` 与 `flow run` / `run <flow>` 上语义一致：在环境基线之后、`--from` 跳过步骤之上的**本次运行内存变量集**上加一层覆盖，不写环境文件。`run` 与流程里 `--var` 优先级高于所有钩子，钩子写同名 key 不覆盖它（每次钩子后重放）；`assert suggest` 行为不变，仍在 oauth pre 之后应用。key 校验同样一次性在读取任何变量之前完成：`run` 校验本次请求，流程校验「本次运行的环境已启用变量 + 将运行步骤上启用中的 `extract` / `request` / `oauth` / `set` 钩子声明的 key」，任一 key 不满足即退出码 3 且不发送（`--from` 跳过的步骤不算，`--to` 截断的步骤仍算：收窄预检会让区间外钩子写入的 key 变成静默通过）。命令形态见 `skills/yame-cli/references/flows.md`；两个运行模式的语义见 [模块 16 · 流程](16-flow.md)。

### 5.3 环境与 secret

每个子命令都直通一个 storage 函数，不自带第二套规则：`set` 走 `set_environment_variables`（只更新指定的 key）、`unset` 用 `remove: true` 增量删除（key 不存在不算失败，退出码仍是 0，所以清理脚本可重复执行）、`create` 调 `save_environment`（id 传空由 storage 生成，同名大小写不敏感时拒绝而不是建第二个）、`rm` 调 `delete_environment`（删的是活动环境时由 storage 选出下一个）、`use` 走 `set_active_environment`（置空后 `run` 回退到第一个环境）。

secret 的存储事实（标记存在 key 上、跨环境传播、值写入 `.secrets.yaml`）见 [模块 01 · 存储](01-storage.md)；掩码规则、`env set` 的三态 flag、`env rename` / `env duplicate` / `env import` 的合并规则见 `skills/yame-cli/references/environments.md`，命令形态也在同一份 reference。

`env unset` 在写盘前扫一遍工作区全树，把仍静态引用这些 key 的请求按请求路径与字段报出来（stderr 一行汇总，`--json` 里是 `referencedBy`），因为删掉之后 `run` 只会把未解析变量原样留在 URL / header 里、stderr 给一行 missing，请求照发。扫描只认 `{{ident}}` 精确匹配，范围仅限工作区 YAML 里会被发送路径插值的字段（`url` / `params` / `headers` / `body.raw` / `auth` / 请求级与工作区级钩子），脚本内部、运行期拼接与外部文件不算；所以它是提示而不是保证，不拦截删除、不改退出码、不做缓存。行格式、`referencedBy` 的字段与取值枚举见 `skills/yame-cli/references/environments.md` §Unset references。

### 5.4 钩子

钩子有两套作用域，是两个不同的文件：请求级在请求节点的 `hooks:` 上，工作区级（全局）在 `workspace.yaml` 的 `hooks:` 上。CLI 不猜作用域：给了请求路径就是请求级，没有路径时必须显式声明工作区级，两者都给或都不给是用法错误。三种写入路径的契约刻意不同：`hook add` 是**追加**，只动 hooks 一个字段，写入前校验（类型、必填项、timing 与类型是否相容），不合法直接退出码 4；storage 的 `normalize_hooks` 是 app 的**写入契约**，它会把不合法值悄悄改成合法值（未知 type 变 `script`、非 `post` 的 timing 变 `pre`、`extract` 强制 `post`、`oauth` 强制 `pre`、`delayMs` 夹到 0–600000、空 `key` 的变量行丢掉），错误要拖到执行它的 `run` / `flow run` 才暴露（单请求 `run` 与 `flow run` 执行同一套类型）；`req update --patch` 仍能整份覆盖 `hooks`，零校验。CLI 层加校验而 `normalize_hooks` 行为不动，是因为归一化仍是 app 的防御线 —— agent 不该靠它兜底。

selector（`id` → `name` 精确匹配 → 1-based 序号，序号最后才试）、字段默认值、按类型的必填项、以及每种类型在 `run` / `flow run` / app 里跑不跑，全部见 `skills/yame-cli/references/hooks.md`；钩子的执行语义见 [模块 12 · 钩子](12-hooks.md)。

### 5.5 版本中心

版本中心是工作区目录里的一个 Git 仓库（`<workspace>/.git`），界面里的「提交 / 快照 / 恢复 / 敏感值检测」都直接调用 `version.rs`。CLI 只暴露读取与恢复，分支、远端、`push`、应用远端更新留给后面的批次。

- **第一次调用会建仓库并打一个初始提交。** `version::ensure_ready` 在仓库不存在时 `git init -b main` 并执行 `maybe_initial_commit`，把当时已存在的所有 YAML 一次性提交为 `chore: initialize Yame workspace`。所以新建工作区后第一次 `version changes` 是干净的，而「初始快照」不是空仓库 —— 它本身就是可恢复的基线。
- **`version changes` 一次给全界面面板要的两半数据**：`changes`（`ChangeEntity[]`）与 `sensitive`（`SensitiveFinding[]`），不用分两次查。`version diff` 的两种形态都落到 `version::entity_diff`：不带 hash 用未提交变更的实体列表，带 hash 用该快照相对父提交的实体列表。
- **恢复是两步提交**：`version::restore` 先打一个 `恢复前自动保存` 备份提交，再 `checkout` 快照内容并提交 `恢复至 <short>`；`RestoreOutcome.backupCommit` 就是撤销恢复用的那个提交。
- **敏感值拦截与界面弹窗同义**：判据是**当前工作区**的敏感值命中（`version::sensitive_findings`），因为恢复前的自动保存会把它们一起提交 —— 所以工作区干净时 `restore` 永远不会被拦。命中时以**退出码 4** 结束、stderr 写明命中位置，`--force` 对应界面弹窗的「仍然恢复」；被拒时 stdout 不输出 `RestoreOutcome`。
- **`--path` 只收窄选择范围，不新造比较逻辑**：`version show <hash> --path` 与 `version diff [<hash>] --path` 把路径按「存在的文件 → 树地址 → 存在的目录前缀」解析成工作区相对路径，再作为 pathspec 交给 `version::diff_changes`（与 `snapshots --path` 同一层过滤），字段展开与 `--json` 形状不变。解析不到文件、节点或目录是**路径写错**（退出码 3），解析成功但无变更是**零命中**（文本 `Nothing to diff`、`--json` 输出 `[]`、退出 0、stderr 注明命中 0 个），两者在退出码上可分。判定顺序、`/` 边界与 `--entity` 互斥见 `skills/yame-cli/references/version.md`。
- 只读动作（`changes` / `snapshots` / `show` / `diff`）不写仓库；`restore` 是唯一会改工作区文件的命令，恢复单文件（界面里的「恢复单个文件」）不在本批范围。命令形态、`--json` 字段形状与 `--force` 的措辞见 `skills/yame-cli/references/version.md`。

### 5.6 `check` 静态检查

`check` 回答「发出去之前，这份工作区里哪些地方一定有问题」，只读工作区文件：不建连接、不跑钩子、不换 token、不写历史、不落盘。不带路径时检查整棵树；给文件夹只检查该子树；给请求只检查那一条；给流程时连它的步骤请求一起检查（步骤请求可能不在流程所在的文件夹里）。命令形态、输出字段与每类问题的文案见 `skills/yame-cli/references/check.md`。

**把五种错误一次查完，而不是逐条 `run --dry-run`。** `run --dry-run` 面向「这一条发出去长什么样」，一次只能看一条，且仍受钩子、token 缓存与网络可达性影响；过去要发现流程第 3 步悬空，只有真跑到那一步、前面步骤已经产生副作用才知道。`check` 只覆盖能静态判定的五类事实，一次覆盖整棵子树。

**已知变量按保守方式收集。** 已启用环境变量之外，工作区里**任何**已启用钩子（`oauth` / `extract` / `set` / `request`）写出的变量名都算「已知」，不做执行顺序推断：一个名字即使要到后一步才写入，对较早的步骤也不报缺失，因为静态猜测顺序只会制造误报。流程内由其他步骤提供的变量在 stderr 以 `note: <flow>: step N: {{name}} is provided by step M (<request>)` 标出来源；禁用钩子既不写变量也不算已知。

**「本机缺失」不是「文件不存在」。** body 引用的路径可能来自另一台机器或另一个人的工作区，所以文案写「missing on this machine」，只陈述本机能看到的文件系统事实。同理，退出码 0 只代表这五类静态检查没有命中，不代表请求一定能发成功：DNS、鉴权、运行时才写入的脚本变量都不在检查范围内。

## 6. 一致性与外部变更

### 6.1 写入

所有 YAML 写入都用临时文件 + rename 原子替换；CLI 的写操作复用 storage 的校验与归一化，手改 YAML 会绕过 slug、ID、secret 和排序规则。并发由锁加基线校验两层挡住，CLI 只透传 storage 的实现，不另写一套（细节见 [模块 01 · 存储](01-storage.md) §3）：

- **全局写锁**：每个写入口用 `storage::lock_fs`（内部是 `storage::write_guard`）包住整段命令逻辑，进程内是 `Mutex`，跨进程是 `<root>/.write.lock` 上的 `flock(LOCK_EX)`。锁的粒度是「一次命令」而不是「一个文件」，因为一次写常常动多个文件（移动节点、删除节点、恢复快照）。它是阻塞等待，不是拿不到就报错。
- **基线校验**：`storage::atomic_write` 记住本进程第一次读到某文件时的内容 hash，写前重读磁盘比对。不一致就说明另一个进程（app、另一个 CLI、编辑器）在这之后改过它，于是**什么都不写**，返回 `write-conflict: <path> was changed by another process since it was read`；CLI 把它转成退出码 5（§8.2）。
- 按条操作的命令（`assert add`、`hook add`、`flow step *`）同样是「读全量 → 改一条 → 整份写回」，但这次整份写回也在锁与基线校验之内：并发改同一节点不会静默丢更新，后到的一方拿到冲突，重读后再改（只有 `req update` 有 `--force`，见 §8.2）。没有字段级合并。
- 例外见 [模块 01 · 存储](01-storage.md) §3.5：cookie jar 只加锁不校验（每次发送都整份重写，校验只会让高频发送互相打断）。环境文件的冲突与请求一样走 app 侧的冲突二选一提示（§6.2）。

### 6.2 app 侧文件监听

app 启动后由 `watcher.rs` 递归监听数据根，外部写入触发前端更新。过滤只关心 `workspaces/` 与 `config.yaml`（忽略 `.git/`、`updates/`、`*.tmp`）；一次写入会产生多个事件（临时文件、rename、目录），事件后等 80ms 静默把这一串合并成一次 `yame://data-changed`。

- 自写抑制：`storage::atomic_write` 按路径记下本进程最后一次写入的内容 hash（10 秒内有效），事件到达时磁盘内容与记录一致就当作自写忽略，避免 app 自己的自动保存触发更新。CLI 在另一个进程，不写这份记录，所以它的写入会正常触发。
- 前端收到 `yame://data-changed` 后调用 `applyExternalChange()`：先 `bootstrap()` 取最新工作区列表与 active；active 有变化时 `switchWorkspace()`（先 `flushSaves()` 再切）；项目设置停在环境面板时整次不合并（面板保留自己的草稿与基线，外部改动留给它的保存走冲突提示）；其余情况把磁盘上的工作区与当前数据合并（`mergeTree`，用例 `npm run test:merge`）：没变的节点保留原对象，只有变化的节点被替换、插入或移除，打开的 tab、当前请求和响应状态都不重建。正在编辑（`dirty` / `saving`）的请求保留本地副本，其余节点立即跟磁盘一致；所有字段都没变时直接返回，不写 store。

因此 `ws create` 会立即出现在 rail，`ws use` 会让运行中的 app 跟随切换且先保存本地编辑；工作区未变时，正在编辑的那个请求保留本地内容，其它节点的外部改动照常合并进来。外部写入与 app 自己的保存走同一套锁与基线校验（§6.1）：CLI 改了 app 已经读过的文件后，app 的保存会撞上基线校验并弹冲突提示（重新加载 / 保留我的修改），而不是静默覆盖。

## 7. 更新

版本源同一：app 用 `AppHandle::package_info().version`，CLI 用 `CARGO_PKG_VERSION`，都来自同一个 crate 版本。检查：GitHub Releases 列表（`/releases?per_page=100`），按 SemVer 比较 `tag_name`（忽略前导 `v`，支持 `-beta` 等预发布）；只在已发布、带匹配当前架构 DMG 与 `.dmg.sig` 的 Release 中取最高版本，`draft` 与未签名 Release 跳过，架构不匹配时退回 `universal`。
下载到 `<root>/updates/<version>/<asset>`，同时拉 `.sig` 校验 Ed25519，先写 `.part` 再 rename，已存在但签名无效的重新下载；`.part` 与服务器不一致（Range 返回 416）时丢弃 `.part` 整包重下。下载与检查遵循系统代理，环境代理变量优先，loopback / 私有网段 / 系统例外列表直连（见 [模块 02 · HTTP 引擎](02-http-engine.md) §4）；下载 client 的连接超时 15 秒、总时限 30 分钟。安装再校验一次路径位于 `<root>/updates` 下与签名，挂载 DMG，把 bundle 复制到同级暂存目录后替换，失败回退为打开 DMG 手动拖拽。CLI 从 `.app` 内运行时原地替换，从 `target/debug` 等独立路径运行时只打开 DMG。

安全边界：资产 URL 必须是 `https://github.com/...`；版本与资产名不含路径分隔符或 `..`；安装路径 canonicalize 后仍须位于 updates 目录。

## 8. 输出与退出码

### 8.1 输出

默认输出面向人：短行、YAML 或状态摘要；`--json` 输出机器可读 JSON（覆盖 §5 表格里除 `update download` 外的全部命令组），错误始终写 stderr 并以 `error: ` 开头。

- 全局选项 `--home`、`--workspace`、`--json` 可出现在 argv 任意位置，解析时按 token 精确匹配先剥离；子命令 flag 与它们不重名，`--patch -` 的 `-` 是独立 token。**唯一例外是 `hook add --json '<hook>'`**：`hook` 之后紧跟 JSON 对象或数组时这个 `--json` 留给命令当取值的 flag；其余位置仍是全局开关，不以 `{` / `[` 开头的词不会被吞掉。

### 8.2 退出码

| 码 | 含义 | 典型来源 |
| --- | --- | --- |
| 0 | 成功 | — |
| 1 | 断言失败 | `run` 有多条 `failed` 断言；`flow run` 某步断言失败 |
| 2 | 传输失败 | 连接失败、DNS 失败、超时、TLS；`run` 与 `flow run` |
| 3 | 用法错误 | 未知命令、未知 flag、缺参数、非法参数值、路径找不到、名字或路径命中多个候选（逐个列出候选路径与 id）、selector 匹配不到、`--pick` 选择器语法错误、`run --out` preflight 失败（目标是目录 / 父目录不存在或不可写）或与 `--dry-run` / 流程 / 多路径同用 |
| 4 | 数据校验失败 / 产物不可交付 | 非法 patch JSON、patch 里的未知字段、update patch 只有只读字段（`没有可写字段`）、断言表达式/operator 非法、`hook add` 的字段不合法、恢复被敏感值拦截、`--pick` 选择器合法但零命中、`run --out` 收到响应后写盘失败或响应 truncated、同父同名兄弟已存在（`folder create` / `flow create` / `req create` / `rename` / `mv`，不写盘）、`check` 命中静态问题（未发送任何请求）、`req create --curl` 的 curl 无法解析或含不支持的 flag（不写盘）。其中 `--out` 表示请求已经发出但文件不完整 / 未写入，**不要盲目重试**（会再发一次带副作用的请求） |
| 5 | 写入冲突 | 本命令读过文件之后，另一个进程（app、另一个 CLI、编辑器）改了它；**什么都没写** |
| 6 | 谓词未唯一命中 | `req update --ops` 的断言 `match` 命中 0 条或多条；**什么都没写** |
| 7 | HTTP 状态被 `--fail-on-http` 拒绝 | `run` / `run <flow>` / `flow run` 带该开关，且传输、断言与钩子都没有失败 |
| 8 | 钩子失败 | `run` 的 pre/post 钩子返回 `error` 或 `warn` 且未设 `continueOnError`（多路径取第一条失败路径） |
| 9 | 两份快照的响应正文有差异 | `history diff` 的两侧不同；**不是错误**，stdout 就是差异本身，用来在一个 `set -e` 脚本里判断「这次改动有没有效果」，见 `skills/yame-cli/references/io.md` |

`CliError` 带一个 `code`，未分类的字符串错误默认归 3，只有需要区分语义的路径才显式标注 1/2/4/5/6/7/8；9 不走 `CliError` —— 它不是失败，而是 `history diff` 的正常结论，命令打印完差异后直接以 9 结束，所以 stderr 没有 `error:` 行、`--json` 的 stdout 仍是完整文档。`run` 的优先级是传输（2）＞断言（1）＞钩子（8）＞ `--fail-on-http`（7），`flow run` 里传输失败优先于断言失败，7 只在开关开启、且没有其他失败可报时出现（并存时它们按原码报告，stderr 另起一行补状态码）。分档的意义是**脚本按码分支而不必解析 stderr**：1 是「接口行为变了」，2 是「网络/环境坏了」，3 是「命令写错了」，4 是「要写的数据不合法」，5 是「别人刚改过，你的副本过期了」，6 是「断言谓词没唯一命中，先 show 再收窄」，7 是「接口通了、断言也过了，但状态码是你明确拒收的」，8 是「请求/响应本身没坏，但钩子失败了」（见 §5.1）。撞名拒绝归 4（要写的数据与现有节点冲突），寻址歧义归 3（用法问题）；`env create` 同名的既有拒绝仍保持退出码 3，不随此调整。storage 用 `OPS_INVALID` / `OPS_NO_MATCH` 两个错误前缀把后两类交给 CLI 分档，不靠匹配整句。

退出码 5 由 `storage::is_write_conflict` 统一识别，不靠匹配整句：storage 在写入口比对内容 hash，发现文件已不是本进程上次读到的样子就拒绝写入并返回 `write-conflict: <path> was changed by another process since it was read`；`CliError::conflict` 把它转成 5，`--json` 下 stderr 带 `{"error":"write-conflict","path":…,"hint":…}`。

处理方式是**重新读一遍再改**（`yame-cli show <path>` 之后再执行），或者给写命令加 **`--force`**：跳过这道校验，用自己的版本覆盖磁盘上的内容。`--force` 与界面的冲突弹窗「保留我的修改」是同一个选择，CLI 侧只作用于用户会手动编辑并保存的写命令（`req update`）；它不是全局开关，因为 `version restore --force` 已经有一个不同含义的 `--force`（跳过敏感值拦截）。`--force` 只是跳过基线校验，不跳过锁：整个写入仍在全局写锁里进行，不会和 app 的保存交错。

### 8.3 敏感值与 Cookie

- secret 值除非显式 `--show-secrets`，不会出现在任何输出中（`env show`、`env list`、`cookies ls`、`run --dry-run`）；Cookie 的掩码阈值与 env 不同，见 `skills/yame-cli/references/cookies.md`。OAuth 的 client secret 与 refresh token 永远不打印，只有 access token 写 stdout。**`history show` 与 `history diff` 是例外**：`history show` 输出的就是「上次实际发出的请求」，`history diff` 打的是两侧解析后的真实响应正文；`{{变量}}` 已替换成真实值，Authorization 头里是解析后的 secret（diff 只比正文，不打印请求头，也不额外打印变量值）。这是快照的本义（排查"到底发出去的是什么"），但不要把输出贴进公开记录；`--var` 覆盖的 secret 键在快照中以掩码写入；`--header` 传入的值属于实际发出的请求，与请求文件里的头一样原样进快照，所以不要用它传长期 secret；`history` 列表与 `version diff` 仍然掩码。
- Cookie 存在 `<workspace>/.cookies.yaml` 且不进 Git；`run`、`flow run` 与钩子的 `request` 子请求自动捕获 `Set-Cookie`（含重定向跳转）并在下一次请求时发送，`--no-cookie-jar` 让本次既不发送也不记录。

### 8.4 破坏性命令

删除类命令在无人可问的 CLI 里不做交互式确认，必须显式带 `--yes`，否则退出码 3 并说明会删掉什么（多少条历史、哪个目录、多少变量与 secret）。这不是安全提示而是**脚本可预测性**的要求：会在无人值守时卡住的确认框，等于让 CI 挂起。`rm <path>`（删节点）不在此列，它本来就是明确的单节点删除；`version restore` 用 `--force` 而不是 `--yes`，因为它的拦截条件是「有敏感值待提交」，与界面弹窗的第二个按钮同义（§5.5）。

## 9. 文件、测试与分发

代码集中在 `src-tauri/src/cli.rs`（解析、寻址、输出），快照对比的逐行算法在 `src-tauri/src/text_diff.rs`（与界面 `src/lib/textDiff.ts` 成对）；`main.rs` 分发，`agent.rs` + `commands/agent.rs` 负责 app 内安装，`update.rs` / `wire.rs` / `watcher.rs` 与 app 共用。脚本侧 `scripts/install-cli.mjs`、`scripts/cli-e2e.mjs`、`scripts/cargo-target-dir.mjs`；agent 手册在 `skills/yame-cli/`。`lib.rs` 只把 `cli` 暴露为 `pub`。

验证手段：`cargo test`（`src-tauri` 下）覆盖 storage、update、watcher、agent 安装与 CLI 参数解析；`npm run test:cli` 构建真实二进制并在临时 `YAME_HOME` + 本地 HTTP server 上跑通工作区、文件夹、请求创建/更新、secret 掩码、发送、历史、移动与删除；`npm run test:cli:api` 用 CLI `run` 执行 `e2e/cases.json` 的全部 24 个网络用例；`npm run test:e2e` 是共用 wire 构造的公开 API 回归；`npm run build` 覆盖前端监听器。

分发上 CLI 不需要单独打包：app 只产出一个可执行文件，`main.rs` 按 `argv[0]` 或 `--cli` 进入 CLI 分支；`SKILL.md` 用 `include_str!` 编译进 app，安装时直接写盘，不依赖资源文件。Settings → Agent 提供两块安装：

- **CLI**：在 `~/.local/bin/yame-cli` 写一个启动脚本（`#!/bin/sh`，`exec '/Applications/Yame.app/Contents/MacOS/yame' --cli "$@"`）。它指向 app 自身，app 更新替换 bundle 后路径不变；用脚本而不是软链，是为了让路径与版本都稳定。已有普通文件时拒绝覆盖，旧版本留下的软链会迁移为脚本，从 DMG / App Translocation 运行时禁止安装；卸载只删带生成标记的脚本。
- **Skill**：读取 `config.agent.skillsDir`（默认 `~/.agents/skills`，可改成任意 `~/...` 或绝对路径），写入 `<skillsDir>/yame-cli/SKILL.md` 以及它指向的 `references/*.md`（两份都用 `include_str!` 编译进二进制，索引与分册必须同时落地，否则索引里的指路是坏链）；任意一份与内置版本不一致就显示「可更新」，卸载只删这些文件。
- 不写 `/usr/local/bin`、不改 shell rc；PATH 提示只给可复制的命令。`agent_status` 返回两者的安装状态、路径与版本。

开发态由仓库里的安装脚本构建 debug app 并写入同样的启动脚本；本机若设置了全局 `build.target-dir`，产物不在 `src-tauri/target`，需要 `scripts/cargo-target-dir.mjs` 解析（`npm run cli:install` 已处理）。

## 10. 能力边界

CLI 覆盖的是「能用参数完整描述、且不需要人盯着看」的那部分界面能力。这两条是唯一判据：一个需要即时反馈（拖拽、可视化浏览、颜色选择）的命令无法被脚本和 agent 使用，因此不做。

| 界面区域 | 对应命令 | 边界 |
| --- | --- | --- |
| 侧栏 · 工作区与树 | `ws *`、`ls` / `show` / `folder create` / `req create` / `rename` / `mv` / `rm` / `req duplicate` / `flow duplicate` | 完整 |
| 请求面板 | `req update --patch`（字段级）/ `--ops`（列表增量） | 完整；`--patch` 整份覆盖，`--ops` 增删 headers/params、按谓词替换断言 |
| 断言 | `assert *` | 完整，含从真实响应推导候选的 `suggest` |
| 发送与响应 | `run`；`run <单请求> --out <file>` 原子落盘响应体字节（口径同界面 Save：`bodyText` UTF-8 或 `bodyBase64` 解码）；响应体、Headers、Cookies、Timing 都在 `--json` 里 | 完整；`--out` 仅单请求（多路径 / 流程 / `--dry-run` 退 3），仅 macOS/POSIX，同一本地文件系统 rename 原子可见（不保证掉电持久性），替换 symlink 本身、不保留旧文件权限；与 shell `>` 的分工见 §5.1 |
| 流程 | `flow *`、`flow step *` | 完整，含 `flow duplicate`；「停止」与运行中的变量快照只存在于界面 |
| 静态检查 | `check [path]` | 五类静态引用与表达式；不判断运行时条件、脚本写入的变量、远端文件是否存在与网络可达性。退出 0 只说明这五类没命中 |
| 文件夹批量运行 | `run <folder>` | 完整：按树顺序展开请求与流程，默认遇错即停，`--continue-on-error` 跑完再汇总；`--out` / `--pick` / `--dry-run` 不适用 |
| 历史 | `history`、`history show`、`history resend`、`history clear` | 完整；`history resend` 按快照原样重放当时解析后的 wire 请求（不重新解析变量、不跑钩子、不评断言） |
| 环境与变量 | `env *` | 完整，含 secret 与活动环境 |
| 钩子 | `hook *` | 完整，含请求级与工作区级 |
| 版本中心 | `version changes` / `snapshots` / `show` / `diff` / `restore` | 读取与恢复完整，其余见下 |
| Cookie Jar | `cookies ls` / `rm` / `clear` | 无手工新增 |
| OAuth | `auth status` / `token` | 不能发起授权码流程，那需要浏览器 |
| 导入 | `import` | 总是新建根级文件夹，没有合并模式 |
| 更新 | `update check` / `download` / `install` | 无 `update restart` |
| 设置与外观 | 无 | 不属于 CLI，见 §1 非目标 |

**明确不做**：树展开状态、标签页、侧栏宽度、响应分栏比例、拖拽排序、字段级 diff 的可视化浏览、主题与背景图、App 图标、`reveal-data-folder`。这些不是「还没做」，是「不该做」—— 它们的价值就在人机交互里。

**仍然没有入口的**（数据层已具备，只差一层命令）：版本中心的分支列表与切换、远端地址、`push`、应用远端更新与冲突解决、恢复单个文件；`update restart`；Cookie 手工新增。补这些不需要新语义，只需要接线，但它们排在「让 agent 能把一件事从头做完」之后。

## 11. 后续

- 用 MCP 封装现有命令，保持 CLI 为唯一实现。