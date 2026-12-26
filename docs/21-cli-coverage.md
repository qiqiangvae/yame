# 模块 21 · 界面能力与 yame-cli 覆盖度审计

> **这是一份快照，不是活文档。** 记录的是截至 2026-12-26 的能力差距与当时定下的三批修复顺序；它**不再随实现更新**，以免变成第二份会腐坏的命令清单。当前命令面与用法以 `skills/yame-cli/` 为准，设计语义以 [模块 14 · yame-cli](14-cli.md) 为准。

本文件回答一个问题：**界面上人类能做的事，agent 通过 `yame-cli` 能不能做；不能的那些，卡在哪。**

它不是功能规划，而是当时的一份差距台账，保留下来是为了记住「为什么会走到那三批修复」，以及当时哪些判断是有证据的。后续给 CLI 补能力时，事实来源是 `skills/yame-cli/`（用法）与 [模块 14 · yame-cli](14-cli.md)（设计语义），不是这份快照。§7 的偏差表同理 —— 它记录的是那一轮修掉的历史问题，不代表当前文档仍有那些错误。

## 1. 方法与口径

三份独立盘点交叉核对后合并：

- 界面侧：逐个读 `src/components/**`（assertions / flow / hooks / oauth / palette / request / response / settings / shell / sidebar / version）与 `src/store.ts` 的 action，记录操作、触发方式、最终调用的 `src/api.ts` 方法。
- 后端侧：通读 `src-tauri/src/cli.rs`（1752 行）与 `docs/14-cli.md`、`docs/17-assertions.md`、`docs/12-hooks.md`、`skills/yame-cli/SKILL.md`，关键行为在临时 `YAME_HOME` 下实跑验证。
- 交叉核验：对「CLI 是否暴露某个 storage 函数」这一类判断，直接在 `cli.rs` 内做符号检索，确认零引用后才计入缺失。

**两点口径**：

- 界面里纯前端的状态（树展开态、标签页、侧栏宽度、结果筛选）不计入缺口 —— 它们不是"能力"，是布局记忆。
- 「界面有，CLI 没有」不等于「必须补」。§5 把它们分成 A/B/C 三级，C 级明确建议不补。

## 2. 结论摘要

**第一，CLI 目前的形状是「够用来读和跑，不够用来改」。** 全部 17 个命令组里，能改的对象只有请求（整份 patch）、流程（整份 patch）、环境变量（批量覆盖）和 Cookie；集合/文件夹改名、节点复制、工作区重命名与删除、历史快照读取与清空、版本中心的除提交之外全部动作，**在后端都有实现，CLI 里零引用**。

**第二，断言是最大的单点缺口。** CLI 没有 `assert` 任何形态的命令。agent 要加一条断言，必须自己拼 `json("$.data.items[*].status")` 这种表达式字符串（还要处理 JSON 里的引号转义），自己选 operator，整份覆盖 `assertions` 数组；而且写入时**不做任何校验**，错的表达式和错的 operator 照存不误，错误要等到 `run` 才以 `failed` 暴露。

**第三，输出契约有三处会让 agent 判断错。** `run` 遇到传输错误时退出码是 0（只有断言失败才 1）；`mv`、`rm`、`update download` 没有 `--json`；全局 flag 只能放在命令名之前，`yame-cli ls --json` 直接报未知选项。这三条都被文档说成"每个命令都有 `--json`"，属于文档与实现不一致。

## 3. 覆盖矩阵

「CLI」列写的是能完成同等效果的入口；「整份覆盖」表示必须读全量、改、写全量。

