# 模块 12 · 钩子（Hooks）

钩子挂在请求生命周期上，用于在发送前准备数据、在响应后处理结果。核心场景：

- 发送前调用另一个请求（例如登录）并把响应用 JSON Path 提取到变量；
- 发送前用脚本签名、补充 header 或生成追踪 ID；
- 发送前用 OAuth 2.0 钩子取 token 写入变量，请求头里引用 `{{token}}`；
- 发送前或响应后等待固定时长（限流、轮询间隔）；
- 响应后从主请求响应提取字段写入变量；
- 用声明式列表设置变量（常量或引用已有变量），不用写脚本。

钩子的**字段清单、默认值、按类型的必填项与 timing 归一化规则**属于「怎么发一条 `hook add`」的用法事实，定义在 `skills/yame-cli/references/hooks.md`；本文只描述存储位置、执行语义与失败语义。字段形状本身由 Rust 侧的 `Hook` 结构与 `storage::normalize_hooks` 定义，那份 reference 是它的镜像。

## 1. 作用域

| 作用域 | 存储位置 | 说明 |
| --- | --- | --- |
| 全局 | `workspace.yaml` 的 `hooks:` | 对该工作空间的所有请求生效 |
| 请求 | `*.req.yaml` 的 `hooks:` | 只对该请求生效 |

两套作用域是两个不同的文件、两份独立的列表，没有继承或覆盖关系：全局钩子对该工作空间内所有请求生效，请求级钩子只叠加在它自己的请求上。

请求可以通过 `disabledGlobalHookIds:`（请求节点上的一个字段，不是钩子字段）从自己的执行链里剔除指定的全局钩子：

```yaml
disabledGlobalHookIds:
  - hook_global_rate
```

被剔除的全局钩子仍然存在于 `workspace.yaml`，其他请求照常执行它；这是「某个请求不吃这条全局规则」的唯一表达方式，而不是去改全局钩子的 `enabled`。

## 2. 执行顺序

同一时机按下面的顺序执行：

- `pre`：全局钩子（按声明顺序）→ 请求钩子（按声明顺序）
- `post`：请求钩子（按声明顺序）→ 全局钩子（按声明顺序）

`pre` 由外向内、`post` 由内向外，是一个栈式配对：全局钩子先于请求拿到控制权，也最后收回。因此全局钩子写入的变量对请求钩子和主请求都可见，而请求钩子在 `post` 阶段先于全局钩子看到响应。被 `disabledGlobalHookIds` 关闭的全局钩子不会进入这个列表。禁用的单条钩子（`enabled: false`）会出现在执行日志里，状态为 skipped。

「按声明顺序」指的就是各作用域 `hooks:` 列表里的 YAML 顺序。界面上的拖动排序（见 §8）直接改这份声明顺序：只在同一个 timing 的钩子之间重排，另一 timing 的钩子保留各自在列表中的位置；不跨 timing 拖动。请求面板里继承来的全局钩子固定排在本地钩子的外侧（`pre` 在头、`post` 在尾），不提供拖动，全局顺序只在 `workspace.yaml` 的 `hooks:` 上调整一次、所有请求共用。

响应后钩子执行完之后才评估请求的断言（见 [模块 17 · 断言](17-assertions.md)）；断言是纯判断，不写变量、不发请求、不执行脚本。

## 3. 钩子类型

六种类型的**必填项、允许的 timing 与默认值**见 `skills/yame-cli/references/hooks.md`；下面只写各自的执行语义。

### `script`

在 Rust 侧内嵌的 QuickJS 沙箱里执行 JavaScript，应用与 CLI **共用同一份实现**（`src-tauri/src/script_hook.rs` + 同目录的 `script_hook_runtime.js`；app 通过 `run_script_hook` 命令调用，`flow run` 直接调用）。每次执行新建一个 runtime 与 context，执行完即丢，两个钩子之间不共享全局状态。

沙箱限制：

- 超时 5 秒（对应 app 的 `SCRIPT_TIMEOUT_MS`），由 QuickJS interrupt handler 强制中断，报 `Script timed out after 5s`；
- 堆内存上限 64 MiB，分配失控时以 `out of memory` 失败；
- 没有定时器（`setTimeout` / `setInterval` 不存在）；
- 没有文件系统、DOM、网络或加密 API —— QuickJS 本身不提供这些入口，`typeof fetch` / `WebSocket` / `XMLHttpRequest` / `importScripts` 都是 `undefined`，`crypto` 也不存在（要 UUID 用纯 JS 生成，或在头的值里写 `{{$uuid}}`）。

脚本通过一个受限的 `ym` 对象读写环境变量与请求：读 `ym.env.get`、写 `ym.env.set` / `ym.env.unset`，读写 `ym.request.method` / `url` / `body` / `headers`，响应后读 `ym.response.status` / `headers` / `bodyText` / `json()` / `timeMs`，用 `ym.console.*` 写执行日志。完整接口见 `skills/yame-cli/references/hooks.md`。

