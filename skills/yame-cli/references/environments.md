# Environments and secrets

Read this when you need to inspect or change environment variables, or when a
secret you expected to appear somewhere did not.

```bash
$YAME env list                          # one row per environment, secrets masked
$YAME --json env list                   # full objects, secrets masked
$YAME env show Default                  # YAML, secrets masked
$YAME env show Default --show-secrets   # real values
$YAME env set Default baseUrl=https://api.example.com
$YAME env set Default token=abc --secret
```

## Secret semantics

- A secret's value lives in `.secrets.yaml`; the environment YAML keeps an empty
  value, and the `secret` flag is synced to every environment holding the same
  key.
- Masking is uniform: `env list` and `env show` both print `********` for
  secrets unless `--show-secrets` is passed, in both JSON and text mode.
  Non-secret variables stay readable.
- **`--secret` and `--disabled` are batch switches, not per-key toggles.** One
  `env set` command applies the same flag to every `KEY=VALUE` in that call. A
  later `env set` of the same key **without** `--secret` turns the secret back
  into a plain variable — the value is written to the environment YAML in clear.
  If a secret must stay a secret, keep passing `--secret` on every rewrite.
- `env set` only updates the keys you name. It cannot create or delete an
  environment, delete a variable, or re-enable a disabled one.

## Which environment `run` uses

`--env NAME` (name or id wins), otherwise the active environment, otherwise the
first one. `env set` does not change which environment is active.