| 界面区域 | 人类操作 | CLI | 备注 |
| --- | --- | --- | --- |
| 侧栏 · 工作区 | 新建 / 切换 | `ws create` / `ws use` | — |
| | 重命名 / 删除 / 排序 | `ws rename` / `ws rm --yes` / `ws mv` | 已补：`ws rename`、`ws rm`、`ws mv` |
| | 隐藏、收起侧栏、切外观 | 无 | 纯前端 config，不需要 |
| 侧栏 · 树 | 新建集合 / 文件夹 / 请求 / 流程 | `col create` / `folder create` / `req create` / `flow create` | — |
| | 删除节点 | `rm` | 无 `--json` |
| | 移动节点 | `mv` | 只能移到末尾，不能指定 index；无 `--json` |
| | 重命名节点 | `rename` | 已补：`rename`（集合 / 文件夹 / 请求 / 流程） |
| | 复制请求 | `req duplicate` | 已补：`req duplicate` |
| | 拖拽排序、展开折叠、键盘导航 | 无 | 人机交互，不需要 |
| 侧栏 · 搜索 / 环境 / 历史 | 搜索过滤 | 无 | `ls -r` + 自己过滤即可 |
| | 切换活动环境 | `env use` | 已补：`env use <name\|id\|null>`、`env create --use` |
| | 打开历史快照 | `history show` | 已补：`history show <id>` |
| | 清除历史 | `history clear --yes` | 已补：`history clear --yes` |
| | 历史列表 | `history` | 无按请求过滤，无快照读取 |
| 请求面板 | 方法 / URL / 名称 | `req create --method --url` / patch | — |
| | Params / Headers / Body / Auth / 文档 / useCookieJar | 仅 patch | 整体替换，无 append/remove |
| | 请求级 hooks | `hook ls/add/rm/toggle` | 已补：`hook` 命令组（`req update --patch hooks` 降级为后门）；写入前校验，不静默归一化 |
| | 断言（含 5 个快速预设） | `assert list/add/rm/toggle/suggest` | 已补：`assert` 命令组（快速预设无对应命令，用 `assert suggest` 取候选） |
| | 发送 / 取消 | `run` | 取消无 CLI 入口 |
| 响应面板 | Body / Headers / Cookies / Timing 浏览 | `run --json` | — |
| | 断言结果 | `run --json` 的 `assertions` | — |
| | 复制 cURL、保存响应、清空 | 无 | 需前端能力，不建议补 |
| 流程面板 | 改名 / 步骤整份替换 | `flow update --patch` | — |
| | 单步增删 / 拖动排序 / Alt+↑↓ | `flow step add/rm/mv` | 已补：`flow step add/rm/mv`（整份替换仍是后门） |
| | 运行（遇错即停 / 不中断） | `flow run` | **CLI 只有遇错即停**，没有不中断模式 |
| | 停止、变量快照、断言筛选、分栏 | 无 | 人机交互 |
| 批量运行 | 文件夹右键「运行流程（遇错即停 / 不中断）」 | **无** | 纯前端编排；CLI 需自己遍历 `ls -r` 再逐个 `flow run` |
| 版本中心 | 提交 | `git commit` | — |
| | 快照列表、详情、字段级 diff | `version snapshots/show/diff` | 已补：`version snapshots`、`version show`、`version diff` |
| | 恢复到版本 / 恢复单文件 / 撤销恢复 | `version restore` | 已补：`version restore`（单文件恢复与撤销恢复仍无入口，后者靠 `backupCommit`） |
| | 分支列表 / 切换 / 新建 | **无** | — |
| | 设置远端 / 获取更新 / 冲突解决 / push | **无** | — |
| | 敏感值检测 | **无** | — |
| 设置 · 环境 | 新建环境 / 复制副本 / 改名 | `env create` | 已补：`env create [--use]`（复制副本与改名仍无入口） |
| | 删除环境 | `env rm --yes` | 已补：`env rm --yes` |
| | 删除单个变量 | `env unset` | 已补：`env unset <env> KEY...` |
| | 取消机密标记 / 重新启用变量 | `env set --no-secret` / `--enabled` | 已补：flag 改为三态，不带 flag 保留原状态 |
| | 改值 | `env set KEY=VALUE` | 是唯一可用的写入口 |
| 设置 · 全局 hooks | 增删改工作区级 hooks | `hook --scope workspace` | 已补：`hook ls/add/rm/toggle --scope workspace` |
| 设置 · Cookie Jar | 列表 / 删除 / 清空 | `cookies ls/rm/clear` | — |
| | 手工新增一条 | **无** | 无 `cookies set` |
| | 裁剪过期 | **无** | 可用 `cookies rm` 逐条 |
| 设置 · 通用 / 外观 | 语言、主题、强调色、玻璃、背景图、图标 | **无** | `patch_config` 未暴露；文档定义 CLI 不管界面设置 |
| 导入 | 选择文件并导入 | `import <path>` | 总是新建集合，无合并模式 |
| OAuth | 获取 Token / 刷新 / 取消 / 状态 | 部分：`auth status`、`auth token` | **不能发起授权流程**（授权码需浏览器） |
| 更新 | 检查 / 下载 / 安装 | `update check/download/install` | 无 `update restart` |
| 命令面板 | 11 个动作 | 多数有等价命令 | `clear-cookie-jar`、`reveal-data-folder` 无 |

