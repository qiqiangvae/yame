# Flows

A flow chains several requests in order. It is a `*.flow.yaml` node inside a folder. Variables live only for the run and are never written back to the environment.

## Run

- Open the flow panel and press `⌘↵`; the stop button interrupts a run.
- Right-click a folder → "Run all flows" to run every flow inside; progress shows in a collapsible dock.
- Right-click a step to start from there, or to open the request that step references.
- On the command line: `yame-cli flow run <name>`, with `--from N` to start at step N and `--to N` to stop after step N.

## Run modes

- **Stop on error**: a failed assertion stops the run there and later steps are marked skipped.
- **Continue on error**: after a failed assertion the remaining steps still run, and the flow is still reported as failed.

A transport failure, a failing hook or a missing request stops the run in either mode — later steps may depend on a variable it would have written.

## What happens in a step

1. Pre hooks: global hooks, then request hooks;
2. Resolve the request with this run's variables and send it;
3. Post hooks: request hooks, then global hooks;
4. Evaluate the step's assertions.

Expand a step to see the resolved request and the response; request and response headers stay collapsed until you open them. Variables written by hooks are visible to later steps.

## Variables

A flow run starts from the active environment's enabled variables. It neither reads nor writes temp variables, and nothing is saved back. Values changed during the run appear in the result only.

## When an assertion fails

The step turns red and names the assertion, what was expected and what came back. `yame-cli flow run` prints the step name and assertion failure on stderr and exits 1 (2 for a transport failure).
