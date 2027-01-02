# Yame

A local-first, liquid-glass REST workspace for macOS. Built with Tauri v2, React and Rust.

Yame keeps every folder, request, environment and history entry as plain YAML under
`~/.yame` — ready for Git, readable by humans, and completely offline.

![Yame](docs/screenshots/main-dark.png)

## Highlights

- **Liquid glass shell** — native macOS vibrancy, aurora light, layered frosted panels, accent themes.
- **App icon** — switch between the ivory and celadon glazed slingshot in Settings → Appearance; the Dock updates immediately.
- **Workspaces & tabs** — independent trees, environments, histories and tab sets per workspace; each workspace takes a custom 1–2 character mark (one emoji counts as one, empty falls back to the name's first letter) and an identity colour (five presets or any hue as `#rrggbb`), stored in `workspace.yaml` so it travels with git and reachable from `ws update --mark/--color`; `⌃Tab` cycles tabs, `⌘1–⌘9` jumps to one, `⇧⌘T` reopens the last closed tab. Requests and flows can be favorited to the top of the tree from the context menu or the star in the panel header; the Favorites block collapses, and steps aside while searching. The search box and tabs float over the scrolling list, which passes underneath and fades out.
- **Folders** — a single container type: folders nested to any depth, requests and flows inside them, drag-and-drop, search, context menus, duplicate requests and flows, and hiding requests per folder at any level; single-click a tab to preview.
- **Import** — Apifox (including interface cases), Postman v2.1, OpenAPI 3 and Swagger 2.0 exports become a new root folder holding folders, requests and environments.
- **REST builder** — copy any request as a cURL command straight from the panel (no need to send first), a per-request timeout that overrides the global one (blank inherits it), a pasted URL splits its query string into param rows, pasting several `Key: value` lines into the Params, Headers or form table appends them row by row (all-or-nothing, one-step undo), paste a cURL command from the folder menu or the empty request view to get a request with its method, URL, headers, body and basic auth (unknown flags fail loudly instead of being dropped); methods, params, headers, JSON / text / XML / URL-encoded / multipart / binary bodies,
  Bearer / Basic / API Key / OAuth 2.0 auth, environment variables with `{{name}}` substitution.
- **OAuth 2.0** — a dedicated auth page with a status card (not configured / configured without a token / ready); token fields can be mapped from nested responses with JSON Path, and an `oauth` hook fetches a token before the request and writes it into a variable. When a refresh is rejected by the server the stored token is cleared and re-fetched once with client credentials; a gateway that wraps a business error in HTTP 200 without the configured token path counts as rejected too, and the error carries the first 240 characters of the response body. Network errors, 5xx and non-JSON 2xx keep the current token.
- **Cookie jar** — `Set-Cookie` responses land in a per-workspace jar and later requests send them automatically; the request-headers view shows the derived `Cookie` line with its source, masked values and a copy action.
- **Responses** — pretty/raw JSON, response and request headers, cookies, timing, binary previews, copy as cURL, save, and a drag-resizable details sidebar. A response that arrives without a Content-Type is shown as text when it is valid UTF-8 instead of being treated as binary. `http(s)` links in any code area (request body, response body, history snapshots, flow steps) are clickable: `⌘`-click opens them in the browser, `⇧⌘`-click copies the URL. With nothing to show the response panel folds into a 41px bar, and an out-of-date response is flagged so you can resend with the current parameters.
- **History snapshots** — each history entry keeps the resolved request and full response; reopen it read-only or resend in place, or right-click one entry as baseline A and another to diff the two responses side by side (JSON is compared with sorted keys, so reordering or reindenting is not a change). Each entry also records the environment used when it was sent, and the history button in the request panel scopes the sidebar to that one request.
- **Hooks** — workspace and per-request hooks before/after sending: sandboxed JavaScript, run another request, and extract JSON Path or response header values. Variables written by single-request hooks land in a temp layer first (kept for this session only, cleared when you switch environments or quit); each row can be saved to the active environment explicitly, and the Temp variables tab in the response panel plus the environment menu in the sidebar show, mask and clear them. Script hooks run in an embedded QuickJS sandbox on the Rust side, shared by the app and `yame-cli` (5 seconds, 64 MiB limit, no files, network or DOM). Two more types cover the common cases: `delay` waits a set number of milliseconds before moving on, and `set` writes one or more variables into the environment row by row (values interpolate `{{vars}}` in order). Hooks run in the order they are declared in each scope's `hooks` list: drag a row up or down in the request panel or project settings to reorder it inside its timing group (pre and post never cross), and the new order is written back to YAML on drop; a focused row also moves with `Alt` + `↑`/`↓`, while inherited global hooks cannot be dragged from the request panel.
- **Assertions** — per-request pure response predicates with built-in expressions (`status`, `duration`, `size`, `contentType`, `text`, `header(...)`, `json(...)`, `length(...)`), structured operators and expected values, configurable via components or expression mode; they judge single requests, flow steps and CLI runs without writing variables or triggering actions, and a failed assertion offers the actual value as the new expected one.
- **Flows** — chain requests into ordered e2e steps as `*.flow.yaml` tree nodes; run them from a dedicated Flow panel or `yame-cli flow`, with run-scoped variables and per-step hook logs. In the panel, choose stop-on-failure or continue-on-failure, drag steps to reorder them, filter steps by name, method or URL or show only failed assertions, inspect each step's resolved request and response (the request and response headers are collapsed by default, and the request pane drops the duplicate URL row), duplicate flows, and search them from the sidebar and command palette. Right-click a folder to run every flow under it in one go, and right-click a step to run the flow from there or open that step's request; progress shows in a collapsible dock.
- **Test mode** — a second shape of the same app: switch over and the tree keeps only cases (flows), with "has it run, did it pass" as the subject. Run a folder or a single flow, see per-folder case counts and a rolled-up status, keep run records under `test-runs/`, compare against the previous run of the same scope, group failures by root cause on a triage board, record known issues as a baseline, and export a defect report. `⌘R` runs, `⌘.` stops; debug mode is untouched.
- **Agents** — Settings → Agent installs the `yame-cli` command and its skill; edits made by the CLI or another editor show up in place, keeping open panels, tabs and scroll positions, and the app asks which copy to keep when both sides edited the same request; the CLI can also create, rename and duplicate environments, duplicate flows, start or stop a flow run at step N with `--from` / `--to`, override variables for a single send or a whole flow with `--var KEY=VALUE`, override a header or param for one send or every flow step with `--header "K: V"` / `--param K=V` (they outrank API-key and OAuth injection and never touch the request file), preview a resolved request without sending with `run --dry-run` (secrets masked by default), replay a history snapshot with `history resend`, read full ids straight from `history list`, grab the newest snapshot with `history show last` or one request's newest with `history show --request <path>`, run several requests in one go with `run A B C`, or a whole folder with `run <folder>` (its requests and flows expand in tree order; ends with a `passed N/M` summary, stops at the first failure unless `--continue-on-error`, exit code is the first failure), print only chosen response fields with `run --pick <jsonpath>` (repeat it to read several fields from that one send; exit 4 when any selector matches nothing), scope history with `history --request <path>`, make the HTTP status decide success with `--fail-on-http` (5xx by default, or a list like `4xx,5xx`; exit code 7 when only the status is rejected), build a sendable request in one go with `req create --parents --patch`, or from a pasted command with `req create --curl` (same parsing as the app's Paste cURL; an unsupported flag is refused instead of dropped), change just the address or method with `req update --method M --url U` (one command, no patch JSON round-trip), replace a whole request body with `req update --body @file` or `--body -` from stdin (bytes stored verbatim, no JSON escaping in a patch; `--body-type` changes the type, otherwise the current one is kept), print the final URL and (with `--show-response`) a masked body for failed flow steps, read one field from a stored snapshot with `history show --pick`, compare two stored responses with `history diff <a> <b>`, or one request's last two with `history diff --request <path>` (JSON compared with sorted keys, so reindenting is not a change; exit 9 when they differ), reuse a cached OAuth token in `--dry-run`, suggest assertions from a snapshot with `assert suggest --from`, and see which requests still reference a key before `env unset` removes it, write the response body bytes atomically with `run --out <file>` (same bytes as Save in the app; multi-path, flow and `--dry-run` exit 3), and run every hook type on a single request exactly as `flow run` does, `script` and `request` included (a script can rewrite the sent request, a missing variable it read is named in the error; `--no-hooks` turns them all off, a hook failure exits 8), and statically check a whole subtree before sending with `check [path]`: undefined variables, dangling flow steps, broken hook references, body files missing on this machine and unparsable assertion expressions are reported in one pass, read-only with no request sent, and exit 0 means only that those five checks found nothing. The uncommitted diff or one snapshot can be narrowed to a single file, node address or folder with `version diff --path` / `version show --path`.
- **Environments** — per-workspace variables, secret masking, and pasting a .env blob imports variables in bulk (same keys keep their secret and enabled state); secrets are stored in a git-ignored file. Environments group by the prefix before the first `-`, with a search that matches names and variables, in both the settings sheet and the sidebar picker. A variable, or the whole list, can be synced to the rest of its group, every other environment or a hand-picked set: same-named keys are overwritten in place, variables unique to a target are left alone. Values you do not have can be generated: `{{$uuid}}`, `{{$timestamp}}` / `{{$timestampMs}}` / `{{$isoTimestamp}}`, `{{$randomInt:1:100}}`, `{{$randomString:12}}`, `{{$pick:A|B}}` work in URLs, params, headers, bodies, auth, hooks and assertion expectations, generate a fresh value on every occurrence, and are shared by the app, `run` and `flow run` (capture one with `set` if you need to reuse it).
- **Built-in help** — a help sheet bundled with the app (offline, same version): quick start, variables and generators, hook scripts with the whole `ym` surface, assertions, flows, CLI and shortcuts. Open it from Yame → Help, from the command palette by typing a keyword, from Settings → About, or from the “API reference” link under the script field and the documentation link in the assertion editor.
- **Command palette** — `⌘K` for requests, flows, workspaces, environments and actions, grouped into category tabs.
- **Git inside** — each workspace is its own Git repository with manual snapshots, field-level diff, restore, branch switching and per-workspace backup; flows appear in the change list and keep their own history, just like requests.
- **Auto-update** — checks every 6 hours, downloads in the background with a progress bar you can cancel and resume, installs and restarts in one click, and shows what changed after the restart; there is also a manual check in Settings → About and in the Yame menu. Checks and downloads follow the macOS system proxy (with its exception list, so local addresses stay direct), and the update row links to the GitHub release page for a manual download.
- **Languages** — English and Simplified Chinese, following your macOS language by default and switchable in
  Settings → General → Language. The preference is stored in `config.yaml` as `language`.