## 4. 完全缺失的能力（按 agent 实际影响排序）

### A 级 —— 不补就没法让 agent 独立完成常见任务

**A1 断言没有任何独立命令**

现状：`req update --patch '{"assertions":[…]}` 整份覆盖。agent 必须自己拼表达式字符串和 operator（11 种），并处理 JSON 引号转义；写入零校验，`bogus()` 与 `wat` 都能存进去，exit 0。

代价：agent 写断言时无法自证正确，唯一反馈回路是"发一次请求看它红不红"；要改一条断言就得重写整个数组，并发写入时会互相覆盖。

需要：`assert list / add / rm / toggle`，写入时校验表达式与 operator；再给一个 `assert suggest`，发一次真实请求输出候选（路径 + 类型 + 建议 operator + 当前值），让 agent 挑而不是自己遍历响应树。

**A2 流程步骤不能单步增删**

现状：`FlowPatch` 只有 `name` 和 `steps`，`steps` 整份替换。没有 `flow step add/rm/mv`。

代价：给一个 8 步流程插一步，agent 必须完整读回 8 个 `requestId`、插进数组、整份写回。任何一步写错，整个流程结构损坏。

需要：`flow step add/rm/mv/`（含位置参数）；保留 `flow update` 作为整份替换的后门。

**A3 工作区级全局 hooks 无入口** —— 已补：`hook ls/add/rm/toggle --scope workspace`

> 第 3 批已补完。`save_workspace_hooks` 由 `hook ls/add/rm/toggle --scope workspace` 调用，请求级 hooks 也走同一组命令；`hook add` 在写入前校验 type、requestId、extract 的 variable 与 timing，冲突时 exit 4 而不是让 `normalize_hooks` 悄悄改写。

现状：`save_workspace_hooks` 只有 Tauri 命令暴露，CLI 零引用。全局 oauth / extract 钩子只能去 app 里加。

代价：把 yame 当回归工具用时，全局认证钩子恰恰是最需要脚本化配置的一次性成本；现在这一步必须人工点。

需要：`hook ls/add/rm/edit --scope workspace`（请求级 hooks 也一并从这里走，`req update --patch hooks` 降级为后门）。

**A4 环境只能改值，不能增删环境、不能删变量、不能取消机密** —— 已补：`env create`、`env rm`、`env use`、`env unset`、`env set --no-secret/--enabled`

现状：`env set` 是唯一写入口，且 `--secret` / `--disabled` 是整批粘性开关：不带 `--secret` 重写一个 secret 变量会把它变回非 secret（`storage.rs:1892-1895`）。

代价：agent 无法准备一份干净的多环境配置；也无法清理临时变量。而这条链路上还有一个安全隐患：`env list --json` 返回 secret 明文，`env show` 才掩码。

需要：`env create / rm / use`、`env unset KEY`、`env set --secret=false` 这类可表达的开关，并把 `env list` 的掩码行为与 `env show` 对齐。

> 第 3 批已补完。`env set` 的 `--secret` / `--disabled` 改成了三态：不带 flag 时保留该变量原有的 secret 与 enabled，`--no-secret` / `--enabled` 显式清除。`env rm` 需要 `--yes`。`env list` 的掩码在第 1 批已经与 `env show` 对齐。

**A5 版本中心除 `git commit` 之外全无**

现状：`git status` / `git commit` 可用；快照列表、详情、字段级 diff、恢复、撤销、分支、远端、push、敏感值检测全部只在界面里。

代价：agent 不能"改之前先存一份，改坏了退回去"。这是让它敢动数据的信任基础 —— 没有它，任何批量改写的风险都只能由人肉 git 兜底。

需要：至少 `version snapshot list/restore`；`version diff` 可以先给 JSON（字段级），不必复刻可视化。

### B 级 —— 有替代路径但代价明显

**B1 复制请求**：`duplicate_request` 未暴露。替代路径是 `show` → `req create` → 逐字段 patch，一次操作要三到四条命令，且中间任何失败留下半成品。

**B2 节点重命名**：集合与文件夹没有入口（请求可以 patch `name`）。`rename_node` 是现成的 storage 函数。

