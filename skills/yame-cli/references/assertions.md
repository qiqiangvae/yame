# Assertions

Read this before writing or changing an assertion, and when a `run` result
shows an unexpected `skipped` or `failed`.

Assertions live on the request (`assertions: [...]`) and are shared by the app,
single `run` and `flow run`. They are pure predicates over the response: they
never write variables, send requests or run scripts.

## Shape

```json
{"id": "ast_code", "name": "code is 0", "enabled": true,
 "expression": "json(\"$.code\")", "operator": "equals", "expected": "0"}
```

`id`, `name`, `enabled`, `expression`, `operator`, `expected`. New assertions
get an id and `enabled: true` from the storage layer if omitted.

## Expressions

| Expression | Value |
| --- | --- |
| `status` | response status code |
| `duration` | elapsed milliseconds |
| `size` | body size in bytes |
| `contentType` | response content type |
| `text` | whole body as text |
| `header("Name")` | one response header |
| `json("$.path")` | JSON path (same subset as extract hooks) |
| `length(text)`, `length(header("X"))`, `length(json("$.items"))` | length |

## Operators

`exists`, `notExists`, `equals`, `notEquals`, `contains`, `notContains`,
`matches`, `gt`, `gte`, `lt`, `lte`.

`gt`/`lt` compare numbers, or the length of a string/array. `expected`
supports `{{variables}}` interpolated from the environment. Note that the CLI
currently stores whatever expression and operator you send — a typo like
`bogus()` is only caught at `run` time, so prefer the forms above.

## Writing a change

```bash
$YAME --json show "Orders/Create" | jq '.assertions' > /tmp/a.json
jq '{assertions: (. + [{id: "ast_items", name: "has items", enabled: true,
                        expression: "json(\"$.data.items\")",
                        operator: "gt", expected: "0"}])}'    <($YAME --json show "Orders/Create") > /tmp/patch.json
$YAME req update "Orders/Create" --patch @/tmp/patch.json
$YAME --json run "Orders/Create"          # exit 1 if any assertion failed
```

The `assertions` array is replaced as a whole, so always include the existing
entries you want to keep.

## Where assertions can run

Single `run` executes oauth pre-hooks only, so assertions there can only
interpolate environment variables plus what those hooks wrote. Use `flow run`
(or the app) for assertions that depend on `post` extract variables.

In `flow run` a failed assertion fails its step and stops the flow, exactly
like a failing hook. Full design: `docs/17-assertions.md`.
