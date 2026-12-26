# OAuth 2.0

Read this when a request uses `auth.type = oauth2`, when you need an access
token for a shell command, or when `auth token` refused to fetch one.

`run` and `flow run` already obtain a valid token for `oauth2` requests. These
commands expose the same cache:

```bash
$YAME --json auth status "Orders/Create" --env Staging   # cache only, no network
$YAME auth token "Orders/Create"                         # prints only the token
TOKEN=$($YAME auth token "Orders/Create" --env Staging)
$YAME --json auth token "Orders/Create"                  # {accessToken, expiresAt, grantType, cached}
```

- `auth status` is read-only and never touches the network. It prints
  `{hasToken, expiresAt, expired, refreshable, grantType}`. `expiresAt` is epoch
  **milliseconds**.
- `auth token` reuses a fresh cached token (`cached: true`), refreshes an
  expired one when a refresh token exists, otherwise fetches one. Without
  `--json` it prints the token alone, so it is safe inside `$(...)`.
- The client secret and refresh token are never printed.

## Grant types

- `client_credentials` and `password` work fully from the CLI.
- `authorization_code` needs the browser redirect, which only the app runs.
  Fetch a token once in the app (it is cached per workspace), or leave a refresh
  token cached. With neither, `auth token` fails with an explicit message
  instead of opening a browser.

## Custom token response shape

Leave a path empty to read the standard top-level key.

```bash
$YAME req update "Orders/Create" --patch '{
  "auth": {"type": "oauth2", "oauth2": {
    "grantType": "client_credentials",
    "tokenUrl": "https://id.example.com/oauth2/token",
    "clientId": "yame-cli", "clientSecret": "{{clientSecret}}",
    "accessTokenPath":  "$.data.accessToken",
    "refreshTokenPath": "$.data.tokens.refreshToken",
    "tokenTypePath":    "$.data.tokenType",
    "expiresInPath":    "$.data.expiresIn"
  }}
}'
```

Defaults: `access_token`, `refresh_token`, `token_type`, `expires_in`. Paths
use the same JSON Path subset as extract hooks. `expiresIn` accepts a number or
a numeric string; a missing `tokenType` falls back to `Bearer`. The mapping
applies to `run`, `flow run`, `auth token` and oauth hooks.
