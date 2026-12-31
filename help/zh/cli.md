# 命令行

`yame-cli` 是应用二进制自带的命令行，读写同一份 `~/.yame` 工作区，给脚本和 agent 用。在 **设置 → Agent** 里安装，会写入启动器 `~/.local/bin/yame-cli` 和 agent skill。

## 常用命令

```bash
yame-cli ls
yame-cli show "Orders/Create"
yame-cli run "Orders/Create"
yame-cli run "Orders/Create" --dry-run
yame-cli flow run "E2E/Checkout" --json
yame-cli check
```

- `run <路径>` 发一条请求；可以一次写多条，末尾汇总 `passed N/M`。
- `flow run <流程>` 跑整条流程，`--from N` / `--to N` 只跑一部分。
- `check` 在发请求前做一次静态检查：未定义变量、悬空的流程步骤、坏掉的钩子引用、本机缺失的正文文件、解析不了的断言。
- `--var KEY=VALUE` 本次运行临时覆盖变量，不改环境文件；`--header "K: V"` / `--param K=V` 临时覆盖请求头或参数。
- `--dry-run` 只显示解析后的请求，不发出去。
- `--pick '<选择器>'` 只打选中的响应字段；可以重复，一次发送取多个字段——多个选择器时每行带 `选择器 = ` 前缀，任一选择器没命中就退出码 4（其余行照常输出）。
- `history show last` 看最近一次存档的响应；`history show --request <路径>` 直接取那条请求最近一次的存档，不用先列历史再找 id；加 `--pick` 只取响应里的一个字段。
- `history diff <a> <b>` 看两份存档响应的正文差了什么（可填 id 或 `last`），JSON 按排序后的键比较，重排缩进不算差异。
- `history diff --request <路径>` 一条命令比这条请求最近两次存档的响应：`a` 是旧的那次、`b` 是新的那次。它只按请求路径过滤，不同环境或变量下跑的两份也会被比。
- `--json` 输出结构化结果，可以放在命令前后任意位置。

## 钩子

单条 `run` 与 `flow run` 执行同一套钩子，包括 `script`（可以改写真正发出的请求）和 `request`。`--no-hooks` 关掉全部钩子。

## 退出码

| 码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 断言失败 |
| 2 | 传输失败（DNS、连接、超时、TLS） |
| 3 | 用法错误（包括名字有歧义） |
| 4 | 数据错误（JSON 写错、未知字段、静态检查发现问题等），不要重试 |
| 5 | 写入冲突，什么都没写 |
| 6 | `--ops` 命中的断言为零条或多条 |
| 7 | `--fail-on-http` 拒绝了状态码，且没有别的问题 |
| 8 | 钩子失败 |
| 9 | `history diff` 比出差异——不是错误 |

传输失败是 2，不是 0 也不是 1。
