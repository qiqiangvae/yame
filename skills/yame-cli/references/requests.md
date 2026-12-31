# Editing requests

Read this when you need to change a request's URL, method, params, headers,
body, auth, docs, cookie-jar flag, hooks or assertions.

## Change the method or URL

```bash
$YAME req update "Orders/Create" --method POST --url "{{baseUrl}}/v2/orders"
```

`--method` and `--url` set only those fields; every other field is left
byte-for-byte alone. Use them for "same request, different address or verb"
instead of a patch document, so `{{variables}}`, quotes and `$` never have to
survive a shell round-trip through JSON.

- `--method post` is uppercased. Anything outside `GET`, `POST`, `PUT`,
  `PATCH`, `DELETE`, `HEAD` and `OPTIONS` is exit 4 and nothing is written.
- `--url` is stored verbatim: no protocol added, no trailing slash removed,
  `{{variables}}` not resolved. It must not contain `?` (exit 3) — wire appends
  `params` after the URL verbatim, so an inline query string would be doubled;
  put the query string in `params` instead.
- They may be combined with `--patch` or `--body`, but a field both set must
  agree (exit 4 naming the field). They cannot be combined with `--ops`
  (exit 3).

## Replace the body: `--body`

```bash
$YAME req update "Orders/Create" --body @payload.json
cat payload.json | $YAME req update "Orders/Create" --body -
$YAME req update "Orders/Create" --body '{"a":1}' --body-type json
$YAME req update "Orders/Create" --body '@@-'
```

`--body` replaces `body.raw` with the bytes read from its value: a literal, an
`@file`, or `-` for stdin. The bytes are stored verbatim — no JSON validation,
no trimming, no line-ending conversion; a trailing newline in the file is
kept. Every other field stays byte-for-byte as it was.

Three edit shapes, by how much they replace: `--body` replaces the whole raw
body, `--ops` changes one entry in headers/params/assertions, and `--patch`
replaces any set of fields.

- `--body-type` accepts exactly the types the app offers: `none`, `json`,
  `text`, `xml`, `x-www-form-urlencoded`, `form-data`, `binary`. Anything else
  is exit 4 and nothing is written; the value is matched case-insensitively.
- Without `--body-type` the request keeps its current type; a request with no
  body gets `json`. The type is never inferred from the content: piping plain
  text into a `json` request still stores it as `json`.
- `--body-type` without `--body` switches the type and keeps `raw`.
- Only `type` and `raw` change; `form` and the binary file stay.
- A request whose body type is `form-data`, `x-www-form-urlencoded` or
  `binary` refuses `--body` (exit 4) and points at `--patch`: those bodies
  store form fields or a file, not raw text.
- Input that is not valid UTF-8 is exit 4 (`body.raw holds text only`); bytes
  are never lossily replaced.
- `@-` reads a file literally named `-`, not stdin. Use a single `-` for stdin.
- `@@text` writes the literal `text` after the two `@`, so a body that itself
  starts with `@`, or is exactly `-`, still has a way in: `@@-` writes `-`,
  `@@@x` writes `@x`, `@@` writes an empty body. Any literal can be written
  this way by prefixing it with `@@`.
- `--body` cannot be combined with `--patch` or `--ops` (exit 3). It can be
  combined with `--method`/`--url`, like `--patch`.
- The write goes through the same lock, baseline check (`--force`) and
  serialization as `--patch`.

## Read, edit, write back

For the other fields (params, headers, body, auth, docs, hooks, assertions),
send just the ones you change as a patch — or feed the whole node back:

```bash
$YAME --json show "Orders/Create" > /tmp/node.json
# change the value you want in /tmp/node.json, leaving every other field as is
$YAME req update "Orders/Create" --patch @/tmp/node.json
```

A patch may be the whole `show --json` node. `type`, `id`, `order`, `createdAt`
and `relPath` are read-only: they are accepted, dropped, and named on one
stderr line `已忽略只读字段：…`; they are never written. A patch carrying only
read-only fields, with no `--method`/`--url`, has nothing to write, so
`req update` exits 4 with `没有可写字段` and leaves the file alone. `req
create --patch` takes the same shape and still builds the default request when
only read-only fields are given.

