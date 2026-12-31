# 模块 17 · 断言（Assertions）

断言是挂在请求上的响应判定规则：用来判断一次接口响应是否“成功”，不依赖 HTTP 状态码。断言是**纯判断**：只读取本次响应和 `expected` 中引用的变量，不写环境变量、不发请求、不执行钩子或脚本，也不触发任何动作。失败只产出结果，是否停止由外层执行器决定。

## 1. 数据模型

断言保存在请求文件 `*.req.yaml` 的 `assertions:` 中，与 `hooks` 并列；流程文件不变，步骤仍然只引用 `requestId`，因此单请求、流程和 CLI 共用同一份断言定义。

```yaml
assertions:
  - id: ast_9f2c1a4b8e01
    name: 业务码为 0
    enabled: true
    expression: json("$.code")
    operator: equals
    expected: "0"
```

- `expression`：内置取值表达式，是受控的固定语法，不是任意代码（见 §2）。
- `operator`：从 11 个受控操作符里取值；枚举与逐个含义见 `skills/yame-cli/references/assertions.md`。
- `expected`：期望值，支持 `{{变量}}` 插值；`exists` / `notExists` 忽略该字段。`{{$...}}` 内置生成器在这同样会生成新值，所以拿它去比请求里那次生成的结果必然不等：要断言就先把值用 `extract` / `set` 钩子写成变量再引用（生成器语法见 `skills/yame-cli/references/generators.md`）。
- 归一化：缺省 `enabled: true`、`operator: equals`；id 为空补 `ast_` 前缀；名称去空白，空名称回退 `Untitled assertion`；`expression` 去空白。未知 `operator` / 非法表达式不静默改写，评估时该条直接判 `failed`。
- 旧请求文件缺少 `assertions` 按空数组读取。

## 2. 受控表达式

表达式是受控的固定语法：共八种取值形式，左值只能取响应里的东西，外层最多套一层取长度。**语法产生式、八种形式逐项含义、以及每个操作符的比较规则，见 `skills/yame-cli/references/assertions.md`。**

为什么不允许任意 JavaScript、赋值、函数调用或布尔运算：

- 断言在流程里随步骤编译期解析，语法表固定，才能在两套执行器（TS 与 Rust）里保持逐字镜像语义；一门通用语言的子集做不到。
- 表达式只读响应，不写变量 —— 这是「断言是纯判断」的实现前提；能写变量就等于给断言开了副作用的后门。
- 复合逻辑（两条断言 AND、跨字段比较）交给断言列表本身：同一条请求的多条断言按声明顺序全部评估，本身就是 AND；真正需要编程能力的场景留给 post `script` 钩子（仅应用内）。

变量只允许出现在 `expected` 中，表达式不引用变量。应用内单请求使用环境变量叠加临时变量（包含 post extract 刚写入的临时变量），流程使用运行内变量集（包含 post extract 刚写入的变量），CLI 单请求 `run` 使用与流程同源的内存变量集（环境基线 → pre/post 钩子写入 → `--var` 最高，post 钩子跑完后才评估）；存在未解析变量时该条断言 `failed` 并提示变量名。

## 3. 比较与 missing 语义

操作符清单不在这里重复，枚举与逐项含义见 `skills/yame-cli/references/assertions.md`。留下的是一条贯穿所有操作符的规则：

- **除「判断不存在」的操作符外，missing 一律 `failed`。** 包括各种否定形式 —— 取反不改变 missing 的判定，判断不存在就要用专门的那个操作符。
- **数字比数字，字符串比字符串（文本形式），长度比长度。** 不收窄到具体操作符：标量按文本比较（数字、布尔、`null` 转文本，`0` 与 `"0"` 相等）；对象/数组把 `expected` 当 JSON 解析后深比较，key 顺序不敏感；子串与正则只作用于标量文本。
- **JSON `null` 算存在**，多匹配至少 1 个算存在；「不存在」只表示路径/头/字段没有命中。
- **大小写与编码**：响应头名大小写不敏感；变量名、JSON key、字符串比较本身都大小写敏感。
- **正则**用 Rust `regex` crate，不支持环视与反向引用，与 JS 正则有差异；非法正则只让该条 `failed`。
- **数组语义**：多匹配（`[*]`）产出的是数组，可以取长度、按「任一元素满足」比较，但不会被自动压平成单值。
- 展示规则：对象/数组的 `actual` / `expected` 用 JSON 字符串展示；字符串值带引号，数字/布尔按文本展示。
- 同一条请求的启用断言按声明顺序全部评估，不短路；禁用的断言记为 `skipped`。
- 表达式解析失败、未知操作符、非法正则只让该条断言 `failed`，不影响同请求的其他断言。

## 4. 执行语义与结果

