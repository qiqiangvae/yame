---
name: yame-cli
description: Operate Yame's local REST workspace (requests, folders, flows, assertions, environments, history, cookies, OAuth, Git, updates) from an agent. Use when the user asks to inspect, add, edit, move, delete or run API requests or multi-step flows stored in Yame, manage environment variables or secrets, configure OAuth, work with the cookie jar, import OpenAPI/Postman/Apifox files, statically check a workspace for broken variables/flows/hooks before sending, or check and install Yame updates. Load `references/` on demand: each file covers one area and says when to read it.
---

# Yame CLI

Yame stores everything under `~/.yame` as YAML. `yame-cli` writes through the
same storage layer as the app, so IDs, file names, secrets and atomic writes
stay consistent. Prefer it over editing YAML by hand.

Install from **Yame → Settings → Agent**, or `npm run cli:install` in a repo
checkout. For a throwaway dev build run the app binary with `--cli`. Full
design: `docs/14-cli.md` in the Yame repo.

## What Yame is

A local-first REST workspace. Everything is a YAML file under `~/.yame`, and
each workspace is its own Git repository. There is no server and no database, so
what you change here is exactly what the app shows.

The tree holds three node types: folder, request, flow. Folders nest
arbitrarily and the tree root is just a list of folders. A request
carries URL, params, headers, body, auth, hooks, assertions and docs; a flow is
an ordered list of `requestId`s. Environments hold `{{name}}` variables; a
variable marked secret lives in `.secrets.yaml` and prints masked.

Three concepts decide most mistakes:

- **Assertions are pure predicates** over a response (`status`, `duration`,
  `json("$.path")`, …). They never write variables.
- **Hooks run the side effects**: `oauth` mints a token into a variable,
  `extract` copies a response field into one, `request` reuses another request.
  `script` runs in an embedded QuickJS sandbox, the same engine in the app and in `flow run`;
  single `run` skips `script` and `request` hooks and names them on stderr.
- **Nothing syncs by itself.** Snapshots are local Git commits in the workspace;
  pushing to a remote is always an explicit action.

Two constraints you will notice in behaviour: the app and the CLI share one
data root under a single cross-process write lock, and every write is checked
against a baseline — if another process (the app, another CLI run, your editor)
changed the file after this command read it, the write is refused with exit 5
and nothing is written. Re-read and repeat the change, or pass `--force` to
keep your version. Files are also written atomically (temp file + rename), so a
reader never sees half a file. CLI writes go through the same storage layer as
the app, which is why ids, slugs and secret handling stay consistent.

## Addressing

Paths are display names: `Collection/Folder/Request`, `/` between levels. A
bare name works when it is unique; ambiguous names (by name or by full path)
exit 3 listing every candidate path and id. When neither name nor path
resolves, the input is matched as a node id (`dir_…` / `req_…` / `flow_…`),
which is also how duplicate names left by older versions are untangled; names
win over ids.
`--workspace NAME` picks a workspace (name, slug or id), default is the active
one; `--home DIR` overrides the data root. Secret above all: `references/addressing.md`.

## Conventions

```bash
YAME=yame-cli
$YAME --json ls "Public API Lab"        # --json works before or after the command
$YAME ls --json                          # same thing
```

Global options `--home`, `--workspace`, `--json` are accepted anywhere in the
argv. Everything else belongs to the command.

**Exit codes** — branch on these, not on stderr text:

| 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| success | assertion failed | transport failed (DNS, connect, timeout, TLS) | usage error (including ambiguous name/path; `env create` duplicate name is also 3) | data error (bad patch/ops JSON, unknown field, bad assertion, `check` found a problem — nothing sent, sibling name already exists on create/rename/mv — nothing written) or `run --out` write failure / truncated body — do not retry | write conflict, nothing written | `--ops` assertion predicate hit zero or several assertions, nothing written | `--fail-on-http` rejected the status, and nothing else failed | a hook failed (`error`/`warn`, `continueOnError` false) | `history diff` found a difference — not an error (see Traps) |

A transport failure exits **2**, not 0 and not 1 — a dead host is not a
success. When a flow has both, 2 wins. Exit 7 exists only with
`--fail-on-http`: without the flag the status never changes the exit code.
Single `run` precedence is transport (2) > assertion (1) > hook (8) > HTTP (7).

## Commands

Read the reference before using a group you have not used in this session.

