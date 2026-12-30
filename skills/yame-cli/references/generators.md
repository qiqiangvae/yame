# Built-in generator variables

Read this when a request needs a unique id, the current time, a random number
or string, or one of several values picked at send time. These placeholders
look like environment variables but generate their value instead of reading one.

```text
{{$uuid}}                  a random UUID v4
{{$timestamp}}             Unix time in seconds (10 digits)
{{$timestampMs}}           Unix time in milliseconds (13 digits)
{{$isoTimestamp}}          ISO-8601 UTC with milliseconds, e.g. 2026-12-30T08:00:00.123Z
{{$randomInt}}             0–1000, both ends included
{{$randomInt:MIN:MAX}}     an integer in MIN–MAX, both ends included
{{$randomString}}          16 alphanumeric characters
{{$randomString:LEN}}      LEN alphanumeric characters (0–10000)
{{$pick:A|B|C}}            one of the candidates
```

They resolve in every place `{{...}}` does: URL, params, headers, body, auth
fields, OAuth config, hook values, flow steps, and an assertion's expected
value. The app, `run`, and `flow run` share the same syntax.

## Rules

- **The `$` namespace wins over the variable table.** `{{$uuid}}` is always a
  generator, even when an environment has an enabled variable literally named
  `$uuid`. Only names that do not start with `$` read variables.
- **Every occurrence generates anew.** `{{$uuid}}` written twice in one
  request is two different values. To reuse one value, write it with a `set`
  hook into a variable and reference that variable afterwards.
- **`$pick` separates candidates with `|`, not commas or colons.** Candidate
  values may contain commas, colons and URLs; they must not contain `|`. Write
  `{{$pick:1,000|元|https://x.y/z}}` — a comma is part of the value.
- Parameters use colons: `{{$randomInt:1:100}}`, `{{$randomString:12}}`.
  Generators that take no parameters reject one (`{{$uuid:1}}` is an error).

> **An assertion's `{{$uuid}}` is not the request's `{{$uuid}}`.** It generates
> a fresh value when the assertion runs, so comparing it against something the
> server received will fail. Assert on a value captured into a variable (by an
> `extract` or `set` hook) instead.

## Errors

An unknown name (`{{$foo}}`), an unknown parameter count, a non-numeric bound,
`MIN` greater than `MAX`, a random string longer than 10000, or `$pick` with no
candidates leaves the placeholder exactly as written and sends it literally.
The name is reported with the other unresolved variables: stderr line
`unresolved variables: …` for the CLI, the missing-variable warning in the app.
No new exit code is introduced.

## Examples

```bash
# create one record with server-generated uniqueness and audit fields
$YAME req update "Orders/Create" --patch '{
  "headers": [
    {"key": "Idempotency-Key", "value": "{{$uuid}}", "enabled": true},
    {"key": "X-Request-At", "value": "{{$isoTimestamp}}", "enabled": true}
  ],
  "body": {"type": "json", "raw": "{\"id\":\"{{$uuid}}\",\"amount\":{{$randomInt:100:999}}}"}
}'
```