# Workspaces, import, history, Git, updates

Read this for anything outside request/flow editing: switching workspaces,
importing a spec, checking history or Git, and updating the app.

## Workspaces

```bash
$YAME ws list                    # every workspace, * marks the active one
$YAME ws current                 # the workspace you are operating on
$YAME ws create "Sandbox"
$YAME ws create "Sandbox" --mark "🧪" --color mint
$YAME ws use "Public API Lab"    # writes activeWorkspaceId to config.yaml
$YAME ws update "Sandbox" --mark SB --color rose   # rail look only
$YAME ws update "Sandbox" --color "#3aa0ff"        # any hue, stored lowercase
$YAME ws update "Sandbox" --mark ""               # clears the mark
$YAME ws rename "Sandbox" "Scratch"   # renames the workspace and its directory slug
$YAME ws mv "Scratch" 0               # 0-based position in `ws list` order
$YAME ws rm "Scratch" --yes           # deletes the workspace directory
```

`--workspace NAME` (name, slug or id) targets one workspace for a single call
without changing the active one.

- `ws create <name> [--mark <char>] [--color <hue>]` and
  `ws update <name|slug|id> [--name <new>] [--mark <char>] [--color <hue>]`
  share the styling flags. `--mark` keeps the first **two grapheme clusters**
  (an emoji ZWJ sequence or a country flag is one cluster, not several), so
  `--mark ABC` stores `AB`; `--mark ""` clears it. `--color` takes one of the
  five names `violet`, `mint`, `amber`, `ocean`, `rose`, or a hex colour
  `#rrggbb` (case-insensitive; `#rgb` is accepted and expanded). Storage
  normalises before writing: names are kept as written, hex becomes lowercase
  six digits, so `--color "#3AA0FF"` reads back `#3aa0ff` and `--color "#abc"`
  reads back `#aabbcc`. Anything else — a colour word such as `purple`, `#12`,
  six digits without the `#` — exits 3, and the message names both accepted
  forms. `ws update` with no flags is a usage error.
- Every workspace object (`ws list --json`, `ws current --json`, `ws create`,
  `ws update`, `bootstrap`) carries `mark` (string, `""` when unset) and
  `color`. `ws list` in text mode prints the mark in its own column between
  name and id.
- `ws rename <old> <new>` keeps the workspace id; only the name and the
  directory slug change. Address it by the new name afterwards. It is the same
  operation as `ws update <old> --name <new>`.
- `ws mv <name> <index>` takes a **0-based** position in `ws list` order
  (`0` = first); an index past the end lands on the last slot. It prints the
  new order.
- `ws rm <name>` deletes the whole workspace directory, so it refuses with exit
  3 unless you pass `--yes`, and the refusal names the directory. Deleting the
  **active** workspace makes storage switch to another one (the CLI says which);
  deleting the **last** workspace fails with `At least one workspace must be
  kept`. Storage owns both rules — the CLI does not work around them.

## Import

```bash
$YAME import ./openapi.json      # Apifox, Postman v2.1, OpenAPI 3, Swagger 2.0
```

`import` **always creates a new root folder**. There is no merge mode and no
`--into` flag.

## History

```bash
$YAME history --limit 10                 # list: newest first, default limit 20
$YAME history --request "Folders/Get user list" --limit 5   # one request only
$YAME --json history --limit 10          # same list as JSON entries
$YAME history show last                  # newest entry that still has a snapshot
$YAME history show --request "Folders/Get user list"   # that request's newest snapshot
$YAME history show --request "Folders/Get user list" --pick '$.status'
$YAME history show last --pick '$.message'   # one field of that response
$YAME history show last --pick 'header("ETag")'  # same selectors as run --pick
$YAME --json history show hist_0ec99dba  # the request that was sent + its response
$YAME history diff hist_a hist_b          # what changed between two response bodies
$YAME history diff hist_a last            # ids and `last` mix freely
$YAME history diff --request "Folders/Get user list"   # that request's last two snapshots
$YAME --json history diff --request "Folders/Get user list"   # a = older, b = newer
$YAME --json history diff last last       # same, counts, rows; exit 9 when they differ
$YAME history diff hist_a last --only-changed   # no summary line (--json: no equal rows)
$YAME history resend hist_0ec99dba       # GET/HEAD only: replay the snapshot as-is
$YAME history resend hist_0ec99dba --yes # non-GET/HEAD: confirm and replay
$YAME history clear --yes                # empty the history of this workspace
```

