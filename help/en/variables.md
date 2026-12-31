# Variables and generators

Use `{{name}}` to read a variable from the active environment; names starting with `$` are built-in generators that produce a value instead of reading the variable table.

## Built-in generators

```text
{{$uuid}}                 random UUID v4
{{$timestamp}}            Unix seconds (10 digits)
{{$timestampMs}}          Unix milliseconds (13 digits)
{{$isoTimestamp}}         ISO-8601 UTC with milliseconds, e.g. 2026-12-30T08:00:00.123Z
{{$randomInt}}            0–1000, both ends included
{{$randomInt:MIN:MAX}}    an integer in MIN–MAX, both ends included
{{$randomString}}         16 alphanumeric characters
{{$randomString:LEN}}     LEN alphanumeric characters (0–10000)
{{$pick:A|B|C}}           one of the candidates
```

They resolve everywhere `{{...}}` does: URL, params, headers, body, auth, OAuth config, hook values, flow steps and an assertion's expected value. The app, `run` and `flow run` share the same syntax.

## Rules

- **The `$` namespace wins**: `{{$uuid}}` is always a generator, even when an environment has a variable literally named `$uuid`.
- **Every occurrence generates anew**: writing `{{$uuid}}` twice in one request gives two different values. To reuse a value, write it into a variable with a `set` hook or a script and reference that.
- **`$pick` separates candidates with `|`**: `{{$pick:1,000|元|https://x.y/z}}` — commas and colons stay part of the value.
- Parameters use colons: `{{$randomInt:1:100}}`, `{{$randomString:12}}`. Passing a parameter to a generator that takes none is treated as an unresolved variable.

## When a generator is wrong

An unknown name (`{{$foo}}`), the wrong parameter count, MIN greater than MAX, a random string over 10000 characters or `$pick` with no candidates leaves the placeholder as written and reports it with the unresolved variables — a missing-variable warning in the app, `unresolved variables` on the CLI.

## An assertion's generator is a new value

`{{$uuid}}` inside an assertion's expected value is generated when the assertion runs, not the value the request sent. To compare against what was actually sent, capture it into a variable first with an `extract` or `set` hook.

## Temp variables

On a single request send, values written by hooks land in the temp-variable layer instead of the environment file. The Temp variables tab in the response panel lists them — you can inspect, remove or save a row to the environment. They are cleared when you switch environments or workspaces, or quit the app.