## Requirements

- macOS 13+ (liquid glass effects need macOS 26+; Yame falls back to native vibrancy)
- Node.js 20+
- Rust stable
- Xcode Command Line Tools
- sccache (`brew install sccache`; `.cargo/config.toml` uses it to cache Rust builds)

## Install

Download the DMG from [Releases](https://github.com/qiqiangvae/yame/releases) and drag Yame into Applications.
Builds are not notarized yet, so the first launch may report the app as damaged. Clear the quarantine flag once:

```bash
xattr -dr com.apple.quarantine /Applications/Yame.app
```

## Develop

```bash
npm install
npm run tauri:dev
```

The app reads and writes `~/.yame`. Override for testing:

```bash
YAME_HOME=/tmp/yame-dev npm run tauri:dev
```

### CLI

`yame-cli` reads and writes the same `~/.yame` tree for scripts and agents:
requests, flows, environments, import, Git and update checks. Install it together with
the agent skill from **Settings → Agent**; a small launcher is written to
`~/.local/bin/yame-cli` and the skill goes to the directory you choose (default
`~/.agents/skills`). The app binary doubles as the CLI, so there is no second
binary. The app watches the data directory and reloads after CLI writes, unless
a request still has unsaved edits.

```bash
yame-cli --help
yame-cli ls
yame-cli run "Folder/Request"
yame-cli flow create "E2E/Checkout" --steps "Auth/Login,Orders/Create"
yame-cli flow run "E2E/Checkout" --json
```

For a repo checkout, `npm run cli:install` builds the app binary and writes the
same launcher. The skill source is `skills/yame-cli`; the design is in
[docs/14-cli.md](docs/14-cli.md).

### Browser preview (design QA)

The React UI can run in a normal browser with an in-memory IPC mock and the
checked-in demo fixture:

```bash
npm run dev
open "http://localhost:1420/?mock=1"
```

Useful URL parameters: `autosend=1&request=Create%20customer`, `state=settings`,
`state=palette`, `state=workspace-settings`, `state=help`, `theme=light`, `sidebar=history`.
Screenshots can be captured through Chrome DevTools Protocol with
`node scripts/capture-preview.mjs <out.png> "<query>"` (requires Chrome headless
on port 9222 and Vite on 1420).

## Build

```bash
npm run tauri:build -- --bundles app
```

The macOS app bundle is written to
`~/.cache/cargo-target/release/bundle/macos/Yame.app`.

## A look around

| | |
| --- | --- |
| ![Main, dark](docs/screenshots/main-dark.png) | ![Main, light](docs/screenshots/main-light.png) |
| ![Command palette](docs/screenshots/command-palette.png) | ![History](docs/screenshots/history.png) |
| ![System settings](docs/screenshots/settings-appearance.png) | ![Workspace environments](docs/screenshots/workspace-environments.png) |
| ![Version control](docs/screenshots/workspace-version-control.png) | ![Danger zone](docs/screenshots/workspace-danger.png) |

All settings pages are captured in [`docs/screenshots`](docs/screenshots). Screenshots use the bundled demo fixture and local mock API.

## Verification

- `npm run build` — TypeScript + Vite production build.
- `cargo test --manifest-path src-tauri/Cargo.toml` — Rust tests for storage, hooks, HTTP, Git, version, file watching and CLI arguments.
- `npm run test:e2e` — 24 file-driven Public API Lab cases (storage → HTTP → history → Git).
- `npm run test:hooks` — 17 hook and assertion scenarios against the real worker and hook pipeline (script → extract → request → assertions), with a local mock server.
- `npm run test:parity` — shared golden cases for the TypeScript and Rust jsonpath, assertions, wire and flow implementations.
- `npm run test:cli` — builds `yame-cli` and drives a temp `YAME_HOME` plus a local HTTP server through tree, request, environment, run, history, move and delete.
- `npm run test:cli:api` — runs the 24 Public API Lab cases through `yame-cli run` against the checked-in fixture.
- `npm run test:docs` — the mechanical half of the doc audit: README index, the five version files plus the website version, and every repo path the docs point at.
- `cargo check` — clean, no warnings.
- The app bundle was built and launched against a fresh `YAME_HOME`; it seeded the
  Playground workspace, initialized Git, made an initial commit, and sent a real
  HTTP request. The webview snapshot pipeline in `src-tauri/src/lib.rs`
  (`YAME_CAPTURE`) works without macOS screen-recording permission.

## Storage layout

```
~/.yame/
  config.yaml                  # theme, language, request defaults, UI state
  workspaces/<slug>/
    .git/                      # one repository per workspace
    workspace.yaml
    .secrets.yaml              # git-ignored
    tree/<folder>/
      folder.yaml              # container meta: id, name, description, order, createdAt
      <folder>/folder.yaml
      <request>.req.yaml
      <flow>.flow.yaml
    environments/<env>.yaml
    history.yaml
```

Everything except `.secrets.yaml` is designed to be committed to Git. Yame initializes a
repository inside each workspace; snapshots and backups never mix workspaces.

## Keyboard

| Shortcut | Action |
| --- | --- |
| `⌘K` | Command palette |
| `⌘↵` | Send request |
| `⌘S` | Save request |
| `⌘T` | New request |
| `⌘W` | Close tab |
| `⌃Tab` / `⌃⇧Tab` | Cycle tabs |
| `⌘1`–`⌘9` | Jump to tab |
| `⇧⌘T` | Reopen closed tab |
| `⇧⌘L` | Toggle appearance |
| `⇧⌘N` | New workspace |
| `⌘,` | Settings |
| `Esc` | Close overlay |

## Docs

- [Architecture](docs/00-architecture.md)
- [Storage](docs/01-storage.md)
- [HTTP engine](docs/02-http-engine.md)
- [Git](docs/03-git.md)
- [Shell & theme](docs/04-shell-theme.md)
- [Sidebar & tree](docs/05-sidebar-tree.md)
- [Tabs & request builder](docs/06-tabs-request.md)
- [Response panel](docs/07-response.md)
- [Settings & environments](docs/08-settings-environments.md)
- [Palette & shortcuts](docs/09-palette-shortcuts.md)
- [QA & acceptance](docs/10-qa-acceptance.md)
- [Public API e2e regression](docs/11-e2e-regression.md)
- [Hooks](docs/12-hooks.md)
- [API import](docs/13-import.md)
- [CLI](docs/14-cli.md)
- [UI design](docs/15-ui-design.md)
- [Flows](docs/16-flow.md)
- [Assertions](docs/17-assertions.md)
- [Release process](docs/18-release.md)
- [Legacy migrations](docs/19-migrations.md)
- [Branches & merges](docs/20-branching.md)
- [Design doc audit](docs/21-doc-audit.md)
- [Built-in help](docs/22-help.md)
- [Test mode](docs/22-test-mode.md)

## Local QA API

```bash
python3 scripts/mock-server.py   # http://127.0.0.1:8787/json
```