`run` appends an entry; `flow run` does not.

`--request <path>` takes a request path (a bare name works when it is unique)
and keeps only that request's entries. The filter runs **before** `--limit`, so
`--limit 5` is five of that request's sends, not five rows of the whole list.
Renaming or moving a request keeps its id, so the filter follows it. An unknown
path, or a path that is not a request, exits 3; a request that exists but has no
entries exits 0 with an empty list. When `--limit` cuts the result short, a line
on stderr says how many matched — stdout (and `--json`) still holds only the
requested rows.

The text list prints seven columns per line: `id`, `request_name`, `at`,
`status`, `method`, `url`, `time_ms` — each id is the full `hist_…` value that
`history show` accepts. Whitespace inside a request name is folded to `_`, and a
missing name prints `-`, so splitting on whitespace always yields the same
columns. `--json` keeps the entry fields (`id`, `at`, `method`, `url`, `status`,
`timeMs`, `size`, `requestId`, `requestName`, `error`, `environmentName`,
`hasSnapshot`) as they are. `environmentName` is the environment that resolved
the request: the name, `null` when it was sent without one, or absent on
entries recorded before the field existed.

`history show <id|last>` reads the snapshot behind one entry.
`history show --request <path>` takes that request's newest entry that has a
snapshot (a failed send that still recorded one counts), so one command answers
"what did this request return last time?" without listing first. The path rules
are the list's `--request`: an unknown path or one that is not a request exits 3,
and a request with no snapshot-bearing entry exits 3 with
`no snapshot for request: <path>` on stderr. `--request` cannot be combined with
an id or `last` (exit 3), and `--pick` / `--json` apply as below.

The snapshot is `{request, response}`, where `request` is the wire request **after** variable
substitution (so the Authorization header holds the resolved secret, not
`{{token}}`). Text output starts with one `# environment: <name>  <method> <url>`
comment line — `none` for a send without an environment, `unrecorded` for an
entry that predates the field — so the environment and the URL it produced read
together; the YAML below it is unchanged and the comment is ignored by parsers.
Take the `id` from the list or pass `last`, which resolves to the newest entry
with `hasSnapshot: true` (entries whose snapshot was trimmed are skipped). If there is no entry with a snapshot, `last` exits 3 and explains on
stderr. An entry whose `hasSnapshot` is `false` has nothing to read, and an
unknown id exits 3.

