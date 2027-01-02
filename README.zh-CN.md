# Yame

[English](README.md) | 简体中文

本地优先的 macOS REST 工作区，带液态玻璃质感。基于 Tauri v2、React 和 Rust 构建。

文件夹、请求、环境和历史都以纯 YAML 保存在 `~/.yame` 下——可直接用 Git 管理、可以手写、完全离线。

![Yame](docs/screenshots/main-dark.png)

## 功能

- **液态玻璃外壳** — 原生 macOS 振动效果、极光背景、分层磨砂面板、五套强调色。
- **背景** — 氛围渐变、透出桌面，或使用自己的图片；可调暗化和模糊。
- **App 图标** — 在设置 → 外观中切换白瓷 / 青瓷弹弓图标，Dock 立即生效。
- **工作区与标签页** — 每个工作区有独立的文件夹树、环境、历史和标签页；侧边轨道可拖动排序，右键可隐藏或删除；每个工作区可以自定义 1–2 个字符的标记（emoji 也算一个，留空用名字首字）和身份色（五个预设或任意色相的 `#rrggbb`），写进 `workspace.yaml` 随 Git 同步，`ws update --mark/--color` 也能改；`⌃Tab` 循环切换、`⌘1–⌘9` 直接跳到第 N 个、`⇧⌘T` 重开最近关闭的标签。请求和流程可以「收藏」到树顶：右键菜单或右侧面板标题栏的星标都能切，收藏区可折叠，搜索时让位；搜索框和标签浮在滚动列表上方，内容从下面穿过并渐隐。
- **文件夹** — 树里只有一种容器：文件夹可任意嵌套，请求与流程放在其中；支持拖拽排序、搜索、右键菜单、复制请求与流程，任意层级都能隐藏请求；单击标签可预览。
- **导入** — Apifox（含接口用例）、Postman v2.1、OpenAPI 3.0/3.1 和 Swagger 2.0 导出会在根级新建一个文件夹，并把文件夹、请求和环境还原到其中。
- **请求构建** — 请求面板的 `···` 旁边可以直接复制成 cURL（不用先发一次），也可以从一条 cURL 命令粘贴出新请求（侧栏文件夹菜单或请求空态），解析出方法、URL、请求头、请求体与 Basic 认证，不认识的参数直接报错而不是静默丢掉；每条请求可以单独设超时（留空继承全局），粘贴 URL 时查询串自动拆成 Params 行；往 Params、Headers 或表单表格里一次粘贴多行 `Key: value` 会按行追加（有一行认不出就整份不写，成功后可一步撤销）；方法、参数、请求头，JSON / 文本 / XML / URL 编码 / 表单 / 文件 / 二进制请求体，Bearer / Basic / API Key / OAuth 2.0 认证，`{{name}}` 环境变量即时解析。
- **OAuth 2.0** — 独立认证页与三态状态卡（未配置 / 已配置未取 Token / 已就绪）；Token 字段可用 JSON Path 从嵌套响应里映射，`oauth` 钩子能在请求前取 Token 并写入变量。刷新被授权服务器拒绝时会清掉旧 Token 并改用 client credentials 重取一次，两者都失败才报错（错误里附上服务端响应体前 240 字）；网关把业务错误包在 200 里、缺 access token 路径也算被拒；网络错误、5xx 与非 JSON 的 2xx 则保留现有 Token。
- **Cookie Jar** — 响应里的 `Set-Cookie` 自动入库，后续请求自动带上；请求头视图会显示派生出来的 `Cookie` 行（来源标签、遮罩、复制）。
- **响应** — pretty / raw JSON、响应头与请求头切换、Cookie、分阶段耗时、二进制预览、复制 cURL、保存；没带 Content-Type 的响应如果是合法 UTF-8 文本就按文本显示，不会因为缺头被当成二进制，以及可拖动调宽的详情栏；正文里的 `http(s)` 链接可以直接点：`⌘` 点击用浏览器打开，`⇧⌘` 点击复制地址（请求正文、响应正文、历史快照、流程步骤都一样）；没有内容时响应区收成 41px 细条，响应过期会打标记，可一键用当前参数重发。
- **历史快照** — 每条历史都保留解析后的请求与完整响应，可以只读快照打开，也可以一键重发；右键一条作为基准 A，再右键另一条就能把两份响应并排对比（JSON 按排序后的键比，重排 key 或换缩进不算差异）。每条历史还记下发送时用的是哪个环境，请求面板上的历史按钮可以把侧栏切到「只看这条请求」。
- **钩子** — 工作区和单请求的前置 / 后置钩子：沙箱 JavaScript、调用另一个请求、用 JSON Path 或响应头提取值。单请求钩子写入的变量先落在临时变量层（只本次打开有效，切换环境或退出即清空），可以逐条「保存到环境」才落盘；响应面板的「临时变量」页签和侧栏环境菜单里都能看、能隐藏、能清空。脚本钩子在 Rust 内嵌的 QuickJS 沙箱里跑，应用与 `yame-cli` 共用同一份实现（5 秒、64 MiB 上限，没有文件、网络与 DOM）。另有 `delay` 等你指定时长后再继续，`set` 按行把一个或多个变量写进环境（值支持 `{{变量}}`，按行顺序插值）。钩子的执行顺序就是各作用域 `hooks` 列表里的声明顺序：在请求面板或项目设置里按住行上下拖动，只在同一时机（前置 / 后置）组内重排，落位即写回 YAML；聚焦行也能用 `Alt` + `↑`/`↓` 挪一格，继承来的全局钩子在请求面板里不可拖动。
- **断言** — 挂在请求上的纯响应判定：内置表达式（`status`、`duration`、`size`、`contentType`、`text`、`header(...)`、`json(...)`、`length(...)`）、结构化操作符与期望值，支持组件配置和表达式模式；断言失败时可在可比较的操作符旁一键「用实际值」把期望值改成这次的实际结果；单请求、流程步骤和 CLI 共用，只判断结果，不写变量、不触发任何动作。
- **流程** — 将多个请求按顺序串成端到端链路，以 `*.flow.yaml` 作为树中的一等节点；可在独立流程面板或 `yame-cli flow` 中运行，变量仅作用于本次运行，并展示每步的响应与钩子日志；面板内可切换遇错即停或不中断运行，步骤可拖动排序，可按名称、方法或 URL 过滤，也可只看断言失败的步骤，并可查看每步替换变量后的实际请求与响应，请求头与响应头默认收起、需要时再展开；请求页签只留正文，地址与响应行共用上方那一条；流程可复制，也能在侧栏搜索和命令面板中查找。右键文件夹可以一次跑完其中所有流程，进度显示在可收起的浮层里；右键任意步骤可以从那一步开始跑，或打开这一步引用的请求。
- **测试模式** — 同一个应用里的第二种形态：切过去只剩用例（流程），以「跑没跑过、过没过」为主角；可以按文件夹或单条流程运行，用例树显示每个文件夹的用例数与汇总状态；运行记录落在 `test-runs/`，和上一次同一范围的结果对比，失败的用例聚到分诊台按根因分组，还能把已知问题记成基线、导出缺陷报告。⌘R 运行、⌘. 停止；调试模式原样保留。
- **Agent** — 设置 → Agent 安装 `yame-cli` 命令及其 skill；CLI 或别的编辑器改了工作区，应用里原地更新（当前打开的面板、标签和滚动位置都不动），同一条请求两边都改过时，保存前会问你要保留哪一份。环境可以新建、改名、复制与导入，流程可以复制，`flow run --from N` 能从第 N 步开始跑、`--to N` 跑到第 N 步为止（后面的步骤不发）；`run` / `flow run --var KEY=VALUE` 单次或整条流程覆盖变量（不动环境文件），`--header "K: V"` / `--param K=V` 单次（流程则每一步）覆盖请求头或参数、压过 apiKey 与 OAuth 注入且不改请求文件，`run --dry-run` 先看解析好的请求不发出去（默认遮蔽机密值），`history resend` 按快照重放一次，`history list` 每行带完整 id 和请求名、`history show last` 直接看最新一条、`history show --request <path>` 直接看某条请求最新一条；`run A B C` 一次跑多条，或 `run <文件夹>` 按树顺序展开其中的请求与流程、一个进程跑完，末尾 `passed N/M` 汇总（默认第一条失败即停，`--continue-on-error` 跑完再汇总，退出码取第一条失败的）；`run --pick <jsonpath>` 只打命中的字段，可重复：一次发送取多个字段（多个选择器时每行带 `选择器 = ` 前缀；任一选择器找不到就退出码 4）；`history --request <path>` 只看某条请求的历史。`--fail-on-http` 让状态码参与成败判定（默认 ≥500，可写 `4xx,5xx` 或具体码；只有状态码被拒时退出码 7）；`req create` 支持 `--parents` 补缺失祖先、`--patch` 一步建好请求、`--curl` 直接解析一条 curl 命令建请求（与 app「从 cURL 粘贴」同规则，不支持的 flag 直接报错而非静默丢弃）、`--dry-run` 先看结果；`req update --method M --url U` 一条命令改地址或换方法，不必再拼 patch JSON；`req update --body @file`（或 `--body -` 读 stdin）整份换掉请求体，按字节原样写入、不必在 patch JSON 里手工转义，`--body-type` 可顺带改类型、不给就沿用当前类型；`flow run` 失败步骤会打最终 URL，`--show-response` 加打脱敏后的响应体；`history show --pick` 从历史快照里只读一个字段，`history diff <a> <b>` 比较两份快照的响应正文、`history diff --request <path>` 一条命令比某条请求最近两次（JSON 按排序后的键比，重排缩进不算差异；有差异退出码 9），`--dry-run` 会只读地复用缓存 OAuth token；`assert suggest --from` 读历史快照而不重发；`env unset` 删除前列出还引用这些变量的请求；`run --out <file>` 把响应体字节原子落盘（口径同界面 Save，多路径 / 流程 / `--dry-run` 退 3）；单请求 `run` 与 `flow run` 跑同一套钩子，含 `script`（可改写真正发出的请求）与 `request`（脚本读不到的变量会在错误里点名），`--no-hooks` 整体关掉，钩子失败退出码 8；`check [path]` 在发请求前一次静态检查整棵子树——未定义变量、悬空的流程步骤、坏掉的钩子引用、本机缺失的 body 文件、解析不了的断言表达式，只读且一条请求都不发，退 0 只代表这五类没命中。`version diff` / `version show` 加 `--path` 只看一个文件、节点路径或文件夹的变更。
- **环境** — 按工作区管理变量，机密值在界面中遮蔽，并保存在 Git 忽略的文件中；环境按名字里第一个 `-` 之前的前缀分组，设置面板和侧边栏选择器都能搜索环境名与变量名；可以把一段 `.env` 文本粘贴进来批量导入变量（同名只覆盖值，保留原来的 Secret / 启用开关）；也能把一个或全部变量同步到同组环境、所有环境或指定的几个环境（同名原地覆盖，目标独有的变量不动）。取不到的值可以用内置生成器：`{{$uuid}}`、`{{$timestamp}}` / `{{$timestampMs}}` / `{{$isoTimestamp}}`、`{{$randomInt:1:100}}`、`{{$randomString:12}}`、`{{$pick:A|B}}`，在 URL、参数、请求头、正文、认证、钩子与断言里都能用，每次出现都重新生成（app、`run`、`flow run` 同一套；要复用就先 `set` 成变量）。
- **Git** — 每个工作区是独立的 Git 仓库，支持手动快照、字段级差异、恢复预览、回滚、分支切换与按工作区备份；流程图与请求一样出现在变更列表里，也能单独查看某个流程的历史。
- **自动更新** — 每 6 小时检查一次，可后台下载，完成后在侧边栏提示；也可在设置 → 关于中手动检查。下载有进度条、取消后可以续传，装好后一键重启，重启完直接弹出本次更新内容；Yame 菜单里也有检查更新入口。下载与检查走 macOS 系统代理（带例外列表，内网地址直连），更新那一行还有 GitHub 发布页的链接可以手动下载。
- **内置帮助** — 随应用打包的使用文档（离线可读、和手上版本一致）：快速上手、变量与生成器、钩子脚本（完整 `ym` 接口）、断言、流程、命令行与快捷键。入口在 Yame 菜单 → 使用文档、命令面板输入关键词后的「帮助」分类、设置 → 关于页，以及脚本字段底部的「查看可用接口」和断言编辑器底部的「查看可用表达式」。
- **命令面板** — `⌘K` 搜索请求、流程、工作区、环境和操作，结果按分类标签展示。
- **语言** — 简体中文和 English，默认跟随 macOS，可在设置 → 通用 → 语言中切换（`config.yaml` 中的 `language`）。

