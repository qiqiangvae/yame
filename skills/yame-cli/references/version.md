# Version centre: changes, snapshots, diff, restore

Read this when you are about to make a risky bulk change and want a snapshot to
go back to, or when something already went wrong and you need to roll the
workspace back.

The version centre is a Git repository inside the workspace directory
(`<workspace>/.git`). The app's version panel and these commands call the same
`version.rs` code, so snapshots, sensitive-value detection and restore behave
identically. Branches, remotes, push and pulling remote updates are **not**
exposed yet.

```bash
YAME=yame-cli
$YAME --json version changes                 # what is uncommitted + the sensitive scan
$YAME git commit -m "before refactor"        # a snapshot is a commit
$YAME --json version snapshots --limit 10    # newest first, default 30
$YAME version show 73a5f3d                   # entities that snapshot changed
$YAME --json version diff                    # field-level diff of the uncommitted work
$YAME --json version diff 73a5f3d            # field-level diff of that snapshot
$YAME --json version diff --path Shop/Get    # only what changed under one node
$YAME version restore 73a5f3d                # put the workspace back
```

## When to take a snapshot

Take a snapshot before anything you cannot describe in one sentence: a
scripted rewrite of many requests, an import into a workspace that already has
data, deleting a folder you are not sure about.

```bash
$YAME git commit -m "before rewriting urls"   # snapshot
... your bulk change ...
$YAME --json version changes                  # check what you did
$YAME version restore <hash>                  # go back if it went wrong
```

The **first** version command on a fresh workspace initialises the repository
and commits whatever is there as `chore: initialize Yame workspace`, so
`version changes` right after a workspace is created is empty. That initial
commit is a usable restore point.

## Reading changes

`version changes --json` returns both halves the app's version panel shows:

```json
{
  "changes": [{ "id": "request:tree/shop/get.req.yaml", "level": "request",
                "kind": "mod", "name": "Get", "container": "Shop",
                "stableId": "req_9a734bbdf7af", "path": "tree/shop/get.req.yaml" }],
  "sensitive": [{ "id": "header-token:tree/shop/get.req.yaml:Authorization",
                  "name": "Get", "field": "Authorization", "code": "header-token" }]
}
```

`kind` is `add | mod | del | ren`; `level` is `request | flow | folder | project`.
A flow is one `*.flow.yaml` file (`id` is `flow:<path>`); renaming or moving
one shows up as a `del` plus an `add`.
`sensitive` lists values the snapshot would commit in clear: a request auth
token / password / API key, a header whose name looks like a token, or an
environment variable whose key looks like a secret but is not marked secret.

## One file or folder

`version show <hash> --path <path>` and `version diff [<hash>] --path <path>`
narrow the entity list before anything is expanded, so you do not have to read a
whole snapshot or look up an entity id first. `--path` resolves in this order,
first match wins:

1. a workspace-relative YAML file that exists (`tree/shop/get.req.yaml`) — that
   exact file;
2. a tree address (`Shop/Get`) — the node's current YAML file, or a folder's
   directory;
3. a workspace-relative directory that exists — every file under it, matched by
   path prefix with a `/` boundary: `Orders` matches `Orders/...` but not
   `OrdersExtra/...`, and `Orders/Create` does not match `Orders/CreateExtra`;
4. none of the above — exit 3, because this is a path typo, not an empty result.

A path that resolves but has no change is not an error: text prints
`Nothing to diff`, `--json` prints `[]`, exit code is 0, and stderr says which
path matched nothing. `--path` and `--entity` are alternatives — passing both
exits 3.

Addresses are resolved against the **current** tree, so a node or folder that a
snapshot deleted can only be reached with `--entity <id>`.

## Diff

`version diff` prints an array of `{entity, diff}`:

```json
[{ "entity": { "id": "request:tree/shop/get.req.yaml", "name": "Get" },
   "diff": { "summary": "2 处变化",
             "sections": [{ "title": "请求头",
                            "rows": [{ "kind": "add", "text": "Authorization: ••••",
                                       "sensitive": true }] }] } }]
```

- No `<hash>`: the diff of the **uncommitted** changes.
- With `<hash>`: the diff of that snapshot **against its parent**.
- `--entity <id>` narrows to one entity; it accepts the entity `id` or its
  `stableId` (`req_…`). A selector that matches nothing exits 3 and lists the
  entity ids that are in the diff, so you can copy one.
- Values marked `sensitive` are masked to `••••` in the diff — the secret never
  appears in the output even though the file contains it.

## Restore

```bash
$YAME --json version restore 73a5f3d          # refused (exit 4) while sensitive values are pending
$YAME version restore 73a5f3d --force         # restore anyway
```

Restore is two commits, never a silent overwrite: first `恢复前自动保存` (the
state you are leaving), then `恢复至 <short>`. `--json` prints the
`RestoreOutcome`, whose `backupCommit` is the commit that undo would restore.

**`--force` semantics.** Restore refuses with **exit 4** when the *current*
workspace has sensitive values waiting to be committed, because the pre-restore
auto-save would put them in history. The error names how many hit and where:

```
error: Refusing to restore: 1 sensitive value(s) would be committed —
  Get · Authorization (header-token); re-run with --force to restore anyway
```

This is the same choice the app's restore dialog offers with its second button.
`--force` means "I know those values will enter history". It does **not**
disable the backup commit, and it does not change what is restored.

A clean workspace is never blocked, so if you want to restore without thinking
about secrets, commit or delete the sensitive change first.

## Traps

1. **`version restore` rewrites worktree files and commits twice** — it is not
   a read. Nothing else in the version group writes.
2. **`sensitive` findings are not errors.** They only block a restore (and, in
   the app, a commit). Keep them in the output when you report back: they are
   what a reviewer needs to see before history keeps a token.
3. **`version show <hash>` and `version diff <hash>` both compare a snapshot
   with its parent**, not with the current worktree. To see what the worktree
   differs by, drop the hash: `version changes` / `version diff`.
4. **Restoring a single file is not available** (`restore_file` exists in
   `version.rs` but has no CLI entry yet). Restore is whole-workspace only.
