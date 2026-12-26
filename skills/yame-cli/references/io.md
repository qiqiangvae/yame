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
$YAME --json history --limit 10
```

Newest first, default limit 20, no per-request filter. `run` appends an entry;
`flow run` does not. There is no command to read a history snapshot's body or to
clear history.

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
