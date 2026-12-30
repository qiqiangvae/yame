# Environments and secrets

Read this when you need to inspect or change environment variables, create or
delete an environment, or when a secret you expected to appear somewhere did not.

```bash
YAME=yame-cli
$YAME env list                          # one row per environment, secrets masked
$YAME --json env list                   # full objects, secrets masked
$YAME env show Default                  # YAML, secrets masked
$YAME env show Default --show-secrets   # real values
```

## Commands

| Command | What it does |
| --- | --- |
| `env list [--show-secrets]` | one row per environment, active marked `*` |
| `env show <name> [--show-secrets]` | one environment; name or id |
| `env set <name> KEY=VALUE... [--secret\|--no-secret] [--disabled\|--enabled]` | add or update keys |
| `env unset <name> KEY...` | remove keys |
| `env create <name> [--use]` | new empty environment; `--use` makes it active |
| `env rename <name\|id> <new-name>` | rename in place; rejects a name another environment already has |
| `env duplicate <name\|id> [--name NEW]` | copy every variable (secret flags too) into a new environment |
| `env import <name\|id> --file <path\|->` | merge `KEY=VALUE` lines from a `.env` file or stdin |
| `env rm <name> --yes` | delete an environment |
| `env use <name\|id\|null>` | set the active environment; `null` clears it |

- **`<name>`** is the display name or the id (`env_…`), in every command.
- **`env create`** refuses a name that already exists (exit 3) instead of
  creating a second one. `env set` is how you add variables to an existing
  environment. `env rename` and an explicit `--name` on `env duplicate` follow
  the same rule.
- **`env duplicate` without `--name`** uses the app's copy naming: `Default
  copy`, then `Default copy 2`, `Default copy 3`. The copy is not made active.
- **`env import`** merges instead of replacing: a key already in the
  environment gets a new value and keeps its secret/enabled state; a new key is
  added enabled and non-secret. Later duplicate keys in the file win. A file
  with no parsable line is exit 3 and writes nothing.
  Parsing matches the app: one `KEY=VALUE` per line, optional `export` prefix,
  paired single or double quotes stripped, `#` comments and unparsable lines
  ignored, `=` after the first one kept in the value.
- **`env rm` needs `--yes`** — it removes the environment file and every secret
  value stored for it. Without the flag it exits 3 and names what would go. It
  never prompts. Deleting the active environment prints which one becomes
  active (storage decides, the CLI reports).
- **`env use null`** clears the active environment. `run` then falls back to the
  first environment. `none` and `-` mean the same thing.
- **`env unset`** is idempotent: a key that was not there is listed in the
  output (`missing` in `--json`) and the command still exits 0, so a cleanup
  script can be re-run. Before removing, it scans the workspace for requests
  that still reference the key as a static `{{key}}`; see
  [Unset references](#unset-references). The warning never blocks the removal.

```bash
$YAME env create Staging --use
$YAME env set Staging baseUrl=https://api.staging.example.com token=abc --secret
$YAME env unset Staging token
$YAME --json env unset Staging token      # {"environment": …, "removed": [], "missing": ["token"], "referencedBy": []}
$YAME env rename Staging Staging-EU
$YAME env duplicate Staging-EU --name Staging-US
$YAME env import Staging-EU --file .env.staging
$YAME env import Staging-EU --file - < .env.local
$YAME env use null
$YAME env rm Staging --yes
```

## Unset references

`env unset` still removes the keys, and its exit code does not change. It only
reports which requests would send a literal `{{key}}` afterwards.

- **What is scanned** — every request in the workspace tree: `url`, `params`,
  `headers`, `body.raw`, `auth` (including the `oauth2` config), request-level
  hooks, and workspace-level hooks (`path` is `workspace`).
- **What counts** — an exact `{{ident}}` reference: `{{token}}` and `{{ token }}`
  both match `token`; `{{tokenSuffix}}` and `{{prefix token}}` do not.
- **What is not covered** — script bodies, values assembled dynamically and
  references in external files. Keys that were already missing (in `missing`)
  are not scanned because nothing is removed.
- **Flows** store only request ids, so a flow is not listed on its own; its
  requests are.

Text mode prints one stderr line per removed key that has references:

```text
3 request(s) still reference token: Orders/Create (body.raw) · Orders/List (headers) · Me (url) — checked static {{ident}} references in workspace YAML only; script bodies, dynamic concatenation and external files are not covered
```

With no references it prints the scan count instead:

```text
No static references to the removed key(s) across 12 request(s) — checked static {{ident}} references in workspace YAML only; script bodies, dynamic concatenation and external files are not covered
```

`--json` adds `referencedBy`, one entry per request path and field, deduplicated
across all removed keys and ordered by tree traversal. `field` is one of `url`,
`params`, `headers`, `body.raw`, `auth`, `hooks`; `path` is the display path
(`Folder/Request`) or `workspace` for workspace-level hooks. `environment`,
`removed` and `missing` keep their shapes.

```json
{"environment": {…}, "removed": ["token"], "missing": [], "referencedBy": [{"path": "Orders/Create", "field": "body.raw"}]}
```

## The flags do not stick, and that is on purpose

**`--secret` and `--disabled` describe the keys in this call, not the ones you
leave out.** A key you do not pass a flag for keeps whatever state it already
had:

| Situation | Result |
| --- | --- |
| `env set Default token=x` on an **existing secret** | stays secret, value replaced |
| `env set Default token=x` on an **existing disabled** key | stays disabled |
| `env set Default fresh=x` (**new** key) | plain, enabled |
| `env set Default token=x --no-secret` | **cleared** — the value moves into the environment YAML in clear |
| `env set Default token=x --enabled` | re-enabled |
| `env set Default a=1 b=2 --secret` | both keys become secret (the flag is still batch-wide) |

In short: leaving a flag out **preserves**, giving `--no-secret` or `--enabled`
**clears**, giving `--secret` or `--disabled` **sets**. `--secret` together with
`--no-secret` is exit 3.

This is the one change to remember from older notes: a plain rewrite used to
un-secret the variable. It no longer does.

```bash
$YAME env set Default token=abc --secret     # secret
$YAME env set Default token=xyz              # STILL secret — value updated
$YAME env show Default                       # value shown as ********
$YAME env set Default token=xyz --no-secret  # now plain
```

## Secret semantics

- A secret's value lives in `.secrets.yaml`; the environment YAML keeps an empty
  value, and the `secret` flag is synced to every environment holding the same
  key.
- Masking is uniform: `env list` and `env show` both print `********` for
  secrets unless `--show-secrets` is passed, in both JSON and text mode.
  Non-secret variables stay readable.

## Which environment `run` uses

`--env NAME` (name or id wins), otherwise the active environment, otherwise the
first one. `env use` and `env create --use` change which one is active; `env
set` does not.

`--var KEY=VALUE` (repeatable) overrides a variable for that single send only,
on top of whichever environment was chosen: it is re-applied after every hook
so its value outranks hook writes, never writes environment files, and a key
that is neither in the selected environment nor written by an enabled hook
exits 3 without sending. Overridden secret keys are masked in the history
snapshot. `assert suggest` keeps applying it after oauth pre-hooks. `flow run`
takes the same flag for a whole flow; see `skills/yame-cli/references/flows.md`.