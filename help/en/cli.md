# Command line

`yame-cli` ships inside the app binary and reads and writes the same `~/.yame` workspace — built for scripts and agents. Install it from **Settings → Agent**: it writes the launcher `~/.local/bin/yame-cli` and the agent skill.

## Common commands

```bash
yame-cli ls
yame-cli show "Orders/Create"
yame-cli run "Orders/Create"
yame-cli run "Orders/Create" --dry-run
yame-cli flow run "E2E/Checkout" --json
yame-cli check
```

- `run <path>` sends one request; pass several paths to run them in a row and end with `passed N/M`.
- `flow run <name>` runs a whole flow; `--from N` / `--to N` run a slice of it.
- `check` is a read-only static check before sending: undefined variables, dangling flow steps, broken hook references, missing local body files and unparsable assertions.
- `--var KEY=VALUE` overrides variables for one run without editing the environment; `--header "K: V"` / `--param K=V` override headers or params for one run.
- `--dry-run` prints the resolved request and sends nothing.
- `history diff <a> <b>` shows what changed between two stored responses (ids or `last`), with JSON compared by sorted keys so reindenting is not a change.
- `--json` gives structured output and works before or after the command.

## Hooks

A single `run` executes `oauth`, `extract`, `set` and `delay`; `script` and `request` hooks are skipped and named on stderr — use `flow run` for those. `--no-hooks` turns every hook off.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Assertion failed |
| 2 | Transport failed (DNS, connect, timeout, TLS) |
| 3 | Usage error, including ambiguous names |
| 4 | Data error (bad JSON, unknown field, `check` found a problem) — do not retry |
| 5 | Write conflict, nothing written |
| 6 | `--ops` matched zero or several assertions |
| 7 | `--fail-on-http` rejected the status and nothing else failed |
| 8 | A hook failed |
| 9 | `history diff` found a difference — not an error |

A transport failure is 2 — not 0 and not 1.
