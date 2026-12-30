# Hooks

Read this before adding, removing or toggling a hook, and when a step failed on
a hook you thought was valid.

## Two scopes

A hook lives in exactly one of two places:

| Scope | Where it is stored | Applies to | How to address it |
| --- | --- | --- | --- |
| request | `hooks:` on that request's node | that request only | pass `<request-path>` |
| workspace | `hooks:` on `workspace.yaml` | every request in the workspace | pass `--scope workspace` |

A `<request-path>` **is** request scope; `--scope workspace` **is** workspace
scope. Giving both, or neither, is exit 3 — the CLI never guesses.

A request opts out of a single global hook with `disabledGlobalHookIds` (a
request field, not a hook field).

```bash
YAME=yame-cli
$YAME hook ls "Orders/Create"                 # this request's hooks
$YAME hook ls --scope workspace               # the workspace-wide ones
$YAME --json hook ls "Orders/Create"          # [{...}] full hook objects
```

## Commands

```
hook ls     [<request-path>] [--scope workspace]
hook add    [<request-path>] [--scope workspace] --json '<hook>' | --json @file | --json -
hook rm     <selector> [<request-path>] [--scope workspace]
hook toggle <selector> [<request-path>] [--scope workspace] [--enable|--disable]
```

- **`add` appends** one hook — read all, push, write all. It never replaces the
  list. `--json` takes the hook inline, from a file (`@path`) or from stdin (`-`);
  `--file <path|->` is the same thing by another name.
- **`rm` and `toggle` take the selector first**, then the optional path:
  `hook rm pre "Orders/Create"`. A bare selector needs `--scope workspace`.
- **`<selector>`** matches, in order: the hook **id**, its **exact name**, then a
  **1-based index** into the list. The same order `assert` uses, so a hook named
  `2` is never mistaken for the second one. An unmatched selector prints the
  current list (index, state, name, type, timing) and exits 3.
- `toggle` with no flag flips the state; `--enable` / `--disable` set it
  outright, so a script can be idempotent.
- `--json` output is the updated hook array for `ls` and `add`, the toggled hook
  for `toggle`, and `{removed, name, id, selector}` for `rm`.

## Fields and defaults

Only `name` and `type` are required. Everything else falls back:

```json
{"name": "全局令牌", "type": "oauth", "variable": "token"}
```

```json
{"id": "hook_etag", "name": "Save etag", "enabled": true,
 "timing": "post", "type": "extract", "script": "", "requestId": null,
 "continueOnError": false,
 "extractions": [{"jsonPath": "", "header": "ETag", "variable": "etag", "secret": false}]}
```

```json
{"id": "hook_delay", "name": "Throttle", "timing": "pre", "type": "delay", "delayMs": 500}
```

