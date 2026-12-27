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

When the change is "add/remove an entry" or "change one assertion", prefer
`--ops` (below): it sends only the change, not the whole list or the body.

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

In a `--patch`, `params`, `headers`, `hooks`, `assertions` and `body` are
**whole-list replacements**. For params, headers and assertions use `--ops`
instead of reading and resending the list. Hooks and body still need
`--patch`, so read the current value, change it, write it back: if another
process writes the same file between your `show` and your `req update`, the
update exits 5 and nothing is written. Re-read and retry, or pass `--force`
to keep the list you built.

## Incremental edits: `--ops`

`--ops` and `--patch` are exclusive (`req update` takes one of them). Ops
JSON accepts only `params`, `headers` and `assertions`; anything else is a
data error (exit 4).

### headers / params

```json
{
  "headers": { "remove": ["X-Old"], "append": [{ "key": "X-Trace", "value": "cli", "enabled": true }] },
  "params":  { "append": [{ "key": "page", "value": "2", "enabled": true }] }
}
```

- `append` adds entries at the end; `enabled` is required in practice — an
  omitted flag means a disabled entry.
- `remove` names keys. Removals run **before** appends, so
  `remove` + `append` replaces a value in one call.
- Header names compare case-insensitively (`x-test` finds `X-Test`); param
  keys compare exactly.
- Appending a key that already exists, or the same key twice in one batch, is
  exit 4 (it never overwrites). Removing a key that is not there is exit 4.
  Removing a key that appears several times removes every copy.

### assertions.replace

```json
{
  "assertions": {
    "replace": [
      { "match": { "name": "status is 200" }, "with": { "expected": "201" } }
    ]
  }
}
```

- `match` accepts `id`, `name`, `expression`, `operator`. Every field you give
  must equal the assertion's field, and at least one is required.
- It must hit exactly one assertion. Zero or several hits is **exit 6** and
  nothing is written — read the request with `show` and make the predicate
  narrower.
- `with` is partial: only `name`, `enabled`, `expression`, `operator`,
  `expected` that you give change. The id and every other field stay.

Ops go through the same lock and baseline check as `--patch`: a concurrent
write is exit 5 and nothing is written; `--force` keeps your edit instead.

## Cookie jar

`useCookieJar: false` opts one request out of the workspace jar. `run
--no-cookie-jar` overrides it for a single execution. See
[hooks.md](hooks.md) for hook shapes.
