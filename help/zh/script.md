# 钩子脚本

前置 / 后置钩子里跑 JavaScript，能用的只有 `ym` 一个对象，没有别的全局。抛错即钩子失败。

## 示例：加一个 UUID 请求头

```javascript
const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});

ym.env.set('traceId', id);
ym.request.headers.set('X-Request-Id', id);
```

值不需要存进变量时，头里写内置生成器更省事：

```javascript
ym.request.headers.set('X-Request-Id', '{{$uuid}}');
```

脚本改完的头会在发送前那一轮 `{{}}` 解析里展开。

## ym 接口

| 调用 | 说明 |
| --- | --- |
| `ym.env.get(name)` | 读一个变量，没有时返回 `undefined` |
| `ym.env.set(name, value, { secret })` | 写变量，本次运行内生效；不传 `secret` 时沿用原标记 |
| `ym.env.unset(name)` | 删除变量 |
| `ym.request.method` / `url` / `body` | 读写将要发出的请求，`method` 写入时转大写 |
| `ym.request.headers.set` / `get` / `has` / `delete` / `entries` / `toJSON` | 头名大小写不敏感 |
| `ym.response.status` / `statusText` / `headers` / `bodyText` / `json()` / `timeMs` | 只有后置钩子有值 |
| `ym.variables` | 执行开始时的变量快照，改它不会改变变量 |
| `ym.console.log` / `warn` / `error` | 写进执行日志，在响应面板的 Hooks 时间线里看 |

写变量只有 `ym.env.set`。

> **沙箱里没有这些全局**：`crypto`、`fetch`、`WebSocket`、`XMLHttpRequest`、`setTimeout`、`setInterval`、`window`、`document`。写 `crypto.randomUUID()` 会报 `crypto is not defined`；UUID 用上面的纯 JS 写法，或在头的值里写 `{{$uuid}}`。

## 限制

- 单次执行 5 秒超时，死循环会被强制中断；
- 堆内存上限 64 MiB；
- 每次执行新建上下文，两个钩子之间不共享全局状态；
- 脚本体包在 `async` 函数里，可以用 `await`。

## 作用域与顺序

钩子分全局（工作区）和单请求两级，各存一份，没有继承或覆盖关系。同一时机先跑全局再跑请求（`pre`），响应后先跑请求再跑全局（`post`）。请求可以用 `disabledGlobalHookIds` 剔掉某条全局钩子。

脚本钩子在 CLI 单条 `run` 里不会执行，并在 stderr 点名；`flow run` 和应用里照常执行。
