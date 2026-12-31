# Check

Read this before running `check`, or when you need to verify a workspace
without sending a single request.

```bash
yame-cli check                          # the whole workspace
yame-cli check "Orders"                 # one folder and everything below it
yame-cli check "Orders/Create"          # one request
yame-cli check "Orders/Checkout"        # one flow, plus the requests its steps name
yame-cli check --env Staging            # check against another environment
yame-cli check "Orders" --json
```

`check` reads only the workspace files. It sends nothing, runs no hooks,
exchanges no token, writes no history and touches no file. It is the one
command that can answer "what is broken here?" without side effects.

## What it checks

Five kinds of facts, each of which can be decided from the stored YAML alone:

| kind | finding |
| --- | --- |
| `variable` | a `{{name}}` in url, params, headers, body or auth that the selected environment does not define and no enabled hook writes |
| `flow-step` | a flow step whose `requestId` is empty or names no request in this workspace |
| `hook` | an enabled `request` hook whose target request is gone (or absent), and an enabled `oauth` / `extract` / `set` hook that writes no variable name |
| `file` | a `binary` body or an enabled `form-data` file field whose local path is empty or not a file on this machine |
| `assertion` | an enabled assertion whose `expression` does not parse |

Disabled hooks and disabled assertions are skipped: they do not run, so they
are not reported.

### Which variables count as defined

The known set is the enabled variables of the selected environment, plus every
variable name written by an **enabled** hook anywhere in the workspace —
`oauth` (`variable`), `extract` and `request` (`extractions[].variable`) and
`set` (`variables[].key`), at request or workspace scope.

The union is deliberately order-blind. A name written by a later step still
counts for an earlier one; guessing run order would turn "step 5 uses the token
step 3 extracts" into a false miss. When a flow step uses a variable that the
environment lacks but an earlier step writes, the text output marks it on
stderr:

```
note: Checkout: step 5: {{token}} is provided by step 3 (Login)
```

That note is not a finding: it does not enter `--json`, and it does not change
the exit code.

## Output

Text mode prints one line per finding:

```
<path>:<position>: <message>
```

`path` is the display path (`Orders/Create`); a workspace-level hook is reported
as `workspace`. `position` locates the field:

| position | where |
| --- | --- |
| `url`, `params`, `headers`, `body`, `auth` | the request field holding `{{name}}` |
| `step <n>` | the 1-based flow step |
| `hooks[<n>].requestId`, `hooks[<n>].variable`, `hooks[<n>].extractions`, `hooks[<n>].variables` | the 0-based hook and its broken field |
| `assertions[<n>]` | the 0-based assertion |
| `body.filePath`, `body.form[<field>].filePath` | the file a body sends |

```text
$ yame-cli check
Orders/Create:headers: variable {{toke}} is not defined in the selected environment and no enabled hook writes it
Orders/Upload:body.filePath: local file is missing on this machine (the path may come from another computer): /Users/ada/Desktop/a.png
Orders/Checkout:step 2: requestId req_deleted is not a request in this workspace
```

`--json` prints one array (and `[]` when everything is clean):

```json
[
  {
    "path": "Orders/Create",
    "position": "headers",
    "kind": "variable",
    "message": "variable {{toke}} is not defined in the selected environment and no enabled hook writes it"
  }
]
```

`kind` is exactly one of `variable`, `flow-step`, `hook`, `file`, `assertion`.
On a clean workspace stdout is `[]` (JSON) or empty (text) and the exit code is
0.

## Exit codes

| code | meaning |
| --- | --- |
| 0 | these five checks found nothing |
| 4 | at least one finding; the findings were printed first |
| 3 | usage error: unknown option, a path that does not resolve, an unknown `--env` |

**Exit 0 is not a promise that a run will succeed.** It means only that these
five static checks did not hit anything. DNS, connection, TLS, auth/token
exchange, cookies, server-side validation, and anything written at run time are
outside the check.

## What it does not cover

- **Variables written by `script` hooks.** A script calls `ym.env.set(...)` at
  run time, so the name cannot be known statically; a variable only a script
  provides is reported as missing. Add it to the environment, or write it with
  an `extract` / `set` hook, if you want `check` to see it.
- **Hook values and scripts.** `set` hook values and `request` hook bodies can
  contain `{{name}}`; those are not scanned. Only the request's send fields are.
- **Ordering and runtime conditions.** A flow is checked as a set of steps, not
  a simulation: conditions, `--from`, `--var` and hook failures do not change
  what `check` reports.
- **Remote files and network reachability.** The file check only looks at the
  local filesystem (`missing on this machine`, not "the file does not exist").
- **Secrets.** Values are never printed; a variable is reported by name only.

## Common uses

```bash
# Before committing or handing a workspace over.
yame-cli check --json | jq -r '.[] | "\(.path):\(.position): \(.message)"'

# Only one folder after a rename or delete.
yame-cli check "Orders"

# Only the flow that broke in the last run.
yame-cli check "Orders/Checkout"

# Check the same workspace against staging instead of the active environment.
yame-cli check --env Staging
```

Do not loop `run --dry-run` per request to find these problems: `dry-run` still
resolves hooks and token caches, one request at a time, and it never sees a
flow's later steps or a deleted hook target. `check` covers the whole subtree
once, with no request sent.