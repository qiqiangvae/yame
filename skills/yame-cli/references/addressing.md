# Addressing and tree commands

Read this when you need to find, list, create, move or delete nodes, or when a
path lookup failed and you need to know why.

## Paths

`Collection/Folder/Request`, `/` between levels. A bare `Request` is resolved
by scanning the whole tree: one match wins, several print every candidate full
path and exit 3, none exits 3. Matching is case-sensitive; file slugs are not
addressable.

```bash
$YAME ls                                     # root collections
$YAME ls "Public API Lab/httpbin"            # children of one container
$YAME --json ls -r                           # whole tree, full paths
$YAME --json show "Public API Lab/httpbin/basic"
```

`show` works on collections, folders, requests and flows. `ls` accepts only
containers (root, collection, folder) and exits 3 for a request.

`ls --json` rows are `{type, name, path, id, method, url}` — no `relPath`. Use
`show --json` when you need `relPath`, `order` or the full node.

## Create

```bash
$YAME col create "Billing"
$YAME folder create "Billing/Invoices"          # parent must exist
$YAME req create "Billing/Invoices/List" --method GET --url "{{baseUrl}}/invoices"
$YAME flow create "Billing/Checkout" --steps "Billing/Invoices/List,Billing/Pay"
```

## Move and delete

```bash
$YAME mv "Billing/Invoices/List" "Billing"     # move to the end of Billing
$YAME --json mv "Billing/Invoices/List" "Billing"
# {"moved": true, "path": "Billing/Invoices/List", "parent": "Billing"}

$YAME --json rm "Billing/Old folder"           # collections/folders delete recursively
# {"deleted": true, "path": "Billing/Old folder", "type": "folder"}
```

- Collections cannot be moved; they live at the workspace root (exit 3).
- There is no positional index: everything is appended to the target container.
- `rm` reads the node type before deleting, so `type` is
  `collection|folder|request|flow`.
- There is no rename command for collections or folders — requests rename
  through `req update --patch '{"name":"..."}'`.
