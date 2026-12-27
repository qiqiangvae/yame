# Addressing and tree commands

Read this when you need to find, list, create, move or delete nodes, or when a
path lookup failed and you need to know why.

## Paths

`Folder/Folder/Request`, `/` between levels. A bare `Request` is resolved
by scanning the whole tree: one match wins, several print every candidate full
path and exit 3, none exits 3. Matching is case-sensitive; file slugs are not
addressable.

```bash
$YAME ls                                     # root folders
$YAME ls "Public API Lab/httpbin"            # children of one folder
$YAME --json ls -r                           # whole tree, full paths
$YAME --json show "Public API Lab/httpbin/basic"
```

`show` works on folders, requests and flows. `ls` accepts only containers (the
root or any folder) and exits 3 for a request.

`ls --json` rows are `{type, name, path, id, method, url}` — no `relPath`. Use
`show --json` when you need `relPath`, `order` or the full node.

## Create

```bash
$YAME folder create "Billing"                   # no parent segment: created at the root
$YAME folder create "Billing/Invoices"          # parent must exist
$YAME req create "Billing/Invoices/List" --method GET --url "{{baseUrl}}/invoices"
$YAME flow create "Billing/Checkout" --steps "Billing/Invoices/List,Billing/Pay"
```

## Move and delete

```bash
$YAME mv "Billing/Invoices/List" "Billing"     # move to the end of Billing
$YAME mv "Billing/Invoices" "/"                # move a folder back to the root
$YAME --json mv "Billing/Invoices/List" "Billing"
# {"moved": true, "path": "Billing/Invoices/List", "parent": "Billing"}

$YAME --json rm "Billing/Old folder"           # folders delete recursively
# {"deleted": true, "path": "Billing/Old folder", "type": "folder"}
```

- `/` is the only way to name the workspace root as a destination.
- A folder cannot move into itself or one of its descendants (exit 3).
- There is no positional index: everything is appended to the target container.
- `rm` reads the node type before deleting, so `type` is
  `folder|request|flow`.

## Rename and duplicate

```bash
$YAME rename "Billing" "Invoices"                 # folder, request or flow
$YAME rename "Invoices/List items" "List invoices"
$YAME --json rename "Invoices/List invoices" "Invoices"   # prints the renamed TreeNode
$YAME req duplicate "Invoices/List invoices"             # "List invoices copy"
$YAME req duplicate "Invoices/List invoices" --name "Draft"
$YAME flow duplicate "E2E/Checkout"                      # "Checkout copy"
$YAME flow duplicate "E2E/Checkout" --name "Checkout v2"
```

`rename` goes through `storage::rename_node`, so the file or directory on disk
follows the new display name and addresses change with it: `Billing` is
`Invoices` afterwards, not both. An empty name exits 3. **A name that clashes
with a sibling is not an error** — storage keeps the display name and only
uniquifies the file (`list-invoices-2.req.yaml`), so two nodes can then share a
display name and a bare-name lookup will report `Ambiguous name` listing both.
Prefer distinct names.

`req duplicate` copies **into the same folder**, right after the source, with a
new `req_` id and the same method/url/params/headers/body/auth/assertions.
Without `--name` the copy is called `{name} copy` (storage's own default). The
copy is a plain request.

`flow duplicate` works the same way for flows: same steps and `requestId`
references, a new `flow_` id, placed right after the source. There is no folder
duplicate — copy the requests individually or re-import a spec.