```json
{"id": "hook_set", "name": "Set flags", "timing": "pre", "type": "set",
 "variables": [{"key": "debug", "value": "true", "secret": false},
               {"key": "signKey", "value": "{{API_KEY}}", "secret": true}]}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `id` | minted by storage | stable id; the first thing a selector tries |
| `name` | — required | what you select by |
| `type` | — required | `script`, `request`, `extract`, `oauth`, `delay` or `set` |
| `enabled` | `true` | a disabled hook stays but does not run |
| `timing` | per type (below) | `pre` before the request, `post` after the response |
| `script` | `""` | body for a `script` hook (JavaScript, `ym` API below) |
| `requestId` | `null` | the request a `request` hook calls |
| `extractions` | `[]` | what an `extract` hook writes out |
| `continueOnError` | `false` | a failing hook does not fail the step |
| `oauth2` | `OAuth2Config` defaults | token source for an `oauth` hook |
| `variable` | `""` | where an `oauth` hook puts the token |
| `delayMs` | `0` | milliseconds a `delay` hook waits (0–600000) |
| `variables` | `[]` | `[{"key", "value", "secret"}]` rows a `set` hook writes |

### Timing per type

| type | legal timing | default when omitted |
| --- | --- | --- |
| `script` | `pre`, `post` | `pre` |
| `request` | `pre`, `post` | `pre` |
| `extract` | `post` only | `post` |
| `oauth` | `pre` only | `pre` |
| `delay` | `pre`, `post` | `pre` |
| `set` | `pre`, `post` | `pre` |

### Required extras per type

- `request` → `requestId` pointing at **a request that exists in this
  workspace**. A request path is not an id: `--json show <path>` prints the id.
- `extract` → at least one extraction with a **`variable`**. Rows with a blank
  variable are dropped, exactly as the app drops an empty row — if that leaves
  none, the hook is rejected.
- `oauth` → `variable`, the variable the token is written to. The
  `oauth2` block is optional; storage fills in `authorization_code`,
  `client_secret_post` and the `53682` callback port as defaults. For
  `client_credentials` (the only grant the CLI can fetch on its own) set
  `{"grantType": "client_credentials", "tokenUrl": "...", "clientId": "...",
  "clientSecret": "..."}`.
- `delay` → `delayMs`, a whole number between 0 and 600000. Give it explicitly;
  omitting it is refused rather than defaulted.
- `set` → at least one row in `variables` with a **`key`**. Rows with a blank
  key are dropped, exactly as the app drops them — if that leaves none, the
  hook is rejected. `value` may reference `{{variables}}`; an unresolved one
  at run time fails the hook and writes none of the rows.

## The CLI validates; storage normalises

`normalize_hooks` in storage rewrites wrong values into plausible ones rather
than rejecting them: an unknown `type` becomes `script`, a non-`post` timing
becomes `pre`, `extract` is forced to `post`, `oauth` to `pre`, `delayMs` is
clamped to 0–600000, and `set` rows with a blank `key` are dropped. A typo
would therefore only surface much later, at `run` / `flow run` time (single
`run` skips `script` and `request`).

**`hook add` refuses instead, with exit 4:**

- `type` outside `script | request | extract | oauth | delay | set`
- a `request` hook with no `requestId`, or one that is not a request here
- an `extract` hook with no extraction carrying a `variable`
- an `oauth` hook with no `variable`
- a `delay` hook with no `delayMs`, or one that is not a whole number in
  `0..=600000`
- a `set` hook with no row carrying a `key`
- a missing `name`, or an explicit `timing` the type cannot use

Nothing is silently rewritten. Storage still normalises on its own when the app
writes, so `show --json` after a write is how you see what was actually stored.

## What runs where

| Type | `run` | `flow run` | app |
| --- | --- | --- | --- |
| `oauth` (`pre`) | yes | yes | yes |
| `extract` | yes | yes | yes |
| `request` | skipped | yes | yes |
| `script` | skipped | yes | yes |
| `delay` | yes | yes | yes |
| `set` | yes | yes | yes |

Order: `pre` = globals then request hooks; `post` = request hooks then globals.
Both runners respect the request's `disabledGlobalHookIds`. Hook writes are
run-scoped in the CLI (never persisted to the environment or `.secrets.yaml`):
environment baseline → hook writes → `--var` highest (re-applied after every
hook). Post hooks run before assertions, so assertions read post extracts.

Single `run` and `flow run` share the same executor (`src-tauri/src/flow.rs`).
Enabled `script` and `request` hooks are skipped by single `run` and named on
one stderr line, exit code unchanged:
``skipped hooks: <name>[, <name>...] (use `flow run` or the app)``. Global hooks
apply to single `run` unless disabled. `--no-hooks` runs no hooks at all,
including `oauth` pre and oauth token exchange; `--dry-run` runs no hooks and
sleeps no `delay`.

A failing hook (`error`/`warn` without `continueOnError`) in single `run` exits
**8** with stderr `hook "<name>" failed: <error>`. A pre-hook failure sends
nothing, writes no history and leaves stdout empty; a post-hook failure still
prints the response, writes history and evaluates assertions (exit **1** if an
assertion also fails, with both stderr lines). In the app a single request
writes to an in-memory temp-variable layer (kept across sends until the
environment changes or the app closes) and only touches the environment when
the user saves a row to it.

A `script` runs in an embedded QuickJS sandbox shared by the app and the CLI:
5 s timeout, 64 MiB heap, a fresh runtime per execution, and no timers,
filesystem, DOM or network (`typeof fetch` is `undefined`). The body is wrapped
in an `async` function, so `await` works, and `ym` is the whole interface —
`ym.env.get/set/unset`, `ym.request` (`method`, `url`, `body`, `headers` with
`get/set/delete/entries/toJSON`), `ym.response` on a `post` hook (`status`,
`statusText`, `headers`, `bodyText`, `timeMs`, `json()`), `ym.variables` (a
read-only snapshot) and `ym.console.log/warn/error`. A throw fails the hook;
`flow run --json` reports the console lines in that hook's `logs`.

An `oauth` hook mints a token into a variable so requests only need
`Authorization: Bearer {{accessToken}}`. A hook config has no username/password,
so the `password` grant stays on the request's own auth.

## Recipes

```bash
# Mint a workspace-wide token for every request, then use it.
$YAME hook add --scope workspace --json '{
  "name": "全局令牌", "type": "oauth", "variable": "accessToken",
  "oauth2": {"grantType": "client_credentials",
             "tokenUrl": "https://auth.example.com/token",
             "clientId": "abc", "clientSecret": "shh"}}'

# Save a response header into a variable after the request.
$YAME hook add "Orders/Create" --json '{
  "name": "Save etag", "type": "extract",
  "extractions": [{"jsonPath": "", "header": "ETag", "variable": "etag"}]}'

# Wait 500 ms before each attempt (rate limiting / polling).
$YAME hook add "Orders/Create" --json '{
  "name": "Throttle", "type": "delay", "delayMs": 500}'

# Write a couple of variables without a script.
$YAME hook add --scope workspace --json '{
  "name": "Debug flags", "type": "set",
  "variables": [{"key": "debug", "value": "true"},
                {"key": "apiVersion", "value": "v{{envVersion}}"}]}'

# Turn a global hook off without deleting it, then back on.
$YAME hook toggle 全局令牌 --scope workspace --disable
$YAME hook toggle 全局令牌 --scope workspace --enable
```

`req update --patch` still accepts a whole `hooks` array, which replaces the
list. Prefer `hook add` / `hook rm`: they touch one hook and validate it.