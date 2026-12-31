# Addressing and tree commands

Read this when you need to find, list, create, move or delete nodes, or when a
path lookup failed and you need to know why.

## Paths

`Folder/Folder/Request`, `/` between levels. A bare `Request` is resolved
by scanning the whole tree: one match wins, several print every candidate full
path and its id and exit 3, none exits 3. A full path with `/` must also be
unique — if two siblings share a display name, the path matches both, lists
both ids and exits 3 instead of picking the first. Matching is case-sensitive;
file slugs are not addressable.

When neither a name nor a full path resolves, the input is matched as an exact
node id (`dir_…`, `req_…`, `flow_…`). Names win: a node whose display name is
literally `dir_abc` still resolves by name. Any command that takes a node path
accepts an id, which is how a legacy workspace with duplicate display names is
untangled (`show req_…`, `rename req_… NewName`).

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
$YAME req create "Billing/Invoices/Detail" --parents          # builds Billing if missing
$YAME req create "Billing/Invoices/Detail" --parents --dry-run
$YAME req create "Billing/Invoices/Detail" --method GET --url "{{baseUrl}}/invoices/1" \
  --patch '{"headers":[{"key":"X-Team","value":"billing","enabled":true}]}'
$YAME req create "Billing/Invoices/Token" \
  --curl "curl -X POST '{{baseUrl}}/token' -H 'content-type: application/json' -d '{\"grant_type\":\"client_credentials\"}'"
$YAME req create "Billing/Invoices/Token" --curl @/tmp/command.curl --dry-run
$YAME flow create "Billing/Checkout" --steps "Billing/Invoices/List,Billing/Pay"
```

`req create` takes the same `RequestPatch` as `req update --patch` (fields in
[requests.md](requests.md)); the request is written once with those fields, so
a request with headers or a body is one command instead of create + update.
A field that `--patch` and `--method`/`--url` both set must agree — a
disagreement is exit 4 naming the field, and nothing is written. The patch is
parsed and validated before anything reaches the disk, so a typo field (exit 4)
leaves no folders behind either. Creating a node whose display name is already
used by a sibling (folder, request or flow) is refused with exit 4 and nothing
is written: stderr says `already exists: <path> (<id>); rename it first`, plus
`or use req duplicate` for a request or `or use flow duplicate` for a flow.
Rename or reuse the existing node instead.

`--curl` builds the request from one pasted command instead of hand-splitting
the flags: the value is inline, `@file`, or `-` for stdin, and the resulting
`--json` node carries the same fields the app's "Paste cURL" writes (method,
URL, headers, body, Basic auth). Supported flags: `-X`/`--request`,
`-H`/`--header`, `-d`/`--data`/`--data-raw`/`--data-binary`/`--data-urlencode`,
`-u`/`--user`, `-b`/`--cookie`, plus `--compressed` and `--`. Quotes, `$'…'`
and backslash line continuations are understood. A curl command is a whole
request, so combining `--curl` with `--patch`, `--method` or `--url` is exit 3.
An unsupported flag (for example `-F`) or a malformed command is exit 4, names
the flag and lists what is supported, and writes nothing — drop the flag and
build the request with `--patch` if you need something outside that list.

`--parents` is opt-in. It walks the path one segment at a time and creates only
the folders that do not exist yet, matching display names exactly — there is no
fuzzy or case-insensitive matching, so a typo becomes a new folder. Existing
levels are reused untouched (no error for them) and each folder it creates is
printed on stderr (`created folder Billing/Invoices`); only the final node's
name is checked for a clash. Without it, a missing ancestor is still
`Node not found: <parent>` (exit 3).

`--dry-run` writes nothing and exits 0. Text output lists `dry-run: create
folder …` per missing ancestor plus one `dry-run: create request …` line with
method, URL, header count and body type; `--json` prints
`{folders, path, method, url, headers, body}` instead.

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
- Moving into a folder that already has a sibling with the node's display name
  is exit 4 and nothing is written (`already exists: <path> (<id>); rename it
  first`). Moving within the same parent (a reorder) is allowed.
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
`Invoices` afterwards, not both. An empty name exits 3. A new name already used
by a sibling is exit 4, nothing is written; renaming a node to its own current
name (`rename A A`) is a no-op that succeeds. Use an id when a legacy workspace
still has duplicate display names.

`req duplicate` copies **into the same folder**, right after the source, with a
new `req_` id and the same method/url/params/headers/body/auth/assertions.
`req duplicate` is not rejected on a name clash, but without `--name` the copy
gets the app's next free name: `{name} copy`, then `{name} copy 2`, `{name}
copy 3`, … across existing siblings, so duplicating twice never creates a
same-name duplicate. The copy is a plain request.

`flow duplicate` works the same way for flows: same steps and `requestId`
references, a new `flow_` id, placed right after the source, and the same
default copy-name numbering (`Checkout copy`, `Checkout copy 2`, …). There is
no folder duplicate — copy the requests individually or re-import a spec.
