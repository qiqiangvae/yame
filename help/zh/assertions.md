# 断言

断言挂在请求上，只判断响应，不写环境变量、不发请求、不执行脚本。单请求发送、流程步骤和 CLI 共用同一套。

## 表达式

只有八种写法，别的都会报错：

```text
status | duration | size | contentType | text
header("Name")
json("$.path")
length(...)        包住 text / contentType / header / json
```

| 表达式 | 取到的值 |
| --- | --- |
| `status` | 响应状态码 |
| `duration` | 耗时毫秒 |
| `size` | 响应体字节数 |
| `contentType` | 响应头 Content-Type，缺了就是缺失 |
| `text` | 整个响应体文本，没有文本体时缺失 |
| `header("Name")` | 一个响应头，名字大小写不敏感；有多个值时是数组 |
| `json("$.path")` | JSON Path：`$`、`.key`、`["key"]`、`[0]`、`[*]`；0 个命中算缺失，1 个是值，多个是数组 |
| `length(...)` | 字符串长度、数组个数或对象键数；只接受 `text`、`contentType`、`header`、`json` |

## 操作符

| 操作符 | 含义 |
| --- | --- |
| `exists` / `notExists` | 命中 / 没命中（JSON `null` 算存在） |
| `equals` / `notEquals` | 标量按文本比（`0` 与 `"0"` 相等）；对象和数组把期望值当 JSON 深比 |
| `contains` / `notContains` | 字符串是子串；数组是「有任一元素相等」 |
| `matches` | 对文本做正则匹配（Rust 语法，不支持前瞻和反向引用） |
| `gt` `gte` `lt` `lte` | 数值比较，或字符串长度、数组长度；期望值必须是数字 |

期望值里可以写 `{{变量}}`；变量没解析出来时这条断言失败，并点名缺的键。

## 结果

- 断言失败时，可比较的操作符旁可以一键「用实际值」把期望值改成这次的实际结果。
- 流程步骤里的断言失败会让这一步失败；流程是停下还是继续由流程的运行模式决定。
- CLI 里断言失败退出码为 1。