`--patch` accepts inline JSON, `@file`, or `-` for stdin. `req create` takes
the same `--patch` with the same fields and validation, so a new request with
headers or a body is one command; see
[addressing.md](addressing.md#create). A field that the patch and
`--method`/`--url` both set must agree — a disagreement is exit 4 naming the
field, and nothing is written.

When the change is "add/remove an entry" or "change one assertion", prefer
`--ops` (below): it sends only the change, not the whole list or the body.

The writable fields of the patch:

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
names the field. Unlike the read-only node fields above, they are never
dropped silently.

## Replacement semantics

In a `--patch`, `params`, `headers`, `hooks`, `assertions` and `body` are
**whole-list replacements**. For params, headers and assertions use `--ops`
instead of reading and resending the list. Hooks still need `--patch`, so read
the current value, change it, write it back; a body can use `--body` above or
the same whole-body replacement in `--patch`. A concurrent write between your
`show` and your `req update` is exit 5 and nothing is written. Re-read and
retry, or pass `--force` to keep the list you built.

## Incremental edits: `--ops`

`--ops` is exclusive with `--patch`, `--body` and `--method`/`--url` (exit 3):
it is an edit shape of its own. Ops JSON accepts only `params`, `headers` and
`assertions`; anything else is a data error (exit 4).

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

## Running several requests in one call

```bash
$YAME run "Auth/Login" "Orders/Create" "Orders/Refund"
$YAME --json run "Auth/Login" "Orders/Create"
$YAME run "Auth/Login" "Orders/Create" --dry-run
```

Every path runs in order and each one behaves like a single `run`: its own
history entry and snapshot, its own pre/post hooks, its own `--var` /
`--env` / `--header` / `--param` / `--timeout` / `--no-follow-redirects` /
`--no-cookie-jar` / `--dry-run` / `--no-hooks`; `--pick` applies to each path
(repeat it to read several fields from the same send, prefixing
`selector = value`; see `skills/yame-cli/references/io.md`).

**The batch stops at the first failure by default.** Add
`--continue-on-error` to run the rest anyway; the command still exits
non-zero if any entry failed.

## Running a whole folder

```bash
$YAME run "Smoke"
$YAME --json run "Smoke" --continue-on-error
```

A folder path expands to every request and flow below it, and the whole
expansion runs in one process. The order is fixed:

1. the folder's own requests and flows, in tree order (`order`, then name,
   case-insensitively);
2. then each subfolder recursively, in that same order, applying the same
   rule inside it.

A subfolder therefore always comes after its sibling requests and flows, even
when its `order` is lower. Requests and flows are interleaved in expansion
order; a flow runs through the `flow run` engine and prints its normal step
output.

The expansion is never silent. Before sending, stderr gets one line:

```
running 4 entries from Smoke
```

An empty folder sends nothing and exits 0, printing `nothing to run`.
`--out`, `--pick` and `--dry-run` describe one response, so combining any of
them with a folder is exit 3 and names the flag.

Text output prints `== <path>` before each entry, then ends with one summary
line and one line per failure. The summary labels the two failure kinds:
a request entry is `<path>: <reason>`; a flow whose own run failed is
`flow <path>: Flow failed: ...`.

```
== Smoke/Login
200 OK  ...
== Smoke/Create
200 OK  ...
== Smoke/Pay
failed 200 Refund  120ms  req_...
         assert amount [failed] expected 100
== Smoke/Level2/Cleanup
200 OK  ...
passed 2/4
  Smoke/Create: Assertion "status is 201" failed: ...
  flow Smoke/Pay: Flow failed: Pay · step 2 "Refund" · Assertion "amount" failed: ...
```

- The default fail-fast also applies to an explicit multi-path list. When it
  stops early, the summary adds ` · 中途停止，已跑 X/N`, where `N` is the
  planned entry count and `X` what actually ran. `--continue-on-error` removes
  that suffix and passes the continue mode to flows in the batch (a flow keeps
  going after a failed assertion or `--fail-on-http` status, but still
  stops on transport, hook and missing-request failures).
