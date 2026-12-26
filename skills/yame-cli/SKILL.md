---
name: yame-cli
description: Operate Yame's local REST workspace (requests, collections, flows, assertions, environments, history, Git, updates) from an agent. Use when the user asks to inspect, add, edit, move, delete or run API requests or multi-step flows stored in Yame, manage environment variables, import OpenAPI/Postman/Apifox files, or check and install Yame updates.
---

# Yame CLI

Yame stores everything under `~/.yame` as YAML. `yame-cli` writes through the
same storage layer as the app, so IDs, file names, secrets and atomic writes
stay consistent. Prefer it over editing YAML by hand.

Install from **Yame → Settings → Agent**: it links `yame-cli` into
`~/.local/bin` and copies this skill into the directory you choose. For a repo
checkout, use `npm run cli:install` instead.

```bash
YAME=yame-cli
```

For a throwaway dev build, use `src-tauri/target/debug/yame --cli` directly.
The full design is in `docs/14-cli.md` in the Yame repo.

`--home DIR` overrides the data root. `--workspace NAME` selects a workspace
(name, slug or id); default is the active workspace. Add `--json` for
machine-readable output on every command.

## Address nodes by path

Paths are display names: `Collection/Folder/Request`. A bare name works when it
is unique in the workspace; ambiguous names print the full candidate paths.

```bash
$YAME ls
$YAME ls "Public API Lab/httpbin"
$YAME ls -r                           # whole tree, full paths, one node per line
$YAME show "Public API Lab/httpbin/basic"
```

## Read and edit

```bash
$YAME --json show "Coll/Folder/Req"            # full node, including id and relPath
$YAME req update "Coll/Req" --patch '{"url":"{{baseUrl}}/v2/items"}'
$YAME --json show "Coll/Req" | jq '.headers'   # read, edit, then pipe back:
# edit JSON, then:
$YAME req update "Coll/Req" --patch - < /tmp/patch.json
```

`--patch` accepts inline JSON, `@file`, or `-` for stdin. The JSON shape is the
request node shape from `show --json`; only provided fields change.

```bash
$YAME col create "Billing"
$YAME folder create "Billing/Invoices"
$YAME req create "Billing/Invoices/List" --method GET --url "{{baseUrl}}/invoices"
$YAME mv "Billing/Invoices/List" "Billing"
$YAME rm "Billing/Old folder"
```

## Environments and running

```bash
$YAME env list
$YAME env set Default baseUrl=https://api.example.com
$YAME env set Default token=abc --secret     # value moves to .secrets.yaml
$YAME env show Default                      # secrets masked
$YAME env show Default --show-secrets

$YAME run "Billing/Invoices/List" --env Default --timeout 15000
$YAME --json run "Billing/Invoices/List"    # status, headers, body, timing
$YAME history --limit 10
```

`run` resolves `{{variables}}`, query params and auth, sends through the real
HTTP engine and appends a history entry. It does not execute JavaScript hooks —
the app runs those in its renderer. When the request has assertions, `run`
evaluates them after the response, prints results, and exits non-zero on a
failed assertion; `--json` adds an `assertions` array to the response fields.

## Assertions (pure response predicates)

Assertions live on the request (`assertions: [...]`), so the app, flow runs and
single `run` share them. They only judge the response: they never write
variables, send requests or run scripts. Each item has `expression`, `operator`,
`expected`, `enabled`, `name`, `id`.

Built-in expressions: `status`, `duration`, `size`, `contentType`, `text`,
`header("Name")`, `json("$.path")` (same JSON Path subset as extract),
`length(text|contentType|header|json)`. Operators: `exists`, `notExists`,
`equals`, `notEquals`, `contains`, `notContains`, `matches`, `gt`, `gte`, `lt`,
`lte`; `gt`/`lt` compare numbers or string/array lengths; `expected` supports
`{{variables}}`.

```bash
$YAME req update "Orders/Create" --patch '{
  "assertions": [
    {"id":"ast_code","name":"code is 0","enabled":true,
     "expression":"json(\"$.code\")","operator":"equals","expected":"0"},
    {"id":"ast_items","name":"has items","enabled":true,
     "expression":"json(\"$.data.items\")","operator":"gt","expected":"0"}
  ]
}'
$YAME --json run "Orders/Create"          # includes assertions; exit 1 if any failed
$YAME --json flow run "E2E/Checkout"      # each step includes assertions
```

