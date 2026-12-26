# Workspaces, import, history, Git, updates

Read this for anything outside request/flow editing: switching workspaces,
importing a spec, checking history or Git, and updating the app.

## Workspaces

```bash
$YAME ws list                    # every workspace, * marks the active one
$YAME ws current                 # the workspace you are operating on
$YAME ws create "Sandbox"
$YAME ws use "Public API Lab"    # writes activeWorkspaceId to config.yaml
```

`--workspace NAME` (name, slug or id) targets one workspace for a single call
without changing the active one. There is no rename, delete or reorder command.

## Import

```bash
$YAME import ./openapi.json      # Apifox, Postman v2.1, OpenAPI 3, Swagger 2.0
```

`import` **always creates a new collection**. There is no merge mode and no
`--into` flag.

## History

```bash
$YAME --json history --limit 10          # list: newest first, default limit 20
$YAME --json history show hist_0ec99dba  # the request that was sent + its response
$YAME history clear --yes                # empty the history of this workspace
```

`run` appends an entry; `flow run` does not. There is no per-request filter.

`history show <id>` reads the snapshot behind one entry: `{request, response}`,
where `request` is the wire request **after** variable substitution (so the
Authorization header holds the resolved secret, not `{{token}}`). Take the `id`
from the list; an entry whose `hasSnapshot` is `false` has nothing to read, and
an unknown id exits 3.

`history clear` deletes every entry **and** every response snapshot. It has no
undo, so it refuses with exit 3 unless you pass `--yes`, and the refusal names
how many entries would go. `--json` prints `{"cleared": <count>}`.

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
