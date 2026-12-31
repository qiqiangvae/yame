# Hook scripts

Pre and post hooks run JavaScript with exactly one global: `ym`. Nothing else is exposed. A throw fails the hook.

## Example: add a UUID header

```javascript
const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});

ym.env.set('traceId', id);
ym.request.headers.set('X-Request-Id', id);
```

When you do not need the value in a variable, write a generator into the header instead:

```javascript
ym.request.headers.set('X-Request-Id', '{{$uuid}}');
```

Headers set by a pre hook go through the same `{{}}` resolution pass right before the request is sent.

## The `ym` API

| Call | What it does |
| --- | --- |
| `ym.env.get(name)` | Read a variable; `undefined` when missing |
| `ym.env.set(name, value, { secret })` | Write a variable for this run; omitting `secret` keeps its previous flag |
| `ym.env.unset(name)` | Remove a variable |
| `ym.request.method` / `url` / `body` | Read or write the outgoing request; `method` is upper-cased on write |
| `ym.request.headers.set` / `get` / `has` / `delete` / `entries` / `toJSON` | Header names are case-insensitive |
| `ym.response.status` / `statusText` / `headers` / `bodyText` / `json()` / `timeMs` | Only present on a post hook |
| `ym.variables` | Snapshot from the start of the run; writing to it changes nothing |
| `ym.console.log` / `warn` / `error` | Writes to the hook log, shown in the Hooks timeline |

`ym.env.set` is the only way to write a variable.

> **These globals do not exist in the sandbox**: `crypto`, `fetch`, `WebSocket`, `XMLHttpRequest`, `setTimeout`, `setInterval`, `window`, `document`. `crypto.randomUUID()` fails with `crypto is not defined`; use the plain-JS snippet above, or `{{$uuid}}` in the header value.

## Limits

- 5 second timeout per run; infinite loops are interrupted;
- 64 MiB heap cap;
- a fresh context per run — two hooks never share global state;
- the body is wrapped in an `async` function, so `await` works.

## Scope and order

Hooks come in two scopes — workspace and request — stored separately with no inheritance. On `pre`, globals run first and request hooks second; on `post`, request hooks run first and globals last. A request can opt out of a global hook with `disabledGlobalHookIds`.

A single CLI `run` skips script hooks and names them on stderr; `flow run` and the app run them.
