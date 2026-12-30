# Assertions

Read this before writing or changing an assertion, and when a `run` result
shows an unexpected `skipped` or `failed`.

Assertions live on the request (`assertions: [...]`) and are shared by the app,
single `run` and `flow run`. They are pure predicates over the response: they
never write variables, send requests or run scripts.

## Use `assert`, not `req update --patch`

`req update --patch` replaces the whole `assertions` array and validates
nothing: `bogus()` and `wat` are stored happily and only surface as `failed`
at `run` time. Use the assertion commands instead — they touch only
`assertions`, append instead of replace, and reject bad input before writing.

```bash
yame-cli assert list   "Orders/Create"
yame-cli assert add    "Orders/Create" --expr 'json("$.code")' --op equals --expected 0 --name "code is 0"
yame-cli assert rm     "Orders/Create" "code is 0"
yame-cli assert toggle "Orders/Create" "code is 0" --disable
yame-cli assert suggest "Orders/Create"
yame-cli assert suggest "Orders/Create" --from last
```

`--json` on all of them: `list` prints the array, `add` the updated array,
`toggle` the one changed assertion, `rm` `{removed, name, selector, remaining}`.

### Selecting one assertion

`<selector>` tries, in this order: the assertion **id**, its **exact name**, a
**1-based index**. A name wins over an index, so an assertion literally named
`2` is still selectable by name. Nothing matched → exit 3 and the list is
printed so you can pick a real selector:

```
error: No assertion matches "nope" by id, name or index
Pick one:
  1  code is 0            json("$.code")
  2  has items            length(json("$.data.items")) (disabled)
```

## Start with `assert suggest`

Do not walk the response tree yourself and do not guess a JSON path.
`assert suggest` sends the request once (variables resolved, oauth pre-hooks
applied, **no history entry written**) and prints a candidate per node. With
`--from` it reads a stored snapshot instead of sending (below):

```
$ yame-cli assert suggest "Orders/Create"
200 Orders/Create · 9 candidate(s)
$.code  number
    yame-cli assert add Orders/Create --expr 'json("$.code")' --op equals --expected "0"
    yame-cli assert add Orders/Create --expr 'json("$.code")' --op exists
$.data.items  array · len 2
    yame-cli assert add Orders/Create --expr 'length(json("$.data.items"))' --op gt --expected "0"
    yame-cli assert add Orders/Create --expr 'json("$.data.items")' --op exists
```

`--json` returns `{requestPath, status, candidates[], truncated?}`, each
candidate `{path, type, sample, length?, sampled?, suggest[{op, expected?, expression}]}`.

- Candidates follow the body's own key order, not alphabetical.
- Arrays are never expanded with `[*]` — that means "any element". The array
  itself gets `length(...) gt 0`; its first element is a `[0]` **sample**, and
  only that element node carries `sampled: true`. Its children are ordinary
  paths inside the sample.
- `--limit N` (default 200 nodes) and `--depth N` (default 6) keep a huge body
  from flooding the output; overrunning either sets `truncated: true`.
- Transport failure → exit 2 with no candidates; a non-JSON body → exit 4.
- `suggest` **never writes**. Copy a line into your shell, or rebuild it with
  `assert add`.

### Reuse a stored response: `--from <id|last>`

For a request you just ran (especially a POST that creates or refunds
something), do not send it again just to get paths. `--from` reads an existing
history snapshot and generates the same candidates without any network request:

```bash
yame-cli run "Orders/Create"
yame-cli assert suggest "Orders/Create" --from last
```

- `last` means exactly what it means in `history show last`: the newest entry
  that has a snapshot, including a failed send — as long as it has a body.
  Any other value is a history id.
- Zero network: no send, no oauth pre-hooks, no history entry. The candidate
  set is identical to a live `assert suggest` over the same body.
- `--json` `status` is the status recorded in the snapshot; `0` means the
  original send failed in transport and is printed as is.
- Exit 4 when the snapshot has no text body, when its body is not JSON, or
  when the snapshot is marked truncated (a truncated body is never parsed).
  The three messages differ, so a script can tell them apart.