**B3 工作区重命名 / 删除 / 排序**：三个 storage 函数都在，CLI 零引用。删除尤其重要 —— 测试结束后的清理。

**B4 历史快照读取与清空**：`read_history_snapshot` / `clear_history` 未暴露。agent 拿不到"上一次实际发出去的请求"，`flow run --json` 的 `sentRequest` 是唯一替代，但只覆盖流程。

**B5 文件夹批量跑流程**：纯前端编排。CLI 可以自己 `ls -r` + 循环 `flow run`，但拿不到「不中断模式」——`flow run` 只有遇错即停。

**B6 手工新增 Cookie**：只有 `ls/rm/clear`，不能植入。要构造需要登录态的场景时无解。

**B7 环境排序 / 环境级 order**：界面也没有入口，属于两边都缺，但 agent 会更常遇到（导入后顺序不可控）。

### C 级 —— 明确建议不补

- 树展开态、标签页、侧栏宽度、响应分栏比例：布局记忆，不是能力。
- 拖动排序、可视化 diff 浏览、颜色选择器、背景图与 App 图标：本质人机交互，CLI 化没有收益。
- `reveal-data-folder`：在服务器/无头环境下无意义。
- 失败断言的富文本摘要：`run --json` 的 `assertions` 数组已经足够。

## 5. 有命令但形状不对

| 问题 | 现状 | 影响 |
| --- | --- | --- |
| 整份覆盖 | `params` / `headers` / `body` / `auth` / `hooks` / `assertions` / `steps` / `variables` 都是 `Option<Vec>`，给了就是全量替换 | agent 必须「读全量 → 改一项 → 写全量」，并发写入互相覆盖 |
| 写入零校验 | `normalize_assertions` / `normalize_hooks` 只补 id 和默认值，不校验 operator、表达式语法、hook type | 坏数据静默落盘，错误推迟到运行期 |
| 静默归一化 | `timing` 非 `post` 一律变 `pre`；`type` 非 `request\|extract\|oauth` 一律变 `script`；`extract` 强制 `post`；`oauth` 强制 `pre` | agent 写错 type 后要等 `flow run` 才报「script hooks run in the app」，报错点离错误源很远 |
| 未知字段静默忽略 | `RequestPatch` 没有 `deny_unknown_fields` | 拼错字段名（`urls`）返回 exit 0 什么都没改 |
| 无 dry-run | `req update` 无法预演 | 写坏就是写坏 |
| 非原子 | `flow create` 先建节点再解析 steps | steps 解析失败留下空流程节点 |

## 6. 输出契约与退出码

这一节的问题每一项都能让 agent 判断错，优先级高于补新命令。

| 问题 | 现状 | 建议 |
| --- | --- | --- |
| **传输错误退出码 0** | `run` 在 `response.error` 时打印后 exit 0，只有断言失败 exit 1 | 传输错误也应当 exit 非零（或至少区分退出码：1 断言失败、2 传输失败），否则 agent 只看退出码会把网络失败当成功 |
| `--json` 不覆盖全部命令 | `mv`、`rm`、`update download` 只有人类文本 | 补齐；文档承诺过 |
| 全局 flag 只能前置 | `yame-cli ls --json` → `Unknown option: --json` | 允许事后位置，或至少在错误信息里给出正确写法 |
| `flow run` 空步骤静默成功 | 零输出、exit 0 | 至少输出 `0 steps` |
| `Flow failed: {name}` 零信息量 | 不含步骤名与原因 | 带上失败步骤与原因 |
| `env list --json` 泄明文 | 与 `env show` 的掩码行为不一致 | 统一掩码，`--show-secrets` 才输出明文 |
| 无退出码语义表 | 现在只有 0/1 | 定义 0 成功、1 断言失败、2 传输失败、3 用法错误、4 数据校验失败 |

## 7. 文档偏差（`skills/yame-cli/SKILL.md` 与 `docs/14-cli.md`）

以下每条都是「文档这么说、代码这么做」，两边都有出处。这是 agent 会踩坑的直接原因 —— SKILL.md 是 agent 唯一的说明书。

**会让 agent 做错事（先修）**

