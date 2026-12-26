# Hooks

Read this before writing a `hooks` patch, and when a step failed on a hook you
thought was valid.

Hooks live on a request (`request.hooks`) or apply workspace-wide
(`WorkspaceData.hooks`). A request opts out of a global hook with
`disabledGlobalHookIds`.

## Shape

```json
{"id": "hook_etag", "name": "Save etag", "enabled": true,
 "timing": "post", "type": "extract", "script": "", "requestId": null,
 "continueOnError": false,
 "extractions": [{"jsonPath": "", "header": "ETag", "variable": "etag", "secret": false}]}
```

`type` is `request`, `extract`, `oauth` or `script`; `timing` is `pre` or
`post`.

## Normalization you cannot see

The storage layer silently rewrites wrong values instead of rejecting them:

- `timing` other than `post` becomes `pre`.
- `type` other than `request|extract|oauth` becomes `script`.
- `extract` is forced to `post`.
- `oauth` is forced to `pre`.

A typo therefore shows up much later, as `script hooks run in the app` at
`flow run` time. Read back with `show --json` after writing to see what was
actually stored.

## What runs where

| Type | `run` | `flow run` | app |
| --- | --- | --- | --- |
| `oauth` (`pre`) | yes | yes | yes |
| `extract` | no | yes | yes |
| `request` | no | yes | yes |
| `script` | no | error | yes |

Order: `pre` = globals then request hooks; `post` = request hooks then globals.
Hook writes are run-scoped in the CLI (never persisted to the environment).

An `oauth` hook mints a token into a variable so requests only need
`Authorization: Bearer {{accessToken}}`. A hook config has no username/password,
so the `password` grant stays on the request's own auth.

```bash
$YAME req update "E2E/Upload" --patch '{
  "hooks": [{
    "id": "hook_etag", "name": "Save etag", "enabled": true,
    "timing": "post", "type": "extract", "script": "", "requestId": null,
    "continueOnError": false,
    "extractions": [{"jsonPath": "", "header": "ETag", "variable": "etag", "secret": false}]
  }]
}'
```
