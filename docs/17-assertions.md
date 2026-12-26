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

- `expression`：内置取值表达式（见 §2），不是任意代码。
- `operator`：`exists`、`notExists`、`equals`、`notEquals`、`contains`、`notContains`、`matches`、`gt`、`gte`、`lt`、`lte`。
- `expected`：期望值，支持 `{{变量}}` 插值；`exists` / `notExists` 忽略该字段。
- 归一化：缺省 `enabled: true`、`operator: equals`；id 为空补 `ast_` 前缀；名称去空白，空名称回退 `Untitled assertion`；`expression` 去空白。未知 `operator` / 非法表达式不静默改写，评估时该条直接判 `failed`。
- 旧请求文件缺少 `assertions` 按空数组读取。

## 2. 内置表达式

表达式是受控的固定语法，不支持任意 JavaScript、赋值、函数调用或布尔运算：

```text
value := "status" | "duration" | "size" | "contentType" | "text"
       | "header" "(" string ")"
       | "json" "(" string? ")"
expr  := value | "length" "(" value ")"
```

字符串支持单/双引号与 `\\`、`\"`、`\'`、`\n`、`\t`、`\r` 转义；忽略 token 之间的空白；`json()` 等价 `json("$")`；`header("")` 判为非法表达式。

| 表达式 | 返回值 | 说明 |
| --- | --- | --- |
| `status` | 数字 | HTTP 状态码 |
| `duration` | 数字 | 响应耗时 ms（`response.timeMs`） |
| `size` | 数字 | 响应大小 bytes（`response.size`） |
| `contentType` | 字符串 | 响应 Content-Type；没有则 missing |
| `text` | 字符串 | 原始响应体文本；`bodyText` 为 null 则 missing |
| `header("Name")` | 字符串 / 字符串数组 | 响应头，名称大小写不敏感；单值字符串，同名多值数组；没有则 missing |
| `json("$.path")` / `json()` | JSON 值 / 数组 | 解析响应体后复用现有 JSON Path（§JSON Path 子集）：0 匹配 → missing，1 个 → 单值，多个 → 数组；无 body 或非合法 JSON 判 `failed` |
| `length(expr)` | 数字 | 字符串长度、数组元素数、对象 key 数；仅接受 `text` / `contentType` / `header` / `json`；其他类型或 missing 判 `failed` |

表达式只读响应，不引用变量；变量只允许出现在 `expected` 中。应用内与流程使用当前运行变量（包含 post extract 刚写入的变量），CLI 单请求使用环境变量；存在未解析变量时该条断言 `failed` 并提示变量名。

## 3. 操作符与比较语义

| 操作符 | 语义 |
| --- | --- |
| `exists` / `notExists` | 有匹配 / 无匹配；JSON `null` 算存在，多匹配至少 1 个算存在 |
| `equals` / `notEquals` | 标量按文本比较（数字、布尔、`null` 转文本，`0` 与 `"0"` 相等）；对象/数组（含多匹配数组）把 `expected` 当 JSON 解析后深比较，key 顺序不敏感 |
| `contains` / `notContains` | 字符串按子串；数组按任一元素满足 `equals`；其他类型 `failed` |
| `matches` | 对标量文本做正则匹配；非法正则 `failed`。Rust 使用 `regex` crate，不支持环视和反向引用 |
| `gt` / `gte` / `lt` / `lte` | 数字比较数值；字符串/数组比较长度；`expected` 必须是数字；其他类型 `failed` |

统一规则：

- 除 `notExists` 外，missing 一律 `failed`；`notEquals` / `notContains` 也一样，判断不存在请用 `notExists`。
- 对象/数组的 `actual` / `expected` 用 JSON 字符串展示；字符串值带引号展示，数字/布尔按文本展示。
- 同一条请求的启用断言按声明顺序全部评估，不短路；禁用的断言记为 `skipped`。
- 表达式解析失败、未知操作符、非法正则只让该条断言 `failed`，不影响同请求的其他断言。

典型写法：