In `flow run`, a failed assertion fails the step and stops the flow like a hook
failure. Single `run` does not execute hooks, so assertions there can only
interpolate environment variables; use `flow run` (or the app) for assertions
that depend on post-extract variables. Full design: `docs/17-assertions.md`.

## Flows (multi-step API e2e)

A flow is a leaf node (`*.flow.yaml`) inside a collection or folder, listed
beside requests. It holds an ordered list of `requestId`s. Flows are usually
authored and run by agents through this CLI; the app shows the same flow with a
step panel and live hook timeline.

```bash
# create and fill a flow in one go (steps are request ids or display paths)
$YAME flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create,Orders/Pay"
$YAME --json show "E2E/Checkout"
# replace steps later (JSON FlowPatch, same --patch forms as req update)
$YAME flow update "E2E/Checkout" --patch '{"steps":[{"requestId":"req_..."}]}'

$YAME --json flow run "E2E/Checkout" --env Staging
$YAME run "E2E/Checkout"                    # `run` accepts a flow path too
```

Run semantics:

- Steps execute in order and share one in-memory variable set seeded from the
  environment (`--env` or the active one). Variables written by hooks are
  **run-scoped**: they are never written back to the environment. The JSON
  result includes the final `variables` map.
- Each step runs the request with its own hooks plus the workspace global
  hooks: `pre` = globals then request hooks, `post` = request hooks then
  globals. `disabledGlobalHookIds` on the request is respected.
- A hook result of `warn` (an extraction that matched nothing) or `error`
  fails the step unless that hook has `continueOnError: true`. A transport
  error, a missing request, a failed assertion or a failed step stops the flow;
  remaining steps are reported as `skipped`. Exit code is non-zero when the
  flow fails.
- Hook types supported by the CLI runner: `extract` and `request`. `script`
  hooks need the app's Web Worker runtime and report an error here — design
  flows around `extract` / `request` hooks so they stay CLI-runnable, and use
  the app for script-heavy flows.

Extracting from headers (for example an upload ETag) uses the same `extract`
hook with `header` set instead of `jsonPath`:

```bash
$YAME req update "E2E/Upload" --patch '{
  "hooks": [{
    "id": "hook_etag", "name": "Save etag", "enabled": true,
    "timing": "post", "type": "extract", "script": "", "requestId": null,
    "continueOnError": false,
    "extractions": [{"jsonPath": "", "header": "ETag", "variable": "etag", "secret": false}]
  }]
}'
```

Chaining pattern: step 1 extracts a dynamic host/id (`$.data.tempFileId`), step
2 uses `{{tempFileId}}` and an `uploadUrl` variable in its URL/form fields,
step 3 posts the extracted header value. Any step whose URL depends on the
previous response should be written with `{{var}}` placeholders rather than
hard-coded values.

## Workspaces, import, Git, updates

```bash
$YAME ws list
$YAME ws current                             # the workspace you are operating on
$YAME ws use "Public API Lab"
$YAME ws create "Sandbox"

$YAME import ./openapi.json                  # also Postman v2.1, Apifox, Swagger 2.0

$YAME git status
$YAME git commit -m "add billing requests"

$YAME update check
$YAME update download                        # downloads the matching DMG
$YAME update install <dmg-path>
```

`update install` replaces the app bundle in place when the running binary is
inside `Yame.app`. When run from a standalone CLI it opens the DMG for a manual
drag into Applications.

## Constraints

- The app watches `~/.yame` and reloads after CLI writes. `ws create` and
  `ws use` apply immediately; `ws use` saves pending edits before switching.
  A tree reload is skipped while a request still has unsaved edits; save or
  discard the edit and the next CLI write will refresh it. For large imports or
  long edit sessions, quitting the app is still the safest option.
- Do not edit `~/.yame/**/*.yaml` directly. Secrets, slug renames, IDs, ordering
  and atomic writes are handled by the CLI.
- Flow runs do not append history entries (single `run` does).
- `history.yaml` and `config.yaml` are git-ignored by the app; other YAML is
  meant to be committed.