## 环境要求

- macOS 13+（完整液态玻璃效果需要 macOS 26+；其他版本回退到原生振动效果）
- Node.js 20+
- Rust stable
- Xcode Command Line Tools
- sccache（`brew install sccache`，项目 `.cargo/config.toml` 用它缓存 Rust 编译）

## 安装

从 [Releases](https://github.com/qiqiangvae/yame/releases) 下载 DMG，把 Yame 拖进「应用程序」。
当前构建尚未公证，首次打开可能提示「已损坏」，执行一次以下命令即可：

```bash
xattr -dr com.apple.quarantine /Applications/Yame.app
```

## 开发

```bash
npm install
npm run tauri:dev
```

应用读写 `~/.yame`。调试时可覆盖数据目录：

```bash
YAME_HOME=/tmp/yame-dev npm run tauri:dev
```

### CLI

`yame-cli` 读写同一份 `~/.yame` 数据，面向脚本和 agent：请求、流程、环境、导入、Git 和更新检查。在**设置 → Agent** 中安装命令和 agent skill；启动器写入 `~/.local/bin/yame-cli`，skill 写入你选择的目录（默认 `~/.agents/skills`）。应用二进制本身即 CLI，没有第二个可执行文件。应用会监听数据目录，CLI 写入后自动重载，除非还有未保存的请求编辑。

```bash
yame-cli --help
yame-cli ls
yame-cli run "Folder/Request"
yame-cli flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create"
yame-cli flow run "E2E/Checkout" --json
```

在仓库中开发时，`npm run cli:install` 会构建应用二进制并写入同样的启动器。skill 源码在 `skills/yame-cli`，设计见 [docs/14-cli.md](docs/14-cli.md)。

### 浏览器预览（设计走查）

React 界面可以在普通浏览器中运行，使用内存 IPC mock 和内置演示数据：

```bash
npm run dev
open "http://localhost:1420/?mock=1"
```

常用 URL 参数：`autosend=1&request=Create%20customer`、`state=settings`、`state=palette`、`state=workspace-settings`、`state=help`、`theme=light`、`sidebar=history`。截图可通过 Chrome DevTools Protocol 捕获：`node scripts/capture-preview.mjs <out.png> "<query>"`（需要 9222 端口上的无头 Chrome 和 1420 端口上的 Vite）。

## 构建

```bash
npm run tauri:build -- --bundles app
```

macOS 应用包输出到 `~/.cache/cargo-target/release/bundle/macos/Yame.app`。

## 验证

- `npm run build` — TypeScript + Vite 生产构建。
- `cargo test --manifest-path src-tauri/Cargo.toml` — 存储、钩子、HTTP、Git、版本、文件监听和 CLI 参数的 Rust 测试。
- `npm run test:e2e` — 24 个文件驱动的 Public API Lab 用例（存储 → HTTP → 历史 → Git）。
- `npm run test:hooks` — 17 个钩子与断言场景，跑在真实 worker 和钩子流水线上（脚本 → 提取 → 请求 → 断言），带本地 mock 服务。
- `npm run test:parity` — 用共享 golden 用例同时校验 TypeScript 与 Rust 的 jsonpath、断言、wire 和 flow 实现。
- `npm run test:cli` — 构建 `yame-cli`，在临时 `YAME_HOME` 和本地 HTTP 服务上覆盖树、请求、环境、运行、历史、移动和删除。
- `npm run test:cli:api` — 通过 `yame-cli run` 跑 24 个 Public API Lab 用例。
- `npm run test:docs` — 文档巡检的机械部分：README 索引、5 处版本号与官网版本、文档里引用的仓库路径。
- `cargo check` — 无警告。
- 应用包已在全新的 `YAME_HOME` 中构建并启动：创建工作区、初始化 Git、完成首次提交并发送真实 HTTP 请求。`src-tauri/src/lib.rs` 的 `YAME_CAPTURE` 快照流程不需要 macOS 屏幕录制权限。

## 存储结构

```
~/.yame/
  config.yaml                  # 主题、语言、请求默认值、界面状态
  workspaces/<slug>/
    workspace.yaml
    .secrets.yaml              # 被 Git 忽略
    tree/<folder>/
      folder.yaml              # 容器元数据：id、name、description、order、createdAt
      <folder>/folder.yaml
      <request>.req.yaml
      <flow>.flow.yaml
    environments/<env>.yaml
    history.yaml
```

除 `.secrets.yaml` 外，所有内容都设计为可提交到 Git。Yame 会初始化仓库，快照由用户手动创建。

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| `⌘K` | 命令面板 |
| `⌘↵` | 发送请求 |
| `⌘S` | 保存请求（编辑本来就会自动保存，点发送时也会先存一次） |
| `⌘T` | 新建请求 |
| `⌘W` | 关闭标签页 |
| `⌃Tab` / `⌃⇧Tab` | 循环切换标签页 |
| `⌘1`–`⌘9` | 跳到第 N 个标签页 |
| `⇧⌘T` | 重开最近关闭的标签页 |
| `⇧⌘L` | 切换外观 |
| `⇧⌘N` | 新建工作区 |
| `⌘,` | 设置 |
| `Esc` | 关闭浮层 |

## 文档

- [架构](docs/00-architecture.md)
- [存储](docs/01-storage.md)
- [HTTP 引擎](docs/02-http-engine.md)
- [Git](docs/03-git.md)
- [外壳与主题](docs/04-shell-theme.md)
- [侧边栏与树](docs/05-sidebar-tree.md)
- [标签页与请求构建](docs/06-tabs-request.md)
- [响应面板](docs/07-response.md)
- [设置与环境](docs/08-settings-environments.md)
- [命令面板与快捷键](docs/09-palette-shortcuts.md)
- [QA 与验收](docs/10-qa-acceptance.md)
- [Public API e2e 回归](docs/11-e2e-regression.md)
- [钩子](docs/12-hooks.md)
- [API 导入](docs/13-import.md)
- [CLI](docs/14-cli.md)
- [UI 设计](docs/15-ui-design.md)
- [流程](docs/16-flow.md)
- [断言](docs/17-assertions.md)
- [发布流程](docs/18-release.md)
- [历史迁移与兼容逻辑](docs/19-migrations.md)
- [分支与合并](docs/20-branching.md)
- [设计文档巡检](docs/21-doc-audit.md)
- [内置使用文档](docs/22-help.md)
- [测试模式](docs/22-test-mode.md)

## 本地 QA API

```bash
python3 scripts/mock-server.py   # http://127.0.0.1:8787/json
```