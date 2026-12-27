# Editing requests

Read this when you need to change a request's URL, method, params, headers,
body, auth, docs, cookie-jar flag, hooks or assertions.

## Read, pick, write

```bash
$YAME --json show "Orders/Create" > /tmp/node.json
jq '{url: "{{baseUrl}}/v2/orders", method: "POST"}' /tmp/node.json > /tmp/patch.json
$YAME req update "Orders/Create" --patch @/tmp/patch.json
```

`--patch` accepts inline JSON, `@file`, or `-` for stdin.

**Only send the fields you are changing.** The patch is not the node:

| Field | Shape |
| --- | --- |
| `name` | string; renames the file |
| `method` | string |
| `url` | string, `{{variables}}` allowed |
| `params` | `[{key, value, enabled}]` — replaces the whole list |
| `headers` | `[{key, value, enabled}]` — replaces the whole list |
| `body` | `{type, raw, form: [...], ...}` — replaces the whole body |
| `auth` | `{type, token, username, password, key, value, addTo, oauth2}` |
| `docs` | string |
| `hooks` | `[Hook]` — replaces the whole list |
| `assertions` | `[Assertion]` — replaces the whole list |
| `disabledGlobalHookIds` | `[id]` |
| `useCookieJar` | bool |
| `timeoutMs` | number (ms); overrides the global timeout. `null` or `0` clears it back to inherit |

Unknown fields (a typo like `urls`) are a data error: exit 4, and the message
names the field. Sending `type`, `id`, `order`, `createdAt`, `relPath`,
`created_at` or `rel_path` from a `show --json` dump fails the same way.

## Replacement semantics

`params`, `headers`, `hooks`, `assertions` and `body` are **whole-list
replacements**. To append, read the current list, add to it, write it back.
The read-then-write window is protected: if another process writes the same
file between your `show` and your `req update`, the update exits 5 and nothing
is written. Re-read and retry, or pass `--force` to keep the list you built.

```bash
jq '.headers + [{key: "X-Trace", value: "cli", enabled: true}]'   <($YAME --json show "Orders/Create") > /tmp/patch.json
$YAME req update "Orders/Create" --patch @/tmp/patch.json
```

## Cookie jar

`useCookieJar: false` opts one request out of the workspace jar. `run
--no-cookie-jar` overrides it for a single execution. See
[hooks.md](hooks.md) for hook shapes.
