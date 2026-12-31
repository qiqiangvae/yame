# Flows

Read this when you need to build, inspect or run a multi-step flow, or when
`flow run` stopped earlier than you expected.

A flow is a leaf node (`*.flow.yaml`) inside a folder (root-level ones too), listed
beside requests. It holds an ordered list of `requestId`s.

## Build

```bash
yame-cli flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create,Orders/Pay"
yame-cli --json show "E2E/Checkout"
```

`--steps` takes request ids or display paths, comma separated. Steps are
parsed **before** the node is created, so a typo leaves no empty flow behind to
collide with your retry. Creating a flow whose display name is already used by
a sibling exits 4 with `already exists: <path> (<id>); rename it first or use
flow duplicate` and writes nothing.

## Single-step edits

Do not read the whole step list, edit it and write it back — that is how a
flow gets corrupted. Use `flow step`, which is 1-based:

```bash
yame-cli flow step add "E2E/Checkout" "Orders/Notify"          # append
yame-cli flow step add "E2E/Checkout" req_abc --index 1        # insert first
yame-cli flow step mv  "E2E/Checkout" 3 1                      # move 3rd to front
yame-cli flow step rm  "E2E/Checkout" 2                        # drop the 2nd
```

- `<request>` accepts a request id or a display path, resolved exactly like
  `flow create --steps`.
- Omitting `--index` on `add` appends.
- An out-of-range index is a usage error (exit 3) that prints the current step
  count: `step 9 is out of range: the flow has 2 step(s) (1-based)`.
- `--json` prints the updated flow node, same shape as `flow update`.

The whole-list escape hatch still exists: `flow update --patch`, whose
`FlowPatch` has the writable `name` and `steps`. A `show --json` node can be
fed back unchanged: its `type`, `id`, `order`, `createdAt` and `relPath` are
dropped and named on one stderr line (`已忽略只读字段：…`); a patch carrying
only those exits 4 with `没有可写字段`. Other unknown fields fail with exit 4.
Keep it for bulk rewrites only.

## Duplicate

```bash
yame-cli flow duplicate "E2E/Checkout"              # "Checkout copy"
yame-cli flow duplicate "E2E/Checkout" --name "Checkout v2"
```

The copy keeps the same step list (same `requestId` references) and gets a new
`flow_` id; it lands in the same folder, right after the source. Without
`--name` it uses the app's next free copy name (`Checkout copy`, then
`Checkout copy 2`, …), so repeating the command never creates same-name
duplicates. `--json` prints the new flow node.

## Run

```bash
yame-cli --json flow run "E2E/Checkout" --env Staging
yame-cli run "E2E/Checkout"                    # `run` accepts a flow path too
yame-cli flow run "E2E/Checkout" --no-cookie-jar --no-follow-redirects
yame-cli flow run "E2E/Checkout" --continue-on-error
yame-cli flow run "E2E/Checkout" --from 4          # start at the 4th step
yame-cli flow run "E2E/Checkout" --to 3            # stop after the 3rd step
yame-cli flow run "E2E/Checkout" --from 2 --to 4   # only steps 2–4
yame-cli flow run "E2E/Checkout" --var id=42       # try one value, no env edit
yame-cli flow run "E2E/Checkout" --header "X-Debug: 1" --param page=2
yame-cli flow run "E2E/Checkout" --show-response   # failed step: URL + masked body
yame-cli flow run "E2E/Checkout" --fail-on-http    # a 5xx step fails the run
```

Semantics:

- `--var KEY=VALUE` (repeatable) overrides variables for this run only, on top
  of the environment baseline: no environment file is written, no history is
  appended, and later steps and assertions see the override. It outranks every
  hook, so a `set`/`extract`/`oauth` hook writing the same key does not replace
  it. Each key must be an **enabled** variable of the run's environment or be
  written by an enabled `extract` / `request` / `oauth` / `set` hook on a step
  that will actually run (`--from` skipped steps do not count, steps past
  `--to` still do); otherwise every key is checked once, before any variable is
  read, and the command exits 3 without sending. Works with `--env`, `--from`,
  `--to` and `--continue-on-error`, and `run <flow>` accepts it too.