脚本体包在一个 `async` 函数里执行，可以用 `await`。`ym.variables` 是执行开始时的变量快照副本，写它不会改变变量 —— 写变量只有 `ym.env.set`。抛错或语法错即视为钩子失败，错误文本取异常的 `stack`（不含 message 时前置 message）。

### `request`

选择同一工作空间中的另一个请求执行，并从它的响应中提取变量：

- 使用当前活动环境和当前变量集合解析 `{{name}}`；
- 不会递归执行被选用例自己的钩子（避免循环）；
- 传输失败视为钩子失败；4xx/5xx 仍然是有效响应，可以提取。

### `oauth`

仅允许 `pre`。用一条 OAuth 2.0 配置确保当前工作空间有一枚有效 access token，并写入 `variable` 指定的变量（写入去向见 §5）：

```yaml
hooks:
  - id: hook_oauth
    name: Shop OAuth token
    enabled: true
    timing: pre
    type: oauth
    variable: accessToken
    oauth2:
      grantType: client_credentials
      tokenUrl: https://id.example.com/oauth2/token
      clientId: yame-desktop
      clientSecret: "{{clientSecret}}"
      scope: orders:read
      clientAuth: client_secret_post
      accessTokenPath: ""          # 留空 = 顶层 access_token
      refreshTokenPath: ""         # 留空 = 顶层 refresh_token
      tokenTypePath: ""            # 留空 = 顶层 token_type（缺失按 Bearer）
      expiresInPath: ""            # 留空 = 顶层 expires_in
```

- 取 token 的规则与请求认证页相同：缓存未过期直接复用；过期且有 refresh token 就刷新；否则按 grant 请求。刷新被令牌端点拒绝时丢弃已存 token，`client_credentials` 随即重新取一枚、`authorization_code` 报错并提示重新授权（规则见 [模块 2 · HTTP 引擎](02-http-engine.md)）。`authorization_code` 需要先在 Yame app 里取过一次（或已有 refresh token），钩子不会打开浏览器。
- `variable` 为空或钩子时机不是 `pre` 时视为错误；存储层会把 `oauth` 钩子的时机规范化成 `pre`。
- 写入的变量 `secret: true`：执行日志与 UI 里只显示遮罩；只有保存到环境时才进入 `.secrets.yaml`。
- 响应字段映射（`accessTokenPath` / `refreshTokenPath` / `tokenTypePath` / `expiresInPath`）与请求认证页共用同一套解析：路径留空读标准顶层键；非空按 JSON Path 取第一个命中值；`expires_in` 同时接受数字与字符串数字。
- `password` / `refresh_token` 这两种 grant 需要用户名密码或手工 refresh token，钩子里没有这些字段，因此钩子编辑器只提供 `authorization_code` / `client_credentials` / `refresh_token`；需要在请求认证页配置的 token 请直接用请求级 OAuth 2.0。
- 与其他钩子的关系：`oauth` 钩子是普通的前置钩子，按 §2 的顺序参与执行；写出的变量立即对后续前置钩子和主请求的 `{{name}}` 生效。它只负责“拿到 token 写变量”，不会自动加 `Authorization` 头——头仍由请求自己写 `Bearer {{accessToken}}`。

### `extract`

仅允许 `post`，从响应中提取。默认按 JSON Path 读响应体；把提取项的 `header` 设为响应头名（大小写不敏感，例如 `ETag`）时改为读取响应头，`jsonPath` 留空即可。适合保存新建资源的 id、上传后的 ETag 等。

### `delay`

等待固定毫秒数再继续，不写变量也不改请求。`pre` 在发送前等，`post` 在收到响应后等（在后续后置钩子与断言之前）。上限 10 分钟（600000 ms）：存储层夹到上限，CLI `hook add` 直接拒绝越界值。应用内取消发送会打断等待，该钩子记「已取消等待」，整次发送标为 cancelled；`flow run` 在步骤内等待，耗时计入钩子耗时与步骤耗时。

### `set`

把若干行 `{key, value, secret}` 声明写入本次运行的变量集（单请求为临时变量，流程为运行内变量，见 §5）。`pre` 写入立即对后续钩子与主请求可见，`post` 写入先于断言评估、对断言可见。`value` 支持 `{{变量}}` 插值，按行顺序解析：后面的行能看到前面行写入的值。整份先解析，任一变量未解析则钩子失败（`error`，列出缺失的名字），不会写入部分行。空 `key` 的行忽略；`secret: true` 的掩码与写入规则同 `extract`。

## 4. JSON Path

支持 `$`、`.key`、`['key']`、`[0]`、`[*]`。不支持递归下降和过滤表达式。同一套子集也用于 `json()` 断言左值与 OAuth 2.0 的响应字段映射。

- 单个匹配：按字符串写入（对象/数组会序列化为 JSON）；
- 多个匹配：以 JSON 数组字符串写入；
- 未命中：记录 warning 并跳过，不中止请求；可在全局设置里看到该警告。

## 5. 变量写入

钩子写入的变量先落到**内存变量集**，不直接改环境文件；只有用户显式「保存到环境」才落盘。三种执行方式各有一份内存变量集：