- Exit code is the **first** failing entry's code (1 assertion, 2 transport,
  3 usage, 4 data, 5 conflict, 7 only the HTTP status under `--fail-on-http`,
  8 hook failure; a flow uses the `flow run` verdict), or 0 when every entry
  passed.
- `--json` prints one document for the whole batch:

  ```json
  {"passed": 1, "total": 2, "expandedFrom": ["Smoke"], "runs": [
    {"path": "Smoke/Login", "response": {...}, "assertions": [...]},
    {"path": "Smoke/Create", "response": {...}, "assertions": [...], "code": 1, "error": "..."}
  ]}
  ```

  `total` is the planned entry count; `runs` only contains entries that
  actually ran, so under fail-fast it can be shorter than `total`. A dry-run
  entry carries `request` (the `SendRequestInput` preview) instead of
  `response`/`assertions`. A flow entry carries the full `flow run --json`
  result under `flow`, plus `code`/`error` like a request entry.
  `expandedFrom` (the folders the batch was expanded from) and the `flow`
  field are **new fields**; every existing field keeps its meaning.
  `expandedFrom` is absent for an explicit multi-path list.
- Zero paths is exit 3. An explicit multi-path list may not contain a flow:
  that is exit 3 (`run one flow at a time with \`flow run\``) and nothing in
  the batch is sent, because all paths are resolved before the first send.
  Running one flow path alone keeps working as before; flows are allowed only
  when a folder expansion finds them.
- **Compatibility note:** older versions silently ignored every path after the
  first. `run A B` used to send only `A` and exit 0; it now sends both, and
  may exit non-zero. This is a fix, not a behavior option.

## Overriding headers and params for one run

```bash
$YAME run "Orders/Create" --header "X-Debug: 1" --header "Accept: application/vnd.v2"
$YAME run "Orders/Create" --param page=2 --param sort=name
$YAME run "Orders/Create" --dry-run --header "X-Debug: 1"
```

`--header "NAME: VALUE"` and `--param KEY=VALUE` are repeatable and change only
this execution: no environment, request file or flow is written, so a
throwaway debug header never ends up in git. They are injected after `{{var}}`
interpolation and auth injection, so they **win over** the request file,
`apiKey` injection and the `oauth` `Authorization` header. A CLI value is never
silently masked by an injected one.

- A repeat of the same name wins: `--header "X-Debug: 1" --header "x-debug: 2"`
  sends only `x-debug: 2`; header names compare case-insensitively because the
  server does.
- A name already present is **replaced**, not appended. Multi-value headers
  (`Set-Cookie` style) are replaced as a whole — one CLI value, no leftovers.
- A param key already present in the URL query or in `params` is removed from
  every position, including duplicate keys, then the CLI value appended once.
  `page=1&page=2` cannot happen; `--param page=2` with repeated `page` in the
  file leaves exactly one `page=2`.
- `--header` without a colon or `--param` without `=` (or an empty name/key)
  exits 3 before sending. Values are literal — `{{name}}` inside a CLI value is
  not interpolated.
- `--dry-run` prints the overridden request; it is exactly the wire a real run
  sends. Without these flags nothing changes.
- `history show` stores the actual wire, so a value passed here is visible in
  that request's history like any request-file header. Do not pass a long-lived
  secret this way; put it in a secret environment variable and use `--var`.
