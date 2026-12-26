# Cookie jar

Read this when a request depends on session cookies, or when you need to look
at or clear the jar.

The workspace keeps `<workspace>/.cookies.yaml` (never in Git). `run`,
`flow run` and hook `request` sub-requests capture `Set-Cookie` including
redirect hops, and send matching cookies next time.

```bash
$YAME --json cookies ls                          # values masked
$YAME cookies ls --show-secrets                  # real values
$YAME cookies rm sessionid                       # all matching domains/paths
$YAME cookies rm sid --domain api.example.com --path /v1
$YAME cookies clear --domain api.example.com
$YAME cookies clear
```

- Masking rule differs from env: values of 3+ characters print `••••••`,
  shorter values stay visible. `--show-secrets` reveals them in the table or
  the JSON.
- `cookies rm` exits 3 when nothing matches (`No cookie named sid`).
- `cookies ls --json` rows are `{name, value, domain, path, expiresAt,
  httpOnly, secure, sameSite, source}`.
- There is no command to insert a cookie by hand; a request that receives it is
  the way in.
- Matching follows RFC 6265 domain/path/secure/expiry. `Secure` cookies are
  sent over HTTPS and over `http://localhost` / `http://127.0.0.1`. A manual
  `Cookie` header on the request disables the jar for that request.
- `--no-cookie-jar` on `run` / `flow run` neither sends nor records cookies for
  that execution.
