---
name: yame-cli
description: Operate Yame's local REST workspace (requests, collections, environments, history, Git, updates) from an agent. Use when the user asks to inspect, add, edit, move, delete or run API requests stored in Yame, manage environment variables, import OpenAPI/Postman/Apifox files, or check and install Yame updates.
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
the app runs those in its renderer.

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
- `history.yaml` and `config.yaml` are git-ignored by the app; other YAML is
  meant to be committed.