- **应用内单请求发送**：写入工作区的**临时变量**层。运行开始时以当前活动环境的已启用变量为基线，临时变量同名时覆盖环境变量；钩子写入进入临时变量，跨多次发送保留（点 a 再点 b 时 b 能读到 a 写入的 key）。临时变量只在本次打开 yame 期间有效：切换活动环境、切换工作区或退出后清空。视图在响应面板「临时变量」页签（在「断言」之后）与侧栏环境菜单的临时变量弹框，两处共用同一份列表，可逐条移除、显示/隐藏 secret 值、清空；每行的「保存到环境」把该 key 写入当前活动环境并调用 `set_environment_variables`，之后标记为已存。
- **流程运行**：写入本次运行的内存变量集，不写回环境，也不读写临时变量；基线只取当前环境的已启用变量，见 [模块 16 · 流程](16-flow.md)。
- **CLI `run`**：与流程同源的内存变量集（环境基线 → pre/post 钩子写入 → `--var` 最高），不写回环境；执行全部钩子类型，顺序与变量集和 `flow run` 完全一致（含 `script` 改写请求、`request` 钩子发自己的请求），`--no-hooks` 关闭全部钩子（见 [模块 14 · CLI](14-cli.md)）。

写入与保存的规则：

- 变量不存在时自动创建；`secret: true` 标记随变量走，保存到环境时该值进入 `.secrets.yaml`，普通 YAML 中只保留空值；
- 保存到环境通过 `set_environment_variables` 按 key 更新，不会覆盖环境中未涉及的变量；已存在的变量保留其 `secret` 标记，除非来源行显式给了 `secret`；
- 前置钩子写入的变量会立即用于后续钩子和主请求的 `{{name}}` 解析；单请求的后续发送以临时变量覆盖同名环境变量；
- `oauth` 钩子写入的 access token 固定按 `secret: true` 处理（即便界面没有显式开关）；
- **覆盖规则**：同名 key 反复写入以最后一次为准，没有“只在未设置时写入”的语义。

## 6. 失败语义

每条钩子有 `continueOnError`：

- `false`：前置钩子失败时中止主请求；后置钩子失败时停止后续后置钩子，但不会改变已收到的响应状态；
- `true`：记录错误后继续。

`extract` 未命中（`warn`）与执行出错（`error`）是两个等级：`warn` 也记为一次不成功的提取，在流程步骤里同样会让该步失败，除非该钩子 `continueOnError: true`。

取消请求会终止后续钩子执行；已经写入的环境变量会保留。

## 7. 测试

`npm run test:hooks` 在 Node 里直接驱动真实的 `src/lib/hooks.ts`：esbuild
打包入口为 `e2e/hooks.ts`，`../api` 换成 stub（`e2e/support/hooks-api.ts`）——
`sendRequest` 打本地 mock 服务，`runScriptHook` 返回预设的 `ScriptOutput`
（脚本沙箱是 Rust 侧的 QuickJS，Node 里跑不起来），`../i18n` 换成稳定 key 的 stub。

覆盖：全局/请求钩子的 pre 与 post 顺序、禁用钩子跳过、脚本输出如何改写草稿请求与
写变量、secret 掩码、`env.unset`、`extract` 的单值/多值/未命中/错误时机、
`request` 钩子的目标执行、`delay` 的等待与取消、`set` 的顺序插值与未解析时不写部分行、
变量即时可见性、传输失败与未选择目标。

`script` 沙箱本身由 Rust 单测覆盖（`cargo test script_hook`）：`ym` 接口、头合并与
大小写不敏感、secret 默认继承、`env.unset`、抛错与语法错、`await`、两次执行之间的
全局隔离、死循环超时、内存炸弹、无定时器/网络/DOM、post 钩子读响应。`flow run` 的集成
（pre 改请求后真正发出的 `sent_request`、secret 遮罩、`continueOnError`、禁用跳过）在
`cargo test flow::script_hook_tests`（含 `delay` / `set`），`oauth` 钩子在 `cargo test oauth_hook`。

## 8. UI

- 请求面板 → `Hooks`：配置请求级钩子，查看继承的全局钩子并逐条启用/禁用；脚本字段底部有「查看可用接口」，打开内置帮助的钩子脚本一节（[docs/22-help.md](22-help.md)）；请求自己的钩子可在所属时机组内排序；
- 项目设置 → `Hooks`：配置全局钩子，两组钩子各自可在组内排序（改的是全局执行顺序）；
- 钩子排序与流程步骤同一套语言：按住行上下拖动，被拖的行淡出（`opacity` .4），落点在上/下边缘画一条强调色插入线，松手即落位；光标保持普通箭头，没有抓手。前置与后置互不跨越，继承的全局钩子在请求面板里不可拖动。聚焦行可用 `Alt` + `↑`/`↓` 挪一格，落位后把新的声明顺序写回对应 YAML；
- 响应面板 → `Hooks`：执行时间线、每条钩子的耗时/起始时间、写入的变量、脚本 console 和源码；
- 响应状态栏的时间包含钩子耗时，并标注 `+N ms hooks`。