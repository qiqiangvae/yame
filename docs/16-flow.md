# 模块 16 · 流程（Flows）

流程把多个请求按顺序串成一条 e2e 链路：上一步的响应写入运行内变量，下一步在 URL、参数、请求体或表单里用 `{{name}}` 引用。流程在树里是与请求同级的一等节点，存储为集合/文件夹下的 `*.flow.yaml`，右侧面板有独立的步骤视图；复杂的编排主要通过 `yame-cli` 和 `yame-cli` skill 完成。

## 1. 数据模型

流程只保存有序的步骤列表，不复制请求、不定义自己的钩子：

```yaml
id: flow_49d2c1
name: Checkout
steps:
  - requestId: req_login
  - requestId: req_upload
  - requestId: req_exchange
order: 3
createdAt: 2026-12-24T08:00:00Z
```

- 步骤只引用 `requestId`，请求被修改或删除后流程立即反映；被删除的请求在运行时报“请求不存在”。
- 流程是叶子节点：可以创建、重命名、移动、删除，和请求一样；不能包含子节点，也不会被钩子的“调用用例”选为目标。
- 不做分支、循环、并行和步骤级钩子；需要不同配置时复制请求。

## 2. 运行语义

- 按步骤顺序执行，任一步失败即停止，后续步骤标记为 `skipped`。
- 每个步骤以请求本身运行：`pre` 阶段先全局钩子再请求钩子，`post` 阶段先请求钩子再全局钩子；请求的 `disabledGlobalHookIds` 生效。
- 钩子结果 `error` 或 `warn`（提取未命中）都会让步骤失败，除非该钩子 `continueOnError: true`；传输错误同样失败。
- 流程变量与运行作用域：运行开始时用当前环境（`--env` 或活动环境）的已启用变量作为基线，钩子写入只落在本次运行的内存 Map 中，**不写回环境**；运行结束后丢弃，结果里带一份最终变量快照。
- 流程运行不写入历史记录；单条 `run` 仍写历史。

## 3. 面板

- 顶部：流程名、运行/停止按钮、通过/失败汇总。
- 左栏：步骤列表（状态、方法、请求名、耗时），支持从请求选择器追加步骤、上移/下移、删除，改动立即保存。列表顶部有过滤输入框，按请求名、方法或 URL 过滤（空格分隔多关键字同时匹配，大小写不敏感），过滤时保留原始步骤序号并在标题处显示“匹配数 / 总数”，`Esc` 清空、`Enter` 选中第一条匹配；过滤不改变选中步骤和上移/下移的原始位置。
- 右栏：选中步骤的响应行（状态、地址、耗时）、错误信息、可折叠的钩子区域（默认收起，点击标题栏展开；复用 `HookRunLog`：请求前/请求/响应后时长条与钩子详情）、请求/响应标签页（“请求”显示实际发出的方法、URL、请求头和请求体，变量已替换、前置钩子改动已生效，可复制 cURL；“响应”显示响应头与响应体）、本次运行的变量快照。
- 标签栏和树里的流程使用独立的流程图标；`⌘/Ctrl+Enter` 在流程标签上触发运行。
- 侧栏搜索与 `⌘K` 命令面板按流程名称和父目录路径查找流程并打开标签；隐藏目录中的请求和流程仍可被搜索到。

## 4. 两个执行器

| 入口 | 位置 | 支持的钩子 | 说明 |
| --- | --- | --- | --- |
| 应用内运行 | `src/lib/flow.ts` + `src/lib/hooks.ts` | `script` / `extract` / `request` | 脚本在 Worker 里执行；面板实时刷新步骤和钩子日志 |
| `yame-cli flow run`（`run <flow>` 同样可用） | `src-tauri/src/flow.rs` | `extract` / `request` | 无 JS 运行时，`script` 钩子报错；输出文本或 `--json` 结果 |

两个执行器共享同一套语义：变量作用域、钩子顺序、`warn`/`error` 使步骤失败、失败即停。单请求发送（`store.ts` 的 `sendRequest`）与流程步骤共用 `runRequestWithHooks`，避免两边行为漂移。

## 5. CLI

```bash
yame-cli flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create,Orders/Pay"
yame-cli flow update "E2E/Checkout" --patch '{"steps":[{"requestId":"req_..."}]}'
yame-cli flow run "E2E/Checkout" --env Staging --json
```

`--steps` 接受请求 id 或显示名路径（逗号分隔）。流程失败时命令以非零退出码结束，`--json` 输出每个步骤的状态、实际请求（`sentRequest`）、响应、钩子记录、错误和最终变量。

## 6. 限制

- `script` 钩子只能在应用内运行；CLI 侧需要把这些步骤改成 `extract` / `request` 钩子。
- 需要响应头里的值（例如上传后的 `ETag`）时，用 `extract` 提取项的 `header` 字段而不是脚本。
- 运行期变量不落盘，也不提供 `commit` 回写；确实要持久化时在应用里单独运行该请求。