```text
status equals 200
status gte 200 + status lt 300       # 2xx（两条断言 AND）
duration lt 500
json("$.code") equals 0
json("$.data.items[*].status") contains "ok"   # 任一元素满足
json("$.data.items") gt 0                       # 数组长度 > 0
length(json("$.data.items")) equals 3
header("Content-Type") contains "json"
text contains "success"
contentType contains "application/json"
```

## 4. 执行语义与结果

- 执行顺序：`pre` 钩子 → 发送请求 → `post` 钩子 → 断言。放在 post 钩子之后，断言可以使用 post `extract` 写入的变量。
- 只有存在响应且 `response.error == null` 才评估；传输错误、取消、pre 钩子中止时不评估，结果为空数组。HTTP 4xx/5xx 仍是有效响应，正常评估。
- post 钩子失败但已有响应时，断言仍评估并记录；流程步骤的失败原因按既有优先级取钩子错误。
- 流程（应用内与 CLI）：任一启用断言 `failed` → 步骤 `failed`、后续步骤 `skipped`，错误信息取第一条失败断言。没有 `continueOnError` 或软断言，不想生效就禁用该条。
- 应用内单请求：只展示断言结果，不改变响应状态、不弹错误提示、不影响历史。
- 历史快照不保存断言结果，查看历史快照时不重新评估。
- 结果模型 `AssertionRun`：`assertionId`、`name`、`expression`（完整展示形式，如 `json("$.code") equals 0`）、`status`（`ok` / `failed` / `skipped`）、`actual`、`expected`、`message`。

## 5. 两个执行器

| 入口 | 实现 | 说明 |
| --- | --- | --- |
| 应用内单请求 / 流程 | `src/lib/assertions.ts` + `src/lib/flow.ts` | `runRequestWithHooks` 在 post 钩子后评估并随结果返回 |
| `yame-cli flow run` | `src-tauri/src/assertions.rs` + `flow.rs` | 步骤结果包含 `assertions`，失败停止流程 |
| `yame-cli run <request>` | `src-tauri/src/assertions.rs` + `cli.rs` | 响应无传输错误时评估；有失败断言退出码为 1；`--json` 在 `HttpResponse` 顶层字段外增加 `assertions` 数组 |

TS 与 Rust 保持镜像语义（与 `jsonpath` 相同）；`matches` 的 Rust `regex` 语法与 JS 正则有少量差异（不支持环视、反向引用）。单请求 `yame-cli run` 执行 `oauth` pre 钩子（先工作区全局，再请求自身），**不执行** `extract` / `request` / `script` 钩子；因此断言可用环境变量加上 oauth 钩子写入的令牌插值，而依赖 post extract 变量的断言请用 `flow run` 或应用内发送。

## 6. UI

- 请求面板 → `断言`：断言列表（启用开关、摘要、编辑）、快速预设（状态码 2xx、JSON 字段等于、数组非空、响应头包含、耗时小于）、右侧内置表达式参考。
- 断言编辑弹窗：默认「组件配置」——选择取值类型、填 JSON Path / 响应头名、可选「取长度」；可切换「表达式」模式直接编辑左值，带内置表达式插入面板、语法说明和实时校验。非法表达式或无效条件阻止保存。操作符与期望值在两种模式下都保持组件配置。
- 响应面板：头部断言 pill（通过或失败数）；`断言` 标签页展示结果列表（名称、表达式、实际值、期望值、失败原因、跳过项）。
- 流程面板：步骤详情展示断言摘要与紧凑结果列表；失败步骤的错误信息包含第一条失败断言。

## 7. 存储与版本

- `storage.rs` 的 `RequestFile` / `RequestNode` / `RequestPatch` 支持 `assertions`，归一化见 §1；`req update --patch` 可直接写入。
- 版本差异（`version.rs`）的请求差异增加「断言」分组，按 id 对比名称、表达式、操作符、期望值、启用状态。

## 8. 非目标

- 全局断言、软断言 / warn、脚本断言类型、响应耗时断言、Postman/Apifox 测试脚本导入映射。
- 跨字段复合逻辑（如 `total == items.length`）和完整布尔表达式；复杂逻辑继续使用 post `script` 钩子（仅应用内）。
- JSON Path 过滤表达式扩展；多匹配可用 `[*]` + 数组语义（`contains` / `gt` / `length()`）。
- 历史快照断言结果持久化。