- `--env`, `--timeout` and `--var` only shape a live send; pairing them with
  `--from` exits 3.
- The snapshot may come from an older environment and may predate the current
  request definition. Candidates describe *that* response, not a promise that
  the assertion still holds for the request as defined now. stderr prints the
  snapshot time and environment used:
  `基于 <time> 的快照（环境 <name>），不是刚发的`

Suggested operators by type: number/boolean → `equals` + `exists`; string →
`exists` + `notEquals ""`; array/object → `length(...) gt 0` + `exists`;
`null` → `exists` only.

## What `assert add` validates

All three checks happen before anything is written, and all fail with exit 4:

1. `--expr` is parsed by the same parser the evaluator uses. `bogus()`,
   `json(`, `length(status)` and `header("")` are rejected with the parser's
   own message.
2. `--op` must be one of the eleven operators below (case-insensitive; the
   error lists them).
3. `--expected` is required unless the operator is `exists` or `notExists`.
   Passing `--expected` to those two is dropped, not stored.

`--name` defaults to `expression operator expected`, e.g.
`json("$.data.items") gt 0`, so you can select it by name straight away.

## Shape

```json
{"id": "ast_code", "name": "code is 0", "enabled": true,
 "expression": "json(\"$.code\")", "operator": "equals", "expected": "0"}
```

`id`, `name`, `enabled`, `expression`, `operator`, `expected`.

## Expressions — all eight forms

The grammar is tiny and fixed. Anything else is an error:

```text
value := status | duration | size | contentType | text
       | header("Name")
       | json("$.path")      # json() means json("$")
expr  := value | length(value)
```

| Expression | Value |
| --- | --- |
| `status` | response status code (number) |
| `duration` | elapsed milliseconds (number) |
| `size` | body size in bytes (number) |
| `contentType` | response Content-Type (string; missing when absent) |
| `text` | whole body as text (missing when there is no text body) |
| `header("Name")` | one response header, case-insensitive; several values → array |
| `json("$.path")` | JSON path: `$`, `.key`, `["key"]`, `[0]`, `[*]`; 0 matches → missing, 1 → value, many → array |
| `length(...)` | string length, array items, object keys — around `text`, `contentType`, `header` or `json` only, never `status`/`duration`/`size` |

Strings accept single or double quotes with `\\ \" \' \n \t \r` escapes.
`length()` of a missing value is `failed`, not 0.

The same single value forms are `--pick` selectors (`--pick 'header("Location")'`,
`--pick 'status'`, `--pick 'length(json("$.items"))'`), evaluated by the same
parser and evaluator against the whole response; see
`skills/yame-cli/references/io.md` for output and exit-code rules.

## Operators

| Operator | Meaning |
| --- | --- |
| `exists` / `notExists` | matched / did not match. JSON `null` counts as existing |
| `equals` / `notEquals` | scalars compared as text (`0` == `"0"`); objects/arrays parse `expected` as JSON and deep-compare |
| `contains` / `notContains` | substring for strings; "any element equals" for arrays |
| `matches` | regex on scalar text; Rust `regex`, so no lookaround or backreferences |
| `gt` `gte` `lt` `lte` | numeric, or the length of a string/array; `expected` must be a number |

`expected` may contain `{{variables}}`. Unresolved variables fail that
assertion and name the missing key.

## Where assertions run

Single `run` and `flow run` share the same hook order and memory variable set
(environment baseline → pre/post hook writes → `--var` highest), and post hooks
run before assertions, so an assertion in single `run` can interpolate what a
`post` `extract` wrote. Single `run` skips enabled `script` / `request` hooks
(they are named on one stderr line); `--no-hooks` runs no hooks, `--dry-run`
runs no hooks. A failed assertion exits **1**; a post-hook failure with no
assertion failure exits **8**; when both fail, exit **1** and stderr carries
both lines.

In `flow run` a failed assertion fails its step. With
`--continue-on-error` the remaining steps still run (the run is still
`failed`, exit 1); without it the flow stops there. Full design:
`docs/17-assertions.md`.