1. `docs/14-cli.md:15`、`SKILL.md:29` 都写「每个命令都有 `--json`」。实际 `mv`、`rm`、`update download` 没有。
2. `docs/14-cli.md:118-124`、`SKILL.md:89-92` 只说「断言失败退出非零」，没说**传输错误也退出 0**。agent 会把网络失败当成功。
3. `docs/14-cli.md:104-108`、`SKILL.md:43-50` 的示例是 `show --json | jq '.url=…' > patch.json` 再 `req update`。该示例会把 `type/id/order/createdAt/relPath` 一起塞进 patch，这些字段被静默丢弃；如果用户以为能改其中任何一个，就是静默失败。
4. `SKILL.md:66` 的 `env set Default token=abc --secret` 示例没警告：之后不带 `--secret` 重写同一个 key 会**取消**机密标记。
5. `docs/14-cli.md:191-193` 写「secret 值不会出现在任何输出中」，但 `env list --json` 返回明文（`cli.rs:1188`）。

**事实错误或缺失（随后修）**

6. `docs/17-assertions.md:101` 写「单请求 `yame-cli run` 不执行钩子」。实际执行 oauth pre 钩子。
7. `docs/14-cli.md` 的命令表完全漏掉 `auth status/token` 与 `cookies ls/rm/clear` 三组共 6 个动作。
8. 命令表漏掉 `run` 与 `flow run` 的 `--no-cookie-jar`、`flow run` 的 `--no-follow-redirects`。
9. `docs/14-cli.md:56-58` 说 `ls --json` 含 `relPath`，实际 `NodeSummary` 没有这个字段。
10. `docs/14-cli.md:84` 说 `mv` 只能移动文件夹或请求，实际流程也能移动。
11. `SKILL.md:290-293` 说 `ws use` 会先保存未落盘的编辑 —— 这是界面行为，CLI 没有这个逻辑。
12. `SKILL.md:135` 未提 `flow create` 解析 steps 失败会留下空流程节点。
13. 未记录 `import` 总是新建集合（无 `--merge`）。
14. 未记录 `git status` 在「git 未安装 / 非仓库」时 exit 0。

## 8. 修复顺序

分三批，每批都以「agent 能独立完成一件原本做不到的事」为验收，而不是以命令数量。

**第 1 批 · 契约与文档（不新增能力，改动最小，收益最大）**

- 定义退出码语义并写进 SKILL：0 成功 / 1 断言失败 / 2 传输失败 / 3 用法错误 / 4 数据校验失败；`run` 的传输错误改为非零。
- 补齐 `mv`、`rm`、`update download` 的 `--json`。
- `env list` 掩码对齐 `env show`。
- 按 §7 全表修 SKILL.md 与 docs/14-cli.md。
- 验收：SKILL.md 里每一条示例都能实跑通过；`run` 打一个不存在的域名，退出码非零。

**第 2 批 · 断言与流程（让 agent 能独立写回归）**

- `assert list/add/rm/toggle`，写入时校验表达式语法与 operator。
- `assert suggest`：发一次请求，输出候选断言清单。
- `flow step add/rm/mv`，保留整份替换作为后门。
- `flow run --continue-on-error`。
- 验收：agent 从零开始，用 CLI 把一条请求变成「有 3 条断言、能跑、故意改坏接口后会红」的状态，全程不需要打开 app。

**第 3 批 · 可信改动（让 agent 敢动数据）**

- `version snapshot list/restore`、`version diff --json`。已做：`version snapshots`、`version show`、`version diff`、`version restore`。
- `hook ls/add/rm --scope request|workspace`。已做：`hook ls/add/rm/toggle`，作用域由 `<request-path>` 与 `--scope workspace` 二选一。
- `env create/rm/use`、`env unset`、可显式取消的 `--secret` / `--enabled`。已做：`env create [--use]`、`env rm --yes`、`env use`、`env unset`，flag 改为三态。
- `workspace rename/rm/mv`、`node rename`、`req duplicate`、`history show-snapshot/clear`。已做：`ws rename`、`ws rm`、`ws mv`、`rename`、`req duplicate`、`history show`、`history clear`。
- 验收：agent 改坏一批数据后能自己回到上一个快照；能在一个新工作区里从零搭出「环境 + 全局 oauth 钩子 + 若干请求 + 断言 + 流程」。

## 9. 修订记录

- 2026-12-26：首版。完成界面能力与 CLI 覆盖度的三向盘点，定出 A/B/C 三级缺口与三批修复顺序。