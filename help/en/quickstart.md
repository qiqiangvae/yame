# Quick start

Send a request in three steps: create it, fill in the address, send it. Change something and send again — that is a resend.

## Create a request

Right-click a folder in the sidebar → **New request**, or press `⌘T`. A request is just a `*.req.yaml` file inside a folder. Workspaces live under `~/.yame` as plain YAML, so you can manage them with Git or edit them by hand.

## Address and headers

Type a URL in the address bar; the query string is split into Params rows. Headers, params, body and assertions accept `{{variable}}`, and built-in generators work too — for example `X-Request-Id: {{$uuid}}` generates a fresh value on every send.

## Send and resend

Press `⌘↵` to send. Change a param, header or the body and press again; the old response is marked stale but stays around for comparison.

## Next

- **Variables and generators**: how `{{name}}` and `{{$uuid}}` work
- **Hook scripts**: sign requests and add headers before a send
- **Assertions**: flag responses that do not look right
