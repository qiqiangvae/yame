# Assertions

An assertion lives on a request and only judges the response: it never writes variables, sends requests or runs scripts. The app, flow steps and the CLI share one implementation.

## Expressions

There are eight forms and nothing else:

```text
status | duration | size | contentType | text
header("Name")
json("$.path")
length(...)        wraps text / contentType / header / json
```

| Expression | Value |
| --- | --- |
| `status` | Response status code |
| `duration` | Elapsed milliseconds |
| `size` | Body size in bytes |
| `contentType` | Response Content-Type; missing when absent |
| `text` | Whole body as text; missing when there is no text body |
| `header("Name")` | One response header, case-insensitive; several values become an array |
| `json("$.path")` | JSON path: `$`, `.key`, `["key"]`, `[0]`, `[*]`; 0 matches is missing, 1 is the value, many is an array |
| `length(...)` | String length, array items or object keys; only accepts `text`, `contentType`, `header`, `json` |

## Operators

| Operator | Meaning |
| --- | --- |
| `exists` / `notExists` | Matched / did not match (JSON `null` counts as existing) |
| `equals` / `notEquals` | Scalars compare as text (`0` equals `"0"`); objects and arrays deep-compare after parsing expected as JSON |
| `contains` / `notContains` | Substring for strings; "any element equals" for arrays |
| `matches` | Regex on scalar text (Rust syntax, no lookaround or backreferences) |
| `gt` `gte` `lt` `lte` | Numeric, or the length of a string or array; expected must be a number |

Expected values may use `{{variables}}`. An unresolved variable fails that assertion and names the missing key.

## Results

- When an assertion fails, comparable operators offer "use actual value" to rewrite expected with what came back.
- A failed assertion in a flow step fails that step; whether the flow stops or keeps going is decided by the run mode.
- On the CLI a failed assertion exits 1.