| Command | Reference |
| --- | --- |
| `ls`, `show`, `col`, `folder`, `req create`, `mv`, `rm`, `rename`, `req duplicate`, `flow duplicate` | [references/addressing.md](references/addressing.md) |
| `req update --patch` (fields) / `--body` (whole raw body) / `--ops` (incremental headers, params, assertions) / `--method`, `--url` (just the verb or address) | [references/requests.md](references/requests.md) |
| `run <path>...` (send one or several requests; a folder path expands to its requests and flows and stops at the first failure unless `--continue-on-error`; runs every hook type exactly as `flow run` does; `--dry-run` previews with no side effects, `--no-hooks` skips all hooks) | [references/requests.md](references/requests.md) |
| `check [path] [--env NAME]` (read-only static check for undefined variables, dangling flow steps and hooks, missing local body files, broken assertions; sends nothing) | [references/check.md](references/check.md) |
| `assertions` (expression syntax, operators, validation) | [references/assertions.md](references/assertions.md) |
| built-in generators `{{$uuid}}`, `{{$timestamp}}`, `{{$randomInt:1:100}}`, `{{$pick:A\|B}}` in any request field | [references/generators.md](references/generators.md) |
| `flow create`, `flow update`, `flow step add/rm/mv`, `flow duplicate`, `flow run`, `run <flow>` | [references/flows.md](references/flows.md) |
| `env list`, `env show`, `env set`, `env unset`, `env create`, `env rename`, `env duplicate`, `env import`, `env rm --yes`, `env use` | [references/environments.md](references/environments.md) |
| `hook ls`, `hook add`, `hook rm`, `hook toggle` (request and `--scope workspace`) | [references/hooks.md](references/hooks.md) |
| `cookies ls`, `cookies rm`, `cookies clear` | [references/cookies.md](references/cookies.md) |
| `auth status`, `auth token`, OAuth 2.0 config | [references/oauth.md](references/oauth.md) |
| `import`, `history` (list, `show`, `diff`, `resend`, `clear`), `git status`, `git commit`, `update check/download/install`, `ws list/current/create/use/update/rename/rm/mv` (incl. `--mark` / `--color`) | [references/io.md](references/io.md) |
| `version changes`, `version snapshots`, `version show`, `version diff`, `version restore` (snapshots, `--force` on a blocked restore) | [references/version.md](references/version.md) |

## Traps

1. **A whole `show --json` node can go back through `req update --patch`.**
   `type`, `id`, `order`, `createdAt` and `relPath` are read-only: they are
   dropped and named on one stderr line (`已忽略只读字段：…`), never written.
   Change the one field you want in the dump and feed it back unchanged. A
   patch carrying only read-only fields, with no `--method`/`--url`, has
   nothing to write: exit 4 (`没有可写字段`), nothing written. `req create
   --patch` takes the same shape and still builds the default request. Other
   unknown fields (a typo like `urls`) still exit 4 naming the field. Changing
   just the URL or method needs no patch at all: `req update "A/B" --url "..."
   --method POST`.
2. **`env set` flags only touch the keys in that call.** A plain rewrite keeps
   an existing variable's secret and enabled state; `--no-secret` / `--enabled`
   are how you clear them, and `--secret` / `--disabled` set them.
3. **Single `run` executes every hook type pre and post, with the same order
   and variable set as `flow run`** (pre globals→request, post
   request→globals, respecting `disabledGlobalHookIds`). Global hooks apply to
   single `run` too. A `script` hook can rewrite the request that is sent (and
   that rewritten request is what history keeps); a `request` hook sends its
   own target request with that request's auth. Never build a one-off flow just
   to run a `script`/`request` hook. If a script reads a variable nothing wrote,
   its error ends with `Missing variables: <key>`. Hook failure (error/warn, `continueOnError` false)
   exits **8**: a pre-hook failure sends nothing, writes no history and leaves
   stdout empty; a post-hook failure still prints the response and writes
   history, and assertions still run. `--var` outranks hook writes. `--no-hooks`
   runs no hooks and no oauth token exchange (the 0.8.17 fallback). `--dry-run`
   skips all hooks, token exchange and delay, but reuses a cached, unexpired
   token (shown as `Authorization: Bearer ********` unless `--show-secrets`);
   when none is usable it says so on stderr. `assert suggest` still runs oauth
   pre-hooks only.
4. **Flow variables are run-scoped.** `flow run` never writes hook-written
   variables back to the environment, so the next run starts from the
   environment again.
5. **Never edit `~/.yame/**/*.yaml` by hand.** Secrets, slug renames, IDs,
   ordering and atomic writes only happen through the CLI.
6. **Destructive commands refuse without `--yes`** (`ws rm`, `env rm`,
   `history clear`) and exit 3, naming what would go. They never prompt — pass
   the flag.
7. **Create, rename and mv refuse a duplicate display name.** A sibling with
   the same name in the target folder makes `folder create`, `flow create`,
   `req create`, `rename` and `mv` exit 4 with `already exists: <path> (<id>);
   rename it first` and write nothing; `req duplicate` / `flow duplicate` are
   exempt and auto-number their default names (`{name} copy`, `{name} copy 2`,
   …). Renaming a node to its own name is a no-op that succeeds. If older data
   already has two same-name siblings, address them by id.
8. **A hook path means request scope; the global hooks need `--scope
   workspace`.** `hook ls` with neither is exit 3, and `hook rm`/`toggle` take
   the selector **before** the path: `hook rm pre "Orders/Create"`.
9. **`history diff` exits 9 when the two bodies differ.** 9 is the expected
   answer to "did my change do anything", not a failure: stdout holds the
   difference and stderr is empty. A `set -e` script stops on it, so wrap the
   call (`if $YAME history diff "$a" last; then ...; fi` or `|| [ $? -eq 9 ]`)
   instead of letting the new exit code end the run. Exit 0 means the bodies
   are the same; exit 4 (named `a` or `b` on stderr) means that snapshot is
   missing, unreadable or binary. `history diff --request <path>` runs that
   loop in one command (that request's last two snapshots, `a` = older,
   `b` = newer) — no `history list` and id cutting first.
10. **`hook add` validates instead of normalising.** A wrong `type`, a `request`
   hook without a real `requestId`, an `extract` hook without a `variable` or a
   `timing` the type cannot use is exit 4 — storage would have silently rewritten
   it into something that only fails later.