`--pick <selector>` reads the snapshot's full `response` with the same selector
parser, evaluator and exit codes as `run --pick` (see
[Reading one field](#reading-one-field-run---pick)): one JSON literal per line,
no `# environment:` comment or YAML, and no status line on stderr (nothing is
sent, so there is no fresh status or timing). It never sends or writes history;
the snapshot's `response` is already the complete `HttpResponse`. The
fit-for-history secrets already written into the snapshot (resolved values,
`********` for `--var` overrides) are not masked again. A valid selector with
zero hits exits 4 with empty stdout; `json(...)` on a body that is not JSON is
named as such on stderr, separately from a missing key or an empty array, while
other selectors (for example `header(...)` on a `text/plain` response) report
the normal no-hit message. `--json` with `--pick` exits 3.

`history diff <a> <b>` prints what changed between two response bodies — the
CLI half of the app's snapshot compare. `a` and `b` are history ids or `last`
(mixable; they may belong to different requests, so comparing two environments
or two versions of one request both work). `--request <path>` replaces the two
ids with that request's **two newest snapshots**: newest first, skipping
entries without a snapshot, so a failed send that kept one still counts. `a` is
always the older and `b` the newer, so `add` rows are what the latest send
introduced. `--request` with ids is exit 3; no snapshot for the request is
exit 3 with `no snapshot for request: <path>`, only one is exit 3 with
`need two snapshots for request: <path>`; a path that is not a request is
exit 3 like `history --request`. It filters by request path only — not by
environment or variables — so two sends of the same path against different
`base_url` values are compared too. Only `response.bodyText` is
compared. Two JSON bodies are compared after normalisation — object keys
sorted, 2-space indent, numbers by value (`1.0` is `1`, `1e2` is `100`) — so
reindenting or reordering keys is not a change. Anything else (a body that is
not JSON, or one over 1 MB) is compared line by line as raw text and stderr
says so; nothing is truncated silently.

Text output is a `N added, M removed, K unchanged` line, then change blocks of
`- <left line no> | <text>` / `+ <right line no> | <text>` separated by a blank
line; unchanged lines are not printed, and two identical bodies print `same`.
`--json` returns `a`, `b`, `same`, `added`, `removed`, `equal`, `canonical`,
`raw`, `coarse` and `rows` (`kind` is `equal` / `add` / `del` / `change`, with
`left` / `right` line numbers and text). `--only-changed` drops the `equal`
rows (`--json`) and the summary line (text).

**Exit 9 when the bodies differ, 0 when they are the same.** 9 is the answer,
not a failure: stdout holds the difference and stderr is empty, so a `set -e`
script has to wrap the call instead of letting it end the run. A snapshot that
is missing, unreadable or binary exits 4 and names which side (`a` or `b`);
a bad argument exits 3. Two `last` arguments compare one snapshot to itself and
exit 0. The compared text is the resolved body stored in the snapshot, so do
not paste the output into a public log.

`history resend <id>` sends the snapshot's wire request again **as it was sent
then**: the stored resolved variables and Authorization header are replayed,
variables are not resolved again, hooks do not run, and assertions are not
evaluated. Output and exit codes match `run` (`--json` is the `HttpResponse`
with an empty `assertions` array; transport errors exit 2, HTTP 4xx/5xx exit
0). A new history entry is appended inheriting the original `requestId`,
`requestName` and `environmentName`.

GET and HEAD need no confirmation. Any other method — including empty or
unknown methods — exits 3 without sending or writing history unless `--yes` is
passed, and the refusal says to re-run with `--yes`. With `--yes`, a redacted
summary (method, URL, body byte count — no headers or body content) is printed
to stderr before sending. An unknown id, an entry with `hasSnapshot: false`, an
incomplete or unreadable snapshot (strict deserialization — no partial resend),
or a snapshot whose local file (binary body or form file field) no longer
exists cannot be resent: exit 3 and nothing is sent. If the request succeeds
but the history write fails, the command exits non-zero and says on stderr that
the request was sent; it does not retry.

`history clear` deletes every entry **and** every response snapshot. It has no
undo, so it refuses with exit 3 unless you pass `--yes`, and the refusal names
how many entries would go. `--json` prints `{"cleared": <count>}`.

## Reading one field: `run --pick`

```bash
$YAME run "Orders/Create" --pick '$.data.id'              # 42
$YAME run "Orders/Create" --pick '$.items[*].name'        # one name per line
$YAME run "Orders/Create" --pick 'header("Location")'     # "/session"
$YAME run "Orders/Create" --pick 'status'                 # 201
$YAME run "Orders/Create" --pick '$.data.id' --pick '$.total'
# $.data.id = 42
# $.total = 3
```

`--pick` can be repeated, and every selector reads that one response: asking
for three fields still sends once and writes one history entry. Hits print in
`--pick` argument order, every hit of one selector grouped under it. With more
than one selector every line is prefixed `<selector> = ` (as typed), because a
value alone cannot say which selector produced it; one `--pick` keeps printing
the bare value it always printed.

`--pick <selector>` prints only the selected values on stdout. Before them, on
stderr, comes the same status line the run prints without `--pick` — status
code, status text, `NNNms`, response size — and, when the request has
assertions, the `Assertions: <passed>/<enabled> passed` line follows the
values. The status line is visibility, not a verdict: an HTTP 4xx/5xx still
exits 0 unless an assertion fails. It is text output only: with `--json` it
exits 3, and it exits 3 with `--dry-run` (there is no response to read).

There are two selector families; the prefix decides which one evaluates:

- **`$...` JSONPath** — `$`, `.key`, `['key']`, `[0]`, `[*]` over
  `response.bodyText` only. Recursive descent, filters and slices are not
  supported. This is the original `--pick` syntax and output is byte-for-byte
  unchanged.
- **Assertion left sides** — the value forms from
  `skills/yame-cli/references/assertions.md`: `status`, `duration` (elapsed
  ms), `size` (response bytes), `contentType`, `text` (the body as text,
  truncated if the response was truncated), `header("Name")`, `json("$.path")`,
  and `length(...)` around one of `text` / `contentType` / `header` / `json`.
  They evaluate against the whole response with the assertion evaluator, so they
  also work on a `text/plain` or non-JSON body (`json(...)` itself still needs
  JSON and exits 4 when the body is not JSON). Only one leaf is accepted:
  operators and combinations (`==`, `&&`, `||`, comparisons) or unknown
  expressions exit 3 before anything is sent.

- Every hit prints as a JSON literal on its own line, in evaluator order:
  strings keep their quotes (`"a"`), `null` prints `null`, and an object or
  array prints compact on one line (`--pick '$.items'` prints the whole
  `[...]`, not one element per line; `json("$.items[*]")` prints one line with
  the array).
- `header("Name")` is case-insensitive and keeps arrival order. One value
  prints one JSON literal; several values with the same name print one JSON
  array on one line (`["a","b"]`). This shape is a fixed convention — it does
  not switch between scalar and array depending on the response.
- In a multi-path `run`, every `--pick` applies to every path and each entry
  prints only its own hits. An entry where any of them matches nothing fails
  with code 4 and the summary line adds ` · pick 未命中 N 条`; see
  `skills/yame-cli/references/requests.md`.
- A selector that does not parse (including `$..a` and combined expressions)
  exits 3 before anything is sent and says it is a syntax problem.
- Zero hits — a missing header, a missing key, a wildcard over an empty array,
  a missing text body, or `json(...)` on a body that is not JSON — exits 4.
  Legacy JSONPath on a non-JSON body prints `路径合法但没有命中：键不存在或数组为空`;
  `json(...)` names the non-JSON body on stderr. With several `--pick`, any one
  selector matching nothing exits 4 as a whole: the lines that did hit are
  still printed, and stderr names each missing selector as
  `--pick <selector> 没有命中`. The request was still sent and its history
  entry written.
- Assertions still run and history still records the full response. When the
  request has assertions, stderr always carries one
  `Assertions: <passed>/<enabled> passed` line (without the per-assertion
  detail). A failed assertion exits 1 even when the pick also matched nothing —
  zero hits is exit 4 only when assertions pass; a transport error still
  exits 2.
- `history show <id|last> --pick <selector>` uses the same selectors and rules
  against the snapshot's full `response`, without sending anything or writing
  history; it takes one selector (repeating it exits 3). There, zero hits also
  exit 4, and `json(...)` on a non-JSON body is named on stderr separately from
  a miss; `--json` still exits 3.
- `--pick` combines with `--out <file>`: stdout stays byte-for-byte the same
  as without `--out`, while the file always receives the full response body
  (see `skills/yame-cli/references/requests.md` §Saving the response body).
  A write failure or a truncated body under `--out` exits **4** — the request
  was sent, so do not retry blindly.

## Git

```bash
$YAME --json git status
$YAME git commit -m "add billing requests"
```

`git status` exits **0** when git is not installed or the workspace is not a
repository — check `available` / `initialized` in the JSON rather than the exit
code. `history.yaml` and `config.yaml` are git-ignored by the app; other YAML is
meant to be committed.

## Updates

```bash
$YAME --json update check
$YAME --json update download     # picks the matching DMG for this architecture
$YAME --json update install <dmg-path>
```

`update download --json` prints `{"downloadedPath": "<absolute path>"}`.
`update install` replaces the app bundle in place when the running binary is
inside `Yame.app`; from a standalone CLI it opens the DMG for a manual drag. It
verifies an Ed25519 signature and only accepts asset URLs under
`https://github.com/...`.
