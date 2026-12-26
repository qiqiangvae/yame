# Flows

Read this when you need to build, inspect or run a multi-step flow, or when
`flow run` stopped earlier than you expected.

A flow is a leaf node (`*.flow.yaml`) inside a collection or folder, listed
beside requests. It holds an ordered list of `requestId`s.

## Build

```bash
$YAME flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create,Orders/Pay"
$YAME --json show "E2E/Checkout"
$YAME flow update "E2E/Checkout" --patch '{"steps":[{"requestId":"req_abc"}]}'
```

`--steps` takes request ids or display paths, comma separated. `FlowPatch` has
exactly two fields, `name` and `steps`; unknown fields fail with exit 4.
`steps` is replaced as a whole — there is no `flow step add/rm/mv`, so read the
list, edit it, write it back.

`flow create --steps` creates the node first and then writes the steps: if the
steps fail to parse, an empty flow node is left behind.

## Run

```bash
$YAME --json flow run "E2E/Checkout" --env Staging
$YAME run "E2E/Checkout"                    # `run` accepts a flow path too
$YAME flow run "E2E/Checkout" --no-cookie-jar --no-follow-redirects
```

Semantics:

- Steps run in order and share one in-memory variable set seeded from the
  environment (`--env` or the active one). Variables written by hooks are
  **run-scoped** and never written back; the JSON result carries the final
  `variables` map.
- Each step runs the request with its own hooks plus the workspace globals:
  `pre` = globals then request hooks, `post` = request hooks then globals.
  `disabledGlobalHookIds` is respected.
- A hook that reports `warn` (an extraction that matched nothing) or `error`
  fails the step unless that hook has `continueOnError: true`. A transport
  error, a missing request or a failed assertion also fails the step. The flow
  stops, later steps are reported `skipped`, and the exit code is non-zero.
- Only `oauth`, `extract` and `request` hooks run here; `script` hooks need the
  app's Web Worker. Design flows around the runnable three.
- `flow run` does not append history entries; single `run` does.
- A flow with 0 steps prints `Flow <name> has 0 steps` and exits 0.

## Exit codes and the failure line

- assertion failed → 1
- transport failed → 2 (wins over 1 when both happened)
- the stderr line names the step:
  `Flow failed: E2E/Checkout · step 3 "Orders/Create" · Assertion "code is 0" failed: expected 0, got 1`

`--json` gives `{flowId, flowName, status, steps[], variables}`; each step has
`requestId`, `requestName`, `status`, `sentRequest`, `response`, `hooks`,
`assertions`, `error`, `durationMs`.