- 执行顺序：`pre` 钩子 → 发送请求 → `post` 钩子 → 断言。放在 post 钩子之后，断言可以使用 post `extract` 写入的变量。
- 只有存在响应且 `response.error == null` 才评估；传输错误、取消、pre 钩子中止时不评估，结果为空数组。HTTP 4xx/5xx 仍是有效响应，正常评估。
- post 钩子失败但已有响应时，断言仍评估并记录：`flow run` 步骤的失败原因按既有优先级取钩子错误；单请求 `run` 仅钩子失败退 8，若断言也失败退 1 并在 stderr 同时打出钩子失败行与断言摘要。`pre` 钩子失败时没有响应，不评估断言。
- 流程（应用内与 CLI）：任一启用断言 `failed` → 步骤 `failed`、后续步骤 `skipped`，错误信息取第一条失败断言。断言没有 `continueOnError` 或软断言，不想生效就禁用该条；「不中断运行」只对断言失败生效（见 [模块 16 · 流程](16-flow.md)）。
- 应用内单请求：只展示断言结果，不改变响应状态、不弹错误提示、不影响历史。
- 历史快照不保存断言结果，查看历史快照时不重新评估。
- 结果模型 `AssertionRun`：`assertionId`、`name`、`expression`（完整展示形式，如 `json("$.code") equals 0`）、`status`（`ok` / `failed` / `skipped`）、`actual`、`expected`、`message`。

## 5. 两个执行器

| 入口 | 实现 | 说明 |
| --- | --- | --- |
| 应用内单请求 / 流程 | `src/lib/assertions.ts` + `src/lib/flow.ts` | `runRequestWithHooks` 在 post 钩子后评估并随结果返回 |
| `yame-cli flow run` | `src-tauri/src/assertions.rs` + `flow.rs` | 步骤结果包含 `assertions`，失败停止流程 |
| `yame-cli run <request>...` | `src-tauri/src/assertions.rs` + `cli.rs` | 每条响应无传输错误时评估，有失败断言退出码为 1（多路径取第一条失败）；单条 `--json` 在 `HttpResponse` 顶层字段外增加 `assertions` 数组，多路径则放在 `runs[].assertions` |

TS 与 Rust 保持镜像语义（与 `jsonpath` 相同）；`matches` 的 Rust `regex` 语法与 JS 正则有少量差异（不支持环视、反向引用）。单请求 `yame-cli run` 与 `flow run` 共用同一钩子执行器与顺序（pre 全局→请求、post 请求→全局，尊重 `disabledGlobalHookIds`），执行 `oauth` / `extract` / `set` / `delay` 的 pre/post 钩子；启用的 `script` / `request` 钩子被跳过，并在 stderr 一行 ``skipped hooks: <names> (use `flow run` or the app)`` 列出（退出码不变）。因此断言可用环境变量、本次运行 pre/post 钩子写入的变量以及优先级最高的 `--var` 插值（依赖 post extract 变量的断言直接可用）；`--no-hooks` 关闭全部钩子（含 oauth pre 与 token 交换），`--dry-run` 也不执行钩子。详细信息见 `docs/14-cli.md` §5.1 与 `skills/yame-cli/references/requests.md`。

## 6. UI

- 请求面板 → `断言`：断言列表（启用开关、摘要、编辑）、快速预设（状态码 2xx、JSON 字段等于、数组非空、响应头包含、耗时小于）、右侧内置表达式参考。
- 断言编辑弹窗：默认「组件配置」——选择取值类型、填 JSON Path / 响应头名、可选「取长度」；可切换「表达式」模式直接编辑左值，带内置表达式插入面板、语法说明和实时校验。非法表达式或无效条件阻止保存。操作符与期望值在两种模式下都保持组件配置。
- 响应面板：头部断言 pill（通过或失败数）；`断言` 标签页展示结果列表（名称、表达式、实际值、期望值、失败原因、跳过项）。
- 失败行在可比较期望值的操作符（`equals` / `notEquals` / `contains` / `notContains`）旁提供「用实际值」：把该断言 `expected` 写成本次 `actual`（字符串去掉展示引号，数字、布尔与 JSON 保持字面形式），保存请求并提示可重发验证。
- 流程面板：步骤详情展示断言摘要与紧凑结果列表，失败项同样提供「用实际值」，写回步骤引用的请求；失败步骤的错误信息包含第一条失败断言。

## 7. 存储与版本

- `storage.rs` 的 `RequestFile` / `RequestNode` / `RequestPatch` 支持 `assertions`，归一化见 §1；`req update --patch` 可直接写入。
- 版本差异（`version.rs`）的请求差异增加「断言」分组，按 id 对比名称、表达式、操作符、期望值、启用状态。

## 8. 非目标

- 全局断言、软断言 / warn、脚本断言类型、响应耗时断言（作为独立断言类型）、Postman/Apifox 测试脚本导入映射。
- 跨字段复合逻辑（如 `total == items.length`）和完整布尔表达式；复杂逻辑继续使用 post `script` 钩子（仅应用内）。
- JSON Path 过滤表达式扩展；多匹配可用 `[*]` + 数组语义。
- 历史快照断言结果持久化。