- `--header "NAME: VALUE"` / `--param KEY=VALUE` (repeatable) override every
  step's wire request for this run only. They use the same merge path and rules
  as single `run` — outrank the request file and `apiKey` / `oauth` injection,
  a later repeat wins, a matching param key is replaced rather than appended —
  and never write the request file. Requests that a `request` hook sends on its
  own do not inherit them. See
  [requests.md](requests.md#overriding-headers-and-params-for-one-run).

- Steps run in order and share one in-memory variable set seeded from the
  environment (`--env` or the active one). Variables written by hooks are
  **run-scoped** and never written back; the JSON result carries the final
  `variables` map.
- `--from <N>` takes a 1-based step index (the same numbering as `flow step`).
  Steps before N are `skipped` and **not sent**; they are still listed, with an
  `error` saying the run started at step N. The variable baseline is still the
  environment, not a previous run, so a variable a skipped step would have
  extracted is missing later — a URL that references it fails the step as an
  unresolved variable. Combines with `--continue-on-error`. `0` or a value past
  the last step is a usage error (exit 3) naming the step count.
- `--to <N>` takes the same 1-based index and stops **after** step N: later
  steps are `skipped` and **not sent**, with `skipReason: "after-to"` and an
  `error` saying the run stopped at step N. With `--from` it forms a
  `[from, to]` range; earlier steps get `skipReason: "before-from"`. A step the
  run skipped because an earlier step stopped it has `skipReason: "aborted"`,
  so a cut run is never confused with a failed one. `--to 0`, `--to` before
  `--from`, and `--to` past the last step are usage errors (exit 3) naming the
  step count — never silently clamped — and nothing is sent or printed.
- `--from` and `--to` belong to `flow run`; `run <flow>` always runs every
  step.
- A failed step always prints `final URL: <url>` after its status line, so a
  redirect can be told apart from the URL you wrote. `--show-response` (text
  output only) also prints that step's response body, after masking and
  truncation: the request's `Authorization` / `Proxy-Authorization` value and
  credential, its `Cookie` values, and enabled secret environment values are
  replaced with `********` **before** the first 8192 bytes are kept at a
  character boundary (so no secret or multibyte character is cut in half).
  A cut prints `已截断，原始长度 N 字节`; a binary body (or a response with no
  content type) prints only `[binary <size> bytes: <type>]`. Each printed body
  is introduced by `响应体已按掩码策略输出`. `--show-response` belongs to
  `flow run`, applies to failed steps only, and has no env-var or config
  equivalent; `--json` ignores it because the full response is already there.
- Each step runs the request with its own hooks plus the workspace globals:
  `pre` = globals then request hooks, `post` = request hooks then globals.
  `disabledGlobalHookIds` is respected.
- Every hook type runs here: `oauth`, `extract`, `request` and `script`. A
  `script` hook runs in the same embedded sandbox the app uses; its console
  output lands in that hook's `logs`.
- `--fail-on-http[=CODES]` judges each step's response status: bare means
  `>=500`, and `=CODES` (`4xx,5xx`, `404,500`, comma separated) replaces that
  default. A matching status fails the step exactly like a failed assertion,
  so `stop` skips the rest and `--continue-on-error` keeps going. It adds a
  failure mode only — without the flag a flow with deliberately 4xx steps
  behaves as before. Syntax details are in
  [requests.md](requests.md#failing-on-the-http-status---fail-on-http); `run
  <flow>` accepts the same flag.
- `flow run` does not append history entries; single `run` does.
- A flow with 0 steps prints `Flow <name> has 0 steps` and exits 0.

### Two run modes

| Flag | On a failed assertion or `--fail-on-http` status | On a transport/hook/missing-request failure |
| --- | --- | --- |
| *(none)* — `stop` | stop, later steps `skipped` | stop, later steps `skipped` |
| `--continue-on-error` (alias `--continue`) — `continue` | **keep going**, run the rest | stop, later steps `skipped` |

`--continue-on-error` is the CLI equivalent of the app's "run flows (continue
on error)". It exists for assertion failures because that is the case a
regression sweep wants to survey in one pass; a rejected HTTP status is
judged the same way. A dead host or a failing hook is
different: later steps may depend on variables it would have written, so the
run stops either way.

In both modes, if any step failed the run reports `status: "failed"` and exits
non-zero; `steps[]` shows each step's real status (`ok` / `failed` /
`skipped`).

## Exit codes and the failure line

- assertion failed → 1
- transport failed → 2 (wins over 1 when both happened)
- only a `--fail-on-http` status failed → 7 (any assertion or transport
  failure keeps 1 / 2, and stderr adds an `HTTP <status>: <step>` line)
- the stderr line names the step:
  `Flow failed: E2E/Checkout · step 3 "Orders/Create" · Assertion "code is 0" failed: expected 0, got 1`

`--json` gives
`{flowId, flowName, status, mode, fromStep, toStep, steps[], variables}`;
`mode` is `stop` or `continue`, `fromStep` is the 1-based step the run started
from (`1` without `--from`), `toStep` is the 1-based last step `--to` allows
(`null` without it). Each step has `requestId`, `requestName`, `status`,
`skipReason`, `sentRequest`, `response`, `hooks`, `assertions`, `error`,
`durationMs`; `skipReason` is `before-from`, `after-to` or `aborted` on a
`skipped` step and `null` otherwise.
Each entry in `hooks` has `hookId`, `name`, `timing`, `type`, `global`,
`status`, `message`, `error`, `writes`, `logs`, `durationMs`; `logs` holds the
console lines a `script` hook printed.