- `flow run` applies the same flags to every step (see
  [flows.md](flows.md#run)); requests a hook sends on its own do not inherit
  them.

## Hooks and `--no-hooks`

Single `run` runs pre/post hooks exactly like `flow run`: every hook type
(`oauth`, `extract`, `set`, `delay`, `script`, `request`), in order pre
globals→request and post request→globals, respecting `disabledGlobalHookIds`. **Global hooks apply to single `run` too** (this is a
behavior change from 0.8.17, where only `oauth` pre-hooks ran). Variables stay
in this run's memory set: environment baseline → hook writes → `--var` highest
(re-applied after every hook), never written back to the environment or
`.secrets.yaml`. Post hooks run before assertions, so an assertion can read a
variable an `extract` wrote.

- A `script` hook can rewrite the request that goes out (method, URL, headers,
  body); the rewritten request is what history keeps. A `request` hook sends
  its own target request with that request's auth and extracts variables into
  the same run. Both are reported in `--json` under `hooks`, in the shape
  `flow run` uses per step. Do not build a one-off flow to run them.
- A script that reads a variable nothing wrote fails with the script error plus
  `Missing variables: <key>`, naming the keys it read while unset.
- `--no-hooks` runs no hooks at all, including `oauth` pre and oauth token
  exchange (the 0.8.17 fallback). `--dry-run` also runs no hooks and sleeps no
  `delay`.
- A hook failure (`error`/`warn` without `continueOnError`) exits **8** with
  stderr `hook "<name>" failed: <error>`. A pre-hook failure sends nothing,
  writes no history and leaves stdout empty. A post-hook failure still prints
  the response, writes history and evaluates assertions; if an assertion also
  fails, the exit code is **1** and stderr prints both the hook line and the
  assertion summary. `--fail-on-http` exits 7 only when nothing else failed
  (transport 2 > assertion 1 > hook 8 > HTTP 7).
- `--var` outranks a `set` hook writing the same key. Multi-path runs execute
  each path's own hooks; the exit code is the first failing path's.
- `assert suggest` is unchanged: live sends execute only `oauth` pre-hooks.

## Failing on the HTTP status: `--fail-on-http`

```bash
$YAME run "Orders/Create" --fail-on-http             # >= 500 fails
$YAME run "Orders/Create" --fail-on-http=4xx,5xx     # 4xx and 5xx fail
$YAME run "Orders/Create" --fail-on-http=404,500     # only these fail
$YAME flow run "E2E/Checkout" --fail-on-http
```

Without the flag a 500 is only printed; the exit code comes from transport and
assertions. With it, a matching status fails the run:

- The bare switch rejects `>=500`. A `=CODES` list **replaces** that default;
  `CODES` is comma separated, each token either a class (`4xx`, `5xx`) or an
  exact code (`404`). An invalid list exits 3 before anything is sent.
  `--fail-on-http=` (empty) is also exit 3.
- 4xx is not rejected by default: 401 / 404 / 429 are often what an assertion
  or a probe is looking at.
- Exit **7** only when the status is the sole failure. A transport error (2),
  a failed assertion (1) or a failed hook (8) still owns the exit code, and an
  extra stderr line names the request and status (`HTTP 500: Orders/Create
  (--fail-on-http)`).
- Batch: an HTTP-failed entry counts as not passed; the summary grows
  ` · http 失败 N 条` and a `  <path>: HTTP <status> (--fail-on-http)` line.
  A batch that is otherwise unchanged (all 2xx) prints the same summary and
  exits 0. `--json` keeps its shape, and the per-request output is unchanged.
- `flow run` / `run <flow>` judge each step's status the same way: the step is
  `failed`, stop mode skips the rest, `--continue-on-error` keeps going (like
  a failed assertion). `flow run` exits **7** when the status is the only
  failure.
- The flag only adds a failure mode: without it every script sees the same
  output and exit codes as before, including flows with deliberately 4xx steps.

## Saving the response body: `run --out <file>`

```bash
$YAME run "Orders/Export" --out /tmp/report.xlsx    # binary body written as-is
$YAME run "Orders/Create" --out /tmp/order.json     # text body, no status lines
$YAME --json run "Orders/Create" --out /tmp/order.json
$YAME run "Orders/Create" --pick '$.data.id' --out /tmp/order.json
```

`--out <file>` writes the full response body bytes to `<file>`: the same bytes
the app's Save writes (`bodyText` as UTF-8 when present, otherwise the decoded
`bodyBase64`). It is the response body, not the wire/compressed bytes.

- Single request only. With `--dry-run`, a flow path, or several paths it exits
  **3** before sending anything.
- Preflight runs before the request is sent: if `<file>` is a directory, or its
  parent directory is missing or not writable, the command exits **3** without
  sending or creating anything. (A writable file inside an unwritable directory
  is still refused — shell `>` would succeed there; that difference is
  intentional.)
- Output: in text mode stdout keeps only the status line (and assertion lines
  / their summary) and never echoes the body; stderr prints one line
  `saved N bytes to <path>`. With `--json` or `--pick`, stdout is byte-for-byte
  the same as the same run without `--out`, and the file still holds the full
  body (not the picked value).
- Atomic replace: written to a same-directory fixed-length temp file
  `.yame-out-<pid>-<rand>.tmp`, then renamed over `<file>`. On the same local
  filesystem the rename is atomically visible; there is no `fsync` / power-loss
  durability promise, and a killed process may leave a `.tmp` behind (success,
  write failure and transport failure all clean it up). macOS / POSIX only.
  Existing regular files are overwritten (no existence check); a symlink target
  is replaced by a regular file, not followed; the new file uses the umask and
  does not keep the old file's mode/owner.
- Transport failure (exit 2) does not touch `<file>`: an existing file keeps its
  content and no file is created if it was absent. This is where it differs
  from `>`, which truncates before sending.
- After a response is received, a write failure (EACCES / ENOSPC / rename
  failure) exits **4**, leaves the old file unchanged, leaves no `.tmp`, and
  stderr names the path and reason. **Do not retry blindly** — the request was
  already sent and may have side effects.
- A `truncated` response still writes the truncated body, says `truncated` on
  stderr, and exits **4**: the partial file is not a successful delivery. There
  is no `--allow-truncated` flag.

## Preview before sending: `run --dry-run`

```bash
$YAME run "Orders/Create" --dry-run
$YAME --json run "Orders/Create" --dry-run
$YAME run "Orders/Create" --dry-run --show-secrets
```

`--dry-run` prints the request `run` would send and exits 0 without sending
anything, writing history/snapshots, reading or writing the cookie jar,
running hooks or sleeping a `delay` hook. It uses the same `{{variable}}` resolution and auth injection
(Bearer / Basic / API key, plus a cached OAuth token) as a real send; `--env`,
`--header`, `--param`, `--timeout`, `--no-follow-redirects` and
`--no-cookie-jar` affect the preview the same way, so the printed request is
exactly what a real run would send.

- Text output: request line `METHOD URL`, one `Key: Value` line per enabled
  header, then the body (`json`/`text`/`xml` raw, form fields, or a binary
  marker) when the body type has one.
- `--json` prints the same `SendRequestInput` shape as a history snapshot:
  `{requestId, method, url, headers, body, timeoutMs, followRedirects,
  maxRedirects, verifyTls, useCookieJar}`.
- **Secret variables are masked by reference.** Every `{{secretVar}}`
  resolves to `********` in the preview, at any position (URL, headers, auth,
  body). It is not a value search: a literal copy of a secret elsewhere in
  the request is left alone. Basic auth is base64-encoded, so its derived
  `Authorization` header cannot be masked per variable — stderr says it is
  not covered and the shown header encodes the masks.
- **`--show-secrets`** resolves real values (the same masking switch as
  `env show` / `cookies ls`) and says so on stderr. It is only valid with
  `--dry-run` (without it: exit 3).
- **Undefined variables stay as `{{name}}`** and are listed on stderr:
  `unresolved variables: name`.
- **OAuth reuses a cached token but never refreshes.** When the request has
  `oauth2` auth or an enabled `oauth` pre-hook (workspace or request), the
  preview reads the token cache with the same key as a real send. A token that
  has not expired is injected exactly where a real send puts it: `Authorization:
  Bearer ********` for `oauth2` auth, or the hook's variable for an `oauth`
  pre-hook (so `{{hookVar}}` in a header resolves). It is shown as `********`
  unless `--show-secrets`. Expired or missing: no `Authorization`, same as
  before. Neither state refreshes, exchanges, or calls the token endpoint, and
  the cache file is untouched. stderr tells the two apart:
  `dry-run: using cached token, expires at <ISO>; a real send may refresh it or
  get a 401` versus `dry-run: no usable cached token; a real send would
  exchange/refresh one`. A real send may still differ by the cookie jar and any
  hook side effects.
- `--dry-run` previews requests only; a flow path is exit 3, including inside
  a multi-path list (without `--dry-run`, a single flow path still runs the
  flow).

## Cookie jar

`useCookieJar: false` opts one request out of the workspace jar. `run
--no-cookie-jar` overrides it for a single execution. See
[hooks.md](hooks.md) for hook shapes.
