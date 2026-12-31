//! `yame-cli` — file operations, requests and updates for Yame data.
//!
//! Every command works directly on the same `~/.yame` (or `YAME_HOME`) tree
//! the app uses, through the storage, HTTP, import and Git modules. Node paths
//! are display-name paths such as `Folder/Folder/Request`; a bare name is
//! accepted when it is unique in the workspace.

use crate::flow::FlowRunMode;
use crate::models::*;
use crate::state::AppState;
use crate::suggestions::{self, SuggestionSet, WalkLimit};
use crate::wire::{self, WireOverrides};
use crate::{
    assertions, cookies, curl, flow, git, http, importer, jsonpath, oauth, storage, text_diff,
    update, version,
};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::CString;
use std::io::{Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};
use std::time::{SystemTime, UNIX_EPOCH};

const HELP: &str = "\
yame-cli — operate a Yame data directory

Usage: yame-cli [--home DIR] [--workspace NAME] [--json] <command> [args]
Global options may appear before or after the command.

Global options:
  --home DIR          data root (default $YAME_HOME or ~/.yame)
  --workspace NAME    workspace name, slug or id (default: active)
  --json              machine-readable output

Exit codes:
  0  success
  1  assertion failed
  2  transport failed (connection, DNS, timeout, TLS)
  3  usage error (unknown command or option, missing or invalid argument,
     ambiguous name or path)
  4  data error (invalid patch JSON, unknown patch field, bad assertion,
     duplicate sibling name, `check` found a problem, or --out could not
     write / got a truncated body — do not retry)
  5  write conflict (the file changed on disk after this command read it;
     nothing was written — re-read it, or pass --force to keep your change)
  6  no unique match (req update --ops named an assertion predicate that hit
     zero or several assertions; nothing was written)
  7  HTTP status rejected by --fail-on-http, with no transport or assertion
     failure to report instead
  8  hook failed (error/warn without continueOnError)

Workspaces:
  ws list
  ws current
  ws create <name> [--mark <char>] [--color <hue>]
                                  --mark is 1-2 characters (emoji clusters count as
                                  one); --color is violet, mint, amber, ocean or rose,
                                  or a hex colour #rrggbb (#rgb is expanded); hex is
                                  stored lowercase, and anything else exits 3
  ws use <name|id>
  ws update <name|slug|id> [--name <new>] [--mark <char>] [--color <hue>]
                                  no flags is a usage error (exit 3); --mark with
                                  an empty value clears the mark; --name moves the
                                  workspace directory
  ws rename <old> <new>           same as `ws update <old> --name <new>`
  ws rm <name> --yes              deletes the workspace directory; refuses without --yes
  ws mv <name> <index>            0-based position in `ws list` order (0 = first)

Tree:
  ls [path] [-r]                  list one level, or the whole subtree with -r
  show <path|id>                  print a request, folder or flow (name/path first,
                                  then exact node id)
  folder create <path>            a bare name creates a root-level folder; a sibling
                                  with the same display name is refused (exit 4)
  req create <path> [--method M] [--url U] [--patch <json|@file|->]
             [--curl <curl|@file|->] [--parents] [--dry-run]
                                  writes the request in one step, including any
                                  RequestPatch fields --patch supplies; a field that
                                  --patch and --method/--url both set must agree (exit 4)
                                  --curl parses a whole curl command into method, URL,
                                  headers, body and basic auth; it cannot be mixed with
                                  --patch/--method/--url (exit 3), and an unsupported
                                  curl flag is refused with exit 4 rather than dropped
                                  a sibling with the same display name is refused (exit 4)
                                  --parents creates the missing ancestor folders and names
                                  each on stderr; it is opt-in because a mistyped path
                                  then becomes a new folder instead of an error
                                  --dry-run prints the folders and request it would
                                  create and writes nothing
  req update <path> --patch <json|@file|-> [--force]
                                  replaces the fields the patch names; use --ops to
                                  append/remove list entries instead of resending them
  req update <path> [--method M] [--url U] [--force]
                                  changes just the method and/or URL, leaving every
                                  other field byte-for-byte alone; a method outside
                                  GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS is exit 4,
                                  and a URL containing `?` is exit 3 (put the query
                                  string in params)
  req update <path> --body <text|@file|-> [--body-type T] [--force]
                                  replaces body.raw with the text read verbatim (no
                                  JSON validation, no trimming); - reads stdin,
                                  @file reads a file, @@text is the literal text
                                  after the two @ (so @@- writes a literal -); T is one
                                  of none, json, text, xml, x-www-form-urlencoded,
                                  form-data, binary and defaults to the request's
                                  current type (json when it has none). --body-type
                                  alone switches the type and keeps raw. A form or
                                  binary request refuses --body (exit 4); use
                                  --patch. Not UTF-8 is exit 4: body.raw is text
  req update <path> --ops <json|@file|-> [--force]
                                  incremental: headers/params append|remove, assertions
                                  replace by predicate (a match must hit exactly one)
                                  --method/--url can join --patch or --body (agreeing
                                  values only) but not --ops; --patch, --body and --ops
                                  are mutually exclusive (exit 3); --force writes over
                                  a change another process (the app) made to the same
                                  file instead of exiting 5
  req duplicate <path> [--name NEW]
                                  copy a request next to the original; without --name the copy
                                  is called \"{name} copy\", then \"{name} copy 2\", ...
  mv <path> <parent-path>         a name already used in the target folder is refused (exit 4)
  rm <path>
  rename <path> <new-name>        rename a folder, request or flow; a sibling name
                                  already in use is refused (exit 4)

Checks:
  check [path] [--env NAME]       statically check a request, folder or flow (default: the whole
                                  workspace) and send nothing. Five checks: {{variables}} no
                                  environment or enabled hook supplies, flow steps whose
                                  requestId matches no request, hook requestIds and write
                                  targets that lost their request or variable name, local files
                                  a body references that are not on this machine, and assertion
                                  expressions that do not parse. One finding per line as
                                  <path>:<position>: <problem>; --json prints an array. Exit 0
                                  means none of those five hit — not that a send would succeed.
                                  Exit 4 when something is found; no request is sent, no history
                                  or file is written.

Requests:
run <path>... [--env NAME] [--var KEY=VALUE]... [--header \"K: V\"]... [--param KEY=VALUE]...
             [--timeout MS] [--no-follow-redirects] [--no-cookie-jar]
             [--dry-run] [--show-secrets] [--pick <selector>]... [--fail-on-http[=CODES]]
             [--out <file>] [--no-hooks] [--continue-on-error]
                                  runs this request's pre/post hooks like `flow run`:
                                  oauth, extract, set and delay (global + request, respecting
                                  disabledGlobalHookIds); enabled script/request hooks are
                                  skipped and named on one stderr line
                                  --no-hooks runs no hooks and no oauth token exchange
                                  a folder path expands to every request and flow under it:
                                  sibling requests and flows in tree order (order then name),
                                  subfolders recursed after them. The expansion is named on
                                  stderr and in --json (expandedFrom) before anything is sent.
                                  `run <folder> --dry-run|--pick|--out` is exit 3.
                                  each path writes its own history entry, then a `passed N/M`
                                  line lists the failing paths. By default the batch stops at
                                  the first failure; --continue-on-error runs the rest and still
                                  exits non-zero. Exit code is the first failure's. A flow in an
                                  explicit multi-path list is exit 3 (run one at a time with
                                  `flow run`); flows inside an expanded folder run in place,
                                  with --continue-on-error also passed to their steps. Earlier
                                  versions silently ignored extra paths.
                                  --var overrides a variable for this send only (no env file
                                  changed); the key must exist in the selected environment or be
                                  written by an enabled hook
                                  --header / --param override this send only (no file written) and
                                  outrank the request file and apiKey/oauth injection; a repeat
                                  replaces the earlier one, and a matching param key replaces
                                  every existing value instead of adding a second one
                                  --dry-run previews the resolved request without sending or
                                  writing history, cookies or running hooks; secret variables
                                  are masked by reference (--show-secrets reveals them)
                                  --pick prints only the selected value(s) on stdout, one
                                  JSON literal per line, preceded by the run's status line on
                                  stderr (text output only); selector is `$...` JSONPath over
                                  the body or an assertion left side such as status, duration,
                                  size, contentType, text, header(\"Name\"), json(\"$.path\")
                                  or length(...); it can be repeated to read several fields
                                  from that one send, printed in argument order and prefixed
                                  `selector = ` when there is more than one; exit 4 when any
                                  selector matches nothing (the other lines are still printed)
                                  --fail-on-http makes a rejected status fail the run: bare
                                  means >=500, or give codes such as --fail-on-http=4xx,5xx
                                  (or 404). Exit 7 when only the status failed; transport (2)
                                  and assertion (1) failures keep their own code
                                  --out <file> writes this response's body bytes to <file>
                                  atomically (same bytes as the app's Save); text stdout keeps
                                  only the status/assertion lines and stderr prints
                                  `saved N bytes to <path>`. Single request only; preflight
                                  failure (directory target, missing/unwritable parent) exits 3
                                  before sending; a write failure after the response or a
                                  truncated body exits 4 (do not retry)
  history [--limit N] [--request <path>]
                                  recent sends, newest first; --request keeps only one
                                  request's sends, filtered before --limit applies
  history show <id|last> [--pick <selector>]
  history show --request <path> [--pick <selector>]
                                  the request that was actually sent plus its response;
                                  last = newest entry that still has a snapshot; --request =
                                  that request's newest entry with a snapshot (exit 3 when it
                                  has none, nothing is sent) and cannot be mixed with an id
                                  --pick reads the snapshot's response with the same selector
                                  rules as run --pick, one JSON literal per line (text output
                                  only); exit 4 when nothing matches
  history diff <a> <b>|--request <path> [--only-changed]
                                  what changed between two response bodies; a and b are
                                  ids or `last`; JSON bodies are compared after sorted-key
                                  normalisation; exit 9 when they differ (0 when they are
                                  the same), 4 when a snapshot is missing or binary.
                                  --request compares that request's two newest snapshots
                                  (newest entries that have one), older as a, newer as b,
                                  and replaces the two ids; exit 3 when it has fewer than
                                  two, with `no snapshot for request:` for none and
                                  `need two snapshots for request:` for one. Filters by
                                  request path only, so sends from different environments
                                  or variables are compared too
  history resend <id> [--yes]     re-send the snapshot's wire request as-is; non-GET/HEAD
                                  requires --yes, which prints a redacted summary to stderr
  history clear --yes             drop every history entry and response snapshot

Environments:
  env list [--show-secrets]
  env show <name> [--show-secrets]
  env set <name> KEY=VALUE... [--secret|--no-secret] [--disabled|--enabled]
                                  flags only move the keys you name: without them an existing
                                  variable keeps its secret and enabled state
  env unset <name> KEY...         remove variables by key
  env create <name> [--use]       create an empty environment; --use makes it active
  env rename <name|id> <new>      rename in place
  env duplicate <name|id> [--name NEW]
                                  copy every variable, secret flags included
  env import <name|id> --file <path|->
                                  merge KEY=VALUE lines from a .env file or stdin
  env rm <name> --yes             delete an environment; prints what becomes active
  env use <name|id|null>          set the active environment; null clears it

Auth (OAuth 2.0):
  auth status <path> [--env NAME]             cached token state; never touches the network
  auth token <path> [--env NAME]              print a valid access token (prints only the token)
                                              authorization_code needs a token fetched in the app
                                              token fields default to access_token / refresh_token /
                                              token_type / expires_in; set accessTokenPath etc. in
                                              the request's oauth2 config for other shapes

Cookie Jar:
  cookies ls [--show-secrets]                 list workspace cookies; values masked by default
  cookies rm <name> [--domain D] [--path P]   remove matching cookies
  cookies clear [--domain D]                  remove all cookies (or one domain)

Assertions:
  assert list <path>                          list a request's assertions (numbered)
  assert add <path> --expr E --op OP [--expected V] [--name N]
                                              append one assertion; validates the expression,
                                              the operator and --expected before writing
  assert rm <path> <selector>                 remove by id, exact name or 1-based index
  assert toggle <path> <selector> [--enable|--disable]
                                              flip, or force, the enabled flag
  assert suggest <path> [--env NAME] [--timeout MS] [--depth N] [--limit N]
  assert suggest <path> --from <id|last> [--depth N] [--limit N]
                                              send once (no history entry) and print candidate
                                              assertions; it never writes anything
                                              --from reads a stored snapshot instead of sending
                                              (no request, no network); `last` means the same as
                                              `history show last`. The snapshot may come from an
                                              older environment and predate the current request
                                              definition, so its candidates are not a promise
                                              about the request as it is defined now

Hooks:
  hook ls [<request-path>] [--scope workspace]
                                  request hooks, or the workspace-wide ones with --scope
  hook add [<request-path>] --scope workspace --json <hook|@file|-> | --file <path|->
                                  append one hook; only name and type are required
  hook rm <selector> [<request-path>] [--scope workspace]
  hook toggle <selector> [<request-path>] [--scope workspace] [--enable|--disable]
                                  <selector> is the hook id, its exact name or a 1-based index
                                  a <request-path> means request scope; without one, --scope
                                  workspace is required

Flows:
  flow create <parent>/<name> [--steps id,id]  create a flow; steps are request ids or paths;
                                              a sibling name already in use is exit 4
  flow update <path> --patch <json|@file|->    patch name/steps (JSON FlowPatch)
  flow step add <flow-path> <request> [--index N]
  flow step rm <flow-path> <index>
  flow step mv <flow-path> <from> <to>         steps are numbered from 1; --index appends by default
  flow duplicate <flow-path> [--name NEW]      copy the steps and references into a new flow;
                                              without --name: \"{name} copy\", \"{name} copy 2\", ...
  flow run <path> [--env NAME] [--var KEY=VALUE]... [--header \"K: V\"]... [--param KEY=VALUE]...
           [--timeout MS] [--no-cookie-jar]
           [--continue-on-error] [--from N] [--to N] [--show-response]
           [--fail-on-http[=CODES]]
                                              run steps in order; stops at the first failure unless
                                              --continue-on-error, which keeps going after a failed
                                              assertion (exit code is still 1); --from starts at step N
                                              (1-based), earlier steps are skipped and not sent;
                                              --to stops after step N (1-based), later steps are
                                              skipped and not sent; with both, only that range runs
                                              every hook type runs here: script, oauth, request and
                                              extract, global then request, pre before the send and
                                              post after the response
                                              a failed step always prints its final URL;
                                              --show-response adds its response body with known
                                              secrets (Authorization, Cookie, secret variables)
                                              masked to ******** and the first 8192 bytes kept
                                              (binary responses print only type and size)
                                              --var overrides variables for this run only (no env
                                              file changed) and outranks every hook; each key must
                                              be an enabled variable of the run's environment or be
                                              written by an enabled extract/oauth/set hook of a step
                                              that will run, otherwise exit 3 before anything sends
                                              --header / --param apply to every step's request, with
                                              the same precedence and replace rules as `run`; they
                                              do not reach requests a hook sends on its own
                                              --fail-on-http fails a step whose status is rejected
                                              (bare = >=500, or codes such as --fail-on-http=4xx,5xx);
                                              like a failed assertion it stops the run, or keeps
                                              going with --continue-on-error; exit 7 when it is the
                                              run's only failure

Import and Git:
  import <file>
  git status
  git commit [-m message]

Version centre:
  version changes                 uncommitted changes plus the sensitive-value scan
  version snapshots [--limit N] [--path PATH]
                                  snapshots, newest first (default 30); --path is a
                                  workspace-relative file such as tree/shop/get.req.yaml
  version show <hash> [--path PATH]
                                  entities the snapshot changed against its parent;
                                  --path narrows to one file, tree address or folder
  version diff [<hash>] [--entity ID | --path PATH]
                                  field-level diff of the uncommitted changes, or of one
                                  snapshot against its parent; without --entity or --path
                                  every changed entity is diffed
                                  --path resolves as an existing workspace file, else a
                                  node address, else a folder prefix (boundary on /); an
                                  unknown path exits 3, a path with no changes prints
                                  Nothing to diff and exits 0
  version restore <hash> [--force]
                                  restore the workspace to that snapshot; refuses with exit 4
                                  while the pre-restore auto-save would commit sensitive
                                  values — --force is the same override the app's dialog has

Updates:
  update check
  update download [version asset-name asset-url]
  update install <dmg>
";

/// A CLI failure plus the exit code it maps to. Every command still returns
/// `Result<(), String>` internally; `error.into()` defaults to `Usage`, which
/// is what an unclassified message (a missing path, an unknown name) is.
#[derive(Debug)]
struct CliError {
    message: String,
    code: i32,
    /// Written to stderr as a JSON object in `--json` mode; absent for errors
    /// whose only useful form is the sentence.
    json: Option<serde_json::Value>,
}

impl CliError {
    fn usage(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 3, json: None }
    }

    fn assertion(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 1, json: None }
    }

    fn transport(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 2, json: None }
    }

    /// Exit 7: only `--fail-on-http` made this a failure; nothing below the
    /// HTTP layer went wrong.
    fn http(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 7, json: None }
    }

    fn data(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 4, json: None }
    }

    /// Exit 8: a hook reported `error` or `warn` without `continueOnError`.
    fn hook(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 8, json: None }
    }

    /// Exit 6: an `--ops` assertion predicate hit zero or several assertions,
    /// so there was no single entry to replace.
    fn no_unique_match(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 6, json: None }
    }

    /// Exit 5: the file changed on disk since this command read it, so the
    /// write was refused instead of silently dropping the other edit.
    fn conflict(path: Option<&str>) -> Self {
        let path = path.map(str::to_string);
        let message = match &path {
            Some(path) => format!(
                "{path} was changed by another process (the app or another CLI run); \
                 nothing was written. Read it again with `yame-cli show`, then repeat the change."
            ),
            None => "The data changed on disk after this command read it; nothing was written. \
                     Read it again, then repeat the change."
                .to_string(),
        };
        let json = serde_json::json!({
            "error": "write-conflict",
            "message": message,
            "path": path,
            "hint": "read it again, then repeat the change",
        });
        Self { message, code: 5, json: Some(json) }
    }
}

/// Turns a storage conflict into exit 5 and leaves every other message as the
/// usage error it already was.
impl From<String> for CliError {
    fn from(message: String) -> Self {
        if let Some(text) = message.strip_prefix(storage::OPS_NO_MATCH) {
            return Self::no_unique_match(text);
        }
        if let Some(text) = message.strip_prefix(storage::OPS_INVALID) {
            return Self::data(text);
        }
        if storage::is_write_conflict(&message) {
            return Self::conflict(storage::conflict_path(&message));
        }
        Self::usage(message)
    }
}

impl From<&str> for CliError {
    fn from(message: &str) -> Self {
        Self::from(message.to_string())
    }
}

type CliResult<T> = Result<T, CliError>;

struct Globals {
    home: Option<String>,
    workspace: Option<String>,
    json: bool,
}

enum Parsed {
    Run(Globals, String, Vec<String>),
    Help,
    Version,
}

/// True when the app binary is called as the CLI: either through a `yame-cli`
/// symlink or with a leading `--cli`.
pub fn is_cli_invocation() -> bool {
    let via_name = std::env::args_os()
        .next()
        .and_then(|arg| {
            Path::new(&arg)
                .file_name()
                .map(|name| name.to_string_lossy() == "yame-cli")
        })
        .unwrap_or(false);
    via_name || std::env::args().nth(1).as_deref() == Some("--cli")
}

pub fn run_cli() {
    let json = cli_args().iter().any(|arg| arg == "--json");
    if let Err(error) = run() {
        match (&error.json, json) {
            // `--json` callers parse stderr too; a sentence would force them
            // back to matching text.
            (Some(payload), true) => eprintln!("{}", serde_json::to_string(payload).unwrap_or_default()),
            _ => eprintln!("error: {}", error.message),
        }
        std::process::exit(error.code);
    }
}

fn cli_args() -> Vec<String> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "--cli") {
        args.remove(0);
    }
    args
}

#[tokio::main]
async fn run() -> CliResult<()> {
    let parsed = parse(cli_args())?;
    let (globals, command, mut args) = match parsed {
        Parsed::Help => {
            print!("{HELP}");
            return Ok(());
        }
        Parsed::Version => {
            println!("yame-cli {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Parsed::Run(globals, command, args) => (globals, command, args),
    };

    match command.as_str() {
        "ws" => ws(&globals, &mut args),
        "ls" => ls(&globals, &mut args),
        "show" => show(&globals, &mut args),
        "folder" => create_folder(&globals, &mut args),
        "req" => request_command(&globals, &mut args),
        "mv" => move_node(&globals, &mut args),
        "rm" => remove_node(&globals, &mut args),
        "rename" => rename_command(&globals, &mut args),
        "run" => run_request(&globals, &mut args).await,
        "flow" => flow_command(&globals, &mut args).await,
        "assert" => assert_command(&globals, &mut args).await,
        "hook" => hook_command(&globals, &mut args),
        "check" => check(&globals, &mut args),
        "history" => history(&globals, &mut args).await,
        "env" => env_command(&globals, &mut args),
        "auth" => auth_command(&globals, &mut args).await,
        "cookies" => cookies_command(&globals, &mut args),
        "import" => import_project(&globals, &mut args),
        "git" => git_command(&globals, &mut args).await,
        "version" => version_command(&globals, &mut args),
        "update" => update_command(&globals, &mut args).await,
        other => Err(CliError::usage(format!("Unknown command: {other}\n\n{HELP}"))),
    }
}

/* ------------------------------------------------------------------ */
/* arguments                                                           */
/* ------------------------------------------------------------------ */

/// Global options may appear anywhere: `yame-cli ls --json` is as valid as
/// `yame-cli --json ls`. They are lifted out of argv up front by exact token
/// match, so a subcommand flag of the same name could never be shadowed — none
/// exists today (`--env --timeout --patch --steps --method --url --limit
/// --show-secrets --secret --disabled --domain --path --port --role --scope
/// --file --enable --yes --use --force`).
///
/// `hook add --json '{...}'` is the documented way to pass a hook. A bare
/// `--json` stays the global output switch — a CLI that refuses
/// `yame-cli ls --json` is worse than one that needs `--'` for an object
/// starting with a dash — so the hook form is recognised by the value that
/// follows: a JSON object or array, which no other command takes positionally.
fn split_globals(args: Vec<String>) -> Result<(Globals, Vec<String>), String> {
    let mut globals = Globals {
        home: None,
        workspace: None,
        json: false,
    };
    let mut rest = Vec::with_capacity(args.len());
    let mut iter = args.into_iter().peekable();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--home" => globals.home = Some(next_value(&mut iter, "--home")?),
            "--workspace" => globals.workspace = Some(next_value(&mut iter, "--workspace")?),
            // A `hook` command word only counts before this flag; anything else
            // means the group was already named (`yame-cli --json hook ls`), in
            // which case this is the output switch as usual.
            "--json" => {
                let in_hook_group = rest.iter().any(|item| item == "hook");
                let payload = iter.peek().is_some_and(|value| is_json_payload(value));
                if in_hook_group && payload {
                    rest.push(arg);
                } else {
                    globals.json = true;
                }
            }
            _ => rest.push(arg),
        }
    }
    Ok((globals, rest))
}

/// A token that can only be a JSON value: it opens an object or array and is
/// not a flag. `-` (stdin) stays with the flag that asked for it.
fn is_json_payload(arg: &str) -> bool {
    let head = arg.trim_start();
    (head.starts_with('{') || head.starts_with('[')) && !arg.starts_with('-')
}

fn parse(args: Vec<String>) -> Result<Parsed, String> {
    let (globals, args) = split_globals(args)?;
    let mut iter = args.into_iter();
    let parsed = match iter.next() {
        Some(arg) => match arg.as_str() {
            "-h" | "--help" => Parsed::Help,
            "-V" | "--version" => Parsed::Version,
            other if other.starts_with('-') => {
                return Err(format!("Unknown global option: {other}"))
            }
            other => Parsed::Run(globals, other.to_string(), iter.collect()),
        },
        None => Parsed::Help,
    };
    Ok(parsed)
}

fn next_value(
    iter: &mut impl Iterator<Item = String>,
    flag: &str,
) -> Result<String, String> {
    iter.next()
        .ok_or_else(|| format!("{flag} needs a value"))
}

fn take_value(args: &mut Vec<String>, flag: &str) -> Result<Option<String>, String> {
    if let Some(index) = args.iter().position(|arg| arg == flag) {
        if index + 1 >= args.len() {
            return Err(format!("Option {flag} needs a value"));
        }
        args.remove(index);
        return Ok(Some(args.remove(index)));
    }
    Ok(None)
}

fn take_values(args: &mut Vec<String>, flag: &str) -> Result<Vec<String>, String> {
    let mut values = Vec::new();
    let mut index = 0;
    while index < args.len() {
        if args[index] == flag {
            args.remove(index);
            if index >= args.len() {
                return Err(format!("Option {flag} needs a value"));
            }
            values.push(args.remove(index));
        } else {
            index += 1;
        }
    }
    Ok(values)
}

fn take_switch(args: &mut Vec<String>, flag: &str) -> bool {
    if let Some(index) = args.iter().position(|arg| arg == flag) {
        args.remove(index);
        return true;
    }
    false
}

/// `--fail-on-http` (bare, 5xx) or `--fail-on-http=CODES`. The code list is
/// validated here so a typo exits 3 before anything is sent.
fn take_fail_on_http(args: &mut Vec<String>) -> CliResult<Option<flow::HttpFailPolicy>> {
    const FLAG: &str = "--fail-on-http";
    let Some(index) = args
        .iter()
        .position(|arg| arg == FLAG || arg.starts_with("--fail-on-http="))
    else {
        return Ok(None);
    };
    let token = args.remove(index);
    flow::HttpFailPolicy::parse(token.strip_prefix("--fail-on-http="))
        .map(Some)
        .map_err(CliError::usage)
}

/// `--force` on a write command: keep my change even though another process
/// touched the file since this command read it. Same override as the app's
/// conflict dialog. It is not a global option because `version restore` has
/// its own `--force` with a different meaning, so each write command takes it
/// before `positionals`.
fn take_force(args: &mut Vec<String>) -> bool {
    take_switch(args, "--force")
}

fn positionals(args: Vec<String>) -> Result<Vec<String>, String> {
    if let Some(unknown) = args.iter().find(|arg| arg.starts_with('-') && *arg != "-") {
        return Err(format!("Unknown option: {unknown}"));
    }
    Ok(args)
}

/* ------------------------------------------------------------------ */
/* context                                                             */
/* ------------------------------------------------------------------ */

/// Runs one write with the scope `--force` asks for.
fn with_scope<T>(
    state: &AppState,
    force: bool,
    write: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let scope = if force {
        crate::state::WriteScope::Force
    } else {
        crate::state::WriteScope::Strict
    };
    state.set_write_scope(scope);
    let result = write();
    state.set_write_scope(crate::state::WriteScope::Strict);
    result
}

fn open_state(globals: &Globals) -> AppState {
    if let Some(home) = &globals.home {
        std::env::set_var("YAME_HOME", home);
    }
    AppState::new()
}

fn open(globals: &Globals) -> Result<(AppState, Bootstrap), String> {
    let state = open_state(globals);
    let boot = storage::bootstrap(&state)?;
    Ok((state, boot))
}

fn workspace(
    globals: &Globals,
    state: &AppState,
    boot: &Bootstrap,
) -> Result<WorkspaceData, String> {
    let Some(selector) = &globals.workspace else {
        return boot
            .active_workspace
            .clone()
            .ok_or_else(|| "No workspace yet; run `yame-cli ws create <name>`".into());
    };
    let meta = find_workspace(boot, selector)?;
    if boot
        .active_workspace
        .as_ref()
        .is_some_and(|data| data.workspace.id == meta.id)
    {
        return Ok(boot.active_workspace.clone().expect("checked above"));
    }
    storage::load_workspace(state, &meta.id)
}

fn find_workspace<'a>(boot: &'a Bootstrap, selector: &str) -> Result<&'a WorkspaceMeta, String> {
    boot.workspaces
        .iter()
        .find(|item| item.name == selector || item.slug == selector || item.id == selector)
        .ok_or_else(|| format!("Workspace not found: {selector}"))
}

/* ------------------------------------------------------------------ */
/* workspace + tree                                                    */
/* ------------------------------------------------------------------ */

fn ws(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(
            "Usage: yame-cli ws list|current|create <name> [--mark <char>] [--color <hue>]|use <name|id>|update <name|id> [--name <new>] [--mark <char>] [--color <hue>]|rename <old> <new>|rm <name> --yes|mv <name> <index>"
                .into(),
        );
    }
    // The action is read before `positionals` so subcommands can own flags of
    // their own (`ws rm --yes`, `ws update --mark`).
    let action = args.remove(0);
    match action.as_str() {
        "rename" => ws_rename(globals, args),
        "update" => ws_update(globals, args),
        "create" => ws_create(globals, args),
        "rm" => ws_rm(globals, args),
        "mv" => ws_mv(globals, args),
        other => ws_simple(globals, other, args),
    }
}

fn ws_simple(globals: &Globals, action: &str, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let name = match rest.as_slice() {
        [] => None,
        [name] => Some(name.as_str()),
        _ => return Err(CliError::usage(format!("Usage: yame-cli ws {action} <name>"))),
    };
    let (state, boot) = open(globals)?;
    match action {
        "list" => {
            if globals.json {
                return print_json(&boot.workspaces);
            }
            print_workspace_list(&boot);
            Ok(())
        }
        "current" => {
            let meta = match &globals.workspace {
                Some(selector) => find_workspace(&boot, selector)?,
                None => boot
                    .workspaces
                    .iter()
                    .find(|item| boot.config.active_workspace_id.as_deref() == Some(item.id.as_str()))
                    .ok_or("No active workspace")?,
            };
            if globals.json {
                print_json(meta)
            } else {
                println!("{} {}", meta.name, meta.id);
                Ok(())
            }
        }
        "use" => {
            let name = name.ok_or("Usage: yame-cli ws use <name|id>")?;
            let meta = find_workspace(&boot, name)?;
            let meta = storage::set_active_workspace(&state, &meta.id)?;
            if globals.json {
                print_json(&meta)
            } else {
                println!("Active workspace: {}", meta.name);
                Ok(())
            }
        }
        other => Err(CliError::usage(format!("Unknown ws action: {other}"))),
    }
}

fn print_workspace_list(boot: &Bootstrap) {
    for item in &boot.workspaces {
        let active = boot
            .config
            .active_workspace_id
            .as_deref()
            .is_some_and(|id| id == item.id);
        // The mark sits between the name and the id so a fixed-width name
        // column still lines up when nothing is marked.
        println!(
            "{} {:<24} {:<4} {}",
            if active { "*" } else { " " },
            item.name,
            item.mark,
            item.id
        );
    }
}

/// `--mark` and `--color` are accepted by both `ws create` and `ws update`;
/// `--mark ""` clears the mark because an empty value after the flag is the
/// only way to ask for "no mark".
fn take_style_flags(args: &mut Vec<String>) -> CliResult<(Option<String>, Option<String>)> {
    let mark = take_value(args, "--mark")?;
    let color = take_value(args, "--color")?;
    Ok((mark, color))
}

fn ws_create(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let (mark, color) = take_style_flags(args)?;
    let rest = positionals(std::mem::take(args))?;
    let [name] = rest.as_slice() else {
        return Err(CliError::usage(
            "Usage: yame-cli ws create <name> [--mark <char>] [--color <hue|#rrggbb>]",
        ));
    };
    let state = open_state(globals);
    let mut meta = storage::create_workspace(&state, name)?;
    if mark.is_some() || color.is_some() {
        meta = storage::update_workspace_style(
            &state,
            &meta.id,
            mark.as_deref(),
            color.as_deref(),
        )?;
    }
    if globals.json {
        return print_json(&meta);
    }
    println!("{} {}", meta.name, meta.id);
    Ok(())
}

/// One update path for every way a workspace's identity can change: `ws
/// update`, and `ws rename`, which is kept because it is what existing scripts
/// call.
fn ws_update(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let new_name = take_value(args, "--name")?;
    let (mark, color) = take_style_flags(args)?;
    let rest = positionals(std::mem::take(args))?;
    let [selector] = rest.as_slice() else {
        return Err(CliError::usage(
            "Usage: yame-cli ws update <name|slug|id> [--name <new>] [--mark <char>] [--color <hue|#rrggbb>]",
        ));
    };
    if new_name.is_none() && mark.is_none() && color.is_none() {
        return Err(CliError::usage(
            "Usage: yame-cli ws update <name|slug|id> [--name <new>] [--mark <char>] [--color <hue|#rrggbb>]\n\
             Nothing to change: pass at least one of --name, --mark, --color",
        ));
    }
    let (state, boot) = open(globals)?;
    let meta = find_workspace(&boot, selector)?;
    let id = meta.id.clone();
    let before = meta.name.clone();
    // Renaming moves the directory, styling writes workspace.yaml; both go
    // through storage so the CLI never duplicates the slug rules.
    if let Some(name) = new_name.as_deref() {
        storage::rename_workspace(&state, &id, name)?;
    }
    let updated = storage::update_workspace_style(
        &state,
        &id,
        mark.as_deref(),
        color.as_deref(),
    )?;
    if globals.json {
        return print_json(&updated);
    }
    if updated.name != before {
        println!("Renamed workspace {} to {} ({})", before, updated.name, id);
    }
    println!(
        "Updated workspace {} · mark {} · color {}",
        updated.name,
        if updated.mark.is_empty() { "(none)" } else { updated.mark.as_str() },
        updated.color
    );
    Ok(())
}

fn ws_rename(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [old, new] = rest.as_slice() else {
        return Err("Usage: yame-cli ws rename <old> <new>".into());
    };
    let (state, boot) = open(globals)?;
    let meta = find_workspace(&boot, old)?;
    let renamed = storage::rename_workspace(&state, &meta.id, new)?;
    if globals.json {
        return print_json(&renamed);
    }
    println!(
        "Renamed workspace {} to {} ({})",
        meta.name, renamed.name, renamed.id
    );
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceDeletedOutput {
    deleted: bool,
    name: String,
    id: String,
    /// Workspace that became active because the deleted one was active.
    active_workspace_id: Option<String>,
}

fn ws_rm_refusal(name: &str, slug: &str, root: &Path) -> String {
    format!(
        "Refusing to delete workspace \"{name}\": this removes {} and every collection, \
         environment and history file inside it; re-run with --yes to confirm",
        root.join("workspaces").join(slug).display()
    )
}

fn ws_rm(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let yes = take_switch(args, "--yes");
    let rest = positionals(std::mem::take(args))?;
    let [name] = rest.as_slice() else {
        return Err("Usage: yame-cli ws rm <name> --yes".into());
    };
    let (state, boot) = open(globals)?;
    let meta = find_workspace(&boot, name)?;
    confirm_destructive(yes, || ws_rm_refusal(&meta.name, &meta.slug, &state.root))?;
    let was_active = boot.config.active_workspace_id.as_deref() == Some(meta.id.as_str());
    // The "last workspace" rule belongs to storage; do not re-implement it here.
    storage::delete_workspace(&state, &meta.id)?;
    let after = storage::bootstrap(&state)?;
    let active = if was_active {
        after.config.active_workspace_id.clone()
    } else {
        None
    };
    if globals.json {
        return print_json(&WorkspaceDeletedOutput {
            deleted: true,
            name: meta.name.clone(),
            id: meta.id.clone(),
            active_workspace_id: active,
        });
    }
    println!("Deleted workspace {} ({})", meta.name, meta.id);
    if let Some(active) = &active {
        let switched = after
            .workspaces
            .iter()
            .find(|item| &item.id == active)
            .map(|item| item.name.clone())
            .unwrap_or_else(|| active.clone());
        println!("Active workspace is now {switched}");
    }
    Ok(())
}

/// `move_workspace` counts from 0 in `ws list` order and clamps anything past
/// the end to the last slot. Negative positions are rejected here: `ws mv X -1`
/// reading as "first" would be a surprise, and `positionals` would reject the
/// leading dash anyway.
fn ws_index(raw: &str, count: usize) -> CliResult<usize> {
    let index: i64 = raw.parse().map_err(|_| {
        CliError::usage(format!(
            "Invalid index: {raw}. Positions are 0-based numbers in `ws list` order \
             (0 = first of {count} workspace(s))"
        ))
    })?;
    if index < 0 {
        return Err(CliError::usage(format!(
            "Invalid index: {raw}. Positions start at 0; there are {count} workspace(s)"
        )));
    }
    Ok(index as usize)
}

fn ws_mv(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [name, index] = rest.as_slice() else {
        return Err("Usage: yame-cli ws mv <name> <index>".into());
    };
    let (state, boot) = open(globals)?;
    let meta = find_workspace(&boot, name)?;
    let target = ws_index(index, boot.workspaces.len())?;
    storage::move_workspace(&state, &meta.id, target as i64)?;
    let after = storage::bootstrap(&state)?;
    if globals.json {
        return print_json(&after.workspaces);
    }
    let landed = after
        .workspaces
        .iter()
        .position(|item| item.id == meta.id)
        .unwrap_or(target);
    println!("Moved workspace {} to position {landed}", meta.name);
    print_workspace_list(&after);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NodeSummary {
    #[serde(rename = "type")]
    node_type: String,
    name: String,
    path: String,
    id: String,
    method: Option<String>,
    url: Option<String>,
}

fn summarize(path: &str, node: &TreeNode) -> NodeSummary {
    match node {
        TreeNode::Folder(item) => NodeSummary {
            node_type: "folder".into(),
            name: item.name.clone(),
            path: path.into(),
            id: item.id.clone(),
            method: None,
            url: None,
        },
        TreeNode::Request(item) => NodeSummary {
            node_type: "request".into(),
            name: item.name.clone(),
            path: path.into(),
            id: item.id.clone(),
            method: Some(item.method.clone()),
            url: Some(item.url.clone()),
        },
        TreeNode::Flow(item) => NodeSummary {
            node_type: "flow".into(),
            name: item.name.clone(),
            path: path.into(),
            id: item.id.clone(),
            method: None,
            url: None,
        },
    }
}

fn node_name(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder(item) => &item.name,
        TreeNode::Request(item) => &item.name,
        TreeNode::Flow(item) => &item.name,
    }
}

fn node_id(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder(item) => &item.id,
        TreeNode::Request(item) => &item.id,
        TreeNode::Flow(item) => &item.id,
    }
}

fn node_rel_path(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder(item) => &item.rel_path,
        TreeNode::Request(item) => &item.rel_path,
        TreeNode::Flow(item) => &item.rel_path,
    }
}

fn children(node: &TreeNode) -> Option<&[TreeNode]> {
    match node {
        TreeNode::Folder(item) => Some(&item.children),
        TreeNode::Request(_) | TreeNode::Flow(_) => None,
    }
}

fn walk<'a>(nodes: &'a [TreeNode], prefix: &str, out: &mut Vec<(String, &'a TreeNode)>) {
    for node in nodes {
        let path = if prefix.is_empty() {
            node_name(node).to_string()
        } else {
            format!("{prefix}/{}", node_name(node))
        };
        out.push((path.clone(), node));
        if let Some(nodes) = children(node) {
            walk(nodes, &path, out);
        }
    }
}

fn all_nodes(data: &WorkspaceData) -> Vec<(String, &TreeNode)> {
    let mut out = Vec::new();
    walk(&data.tree, "", &mut out);
    out
}

fn resolve<'a>(
    data: &'a WorkspaceData,
    path: &str,
) -> Result<(String, &'a TreeNode), CliError> {
    let nodes = all_nodes(data);
    let matches: Vec<(String, &TreeNode)> = nodes
        .iter()
        .filter(|(candidate, node)| {
            if path.contains('/') {
                candidate == path
            } else {
                node_name(node) == path
            }
        })
        .map(|(candidate, node)| (candidate.clone(), *node))
        .collect();
    match matches.len() {
        0 => nodes
            .iter()
            .find(|(_, node)| node_id(node) == path)
            .map(|(candidate, node)| (candidate.clone(), *node))
            .ok_or_else(|| CliError::usage(format!("Node not found: {path}"))),
        1 => Ok(matches.into_iter().next().expect("one match")),
        _ => {
            let candidates: Vec<_> = matches
                .iter()
                .map(|(candidate, node)| format!("{candidate} ({})", node_id(node)))
                .collect();
            Err(CliError::usage(format!(
                "Ambiguous name: {path}. Use a full path or id: {}",
                candidates.join(", ")
            )))
        }
    }
}

/// Refuses landing a node on a display path a sibling already uses. `ignore_id`
/// lets a node keep or repeat its own path (`rename A A`, moving within the
/// same parent).
fn reject_existing_target(
    data: &WorkspaceData,
    target_path: &str,
    ignore_id: Option<&str>,
) -> CliResult<()> {
    let Some((_, existing)) = all_nodes(data).into_iter().find(|(candidate, node)| {
        candidate == target_path && Some(node_id(node)) != ignore_id
    }) else {
        return Ok(());
    };
    let hint = match existing {
        TreeNode::Folder(_) => "",
        TreeNode::Request(_) => " or use req duplicate",
        TreeNode::Flow(_) => " or use flow duplicate",
    };
    Err(CliError::data(format!(
        "already exists: {target_path} ({}); rename it first{hint}",
        node_id(existing)
    )))
}

/// Display names among the siblings of a node addressed by its resolved path.
fn sibling_names(data: &WorkspaceData, resolved_path: &str) -> Vec<String> {
    let parent = resolved_path.rsplit_once('/').map(|(parent, _)| parent);
    all_nodes(data)
        .into_iter()
        .filter(|(path, _)| {
            let rest = match parent {
                Some(parent) => path
                    .strip_prefix(parent)
                    .and_then(|rest| rest.strip_prefix('/')),
                None => Some(path.as_str()),
            };
            rest.is_some_and(|rest| !rest.contains('/'))
        })
        .map(|(_, node)| node_name(node).to_string())
        .collect()
}

/// Matches the app's copy naming: `{name} copy`, then `{name} copy 2`, 3, ...
fn copy_node_name(source: &str, taken: &[String]) -> String {
    let first = format!("{source} copy");
    if !taken.iter().any(|name| name == &first) {
        return first;
    }
    let mut n = 2;
    loop {
        let candidate = format!("{source} copy {n}");
        if !taken.iter().any(|name| name == &candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn split_parent(path: &str) -> Result<(&str, &str), String> {
    path.rsplit_once('/')
        .ok_or_else(|| format!("Use a full path with a parent: {path}"))
}

/* ------------------------------------------------------------------ */
/* commands                                                            */
/* ------------------------------------------------------------------ */

fn ls(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let mut recursive = take_switch(args, "--recursive");
    recursive |= take_switch(args, "-r");
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().map(String::as_str);
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let listed: Vec<(String, &TreeNode)> = match path {
        None if recursive => all_nodes(&data),
        None => data
            .tree
            .iter()
            .map(|node| (node_name(node).to_string(), node))
            .collect(),
        Some(path) => {
            let (resolved, node) = resolve(&data, path)?;
            let Some(children) = children(node) else {
                return Err(CliError::usage(format!("{resolved} is a request, not a container")));
            };
            if recursive {
                let mut out = Vec::new();
                walk(children, &resolved, &mut out);
                out
            } else {
                children
                    .iter()
                    .map(|child| (format!("{resolved}/{}", node_name(child)), child))
                    .collect()
            }
        }
    };
    if globals.json {
        let summaries: Vec<_> = listed
            .iter()
            .map(|(path, node)| summarize(path, node))
            .collect();
        return print_json(&summaries);
    }
    for (path, node) in listed {
        let (kind, suffix) = match node {
            TreeNode::Folder(_) => ("dir", String::new()),
            TreeNode::Request(item) => ("req", format!("  {} {}", item.method, item.url)),
            TreeNode::Flow(item) => ("flow", format!("  {} steps", item.steps.len())),
        };
        println!("{kind:<4} {path}{suffix}");
    }
    Ok(())
}

fn show(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli show <path>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    if globals.json {
        return print_json(node);
    }
    print!("{}", serde_yaml::to_string(node).map_err(|e| e.to_string())?);
    Ok(())
}

/// `folder create <path>`: a bare name means the workspace root, which is a
/// container like any other.
fn create_folder(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [action, path] = rest.as_slice() else {
        return Err("Usage: yame-cli folder create <path>".into());
    };
    if action.as_str() != "create" {
        return Err(CliError::usage(format!("Unknown folder action: {action}")));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (parent_id, name, parent_path) = match split_parent(path) {
        Ok((parent, name)) => {
            let (resolved, parent) = resolve(&data, parent)?;
            (Some(node_id(parent).to_string()), name.to_string(), resolved)
        }
        // No parent segment: the workspace root is the parent.
        Err(_) => (None, path.clone(), String::new()),
    };
    let target = if parent_path.is_empty() {
        name.clone()
    } else {
        format!("{parent_path}/{name}")
    };
    reject_existing_target(&data, &target, None)?;
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id,
            node_type: "folder".into(),
            name,
        },
    )?;
    print_node(globals, &node)
}

fn request_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli req create|update|duplicate <path>".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "create" => req_create(globals, args),
        "update" => req_update(globals, args),
        "duplicate" => req_duplicate(globals, args),
        other => Err(CliError::usage(format!("Unknown req action: {other}"))),
    }
}

fn req_create(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    const USAGE: &str =
        "Usage: yame-cli req create <path> [--method M] [--url U] [--patch <json|@file|-> | --curl <curl|@file|->] [--parents] [--dry-run]";
    let method = take_value(args, "--method")?;
    let url = take_value(args, "--url")?;
    let patch_source = take_value(args, "--patch")?;
    let curl_source = take_value(args, "--curl")?;
    let with_parents = take_switch(args, "--parents");
    let dry_run = take_switch(args, "--dry-run");
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or(USAGE)?;

    // A curl command is a whole request, so it cannot be mixed with the other
    // ways of shaping one.
    if curl_source.is_some() {
        let clash = if patch_source.is_some() {
            Some("--patch")
        } else if method.is_some() {
            Some("--method")
        } else if url.is_some() {
            Some("--url")
        } else {
            None
        };
        if let Some(clash) = clash {
            return Err(CliError::usage(format!(
                "--curl cannot be combined with {clash}; the curl command already sets the whole request"
            )));
        }
    }
    let method = method.map(normalize_method).transpose()?;

    // The whole patch is read and validated before anything touches the disk,
    // so a bad field leaves no half-built folder tree behind.
    let mut patch: RequestPatch = match &patch_source {
        Some(source) => {
            let raw = read_patch(source)?;
            parse_patch(&raw, false)?
        }
        None => RequestPatch::default(),
    };
    if let Some(source) = &curl_source {
        let raw = read_patch(source)?;
        let parsed = curl::parse_curl(&raw).map_err(curl_cli_error)?;
        patch.method = Some(normalize_method(parsed.method)?);
        patch.url = Some(parsed.url);
        patch.headers = Some(parsed.headers);
        patch.body = Some(parsed.body);
        patch.auth = Some(parsed.auth);
    }
    merge_patch_flag(&mut patch.method, method, "method")?;
    merge_patch_flag(&mut patch.url, url, "url")?;

    let (parent, name) = match (split_parent(path), with_parents) {
        (Ok((parent, name)), _) => (Some(parent), name),
        // --parents puts a bare name at the root, where no ancestor is missing.
        (Err(_), true) => (None, path.as_str()),
        (Err(error), false) => return Err(error.into()),
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (parent_id, parent_path, created) = match parent {
        Some(parent) if with_parents => resolve_parent_creating(&state, &data, parent, dry_run)?,
        Some(parent) => {
            let (resolved, node) = resolve(&data, parent)?;
            (Some(node_id(node).to_string()), resolved, Vec::new())
        }
        None => (None, String::new(), Vec::new()),
    };
    let target = if parent_path.is_empty() {
        name.to_string()
    } else {
        format!("{parent_path}/{name}")
    };
    reject_existing_target(&data, &target, None)?;
    if dry_run {
        return print_create_dry_run(
            globals,
            &target,
            &created,
            patch.method.as_deref().unwrap_or("GET"),
            patch.url.as_deref().unwrap_or(""),
            patch.headers.as_ref().map_or(0, Vec::len),
            patch
                .body
                .as_ref()
                .map_or("none", |body| body.body_type.as_str()),
        );
    }
    let parent_id = match parent_id {
        Some(id) => id,
        None => return Err(CliError::usage(format!("Invalid path: {path}"))),
    };
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id: Some(parent_id),
            node_type: "request".into(),
            name: name.to_string(),
        },
    )?;
    if patch_source.is_some()
        || curl_source.is_some()
        || patch.method.is_some()
        || patch.url.is_some()
    {
        let (rel_path, id) = (node_rel_path(&node).to_string(), node_id(&node).to_string());
        let node =
            storage::update_request_with_hint(&state, &data.workspace.id, &id, Some(&rel_path), patch)?;
        return print_node(globals, &node);
    }
    print_node(globals, &node)
}

/// `--method`/`--url` and the same field inside `--patch` must not disagree;
/// one of them silently winning would hide the other.
fn merge_patch_flag(
    field: &mut Option<String>,
    flag: Option<String>,
    name: &str,
) -> CliResult<()> {
    match (field.take(), flag) {
        (Some(from_patch), Some(from_flag)) if from_patch != from_flag => Err(CliError::data(
            format!("--{name} {from_flag} conflicts with --patch {name} {from_patch}; keep one"),
        )),
        (from_patch, from_flag) => {
            *field = from_patch.or(from_flag);
            Ok(())
        }
    }
}

/// The methods the app can pick. Anything else would be stored but sent as GET,
/// so a typo is a data error rather than a request that quietly changes shape.
fn normalize_method(method: String) -> CliResult<String> {
    let normalized = method.trim().to_ascii_uppercase();
    if matches!(
        normalized.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"
    ) {
        return Ok(normalized);
    }
    Err(CliError::data(format!(
        "Unknown method {method}; use GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS"
    )))
}

/// A curl the parser refuses is bad input, not a usage slip: exit 4 names the
/// flag and lists what is understood, because dropping an unknown flag would
/// quietly build a different request.
fn curl_cli_error(error: curl::CurlError) -> CliError {
    let arg = error.arg.unwrap_or_default();
    let message = match error.code {
        curl::CurlErrorCode::Empty => "Nothing to parse: pass a curl command".to_string(),
        curl::CurlErrorCode::UnterminatedQuote => "A quote is not closed".to_string(),
        curl::CurlErrorCode::UnknownFlag => format!(
            "Unsupported curl flag {arg}; supported: -X/--request, -H/--header, -d/--data, --data-raw, --data-binary, --data-urlencode, -u/--user, -b/--cookie, --compressed, --. Build the request yourself with --patch instead"
        ),
        curl::CurlErrorCode::MissingValue => format!("{arg} has no value"),
        curl::CurlErrorCode::MissingUrl => "No URL in the curl command".to_string(),
        curl::CurlErrorCode::MultipleUrls => {
            format!("Paste one URL at a time (extra: {arg})")
        }
    };
    CliError::data(format!("Invalid curl command: {message}"))
}

/// `--parents`: walks a parent path one segment at a time and creates each
/// missing folder in order. Only exact display-name matches count — a typo
/// becomes a new folder, which is why the caller must opt in. Folders created
/// on the way are named on stderr as they happen, so a mid-way failure says
/// what already exists. Returns the last folder's id and path (id is absent
/// for a dry run whose whole path is new) plus the created display paths.
fn resolve_parent_creating(
    state: &AppState,
    data: &WorkspaceData,
    parent: &str,
    dry_run: bool,
) -> CliResult<(Option<String>, String, Vec<String>)> {
    let mut parent_id: Option<String> = None;
    let mut prefix = String::new();
    let mut created = Vec::new();
    let mut level: Option<&[TreeNode]> = Some(&data.tree);
    for segment in parent.split('/') {
        if segment.trim().is_empty() {
            return Err(CliError::usage(format!("Invalid path: {parent}")));
        }
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(segment);
        let existing = match level {
            Some(nodes) => sibling(nodes, segment, &prefix)?,
            // A folder this command just created has no children yet.
            None => None,
        };
        match existing {
            Some(TreeNode::Folder(folder)) => {
                parent_id = Some(folder.id.clone());
                level = Some(&folder.children);
            }
            Some(_) => {
                return Err(CliError::usage(format!("{prefix} is not a folder")));
            }
            None => {
                created.push(prefix.clone());
                level = None;
                if !dry_run {
                    let node = storage::create_node(
                        state,
                        CreateNodeInput {
                            workspace_id: data.workspace.id.clone(),
                            parent_id: parent_id.clone(),
                            node_type: "folder".into(),
                            name: segment.to_string(),
                        },
                    )?;
                    eprintln!("created folder {prefix}");
                    parent_id = Some(node_id(&node).to_string());
                }
            }
        }
    }
    Ok((parent_id, prefix, created))
}

/// Exact display-name match among one container's children. Sibling display
/// names are not unique, and two matches are as ambiguous as `resolve` treats
/// them.
fn sibling<'a>(nodes: &'a [TreeNode], name: &str, prefix: &str) -> CliResult<Option<&'a TreeNode>> {
    let mut matches = nodes.iter().filter(|node| node_name(node) == name);
    let first = matches.next();
    if matches.next().is_some() {
        return Err(CliError::usage(format!(
            "Ambiguous name: {prefix}. More than one node shares it; rename one of them."
        )));
    }
    Ok(first)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatePreview<'a> {
    folders: &'a [String],
    path: &'a str,
    method: &'a str,
    url: &'a str,
    headers: usize,
    body: &'a str,
}

fn print_create_dry_run(
    globals: &Globals,
    path: &str,
    folders: &[String],
    method: &str,
    url: &str,
    headers: usize,
    body: &str,
) -> CliResult<()> {
    if globals.json {
        return print_json(&CreatePreview { folders, path, method, url, headers, body });
    }
    for folder in folders {
        println!("dry-run: create folder {folder}");
    }
    let url = if url.is_empty() { "-" } else { url };
    println!(
        "dry-run: create request {path}: {method} {url} (headers {headers}, body {body})"
    );
    Ok(())
}

enum RequestEditArg {
    Patch(RequestPatch),
    Ops(RequestOps),
}

fn req_update(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    const USAGE: &str = "Usage: yame-cli req update <path> --patch <json|@file|-> | --ops <json|@file|-> | --body <text|@file|-> [--body-type T] | --method M | --url U [--force]";
    let method = take_value(args, "--method")?;
    let url = take_value(args, "--url")?;
    let patch_source = take_value(args, "--patch")?;
    let ops_source = take_value(args, "--ops")?;
    let body_source = take_value(args, "--body")?;
    let body_type = take_value(args, "--body-type")?;
    let body_edit = body_source.is_some() || body_type.is_some();
    // `--ops` edits one list at a time; a patch or a single named field is a
    // different edit shape, so mixing them is a usage error rather than a merge.
    if ops_source.is_some()
        && (patch_source.is_some() || method.is_some() || url.is_some() || body_edit)
    {
        return Err(CliError::usage(
            "Use either --ops or --patch/--method/--url/--body, not both",
        ));
    }
    // `--body` is itself a patch of one field; a patch document that also
    // carries a body would make "which one wins" a question.
    if patch_source.is_some() && body_edit {
        return Err(CliError::usage(
            "Use either --patch or --body/--body-type, not both",
        ));
    }
    let body_type = body_type.map(|value| body_type_arg(&value)).transpose()?;
    let method = method.map(normalize_method).transpose()?;
    // A named flag is itself a writable field, so a patch carrying only the
    // read-only node fields still has something to change.
    let flag_writes = method.is_some() || url.is_some();
    if let Some(url) = &url {
        // wire.rs appends params after the URL verbatim, so an inline query
        // string would end up doubled instead of parsed.
        if url.contains('?') {
            return Err(CliError::usage(
                "--url must not contain '?'; put the query string in params instead",
            ));
        }
    }
    let edit = match patch_source {
        Some(source) => {
            let raw = read_patch(&source)?;
let mut patch: RequestPatch = parse_patch(&raw, !flag_writes)?;
            merge_patch_flag(&mut patch.method, method.clone(), "method")?;
            merge_patch_flag(&mut patch.url, url.clone(), "url")?;
            Some(RequestEditArg::Patch(patch))
        }
        None if body_edit => None,
        None if method.is_some() || url.is_some() => Some(RequestEditArg::Patch(RequestPatch {
            method: method.clone(),
            url: url.clone(),
            ..Default::default()
        })),
        None => match ops_source {
            Some(source) => {
                let raw = read_patch(&source)?;
                let ops: RequestOps = serde_json::from_str(&raw)
                    .map_err(|e| CliError::data(format!("Invalid ops JSON: {e}")))?;
                Some(RequestEditArg::Ops(ops))
            }
            None => return Err(USAGE.into()),
        },
    };
    let force = take_force(args);
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or(USAGE)?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!("{path} is not a request")));
    };
    // A body edit patches the body field against the request's current body,
    // so it is built after the request is resolved.
    let edit = match edit {
        Some(edit) => edit,
        None => RequestEditArg::Patch(RequestPatch {
            method,
            url,
            body: Some(body_patch(
                &request.body,
                body_source.as_deref(),
                body_type.as_deref(),
            )?),
            ..Default::default()
        }),
    };
    let updated = with_scope(&state, force, || match &edit {
        RequestEditArg::Patch(patch) => storage::update_request_with_hint(
            &state,
            &data.workspace.id,
            &request.id,
            Some(&request.rel_path),
            patch.clone(),
        ),
        RequestEditArg::Ops(ops) => storage::update_request_ops_with_hint(
            &state,
            &data.workspace.id,
            &request.id,
            Some(&request.rel_path),
            ops.clone(),
        ),
    })?;
    print_node(globals, &updated)
}

/// Copy a request next to the original. `--name` is what the copy is called;
/// without it the copy gets the app's next free name (`{name} copy`, then
/// `{name} copy 2`, 3, ...), so duplicating twice never makes duplicates.
fn req_duplicate(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let name = take_value(args, "--name")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli req duplicate <path> [--name NEW]")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (resolved, node) = resolve(&data, path)?;
    let copy_name = name.unwrap_or_else(|| {
        copy_node_name(node_name(node), &sibling_names(&data, &resolved))
    });
    let copy = storage::duplicate_request(
        &state,
        &data.workspace.id,
        node_id(node),
        &copy_name,
    )?;
    print_node(globals, &copy)
}

/// Fields `show --json` emits that name a node rather than its content. A
/// patch may carry them unchanged: they are dropped instead of written, so a
/// node can be read, edited and fed back without projecting it first.
const READ_ONLY_PATCH_FIELDS: &[&str] = &["type", "id", "order", "createdAt", "relPath"];

/// Parses a patch after dropping the read-only node fields, naming them on
/// stderr so a field that never reaches disk is not silently lost. Anything
/// else unknown still fails by name in serde. An update must name a writable
/// field, so a patch carrying only read-only fields is exit 4, not a no-op.
fn parse_patch<T: serde::de::DeserializeOwned>(raw: &str, must_write: bool) -> CliResult<T> {
    let mut value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|e| CliError::data(format!("Invalid patch JSON: {e}")))?;
    let ignored: Vec<&str> = match value.as_object_mut() {
        Some(object) => READ_ONLY_PATCH_FIELDS
            .iter()
            .copied()
            .filter(|field| object.remove(*field).is_some())
            .collect(),
        None => Vec::new(),
    };
    if !ignored.is_empty() {
        eprintln!("已忽略只读字段：{}", ignored.join(", "));
    }
    if must_write
        && !ignored.is_empty()
        && value.as_object().is_some_and(|object| object.is_empty())
    {
        return Err(CliError::data(format!(
            "patch 只有只读字段（{}），没有可写字段；未写盘",
            ignored.join(", ")
        )));
    }
    serde_json::from_value(value)
        .map_err(|e| CliError::data(format!("Invalid patch JSON: {e}")))
}

fn read_patch(source: &str) -> Result<String, String> {
    match source {
        "-" => {
            let mut raw = String::new();
            std::io::stdin()
                .read_to_string(&mut raw)
                .map_err(|e| format!("Could not read stdin: {e}"))?;
            Ok(raw)
        }
        value if value.starts_with('@') => std::fs::read_to_string(&value[1..])
            .map_err(|e| format!("Could not read {}: {e}", &value[1..])),
        value => Ok(value.to_string()),
    }
}

/// `--body-type` takes exactly the types the app's body tab offers.
fn body_type_arg(value: &str) -> CliResult<String> {
    let normalized = value.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "none" | "json" | "text" | "xml" | "x-www-form-urlencoded" | "form-data"
        | "binary" => Ok(normalized),
        _ => Err(CliError::data(format!(
            "Unknown body type {value}; use none, json, text, xml, x-www-form-urlencoded, form-data or binary"
        ))),
    }
}

/// The body a `--body` / `--body-type` edit writes. Only `type` and `raw`
/// change: form fields and the binary file path stay as they are. The content
/// is stored verbatim and is never checked against the type.
fn body_patch(
    current: &RequestBody,
    source: Option<&str>,
    body_type: Option<&str>,
) -> CliResult<RequestBody> {
    let current_type = current.body_type.trim().to_ascii_lowercase();
    if source.is_some()
        && matches!(
            current_type.as_str(),
            "x-www-form-urlencoded" | "form-data" | "binary"
        )
    {
        return Err(CliError::data(format!(
            "The request body type {current_type} stores form fields or a file, not raw text; use --patch"
        )));
    }
    let raw = match source {
        Some(source) => read_body_text(source)?,
        None => current.raw.clone(),
    };
    let body_type = match body_type {
        Some(body_type) => body_type.to_string(),
        // A request with no body gets json; any type that cannot hold raw text
        // was refused above, so the rest keep their own type.
        None if matches!(current_type.as_str(), "json" | "text" | "xml") => {
            current.body_type.clone()
        }
        None => "json".into(),
    };
    Ok(RequestBody {
        body_type,
        raw,
        ..current.clone()
    })
}

/// Reads `--body` content as text: literal, `@file`, or `-` for stdin. `@@text`
/// is the literal `text` after the two `@`, which is how a body that itself
/// starts with `@` (or is exactly `-`) gets written: `@@-` is `-`, `@@@x` is
/// `@x`, `@@` is empty. `@-` still names a file called `-`. Bytes are kept
/// verbatim; input that is not UTF-8 is refused instead of replacing characters.
fn read_body_text(source: &str) -> CliResult<String> {
    let bytes = if source == "-" {
        let mut bytes = Vec::new();
        std::io::stdin()
            .read_to_end(&mut bytes)
            .map_err(|e| CliError::data(format!("Could not read stdin: {e}")))?;
        bytes
    } else if let Some(literal) = source.strip_prefix("@@") {
        literal.as_bytes().to_vec()
    } else if let Some(file) = source.strip_prefix('@') {
        std::fs::read(file).map_err(|e| {
            if file == "-" {
                CliError::data(format!(
                    "Could not read @- as the file -: {e}; use a single - for stdin or @@- for the literal text"
                ))
            } else {
                CliError::data(format!("Could not read {file}: {e}"))
            }
        })?
    } else {
        source.as_bytes().to_vec()
    };
    String::from_utf8(bytes)
        .map_err(|_| CliError::data("body.raw holds text only; the input is not valid UTF-8"))
}

/// Pseudo-path for the workspace root in `mv`; every other path names a folder.
const ROOT_PATH: &str = "/";

fn move_node(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, parent] = rest.as_slice() else {
        return Err("Usage: yame-cli mv <path> <parent-path|/>".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let (resolved_parent, parent_id) = if parent == ROOT_PATH {
        (ROOT_PATH.to_string(), None)
    } else {
        let (resolved, parent_node) = resolve(&data, parent)?;
        (resolved, Some(node_id(parent_node).to_string()))
    };
    let target = if parent == ROOT_PATH {
        node_name(node).to_string()
    } else {
        format!("{resolved_parent}/{}", node_name(node))
    };
    reject_existing_target(&data, &target, Some(node_id(node)))?;
    storage::move_node(
        &state,
        MoveNodeInput {
            workspace_id: data.workspace.id.clone(),
            node_id: node_id(node).to_string(),
            parent_id,
            index: None,
        },
    )?;
    if globals.json {
        return print_json(&MoveNodeOutput {
            moved: true,
            path: path.to_string(),
            parent: resolved_parent,
        });
    }
    println!("Moved {path} into {parent}");
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MoveNodeOutput {
    moved: bool,
    path: String,
    parent: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeleteNodeOutput {
    deleted: bool,
    path: String,
    #[serde(rename = "type")]
    node_type: String,
}

fn remove_node(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli rm <path>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let node_type = node_kind(node).to_string();
    storage::delete_node(&state, &data.workspace.id, node_id(node))?;
    if globals.json {
        return print_json(&DeleteNodeOutput {
            deleted: true,
            path: path.to_string(),
            node_type,
        });
    }
    println!("Deleted {path}");
    Ok(())
}

/// Rename any node: folders, requests and flows all go through
/// `storage::rename_node`, which also renames the file or directory behind it.
/// A name already used by a sibling is refused before anything is written.
fn rename_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, name] = rest.as_slice() else {
        return Err("Usage: yame-cli rename <path> <new-name>".into());
    };
    if name.trim().is_empty() {
        return Err(CliError::usage("The new name cannot be empty"));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (resolved, node) = resolve(&data, path)?;
    let target = match resolved.rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{name}"),
        None => name.clone(),
    };
    reject_existing_target(&data, &target, Some(node_id(node)))?;
    let old_name = node_name(node).to_string();
    let kind = node_kind(node);
    let renamed = storage::rename_node(&state, &data.workspace.id, node_id(node), name)?;
    if globals.json {
        return print_json(&renamed);
    }
    println!(
        "Renamed {kind} {old_name} to {} ({})",
        node_name(&renamed),
        node_id(&renamed)
    );
    Ok(())
}

/// Options every sending command shares: `run`, `flow run` and `assert suggest`.
#[derive(Clone)]
struct SendOptions {
    env_name: Option<String>,
    vars: BTreeMap<String, String>,
    overrides: WireOverrides,
}

impl SendOptions {
    /// Lifts `--env`, `--var`, `--header`, `--param`, `--timeout`,
    /// `--no-follow-redirects` and `--no-cookie-jar` out of `args`.
    fn take(args: &mut Vec<String>) -> CliResult<Self> {
        let env_name = take_value(args, "--env")?;
        let vars = parse_vars(take_values(args, "--var")?)?;
        let headers = parse_header_overrides(take_values(args, "--header")?)?;
        let params = parse_param_overrides(take_values(args, "--param")?)?;
        let timeout = take_value(args, "--timeout")?
            .map(|value| value.parse::<u64>().map_err(|_| "Invalid --timeout"))
            .transpose()?;
        let no_redirects = take_switch(args, "--no-follow-redirects");
        let no_cookie_jar = take_switch(args, "--no-cookie-jar");
        Ok(Self {
            env_name,
            vars,
            overrides: WireOverrides {
                timeout_ms: timeout,
                follow_redirects: no_redirects.then_some(false),
                use_cookie_jar: no_cookie_jar.then_some(false),
                headers,
                params,
                ..Default::default()
            },
        })
    }
}

/// `--header "Name: value"`, later repeats of the same name winning. A name
/// is case-insensitive, matching how the header is matched on the wire.
fn parse_header_overrides(values: Vec<String>) -> CliResult<Vec<(String, String)>> {
    let mut overrides: Vec<(String, String)> = Vec::new();
    for raw in values {
        let Some((name, value)) = raw.split_once(':') else {
            return Err(CliError::usage(format!(
                "Invalid --header {raw:?}: expected \"NAME: VALUE\""
            )));
        };
        let name = name.trim();
        if name.is_empty() {
            return Err(CliError::usage(format!(
                "Invalid --header {raw:?}: the name cannot be empty"
            )));
        }
        let pair = (name.to_string(), value.trim().to_string());
        match overrides
            .iter_mut()
            .find(|(existing, _)| existing.eq_ignore_ascii_case(name))
        {
            Some(existing) => *existing = pair,
            None => overrides.push(pair),
        }
    }
    Ok(overrides)
}

/// `--param KEY=VALUE`, later repeats of the same key winning.
fn parse_param_overrides(values: Vec<String>) -> CliResult<Vec<(String, String)>> {
    let mut overrides: Vec<(String, String)> = Vec::new();
    for raw in values {
        let Some((key, value)) = raw.split_once('=') else {
            return Err(CliError::usage(format!(
                "Invalid --param {raw:?}: expected KEY=VALUE"
            )));
        };
        let key = key.trim();
        if key.is_empty() {
            return Err(CliError::usage(format!(
                "Invalid --param {raw:?}: the key cannot be empty"
            )));
        }
        let pair = (key.to_string(), value.to_string());
        match overrides.iter_mut().find(|(existing, _)| existing == key) {
            Some(existing) => *existing = pair,
            None => overrides.push(pair),
        }
    }
    Ok(overrides)
}

fn parse_vars(values: Vec<String>) -> CliResult<BTreeMap<String, String>> {
    let mut vars = BTreeMap::new();
    for raw in values {
        let Some((key, value)) = raw.split_once('=') else {
            return Err(CliError::usage(format!(
                "Invalid --var {raw:?}: expected KEY=VALUE"
            )));
        };
        let key = key.trim();
        if key.is_empty() {
            return Err(CliError::usage(format!(
                "Invalid --var {raw:?}: the key cannot be empty"
            )));
        }
        vars.insert(key.to_string(), value.to_string());
    }
    Ok(vars)
}

/// Rejects a `--var` key the environment does not define and no enabled hook
/// writes, so a typo cannot silently resolve to nothing.
fn validate_var_keys(
    data: &WorkspaceData,
    env: Option<&Environment>,
    request: &RequestNode,
    vars: &BTreeMap<String, String>,
) -> CliResult<()> {
    if vars.is_empty() {
        return Ok(());
    }
    let mut allowed: HashSet<String> = env
        .into_iter()
        .flat_map(|environment| environment.variables.iter())
        .filter(|variable| !variable.key.is_empty())
        .map(|variable| variable.key.clone())
        .collect();
    for hook in flow::applicable_hooks(data, request) {
        flow::collect_hook_keys(hook, &mut allowed, false);
    }
    flow::check_var_keys(vars, &allowed).map_err(CliError::from)
}

fn secret_var_keys(
    env: Option<&Environment>,
    data: &WorkspaceData,
    request: &RequestNode,
) -> HashSet<String> {
    let mut keys: HashSet<String> = env
        .into_iter()
        .flat_map(|environment| environment.variables.iter())
        .filter(|variable| variable.secret && !variable.key.is_empty())
        .map(|variable| variable.key.clone())
        .collect();
    for hook in flow::applicable_hooks(data, request) {
        flow::collect_hook_keys(hook, &mut keys, true);
    }
    keys
}

fn mask_secret_values(input: &mut SendRequestInput, values: &[String]) {
    fn mask(text: &mut String, values: &[String]) {
        for value in values {
            if !value.is_empty() && text.contains(value.as_str()) {
                *text = text.replace(value.as_str(), MASKED_SECRET);
            }
        }
    }
    mask(&mut input.url, values);
    for header in &mut input.headers {
        mask(&mut header.key, values);
        mask(&mut header.value, values);
    }
    if let Some(raw) = &mut input.body.raw {
        mask(raw, values);
    }
    for field in &mut input.body.form {
        mask(&mut field.key, values);
        mask(&mut field.value, values);
    }
}

/// Which hook behavior this send uses.
#[derive(Clone, Copy)]
enum SendHooks {
    /// `assert suggest` keeps its historical oauth-pre-only behavior.
    Suggest,
    /// `run`: every pre/post hook, exactly as a flow step runs them;
    /// `--no-hooks` skips all hooks and oauth token exchange.
    Run { no_hooks: bool },
}

/// What a single send produced. `snapshot` is the request as it actually went
/// out (hooks applied, variables resolved, oauth token applied) and is only
/// kept for history. `variables` is the final in-memory set (hook writes and
/// `--var` overrides) that assertions read after post hooks. `hooks` is the
/// `flow run` hook shape, in execution order.
struct SentResponse {
    response: HttpResponse,
    snapshot: SendRequestInput,
    variables: HashMap<String, String>,
    hook_failure: Option<flow::HookFailure>,
    hooks: Vec<FlowHookRun>,
}

/// Interpolates `{{variables}}`, merges params and injects static auth
/// (Bearer, Basic, API key) into the wire request. OAuth tokens are not minted
/// here; callers pass one in `overrides.oauth_token`.
fn resolve_send_input(
    state: &AppState,
    request: &RequestNode,
    variables: &std::collections::HashMap<String, String>,
    overrides: WireOverrides,
) -> CliResult<SendRequestInput> {
    let (input, missing) = wire::build_send_input_with_variables(
        request,
        variables,
        &state.config(),
        &request.id,
        overrides,
    )?;
    if !missing.is_empty() {
        eprintln!("unresolved variables: {}", missing.join(", "));
    }
    Ok(input)
}

/// Sends one request the way `run` does — the active or `--env` environment,
/// pre hooks, then `Request`, including its `disabledGlobalHookIds`, and post
/// hooks after the response. History is the caller's business: `assert suggest`
/// must not append one.
async fn send_request(
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    options: SendOptions,
    hooks: SendHooks,
) -> CliResult<SentResponse> {
    let SendOptions {
        env_name,
        vars,
        mut overrides,
    } = options;
    let env = environment_for(data, env_name.as_deref())?;
    validate_var_keys(data, env, request, &vars)?;
    let mut variables = wire::env_variables(env);
    let scope = crate::cookies::CookieScope::Workspace(data.workspace.id.clone());
    let mut draft = request.clone();
    let mut hook_failure = None;
    let mut hook_runs = Vec::new();
    // Seeded like a flow step, so a script re-setting an environment secret
    // keeps it secret.
    let mut secret_keys = flow::secret_variable_keys(env);

    match hooks {
        SendHooks::Suggest => {
            let mut secret_keys = HashSet::new();
            let phase = flow::run_hook_phase(
                state,
                &scope,
                data,
                request,
                "pre",
                &mut variables,
                &mut secret_keys,
                &mut draft,
                None,
                overrides.clone(),
                &BTreeMap::new(),
                Some(flow::SUGGEST_HOOK_TYPES),
            )
            .await;
            if let Some(failure) = phase.failure {
                return Err(failure.raw_message().into());
            }
            for (key, value) in &vars {
                variables.insert(key.clone(), value.clone());
            }
        }
        SendHooks::Run { no_hooks } => {
            for (key, value) in &vars {
                variables.insert(key.clone(), value.clone());
            }
            if !no_hooks {
                let phase = flow::run_hook_phase(
                    state,
                    &scope,
                    data,
                    request,
                    "pre",
                    &mut variables,
                    &mut secret_keys,
                    &mut draft,
                    None,
                    overrides.clone(),
                    &vars,
                    None,
                )
                .await;
                hook_runs.extend(phase.runs);
                if let Some(failure) = phase.failure {
                    return Err(CliError::hook(failure.run_message()));
                }
            }
        }
    }

    if !matches!(hooks, SendHooks::Run { no_hooks: true })
        && draft.auth.auth_type == "oauth2"
    {
        overrides.oauth_token = crate::oauth::ensure_token_for_auth(
            state,
            &data.workspace.id,
            &draft.auth,
            &variables,
        )
        .await?;
    }
    // Hooks may have rewritten method, URL, headers or body: send the draft.
    let input = resolve_send_input(state, &draft, &variables, overrides.clone())?;
    let mask_keys = if vars.is_empty() {
        HashSet::new()
    } else {
        secret_var_keys(env, data, request)
    };
    let secret_overrides: Vec<String> = vars
        .iter()
        .filter(|(key, _)| mask_keys.contains(*key))
        .map(|(_, value)| value.clone())
        .filter(|value| !value.is_empty())
        .collect();
    let snapshot = if secret_overrides.is_empty() {
        input.clone()
    } else {
        let masked_variables: HashMap<String, String> = variables
            .iter()
            .map(|(key, value)| {
                if mask_keys.contains(key) && vars.contains_key(key) {
                    (key.clone(), MASKED_SECRET.to_string())
                } else {
                    (key.clone(), value.clone())
                }
            })
            .collect();
        match wire::build_send_input_with_variables(
            &draft,
            &masked_variables,
            &state.config(),
            &request.id,
            overrides.clone(),
        ) {
            Ok((masked, _)) => masked,
            Err(_) => {
                let mut fallback = input.clone();
                mask_secret_values(&mut fallback, &secret_overrides);
                fallback
            }
        }
    };
    let response = http::execute(state, scope.clone(), input).await;
    if matches!(hooks, SendHooks::Run { no_hooks: false }) && response.error.is_none() {
        let phase = flow::run_hook_phase(
            state,
            &scope,
            data,
            request,
            "post",
            &mut variables,
            &mut secret_keys,
            &mut draft,
            Some(&response),
            overrides,
            &vars,
            None,
        )
        .await;
        hook_runs.extend(phase.runs);
        hook_failure = phase.failure;
    }
    Ok(SentResponse {
        response,
        snapshot,
        variables,
        hook_failure,
        hooks: hook_runs,
    })
}

/// Variables for a dry-run preview. Secret variables resolve to the mask at
/// every `{{name}}` reference; values are never replaced globally in the output.
fn dry_run_variables(
    env: Option<&Environment>,
    show_secrets: bool,
) -> std::collections::HashMap<String, String> {
    let mut variables = wire::env_variables(env);
    if !show_secrets {
        for variable in env.into_iter().flat_map(|env| env.variables.iter()) {
            if variable.secret && variable.enabled && !variable.key.is_empty() {
                variables.insert(variable.key.clone(), MASKED_SECRET.into());
            }
        }
    }
    variables
}

fn references_secret(text: &str, secret_keys: &[&str]) -> bool {
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else { break };
        if secret_keys.contains(&after[..end].trim()) {
            return true;
        }
        rest = &after[end + 2..];
    }
    false
}

/// Whether a real `run` would invoke oauth pre-hooks or exchange a token — the
/// work `--dry-run` skips, leaving `Authorization` potentially missing.
fn has_oauth_work(data: &WorkspaceData, request: &RequestNode) -> bool {
    if request.auth.auth_type == "oauth2" {
        return true;
    }
    let disabled = &request.disabled_global_hook_ids;
    let globals = data
        .hooks
        .iter()
        .filter(|hook| {
            hook.hook_type == "oauth" && hook.timing == "pre" && !disabled.contains(&hook.id)
        });
    let locals = request
        .hooks
        .iter()
        .filter(|hook| hook.hook_type == "oauth" && hook.timing == "pre");
    globals.chain(locals).any(|hook| hook.enabled)
}

/// Prints the resolved wire request without sending, writing history, touching
/// the cookie jar or running hooks.
fn dry_run_request(
    globals: &Globals,
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    options: SendOptions,
    show_secrets: bool,
) -> CliResult<()> {
    let input = preview_send_input(state, data, request, options, show_secrets)?;
    if globals.json {
        return print_json(&input);
    }
    print_dry_run(&input);
    Ok(())
}

fn preview_token(token: &str, show_secrets: bool) -> String {
    if show_secrets {
        token.to_string()
    } else {
        MASKED_SECRET.to_string()
    }
}

fn iso_from_ms(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64)
        .map(|value| value.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_else(|| ms.to_string())
}

/// Resolves the request `run --dry-run` would send and warns about everything
/// the preview skips, without printing the request itself.
fn preview_send_input(
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    options: SendOptions,
    show_secrets: bool,
) -> CliResult<SendRequestInput> {
    let SendOptions {
        env_name,
        vars,
        mut overrides,
    } = options;
    let env = environment_for(data, env_name.as_deref())?;
    validate_var_keys(data, env, request, &vars)?;
    let mut variables = dry_run_variables(env, show_secrets);
    // Reuse a valid cached token the way a real send would (no refresh, no
    // request), so the preview shows Authorization instead of a false negative.
    let mut oauth_hit_expiry: Option<Option<u64>> = None;
    if has_oauth_work(data, request) {
        let disabled = &request.disabled_global_hook_ids;
        let globals = data.hooks.iter().filter(|hook| {
            hook.hook_type == "oauth" && hook.timing == "pre" && !disabled.contains(&hook.id)
        });
        let locals = request
            .hooks
            .iter()
            .filter(|hook| hook.hook_type == "oauth" && hook.timing == "pre");
        for hook in globals.chain(locals).filter(|hook| hook.enabled) {
            let input =
                oauth::request_input_for_hook(&data.workspace.id, &hook.oauth2, &variables);
            let Ok(Some(token)) = oauth::peek_cached_token(state, &input) else {
                continue;
            };
            oauth_hit_expiry = Some(token.expires_at);
            let variable = hook.variable.trim();
            if !variable.is_empty() {
                variables.insert(
                    variable.to_string(),
                    preview_token(&token.access_token, show_secrets),
                );
            }
        }
    }
    if !vars.is_empty() {
        let secret_keys = secret_var_keys(env, data, request);
        for (key, value) in &vars {
            let value = if !show_secrets && secret_keys.contains(key) {
                MASKED_SECRET.to_string()
            } else {
                value.clone()
            };
            variables.insert(key.clone(), value);
        }
    }
    if request.auth.auth_type == "oauth2" {
        let input =
            oauth::request_input_for_auth(&data.workspace.id, &request.auth, &variables);
        if let Ok(Some(token)) = oauth::peek_cached_token(state, &input) {
            oauth_hit_expiry = Some(token.expires_at);
            overrides.oauth_token = Some(preview_token(&token.access_token, show_secrets));
        }
    }
    if has_oauth_work(data, request) {
        match oauth_hit_expiry {
            Some(expiry) => {
                let expires = expiry
                    .map(iso_from_ms)
                    .unwrap_or_else(|| "no explicit expiry".into());
                eprintln!(
                    "dry-run: using cached token, expires at {expires}; a real send may refresh it or get a 401"
                );
            }
            None => eprintln!(
                "dry-run: no usable cached token; a real send would exchange/refresh one"
            ),
        }
    }
    if !show_secrets {
        if let Some(env) = env {
            let secret_keys: Vec<&str> = env
                .variables
                .iter()
                .filter(|variable| variable.secret && variable.enabled && !variable.key.is_empty())
                .map(|variable| variable.key.as_str())
                .collect();
            if request.auth.auth_type == "basic"
                && (references_secret(&request.auth.username, &secret_keys)
                    || references_secret(&request.auth.password, &secret_keys))
            {
                eprintln!(
                    "dry-run: Basic auth is base64-derived and not covered by variable masking; its Authorization header encodes the masks (use --show-secrets for the real value)"
                );
            }
        }
    }
    if show_secrets {
        eprintln!("dry-run: --show-secrets prints secret variable values in plain text");
    }
    resolve_send_input(state, request, &variables, overrides)
}

fn print_dry_run(input: &SendRequestInput) {
    println!("{} {}", input.method, input.url);
    for header in &input.headers {
        println!("{}: {}", header.key, header.value);
    }
    let body = match input.body.kind.trim().to_ascii_lowercase().as_str() {
        "" | "none" => None,
        "json" | "text" | "xml" => input.body.raw.clone().filter(|raw| !raw.is_empty()),
        "x-www-form-urlencoded" | "form-data" => {
            let lines: Vec<String> = input
                .body
                .form
                .iter()
                .filter(|field| field.enabled)
                .map(|field| {
                    if field.field_type.eq_ignore_ascii_case("file") {
                        format!("{}: @{}", field.key, field.file_path.as_deref().unwrap_or(""))
                    } else {
                        format!("{}={}", field.key, field.value)
                    }
                })
                .collect();
            (!lines.is_empty()).then(|| lines.join("\n"))
        }
        "binary" => Some(format!(
            "[binary file: {}]",
            input.body.file_path.as_deref().unwrap_or("")
        )),
        _ => input.body.raw.clone(),
    };
    if let Some(body) = body {
        println!("\n{body}");
    }
}

async fn run_request(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let dry_run = take_switch(args, "--dry-run");
    let no_hooks = take_switch(args, "--no-hooks");
    let show_secrets = take_switch(args, "--show-secrets");
    let continue_on_error = take_switch(args, "--continue-on-error");
    if show_secrets && !dry_run {
        return Err(CliError::usage(
            "--show-secrets is only valid with --dry-run",
        ));
    }
    let picks: Vec<Pick> = take_values(args, "--pick")?
        .into_iter()
        .map(|raw| parse_pick_selector(&raw).map(|selector| Pick { raw, selector }))
        .collect::<CliResult<_>>()?;
    if !picks.is_empty() && globals.json {
        return Err(CliError::usage(
            "--pick only applies to text output; drop --json",
        ));
    }
    if dry_run && !picks.is_empty() {
        return Err(CliError::usage(
            "--pick prints a sent response; drop --dry-run",
        ));
    }
    let out = take_value(args, "--out")?;
    if out.is_some() && dry_run {
        return Err(CliError::usage(
            "--out writes a sent response; drop --dry-run",
        ));
    }
    let fail_on_http = take_fail_on_http(args)?;
    let options = SendOptions::take(args)?;
    let rest = positionals(std::mem::take(args))?;
    if rest.is_empty() {
        return Err("Usage: yame-cli run <path> [<path>...]".into());
    }
    if out.is_some() && rest.len() > 1 {
        return Err(CliError::usage(
            "--out saves one response body; run one path at a time with it",
        ));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let mut entries: Vec<(String, &TreeNode)> = Vec::new();
    let mut expanded_from: Vec<String> = Vec::new();
    for path in &rest {
        let (resolved, node) = resolve(&data, path)?;
        let TreeNode::Folder(folder) = node else {
            if rest.len() > 1 && matches!(node, TreeNode::Flow(_)) {
                return Err(CliError::usage(format!(
                    "{resolved} is a flow: run one flow at a time with `flow run`"
                )));
            }
            entries.push((resolved, node));
            continue;
        };
        if out.is_some() {
            return Err(CliError::usage(format!(
                "--out writes one response body, not a folder: {resolved}"
            )));
        }
        if !picks.is_empty() {
            return Err(CliError::usage(format!(
                "--pick reads one response, not a folder: {resolved}"
            )));
        }
        if dry_run {
            return Err(CliError::usage(format!(
                "--dry-run previews one request, not a folder: {resolved}"
            )));
        }
        expand_folder(folder, &resolved, &mut entries);
        expanded_from.push(resolved);
    }
    if rest.len() == 1 && expanded_from.is_empty() {
        let (path, node) = entries.into_iter().next().expect("one path resolves to one node");
        return run_one(
            globals,
            &state,
            &data,
            &path,
            node,
            options,
            dry_run,
            no_hooks,
            show_secrets,
            &picks,
            out.as_deref(),
            fail_on_http.as_ref(),
        )
        .await;
    }
    if entries.is_empty() {
        if globals.json {
            return print_json(&BatchRunOutput {
                passed: 0,
                total: 0,
                runs: Vec::new(),
                expanded_from: Some(&expanded_from),
            });
        }
        println!("nothing to run");
        return Ok(());
    }
    if !expanded_from.is_empty() {
        eprintln!(
            "running {} entries from {}",
            entries.len(),
            expanded_from.join(", ")
        );
    }
    run_batch(
        globals,
        &state,
        &data,
        &entries,
        options,
        dry_run,
        no_hooks,
        show_secrets,
        &picks,
        fail_on_http.as_ref(),
        continue_on_error,
        (!expanded_from.is_empty()).then_some(expanded_from.as_slice()),
    )
    .await
}

/// Folder leaves first in tree order (storage sorts siblings by order then
/// name), every subfolder recursed after them.
fn expand_folder<'a>(folder: &'a FolderNode, prefix: &str, out: &mut Vec<(String, &'a TreeNode)>) {
    for node in &folder.children {
        if !matches!(node, TreeNode::Folder(_)) {
            out.push((format!("{prefix}/{}", node_name(node)), node));
        }
    }
    for node in &folder.children {
        if let TreeNode::Folder(child) = node {
            expand_folder(child, &format!("{prefix}/{}", child.name), out);
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_one(
    globals: &Globals,
    state: &AppState,
    data: &WorkspaceData,
    path: &str,
    node: &TreeNode,
    options: SendOptions,
    dry_run: bool,
    no_hooks: bool,
    show_secrets: bool,
    picks: &[Pick],
    out: Option<&str>,
    fail_on_http: Option<&flow::HttpFailPolicy>,
) -> CliResult<()> {
    if let TreeNode::Flow(flow) = node {
        if out.is_some() {
            return Err(CliError::usage(
                "--out only applies to a single request, not a flow",
            ));
        }
        if dry_run {
            return Err(CliError::usage(
                "--dry-run only previews a request, not a flow",
            ));
        }
        if no_hooks {
            return Err(CliError::usage(
                "--no-hooks only applies to a request, not a flow",
            ));
        }
        if !picks.is_empty() {
            return Err(CliError::usage(
                "--pick only applies to a single request, not a flow",
            ));
        }
        return print_flow_run(
            globals,
            state,
            data,
            flow,
            options.env_name.as_deref(),
            &options.vars,
            options.overrides,
            FlowRunMode::Stop,
            0,
            None,
            false,
            fail_on_http,
        )
        .await;
    }
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!("{path} is not a request or flow")));
    };
    if dry_run {
        return dry_run_request(globals, state, data, request, options, show_secrets);
    }
    if let Some(target) = out {
        preflight_out(target)?;
    }
    let run = send_and_record(state, data, request, options, no_hooks).await?;
    let picked = (!picks.is_empty()).then(|| Picked::read(&run.response, picks));
    print_request_run(
        globals,
        &run.response,
        &run.assertion_runs,
        &run.hooks,
        picked.as_ref(),
        out.is_none(),
    )?;
    if let Some(target) = out {
        // A transport failure has no response body to save: the old file stays
        // untouched and no new one is created.
        if run.response.error.is_none() {
            let bytes = response_body_bytes(&run.response)?;
            write_out_file(target, &bytes).map_err(|reason| {
                CliError::data(format!(
                    "could not save response body to {target}: {reason} — do not retry"
                ))
            })?;
            eprintln!("saved {} bytes to {target}", bytes.len());
            if run.response.truncated {
                eprintln!(
                    "response truncated at 10 MB: saved only the truncated body ({} bytes) to {target}",
                    bytes.len()
                );
            }
        }
    }
    let http = http_failure(path, fail_on_http, &run.response);
    let truncated = out.is_some() && run.response.truncated;
    match (request_run_error(&run, picked.as_ref()), http) {
        // A transport or assertion failure keeps its own code; the HTTP note
        // goes on its own stderr line so no existing failure is swallowed.
        (Some(mut error), Some(note)) => {
            error.message = format!("{}\n{note}", error.message);
            Err(error)
        }
        (Some(error), None) => Err(error),
        // A truncated body is not a successful delivery, even though the
        // partial bytes were written: do not retry blindly.
        (None, http_note) if truncated => {
            let target = out.unwrap_or_default();
            let mut message = format!(
                "response was truncated at 10 MB; {target} holds only the truncated body — do not retry"
            );
            if let Some(note) = http_note {
                message = format!("{message}\n{note}");
            }
            Err(CliError::data(message))
        }
        (None, Some(note)) => Err(CliError::http(note)),
        (None, None) => Ok(()),
    }
}

/// Preflight for `--out`: fail with exit 3 before anything is sent when the
/// write cannot succeed, so a request with side effects is not spent.
/// shortcut: POSIX `access` checks real-uid permissions only (no ACL nuance);
/// macOS/POSIX only.
fn preflight_out(path: &str) -> CliResult<()> {
    if path.is_empty() {
        return Err(CliError::usage("--out needs a file path"));
    }
    let target = Path::new(path);
    if std::fs::symlink_metadata(target).is_ok_and(|meta| meta.is_dir()) {
        return Err(CliError::usage(format!(
            "--out {path}: target is a directory"
        )));
    }
    let parent = out_parent(target);
    let meta = std::fs::metadata(parent).map_err(|error| {
        CliError::usage(format!(
            "--out {path}: parent directory {} is unusable: {error}",
            parent.display()
        ))
    })?;
    if !meta.is_dir() {
        return Err(CliError::usage(format!(
            "--out {path}: parent {} is not a directory",
            parent.display()
        )));
    }
    let c_parent = CString::new(parent.as_os_str().as_bytes()).map_err(|_| {
        CliError::usage(format!("--out {path}: parent path contains NUL"))
    })?;
    if unsafe { libc::access(c_parent.as_ptr(), libc::W_OK) } != 0 {
        return Err(CliError::usage(format!(
            "--out {path}: parent directory {} is not writable: {}",
            parent.display(),
            std::io::Error::last_os_error()
        )));
    }
    Ok(())
}

fn out_parent(target: &Path) -> &Path {
    target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

/// Same bytes the app's Save writes: bodyText as UTF-8 when present, otherwise
/// bodyBase64 decoded. Empty when the response has neither.
fn response_body_bytes(response: &HttpResponse) -> CliResult<Vec<u8>> {
    use base64::Engine as _;
    if let Some(text) = &response.body_text {
        return Ok(text.as_bytes().to_vec());
    }
    if let Some(encoded) = &response.body_base64 {
        return base64::engine::general_purpose::STANDARD
            .decode(encoded.trim())
            .map_err(|error| {
                CliError::data(format!("response bodyBase64 is not valid base64: {error}"))
            });
    }
    Ok(Vec::new())
}

/// Writes into a same-directory fixed-length temp name and renames over the
/// target: atomic visibility on the same local filesystem, no fsync promise,
/// and a symlink target is replaced rather than followed.
fn write_out_file(path: &str, bytes: &[u8]) -> Result<(), String> {
    let target = Path::new(path);
    let parent = out_parent(target);
    let temp = parent.join(format!(
        ".yame-out-{}-{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&temp)?;
        file.write_all(bytes)?;
        drop(file);
        std::fs::rename(&temp, target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|error| error.to_string())
}

/// The stderr sentence for a status `--fail-on-http` rejects. A transport error
/// never counts: it is already reported as exit 2.
fn http_failure(
    path: &str,
    policy: Option<&flow::HttpFailPolicy>,
    response: &HttpResponse,
) -> Option<String> {
    let policy = policy?;
    if response.error.is_some() || !policy.matches(response.status) {
        return None;
    }
    Some(format!("HTTP {}: {path} (--fail-on-http)", response.status))
}

/// Sends one resolved request, evaluates its assertions and writes its history
/// entry. Printing is left to the caller so a batch can choose the output shape.
async fn send_and_record(
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    options: SendOptions,
    no_hooks: bool,
) -> CliResult<SentRun> {
    let env = environment_for(data, options.env_name.as_deref())?;
    let environment_name = Some(env.map(|environment| environment.name.clone()));
    let SentResponse {
        response,
        snapshot,
        variables,
        hook_failure,
        hooks,
    } = send_request(state, data, request, options, SendHooks::Run { no_hooks }).await?;
    let assertion_runs = if response.error.is_none() {
        assertions::evaluate_all(&request.assertions, &response, &variables)
    } else {
        Vec::new()
    };
    storage::record_send(
        state,
        &data.workspace.id,
        &snapshot,
        &response,
        Some(request.name.clone()),
        environment_name,
    )?;
    Ok(SentRun {
        response,
        assertion_runs,
        hook_failure,
        hooks,
    })
}

struct SentRun {
    response: HttpResponse,
    assertion_runs: Vec<AssertionRun>,
    hook_failure: Option<flow::HookFailure>,
    /// Hook runs in execution order, the shape `flow run` steps report.
    hooks: Vec<FlowHookRun>,
}

impl SentRun {
    /// A transport error means assertions were never evaluated; report it as
    /// such instead of pretending the request succeeded against a dead host.
    /// Precedence: transport (2), assertion (1), hook (8). When a post hook and
    /// an assertion both fail, both lines reach stderr.
    fn failure(&self) -> Option<CliError> {
        if let Some(error) = &self.response.error {
            return Some(CliError::transport(format!(
                "{} {}: {}",
                self.response.status, self.response.status_text, error.message
            )));
        }
        if let Some(failed) = self
            .assertion_runs
            .iter()
            .find(|run| run.status == "failed")
        {
            let summary = assertions::failure_summary(failed);
            let message = match &self.hook_failure {
                Some(hook) => format!("{}\n{summary}", hook.run_message()),
                None => summary,
            };
            return Some(CliError::assertion(message));
        }
        self.hook_failure
            .as_ref()
            .map(|hook| CliError::hook(hook.run_message()))
    }
}

enum BatchResult {
    Preview(SendRequestInput),
    Sent {
        run: SentRun,
        picked: Option<Picked>,
    },
    Flow {
        result: FlowRunResult,
        error: Option<CliError>,
    },
    Failed(CliError),
}

/// Runs every entry, then reports one summary line. A request gets the same
/// treatment as a single `run` (its own history entry, its own output); a flow
/// runs through the flow engine. Stops at the first failure unless
/// `--continue-on-error`.
#[allow(clippy::too_many_arguments)]
async fn run_batch(
    globals: &Globals,
    state: &AppState,
    data: &WorkspaceData,
    entries: &[(String, &TreeNode)],
    options: SendOptions,
    dry_run: bool,
    no_hooks: bool,
    show_secrets: bool,
    picks: &[Pick],
    fail_on_http: Option<&flow::HttpFailPolicy>,
    continue_on_error: bool,
    expanded_from: Option<&[String]>,
) -> CliResult<()> {
    let total = entries.len();
    let mut results: Vec<(&str, BatchResult)> = Vec::with_capacity(total);
    for (path, node) in entries {
        if !globals.json {
            println!("== {path}");
        }
        let result = match node {
            TreeNode::Flow(flow) => {
                let mode = if continue_on_error {
                    FlowRunMode::Continue
                } else {
                    FlowRunMode::Stop
                };
                match flow::run_flow(
                    state,
                    data,
                    flow,
                    options.env_name.as_deref(),
                    &options.vars,
                    options.overrides.clone(),
                    mode,
                    0,
                    None,
                    fail_on_http,
                )
                .await
                {
                    Ok(result) => {
                        if !globals.json {
                            print_flow_text(&result, data, options.env_name.as_deref(), false);
                        }
                        let error = flow_run_error(&result, fail_on_http);
                        BatchResult::Flow { result, error }
                    }
                    Err(message) => BatchResult::Failed(CliError::from(message)),
                }
            }
            TreeNode::Request(request) => {
                if dry_run {
                    match preview_send_input(
                        state,
                        data,
                        request,
                        options.clone(),
                        show_secrets,
                    ) {
                        Ok(input) => {
                            if !globals.json {
                                print_dry_run(&input);
                            }
                            BatchResult::Preview(input)
                        }
                        Err(error) => BatchResult::Failed(error),
                    }
                } else {
                    match send_and_record(state, data, request, options.clone(), no_hooks).await {
                        Ok(run) => {
                            let picked = (!picks.is_empty()).then(|| Picked::read(&run.response, picks));
                            if !globals.json {
                                print_request_run(
                                    globals,
                                    &run.response,
                                    &run.assertion_runs,
                                    &run.hooks,
                                    picked.as_ref(),
                                    true,
                                )?;
                            }
                            BatchResult::Sent { run, picked }
                        }
                        Err(error) => BatchResult::Failed(error),
                    }
                }
            }
            TreeNode::Folder(_) => {
                return Err(CliError::usage(format!("{path} is not a request or flow")))
            }
        };
        let (error, _) = batch_entry_failure(&result);
        let failed = error.is_some() || batch_http_status(&result, fail_on_http).is_some();
        results.push((path.as_str(), result));
        if failed && !continue_on_error {
            break;
        }
    }

    let mut request_failures: Vec<(&str, CliError)> = Vec::new();
    let mut flow_failures: Vec<(&str, CliError)> = Vec::new();
    let mut http_failures: Vec<(&str, u16)> = Vec::new();
    let mut failed_entries = 0;
    let mut pick_misses = 0;
    let mut first_code = None;
    for (path, result) in &results {
        let (error, miss) = batch_entry_failure(result);
        pick_misses += usize::from(miss);
        let http = batch_http_status(result, fail_on_http);
        let failed = error.is_some() || http.is_some();
        if failed {
            failed_entries += 1;
        }
        if first_code.is_none() && failed {
            first_code = Some(error.as_ref().map_or(7, |error| error.code));
        }
        if let Some(error) = error {
            if matches!(result, BatchResult::Flow { .. }) {
                flow_failures.push((path, error));
            } else {
                request_failures.push((path, error));
            }
        }
        if let Some(status) = http {
            http_failures.push((path, status));
        }
    }
    let attempted = results.len();
    let passed = attempted - failed_entries;
    let http_summary = http_failures
        .first()
        .map(|(path, status)| format!("HTTP {status}: {path} (--fail-on-http)"));
    if globals.json {
        print_json(&BatchRunOutput {
            passed,
            total,
            runs: results
                .iter()
                .map(|(path, result)| BatchRunItem::new(path, result))
                .collect(),
            expanded_from,
        })?;
    } else {
        println!(
            "{}",
            batch_summary(
                passed,
                total,
                attempted,
                pick_misses,
                http_failures.len(),
                dry_run
            )
        );
        for (path, error) in &request_failures {
            println!("  {path}: {}", error.message);
        }
        for (path, error) in &flow_failures {
            println!("  flow {path}: {}", error.message);
        }
        for (path, status) in &http_failures {
            println!("  {path}: HTTP {status} (--fail-on-http)");
        }
    }
    match first_code {
        // A batch that already failed keeps its existing exit code; the HTTP
        // line is added beside it rather than replacing it.
        Some(code) => Err(CliError {
            message: match http_summary {
                Some(note) => format!("{passed}/{total} passed\n{note}"),
                None => format!("{passed}/{total} passed"),
            },
            code,
            json: None,
        }),
        None => Ok(()),
    }
}

/// The status of an entry `--fail-on-http` rejects. A transport error has no
/// status to judge and is already a failure.
fn batch_http_status(
    result: &BatchResult,
    policy: Option<&flow::HttpFailPolicy>,
) -> Option<u16> {
    let policy = policy?;
    let BatchResult::Sent { run, .. } = result else {
        return None;
    };
    let response = &run.response;
    (response.error.is_none() && policy.matches(response.status)).then_some(response.status)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchRunOutput<'a> {
    passed: usize,
    total: usize,
    runs: Vec<BatchRunItem<'a>>,
    /// Folder paths the batch was expanded from; absent for an explicit list.
    #[serde(skip_serializing_if = "Option::is_none")]
    expanded_from: Option<&'a [String]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchRunItem<'a> {
    path: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    request: Option<&'a SendRequestInput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    response: Option<&'a HttpResponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    assertions: Option<&'a [AssertionRun]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hooks: Option<&'a [FlowHookRun]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flow: Option<&'a FlowRunResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<i32>,
}

impl<'a> BatchRunItem<'a> {
    fn new(path: &'a str, result: &'a BatchResult) -> Self {
        match result {
            BatchResult::Preview(input) => Self {
                path,
                request: Some(input),
                response: None,
                assertions: None,
                hooks: None,
                flow: None,
                error: None,
                code: None,
            },
            BatchResult::Sent { run, .. } => {
                let failure = run.failure();
                Self {
                    path,
                    request: None,
                    response: Some(&run.response),
                    assertions: Some(&run.assertion_runs),
                    hooks: Some(&run.hooks),
                    flow: None,
                    code: failure.as_ref().map(|error| error.code),
                    error: failure.map(|error| error.message),
                }
            }
            BatchResult::Flow { result, error } => Self {
                path,
                request: None,
                response: None,
                assertions: None,
                hooks: None,
                flow: Some(result),
                code: error.as_ref().map(|error| error.code),
                error: error.as_ref().map(|error| error.message.clone()),
            },
            BatchResult::Failed(error) => Self {
                path,
                request: None,
                response: None,
                assertions: None,
                hooks: None,
                flow: None,
                error: Some(error.message.clone()),
                code: Some(error.code),
            },
        }
    }
}

/// A batch entry's failure and whether an empty pick is its only reason. The
/// precedence is a single run's: transport, assertion, then pick. A failed
/// assertion therefore makes the entry a failure without counting as a miss.
fn batch_entry_failure(result: &BatchResult) -> (Option<CliError>, bool) {
    match result {
        BatchResult::Preview(_) => (None, false),
        BatchResult::Sent { run, picked } => {
            let failure = run.failure();
            let error = request_run_error(run, picked.as_ref());
            let miss = failure.is_none() && error.is_some();
            (error, miss)
        }
        BatchResult::Flow { error, .. } => (
            error.as_ref().map(|error| CliError {
                message: error.message.clone(),
                code: error.code,
                json: error.json.clone(),
            }),
            false,
        ),
        BatchResult::Failed(error) => (
            Some(CliError {
                message: error.message.clone(),
                code: error.code,
                json: error.json.clone(),
            }),
            false,
        ),
    }
}

/// The batch summary line. A pick miss or an HTTP failure is already one of the
/// failures counted in `passed`, so each is only broken out beside it. A batch
/// stopped by `run`'s default fail-fast names how many of the planned entries
/// actually ran.
fn batch_summary(
    passed: usize,
    total: usize,
    attempted: usize,
    pick_misses: usize,
    http_failures: usize,
    dry_run: bool,
) -> String {
    let verb = if dry_run { "previewed" } else { "passed" };
    let mut line = format!("{verb} {passed}/{total}");
    if attempted < total {
        line.push_str(&format!(" · 中途停止，已跑 {attempted}/{total}"));
    }
    if pick_misses > 0 {
        line.push_str(&format!(" · pick 未命中 {pick_misses} 条"));
    }
    if http_failures > 0 {
        line.push_str(&format!(" · http 失败 {http_failures} 条"));
    }
    line
}

/// How `--pick` reads a response: `$...` is the legacy JSONPath over
/// body_text; anything else is an assertion left side over the whole response.
#[derive(Debug)]
enum PickSelector {
    Path(String),
    Leaf(assertions::LeafExpr),
}

fn parse_pick_selector(raw: &str) -> CliResult<PickSelector> {
    if raw.trim_start().starts_with('$') {
        if jsonpath::is_valid(raw) {
            return Ok(PickSelector::Path(raw.to_string()));
        }
        return Err(CliError::usage(format!(
            "Invalid --pick path {raw:?}: supported syntax is $, .key, [0] and [*]"
        )));
    }
    assertions::LeafExpr::parse(raw)
        .map(PickSelector::Leaf)
        .map_err(|error| CliError::usage(format!("Invalid --pick selector {raw:?}: {error}")))
}

/// One JSON literal per matched value, in evaluator order. Strings keep their
/// quotes: `--pick` is output for a parser, not for a person.
fn pick_values(response: &HttpResponse, selector: &PickSelector) -> Vec<String> {
    match selector {
        PickSelector::Path(path) => {
            let Some(root) = response
                .body_text
                .as_deref()
                .and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
            else {
                return Vec::new();
            };
            jsonpath::query(&root, path)
                .into_iter()
                .map(ToString::to_string)
                .collect()
        }
        PickSelector::Leaf(leaf) => match leaf.eval(response) {
            Ok(Some(value)) => vec![value.to_string()],
            _ => Vec::new(),
        },
    }
}

const PICK_EMPTY: &str = "路径合法但没有命中：键不存在或数组为空";

/// One `--pick` as typed, kept next to its selector so output and a miss can
/// name it.
struct Pick {
    raw: String,
    selector: PickSelector,
}

/// Every `--pick` of one run applied to its one response, in argument order.
struct Picked {
    /// `(selector as typed, values)`; no values means that selector missed.
    entries: Vec<(String, Vec<String>)>,
    /// The sentence the run fails with when a selector matched nothing.
    miss: Option<String>,
}

impl Picked {
    fn read(response: &HttpResponse, picks: &[Pick]) -> Self {
        let entries: Vec<(String, Vec<String>)> = picks
            .iter()
            .map(|pick| (pick.raw.clone(), pick_values(response, &pick.selector)))
            .collect();
        let missed: Vec<&Pick> = picks
            .iter()
            .zip(&entries)
            .filter(|(_, (_, values))| values.is_empty())
            .map(|(pick, _)| pick)
            .collect();
        let body = response.body_text.as_deref();
        let miss = match missed.as_slice() {
            [] => None,
            // One selector has nothing to tell apart, so it keeps the old
            // single sentence.
            [only] if picks.len() == 1 => {
                Some(run_pick_empty_reason(body, &only.selector).to_string())
            }
            missed => Some(
                missed
                    .iter()
                    .map(|pick| format!("--pick {} 没有命中", pick.raw))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
        };
        Self { entries, miss }
    }
}

/// The failure a single-request run ends with, in order: transport, assertion,
/// then an empty pick. Assertion before pick because an agent that reads only
/// the picked value must not mistake a failed assertion for a success.
fn request_run_error(run: &SentRun, picked: Option<&Picked>) -> Option<CliError> {
    run.failure()
        .or_else(|| picked.and_then(|picked| picked.miss.clone()).map(CliError::data))
}

fn print_request_run(
    globals: &Globals,
    response: &HttpResponse,
    assertion_runs: &[AssertionRun],
    hooks: &[FlowHookRun],
    picked: Option<&Picked>,
    include_body: bool,
) -> CliResult<()> {
    if globals.json {
        return print_json(&RequestRunOutput {
            response,
            assertions: assertion_runs,
            hooks,
        });
    }
    if let Some(picked) = picked {
        // stdout carries only the picked values, so the status line and the
        // verdict go to stderr: a 500 must not look like a 200.
        eprintln!("{}", status_line(response));
        // Two selectors can hit the same literal, so several selectors name
        // themselves on every line; one keeps the bare value it always printed.
        let labelled = picked.entries.len() > 1;
        for (raw, values) in &picked.entries {
            for value in values {
                if labelled {
                    println!("{raw} = {value}");
                } else {
                    println!("{value}");
                }
            }
        }
        if !assertion_runs.is_empty() {
            eprintln!("{}", assertion_summary(assertion_runs));
        }
        return Ok(());
    }
    println!("{}", status_line(response));
    if include_body {
        if let Some(body) = &response.body_text {
            println!("{body}");
        } else if response.body_base64.is_some() {
            println!(
                "[binary {} bytes: {}]",
                response.size,
                response.content_type.as_deref().unwrap_or("unknown")
            );
        }
    }
    if !assertion_runs.is_empty() {
        println!("{}", assertion_summary(assertion_runs));
        for run in assertion_runs {
            let detail = run
                .message
                .clone()
                .unwrap_or_else(|| run.expression.clone());
            println!("  {:<7} {} · {}", run.status, run.name, detail);
        }
    }
    Ok(())
}

/// The one-line status a run prints: code, text, time and size, or the
/// transport error in place of them.
fn status_line(response: &HttpResponse) -> String {
    match &response.error {
        Some(error) => format!("{} {}: {}", response.status, response.status_text, error.message),
        None => format!(
            "{} {}  {}ms  {}",
            response.status, response.status_text, response.time_ms, response.size
        ),
    }
}

fn assertion_summary(assertion_runs: &[AssertionRun]) -> String {
    let enabled = assertion_runs
        .iter()
        .filter(|run| run.status != "skipped")
        .count();
    let passed = assertion_runs
        .iter()
        .filter(|run| run.status == "ok")
        .count();
    format!("Assertions: {passed}/{enabled} passed")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestRunOutput<'a> {
    #[serde(flatten)]
    response: &'a HttpResponse,
    assertions: &'a [AssertionRun],
    /// Same shape `flow run` reports per step.
    hooks: &'a [FlowHookRun],
}

async fn flow_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(F_HELP.into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "create" => flow_create(globals, args),
        "update" => flow_update(globals, args),
        "step" => flow_step_command(globals, args),
        "duplicate" => flow_duplicate(globals, args),
        "run" => flow_run(globals, args).await,
        other => Err(CliError::usage(format!(
            "Unknown flow action: {other}\n\n{F_HELP}"
        ))),
    }
}

const F_HELP: &str = "\
Usage: yame-cli flow <action>
  flow create <parent>/<name> [--steps id,id]
  flow update <path> --patch <json|@file|->
  flow step add <flow-path> <request-path-or-id> [--index N]
  flow step rm  <flow-path> <index>
  flow step mv  <flow-path> <from-index> <to-index>
  flow duplicate <flow-path> [--name NEW]  (without --name: \"{name} copy\", \"{name} copy 2\", ...)
  flow run <path> [--env NAME] [--var KEY=VALUE]... [--header \"K: V\"]... [--param KEY=VALUE]...
           [--timeout MS] [--no-cookie-jar]
           [--continue-on-error] [--from N] [--to N] [--show-response]
           [--fail-on-http[=CODES]]
  (flow steps are numbered from 1; --json prints the updated flow node; --var
   applies to this run only and never writes the environment file; --header /
   --param apply to every step and never write the request file)
  --show-response prints a failed step's response body, masked and cut to 8192 bytes
  --to N stops after step N (1-based); later steps are skipped and not sent
  --fail-on-http fails a step on a rejected status (bare = >=500, or 4xx,5xx /
  404 style lists); exit 7 when only that failed";

fn parse_steps(data: &WorkspaceData, raw: &str) -> CliResult<Vec<FlowStep>> {
    let nodes = all_nodes(data);
    let mut steps = Vec::new();
    for token in raw.split(',').map(str::trim).filter(|token| !token.is_empty()) {
        let by_id = nodes
            .iter()
            .find(|(_, node)| node_id(node) == token)
            .map(|(_, node)| *node);
        let id = match by_id {
            Some(TreeNode::Request(request)) => request.id.clone(),
            Some(_) => return Err(CliError::usage(format!("{token} is not a request"))),
            None => {
                let (_, node) = resolve(data, token)?;
                match node {
                    TreeNode::Request(request) => request.id.clone(),
                    _ => return Err(CliError::usage(format!("{token} is not a request"))),
                }
            }
        };
        steps.push(FlowStep { request_id: id });
    }
    Ok(steps)
}

fn flow_create(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let steps_raw = take_value(args, "--steps")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli flow create <parent>/<name> [--steps id,id]")?;
    let (parent, name) = split_parent(path)?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (parent_path, parent_node) = resolve(&data, parent)?;
    reject_existing_target(&data, &format!("{parent_path}/{name}"), None)?;
    // Parse the steps before touching the tree: an unknown request used to
    // leave an empty flow node behind, so a retry then failed with
    // "Ambiguous name" instead of the real error.
    let steps = match &steps_raw {
        Some(raw) => Some(parse_steps(&data, raw)?),
        None => None,
    };
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id: Some(node_id(parent_node).to_string()),
            node_type: "flow".into(),
            name: name.to_string(),
        },
    )?;
    let Some(steps) = steps else {
        return print_node(globals, &node);
    };
    let updated = storage::update_flow(
        &state,
        &data.workspace.id,
        node_id(&node),
        FlowPatch {
            steps: Some(steps),
            ..Default::default()
        },
    )?;
    print_node(globals, &updated)
}

fn flow_update(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let patch_source = take_value(args, "--patch")?
        .ok_or("Usage: yame-cli flow update <path> --patch <json|@file|->")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli flow update <path> --patch ...")?;
    let raw = read_patch(&patch_source)?;
    let patch: FlowPatch = parse_patch(&raw, true)?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Flow(flow) = node else {
        return Err(CliError::usage(format!("{path} is not a flow")));
    };
    let updated = storage::update_flow(&state, &data.workspace.id, &flow.id, patch)?;
    print_node(globals, &updated)
}

fn flow_step_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(F_HELP.into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "add" => flow_step_add(globals, args),
        "rm" => flow_step_rm(globals, args),
        "mv" => flow_step_mv(globals, args),
        other => Err(CliError::usage(format!(
            "Unknown flow step action: {other}\n\n{F_HELP}"
        ))),
    }
}

/// Reads the flow plus a mutable copy of its steps, so `flow step` can reject
/// a bad index *before* anything is written and only then write the whole list
/// back through `update_flow` (which keeps the file's own normalization).
fn flow_steps(
    globals: &Globals,
    path: &str,
) -> CliResult<(AppState, WorkspaceData, FlowNode, Vec<FlowStep>)> {
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Flow(flow) = node else {
        return Err(CliError::usage(format!("{path} is not a flow")));
    };
    let (flow, steps) = (flow.clone(), flow.steps.clone());
    Ok((state, data, flow, steps))
}

fn write_steps(
    state: &AppState,
    data: &WorkspaceData,
    flow: &FlowNode,
    steps: Vec<FlowStep>,
) -> CliResult<TreeNode> {
    let patch = FlowPatch {
        steps: Some(steps),
        ..Default::default()
    };
    Ok(storage::update_flow(state, &data.workspace.id, &flow.id, patch)?)
}

/// 1-based step index. Out of range is a usage error that names the count, so
/// the caller can retry with a number that exists.
fn step_index(raw: &str, label: &str, len: usize) -> CliResult<usize> {
    let parsed: usize = raw
        .parse()
        .map_err(|_| CliError::usage(format!("{label} must be a number, got {raw}")))?;
    if parsed == 0 || parsed > len {
        return Err(CliError::usage(format!(
            "{label} {parsed} is out of range: the flow has {len} step(s) (1-based)"
        )));
    }
    Ok(parsed - 1)
}

fn flow_step_add(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let index = take_value(args, "--index")?;
    let rest = positionals(std::mem::take(args))?;
    let [path, target] = rest.as_slice() else {
        return Err("Usage: yame-cli flow step add <flow-path> <request-path-or-id> [--index N]"
            .into());
    };
    let (state, data, flow, mut steps) = flow_steps(globals, path)?;
    let request_id = parse_steps(&data, target)?
        .into_iter()
        .next()
        .ok_or_else(|| CliError::usage(format!("Not a request: {target}")))?;
    let position = match &index {
        Some(raw) => step_index(raw, "step", steps.len() + 1)?,
        None => steps.len(),
    };
    steps.insert(position, request_id);
    let updated = write_steps(&state, &data, &flow, steps)?;
    print_node(globals, &updated)
}

fn flow_step_rm(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, raw] = rest.as_slice() else {
        return Err("Usage: yame-cli flow step rm <flow-path> <index>".into());
    };
    let (state, data, flow, mut steps) = flow_steps(globals, path)?;
    let position = step_index(raw, "step", steps.len())?;
    steps.remove(position);
    let updated = write_steps(&state, &data, &flow, steps)?;
    print_node(globals, &updated)
}

fn flow_step_mv(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, from, to] = rest.as_slice() else {
        return Err("Usage: yame-cli flow step mv <flow-path> <from-index> <to-index>".into());
    };
    let (state, data, flow, mut steps) = flow_steps(globals, path)?;
    let from = step_index(from, "from-index", steps.len())?;
    let to = step_index(to, "to-index", steps.len())?;
    let step = steps.remove(from);
    steps.insert(to, step);
    let updated = write_steps(&state, &data, &flow, steps)?;
    print_node(globals, &updated)
}

fn flow_duplicate(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let name = take_value(args, "--name")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli flow duplicate <flow-path> [--name NEW]")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (resolved, node) = resolve(&data, path)?;
    if !matches!(node, TreeNode::Flow(_)) {
        return Err(CliError::usage(format!("{path} is not a flow")));
    }
    let copy_name = name.unwrap_or_else(|| {
        copy_node_name(node_name(node), &sibling_names(&data, &resolved))
    });
    let copy = storage::duplicate_flow(
        &state,
        &data.workspace.id,
        node_id(node),
        &copy_name,
    )?;
    print_node(globals, &copy)
}

fn flow_run_mode(args: &mut Vec<String>) -> CliResult<FlowRunMode> {
    let continue_on_error = take_switch(args, "--continue-on-error")
        | take_switch(args, "--continue");
    Ok(if continue_on_error {
        FlowRunMode::Continue
    } else {
        FlowRunMode::Stop
    })
}

async fn flow_run(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let fail_on_http = take_fail_on_http(args)?;
    let options = SendOptions::take(args)?;
    let mode = flow_run_mode(args)?;
    let show_response = take_switch(args, "--show-response");
    let from = take_value(args, "--from")?;
    let to = take_value(args, "--to")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli flow run <path>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Flow(flow) = node else {
        return Err(CliError::usage(format!("{path} is not a flow")));
    };
    let from = match from {
        Some(raw) => step_index(&raw, "--from", flow.steps.len())?,
        None => 0,
    };
    let to = match to {
        Some(raw) => Some(step_index(&raw, "--to", flow.steps.len())?),
        None => None,
    };
    if let Some(to) = to {
        if to < from {
            return Err(CliError::usage(format!(
                "--to {} is before --from {}: the flow has {} step(s)",
                to + 1,
                from + 1,
                flow.steps.len()
            )));
        }
    }
    print_flow_run(
        globals,
        &state,
        &data,
        flow,
        options.env_name.as_deref(),
        &options.vars,
        options.overrides,
        mode,
        from,
        to,
        show_response,
        fail_on_http.as_ref(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn print_flow_run(
    globals: &Globals,
    state: &AppState,
    data: &WorkspaceData,
    flow: &FlowNode,
    env_name: Option<&str>,
    vars: &BTreeMap<String, String>,
    overrides: WireOverrides,
    mode: FlowRunMode,
    from: usize,
    to: Option<usize>,
    show_response: bool,
    fail_on_http: Option<&flow::HttpFailPolicy>,
) -> CliResult<()> {
    let result =
        flow::run_flow(state, data, flow, env_name, vars, overrides, mode, from, to, fail_on_http)
            .await
            .map_err(CliError::from)?;
    if globals.json {
        print_json(&result)?;
    } else {
        print_flow_text(&result, data, env_name, show_response);
    }
    flow_run_error(&result, fail_on_http).map_or(Ok(()), Err)
}

fn print_flow_text(
    result: &FlowRunResult,
    data: &WorkspaceData,
    env_name: Option<&str>,
    show_response: bool,
) {
    // A flow with no steps used to print nothing at all, which is
    // indistinguishable from a command that never ran.
    if result.steps.is_empty() {
        println!("Flow {} has 0 steps", result.flow_name);
    }
    for step in &result.steps {
        let status = match step.status.as_str() {
            "ok" => "ok    ",
            "failed" => "failed",
            _ => "skip  ",
        };
        let code = step
            .response
            .as_ref()
            .map(|response| response.status.to_string())
            .unwrap_or_else(|| "-".into());
        println!(
            "{status} {} {:<6} {:>5}ms  {}",
            code, step.request_name, step.duration_ms, step.request_id
        );
        let failed = step.status == "failed";
        if failed {
            if let Some(url) = step
                .response
                .as_ref()
                .map(|response| response.final_url.as_str())
                .filter(|url| !url.is_empty())
            {
                println!("         final URL: {url}");
            }
        }
        for hook in &step.hooks {
            let detail = hook
                .error
                .clone()
                .or_else(|| hook.message.clone())
                .unwrap_or_default();
            println!(
                "         {} [{}] {}ms  {}",
                hook.name, hook.status, hook.duration_ms, detail
            );
        }
        for assertion in &step.assertions {
            let detail = assertion
                .message
                .clone()
                .unwrap_or_else(|| assertion.expression.clone());
            println!(
                "         assert {} [{}] {}",
                assertion.name, assertion.status, detail
            );
        }
        if let Some(error) = &step.error {
            println!("         {error}");
        }
        if failed && show_response {
            if let Some(response) = &step.response {
                print_flow_response(step, response, data, env_name);
            }
        }
    }
}

/// The failure a flow run ends with, shared by `flow run` and a flow inside a
/// folder batch. The run result is printed before this is returned.
fn flow_run_error(
    result: &FlowRunResult,
    fail_on_http: Option<&flow::HttpFailPolicy>,
) -> Option<CliError> {
    if result.status == "ok" {
        return None;
    }
    // stderr stays the one sentence callers have always matched on.
    let mut error = CliError::data(flow_failure_summary(result));
    error.code = flow_failure_code(result, fail_on_http);
    if error.code != 7 {
        if let Some((step, status)) = flow_http_hit(result, fail_on_http) {
            error.message = format!(
                "{}\nHTTP {status}: {} (--fail-on-http)",
                error.message, step.request_name
            );
        }
    }
    Some(error)
}

/// How much of a `--show-response` body the text output carries. The cut is
/// applied after masking, so a secret or a multibyte character is never split.
const FLOW_RESPONSE_LIMIT: usize = 8192;

fn print_flow_response(
    step: &FlowStepRun,
    response: &HttpResponse,
    data: &WorkspaceData,
    env_name: Option<&str>,
) {
    let Some(body) = &response.body_text else {
        println!(
            "[binary {} bytes: {}]",
            response.size,
            response.content_type.as_deref().unwrap_or("unknown")
        );
        return;
    };
    let original_len = body.len();
    let masked = mask_response_body(body, flow_secret_values(step, data, env_name));
    let (shown, truncated) = truncate_at_char_boundary(&masked, FLOW_RESPONSE_LIMIT);
    println!("响应体已按掩码策略输出");
    println!("{shown}");
    if truncated {
        println!("已截断，原始长度 {original_len} 字节");
    }
}

/// Credentials the step actually sent, which a response body may echo back.
fn flow_secret_values(
    step: &FlowStepRun,
    data: &WorkspaceData,
    env_name: Option<&str>,
) -> Vec<String> {
    let mut values = Vec::new();
    if let Some(sent) = &step.sent_request {
        for header in &sent.headers {
            let key = header.key.trim().to_ascii_lowercase();
            if key == "authorization" || key == "proxy-authorization" {
                let value = header.value.trim();
                push_secret_value(value, &mut values);
                // `Bearer <token>` / `Basic <base64>`: responses tend to echo
                // the credential alone, without the scheme.
                if let Some((_, credential)) = value.split_once(char::is_whitespace) {
                    push_secret_value(credential.trim(), &mut values);
                }
            } else if key == "cookie" {
                for pair in header.value.split(';') {
                    if let Some((_, value)) = pair.split_once('=') {
                        push_secret_value(value.trim(), &mut values);
                    }
                }
            }
        }
    }
    let env = match env_name {
        Some(name) => data
            .environments
            .iter()
            .find(|item| item.name == name || item.id == name),
        None => wire::active_environment(data),
    };
    for variable in env.map(|env| env.variables.as_slice()).unwrap_or_default() {
        if variable.secret && variable.enabled {
            push_secret_value(&variable.value, &mut values);
        }
    }
    values
}

fn push_secret_value(value: &str, values: &mut Vec<String>) {
    // Shorter values would replace unrelated text and no credential is that
    // short in practice.
    if value.chars().count() >= 3 && !values.iter().any(|existing| existing == value) {
        values.push(value.to_string());
    }
}

fn mask_response_body(body: &str, mut values: Vec<String>) -> String {
    // Longest first: the full `Authorization` value contains the credential.
    values.sort_by_key(|value| std::cmp::Reverse(value.len()));
    let mut masked = body.to_string();
    for value in values {
        masked = masked.replace(&value, MASKED_SECRET);
    }
    masked
}

fn truncate_at_char_boundary(text: &str, limit: usize) -> (&str, bool) {
    if text.len() <= limit {
        return (text, false);
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (&text[..end], true)
}

/// `Flow failed: E2E/Checkout · step 3 "Orders/Create" · Assertion "code is 0" failed: ...`
fn flow_failure_summary(result: &FlowRunResult) -> String {
    let index = result.steps.iter().position(|step| step.status == "failed");
    let Some(index) = index else {
        return format!("Flow failed: {}", result.flow_name);
    };
    let step = &result.steps[index];
    let reason = step.error.clone().unwrap_or_else(|| "step failed".into());
    format!(
        "Flow failed: {} · step {} \"{}\" · {}",
        result.flow_name,
        index + 1,
        step.request_name,
        reason
    )
}

/// A transport failure outranks a failed assertion: it means the assertion was
/// never given a response to judge. Exit 7 only appears when every failed step
/// failed solely because `--fail-on-http` rejected its status.
fn flow_failure_code(result: &FlowRunResult, fail_on_http: Option<&flow::HttpFailPolicy>) -> i32 {
    let failed: Vec<&FlowStepRun> =
        result.steps.iter().filter(|step| step.status == "failed").collect();
    if failed.iter().any(|step| {
        step.response.as_ref().is_some_and(|response| response.error.is_some())
    }) {
        return 2;
    }
    if failed.iter().any(|step| !http_only_step(step, fail_on_http)) {
        return 1;
    }
    7
}

/// A failed step whose only defect is the status `--fail-on-http` rejects. Any
/// failed assertion, failed hook or missing response means another cause and
/// keeps the old exit code.
fn http_only_step(step: &FlowStepRun, fail_on_http: Option<&flow::HttpFailPolicy>) -> bool {
    let Some(policy) = fail_on_http else {
        return false;
    };
    let Some(response) = step.response.as_ref() else {
        return false;
    };
    response.error.is_none()
        && policy.matches(response.status)
        && !step.assertions.iter().any(|run| run.status == "failed")
        && !step.hooks.iter().any(|hook| hook.status == "failed")
}

/// The first response `--fail-on-http` rejected, for the extra stderr line when
/// another failure already owns the exit code.
fn flow_http_hit<'a>(
    result: &'a FlowRunResult,
    fail_on_http: Option<&flow::HttpFailPolicy>,
) -> Option<(&'a FlowStepRun, u16)> {
    let policy = fail_on_http?;
    result.steps.iter().find_map(|step| {
        let response = step.response.as_ref()?;
        (response.error.is_none() && policy.matches(response.status))
            .then_some((step, response.status))
    })
}

/* ------------------------------------------------------------------ */
/* assertions                                                          */
/* ------------------------------------------------------------------ */

const A_HELP: &str = "\
Usage: yame-cli assert <action>
  assert list   <request-path>
  assert add    <request-path> --expr <expression> --op <operator> [--expected VALUE] [--name NAME]
  assert rm     <request-path> <selector>
  assert toggle <request-path> <selector> [--enable|--disable]
  assert suggest <request-path> [--env NAME] [--timeout MS] [--depth N] [--limit N]
  assert suggest <request-path> --from <id|last> [--depth N] [--limit N]

  <selector> matches, in order: the assertion id, its exact name, or a 1-based
  index into the list. An unmatched selector prints the list to pick from.
  `add` appends; it never replaces the existing assertions. Expression syntax
  and the legal operators are in the skill's references/assertions.md.
  `suggest` sends one request (no history entry) and only prints candidates.
  With `--from` it reads a stored snapshot instead of sending; `last` means the
  same as `history show last`. The snapshot may come from an older environment
  and predate the current request definition.";

async fn assert_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(A_HELP.into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "list" => assert_list(globals, args),
        "add" => assert_add(globals, args),
        "rm" => assert_rm(globals, args),
        "toggle" => assert_toggle(globals, args),
        "suggest" => assert_suggest(globals, args).await,
        other => Err(CliError::usage(format!(
            "Unknown assert action: {other}\n\n{A_HELP}"
        ))),
    }
}

/// One request, resolved by display path, from its own fresh workspace read.
fn request_for(
    globals: &Globals,
    path: &str,
    usage: &str,
) -> CliResult<(AppState, WorkspaceData, RequestNode)> {
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!(
            "{path} is not a request (usage: {usage})"
        )));
    };
    let request = request.clone();
    Ok((state, data, request))
}

/// `id` > exact `name` > 1-based index, in that order.
fn select_assertion(assertions: &[Assertion], selector: &str) -> CliResult<usize> {
    if let Some(index) = assertions.iter().position(|item| item.id == selector) {
        return Ok(index);
    }
    if let Some(index) = assertions.iter().position(|item| item.name == selector) {
        return Ok(index);
    }
    if let Ok(number) = selector.parse::<usize>() {
        if number >= 1 && number <= assertions.len() {
            return Ok(number - 1);
        }
        if assertions.is_empty() {
            return Err(CliError::usage(format!(
                "No assertions on this request, so index {number} cannot match"
            )));
        }
        return Err(CliError::usage(format!(
            "Assertion index {number} is out of range: the request has {} assertion(s) (1-based)\n{}",
            assertions.len(),
            assertion_listing(assertions)
        )));
    }
    Err(CliError::usage(format!(
        "No assertion matches \"{selector}\" by id, name or index\n{}",
        assertion_listing(assertions)
    )))
}

/// The list an agent needs to pick a working selector from.
fn assertion_listing(assertions: &[Assertion]) -> String {
    if assertions.is_empty() {
        return "  (the request has no assertions yet; start with `assert suggest`)".into();
    }
    let mut out = String::from("Pick one:");
    for (index, assertion) in assertions.iter().enumerate() {
        out.push_str(&format!(
            "\n  {}  {:<20} {}{}",
            index + 1,
            assertion.name,
            assertion.expression,
            if assertion.enabled { "" } else { " (disabled)" }
        ));
    }
    out
}

/// Writes back only `assertions`; every other field of the request is left to
/// the storage layer's existing content.
fn write_assertions(
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    assertions: Vec<Assertion>,
) -> CliResult<TreeNode> {
    let patch = RequestPatch {
        assertions: Some(assertions),
        ..Default::default()
    };
    Ok(storage::update_request_with_hint(
        state,
        &data.workspace.id,
        &request.id,
        Some(&request.rel_path),
        patch,
    )?)
}

fn assertions_of(node: &TreeNode) -> Vec<Assertion> {
    match node {
        TreeNode::Request(request) => request.assertions.clone(),
        _ => Vec::new(),
    }
}

fn assert_list(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli assert list <request-path>")?;
    let (_, _, request) = request_for(globals, path, "assert list <request-path>")?;
    if globals.json {
        return print_json(&request.assertions);
    }
    if request.assertions.is_empty() {
        println!("No assertions on {path}");
        return Ok(());
    }
    for (index, assertion) in request.assertions.iter().enumerate() {
        println!(
            "{}. [{}] {} · {} {}",
            index + 1,
            if assertion.enabled { "on" } else { "off" },
            assertion.name,
            assertion.expression,
            assertion_condition(assertion),
        );
    }
    Ok(())
}

/// The right-hand side of an assertion, the same shape `run` reports.
fn assertion_condition(assertion: &Assertion) -> String {
    if suggestions::requires_expected(&assertion.operator) {
        format!("{} {:?}", assertion.operator, assertion.expected)
    } else {
        assertion.operator.clone()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssertionRemoved {
    removed: bool,
    name: String,
    selector: String,
    remaining: usize,
}

fn assert_rm(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, selector] = rest.as_slice() else {
        return Err("Usage: yame-cli assert rm <request-path> <selector>".into());
    };
    let (state, data, request) = request_for(globals, path, "assert rm <request-path> <selector>")?;
    let mut assertions = request.assertions.clone();
    let index = select_assertion(&assertions, selector)?;
    let removed = assertions.remove(index);
    let node = write_assertions(&state, &data, &request, assertions)?;
    let remaining = assertions_of(&node).len();
    if globals.json {
        return print_json(&AssertionRemoved {
            removed: true,
            name: removed.name,
            selector: selector.clone(),
            remaining,
        });
    }
    println!("Removed assertion \"{}\" ({remaining} left)", removed.name);
    Ok(())
}

fn assert_toggle(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let enable = take_switch(args, "--enable");
    let disable = take_switch(args, "--disable");
    if enable && disable {
        return Err("--enable and --disable contradict each other".into());
    }
    let rest = positionals(std::mem::take(args))?;
    let [path, selector] = rest.as_slice() else {
        return Err(
            "Usage: yame-cli assert toggle <request-path> <selector> [--enable|--disable]".into(),
        );
    };
    let (state, data, request) =
        request_for(globals, path, "assert toggle <request-path> <selector> [--enable|--disable]")?;
    let mut assertions = request.assertions.clone();
    let index = select_assertion(&assertions, selector)?;
    let before = assertions[index].enabled;
    // No flag flips; the flags set an absolute state so a script can be
    // idempotent instead of guessing the current value.
    let after = match (enable, disable) {
        (true, _) => true,
        (_, true) => false,
        _ => !before,
    };
    assertions[index].enabled = after;
    let name = assertions[index].name.clone();
    let node = write_assertions(&state, &data, &request, assertions)?;
    let updated = assertions_of(&node);
    let updated = updated.get(index).cloned().unwrap_or_default();
    if globals.json {
        return print_json(&updated);
    }
    println!(
        "Assertion \"{name}\" {}",
        if after { "enabled" } else { "disabled" }
    );
    Ok(())
}

fn assert_add(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let expression = take_value(args, "--expr")?;
    let operator = take_value(args, "--op")?;
    let expected = take_value(args, "--expected")?;
    let name = take_value(args, "--name")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or(A_HELP)?;
    let (expression, operator) = match (expression, operator) {
        (Some(expression), Some(operator)) => (expression, operator),
        _ => {
            return Err(CliError::usage(
                "Usage: yame-cli assert add <request-path> --expr <expression> --op <operator> [--expected VALUE] [--name NAME]",
            ))
        }
    };
    let (assertion_expression, assertion_operator, assertion_expected) =
        build_assertion(&expression, &operator, expected.as_deref(), name.as_deref())?;
    let (state, data, request) =
        request_for(globals, path, "assert add <request-path> --expr ... --op ...")?;
    let mut assertions = request.assertions.clone();
    assertions.push(Assertion {
        id: String::new(),
        name: assertion_expression.0,
        enabled: true,
        expression: assertion_expression.1,
        operator: assertion_operator,
        expected: assertion_expected,
    });
    let node = write_assertions(&state, &data, &request, assertions)?;
    let written = assertions_of(&node);
    let added = written.last().cloned().unwrap_or_default();
    if globals.json {
        return print_json(&written);
    }
    println!(
        "Added assertion \"{}\" to {path} ({} total)",
        added.name,
        written.len()
    );
    Ok(())
}

/// Validates one assertion's three inputs without touching storage. Returns
/// `(name, expression)`, the operator and its expected value.
fn build_assertion(
    expression: &str,
    operator: &str,
    expected: Option<&str>,
    name: Option<&str>,
) -> CliResult<((String, String), String, String)> {
    if let Err(error) = suggestions::validate_operator(operator) {
        return Err(CliError::data(error));
    }
    if let Err(error) = assertions::check_expression(expression) {
        return Err(CliError::data(format!(
            "Invalid expression \"{expression}\": {error}\n\
             Use status, duration, size, contentType, text, header(\"Name\"), json(\"$.path\") \
             or length(...) around one of them"
        )));
    }
    let expected = match (suggestions::requires_expected(operator), expected) {
        // `exists` and `notExists` read nothing on the right-hand side, so an
        // `--expected` handed to them is dropped instead of stored unread.
        (false, _) => String::new(),
        (true, None) => {
            return Err(CliError::data(format!(
                "--expected is required for operator {operator} (only exists and notExists ignore it)"
            )))
        }
        (true, Some(value)) => value.to_string(),
    };
    let name = name
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        // `normalize_assertions` would fall back to "Untitled assertion"; give
        // the agent something it can then select by name.
        .unwrap_or_else(|| format!("{expression} {operator} {expected}").trim().to_string());
    Ok((
        (name, expression.trim().to_string()),
        operator.trim().to_string(),
        expected,
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AssertSuggestOutput {
    request_path: String,
    status: u16,
    #[serde(flatten)]
    suggestion: SuggestionSet,
}

async fn assert_suggest(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let from = take_value(args, "--from")?;
    if from.is_some() {
        reject_live_only_flags(args)?;
    }
    let options = SendOptions::take(args)?;
    let depth = take_value(args, "--depth")?
        .map(|value| value.parse::<usize>().map_err(|_| "Invalid --depth"))
        .transpose()?
        .unwrap_or(6);
    let limit = take_value(args, "--limit")?
        .map(|value| value.parse::<usize>().map_err(|_| "Invalid --limit"))
        .transpose()?
        .unwrap_or(200);
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or(A_HELP)?;
    let from_snapshot = from.is_some();
    let (status, body) = match from {
        Some(from) => snapshot_suggest_body(globals, path, &from)?,
        None => live_suggest_body(globals, path, options).await?,
    };
    let suggestion = suggestions::suggest(&body, WalkLimit { nodes: limit, depth }).map_err(
        |error| {
            CliError::data(if from_snapshot {
                format!("快照响应体不是合法 JSON：{error}")
            } else {
                format!("Response body is not valid JSON: {error}")
            })
        },
    )?;
    if globals.json {
        return print_json(&AssertSuggestOutput {
            request_path: path.clone(),
            status,
            suggestion,
        });
    }
    println!(
        "{} {} · {} candidate(s){}",
        status,
        path,
        suggestion.candidates.len(),
        if suggestion.truncated {
            format!(" (truncated at {limit} nodes / {depth} deep; raise --limit or --depth)")
        } else {
            String::new()
        }
    );
    for candidate in &suggestion.candidates {
        let mut facts = vec![candidate.node_type.clone()];
        if let Some(length) = candidate.length {
            facts.push(format!("len {length}"));
        }
        if candidate.sampled.is_some() {
            facts.push("sample".into());
        }
        println!("{}  {}", candidate.path, facts.join(" · "));
        for item in &candidate.suggest {
            let expected = item
                .expected
                .as_deref()
                .map(|value| format!(" --expected {value:?}"))
                .unwrap_or_default();
            println!(
                "    yame-cli assert add {path} --expr {} --op {}{expected}",
                shell_quote(&item.expression),
                item.op
            );
        }
    }
    Ok(())
}

/// `--env` / `--timeout` / `--var` only shape a live send, so pairing them with
/// `--from` is a usage error rather than a silently ignored flag.
fn reject_live_only_flags(args: &[String]) -> CliResult<()> {
    if let Some(flag) = ["--env", "--timeout", "--var"]
        .into_iter()
        .find(|flag| args.iter().any(|arg| arg == flag))
    {
        return Err(CliError::usage(format!(
            "{flag} 只对现发请求有意义，不能与 --from 同用"
        )));
    }
    Ok(())
}

/// The live path: one real send, same rules as before `--from` existed.
async fn live_suggest_body(
    globals: &Globals,
    path: &str,
    options: SendOptions,
) -> CliResult<(u16, String)> {
    let (state, data, request) =
        request_for(globals, path, "assert suggest <request-path> [--env NAME]")?;
    let SentResponse { response, .. } =
        send_request(&state, &data, &request, options, SendHooks::Suggest).await?;
    // Sending is the point of the command, but a dead host is not: exit 2 with
    // no candidates rather than an empty list that looks like a parse failure.
    if let Some(error) = &response.error {
        return Err(CliError::transport(format!(
            "{} {}: {}",
            response.status, response.status_text, error.message
        )));
    }
    let Some(body) = response.body_text else {
        return Err(CliError::data(
            "Response has no text body; only JSON responses can be suggested from",
        ));
    };
    Ok((response.status, body))
}

/// Reuses a stored snapshot instead of sending, so a write endpoint is not hit
/// a second time just to get candidate paths. The snapshot may predate the
/// current request definition and environment; it is still the source of truth
/// for these candidates.
fn snapshot_suggest_body(globals: &Globals, path: &str, from: &str) -> CliResult<(u16, String)> {
    let (state, data, _request) =
        request_for(globals, path, "assert suggest <request-path> --from <id|last>")?;
    let id = resolve_history_show_id(&data.history, from)?;
    let snapshot = storage::read_history_snapshot(&state, &data.workspace.id, id)?.ok_or_else(
        || {
            CliError::usage(format!(
                "No history snapshot for {id}; `yame-cli --json history` lists ids and hasSnapshot"
            ))
        },
    )?;
    if snapshot.response.truncated {
        return Err(CliError::data("快照被截断，无法完整解析"));
    }
    let Some(body) = snapshot.response.body_text else {
        return Err(CliError::data(
            "快照没有文本响应体，只有 JSON 响应才能生成候选",
        ));
    };
    if let Some(entry) = data.history.iter().find(|entry| entry.id == id) {
        eprintln!(
            "基于 {} 的快照（环境 {}），不是刚发的",
            entry.at,
            history_environment(entry)
        );
    }
    Ok((snapshot.response.status, body))
}

/// Single-quotes a shell argument so a copy-pasted command keeps its JSON path.
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r#"'\''"#))
}

async fn history(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    // `history [--limit N]` keeps the list shape it has always had; `show`,
    // `resend`, `diff` and `clear` are peers of the list, not flags on it.
    if let Some(action) = args.first().filter(|arg| !arg.starts_with('-')).cloned() {
        match action.as_str() {
            "show" => {
                args.remove(0);
                return history_show(globals, args);
            }
            "resend" => {
                args.remove(0);
                return history_resend(globals, args).await;
            }
            "diff" => {
                args.remove(0);
                return history_diff(globals, args);
            }
            "clear" => {
                args.remove(0);
                return history_clear(globals, args);
            }
            other => return Err(CliError::usage(format!("Unknown history action: {other}"))),
        }
    }
    let limit = take_value(args, "--limit")?
        .map(|value| value.parse::<usize>().map_err(|_| "Invalid --limit"))
        .transpose()?
        .unwrap_or(20);
    let request_path = take_value(args, "--request")?;
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let request_id = request_path
        .as_deref()
        .map(|path| history_request_id(&data, path))
        .transpose()?;
    let (entries, total) = history_page(&data.history, request_id.as_deref(), limit);
    if globals.json {
        return print_json(&entries);
    }
    for entry in &entries {
        println!("{}", history_list_line(entry));
    }
    if request_id.is_some() && entries.len() < total {
        eprintln!(
            "Showing {}/{} entries for this request; raise --limit to see the rest.",
            entries.len(),
            total
        );
    }
    Ok(())
}

/// Newest-first entries, optionally for one request. The filter runs before
/// `limit`, so `--request` never pages through other requests' rows first.
fn history_page<'a>(
    history: &'a [HistoryEntry],
    request_id: Option<&str>,
    limit: usize,
) -> (Vec<&'a HistoryEntry>, usize) {
    let matching: Vec<&HistoryEntry> = history
        .iter()
        .filter(|entry| request_id.is_none_or(|id| entry.request_id.as_deref() == Some(id)))
        .collect();
    let total = matching.len();
    (matching.into_iter().take(limit).collect(), total)
}

/// The `--request <path>` filter `history` and `history show` share, so a
/// folder, a flow or a missing path is refused with the same wording.
fn history_request_id(data: &WorkspaceData, path: &str) -> CliResult<String> {
    let (_, node) = resolve(data, path)?;
    if !matches!(node, TreeNode::Request(_)) {
        return Err(CliError::usage(format!("{path} is not a request")));
    }
    Ok(node_id(node).to_string())
}

/// One flat row of fixed columns; whitespace in the name is folded to `_` so
/// column-splitting callers cannot shift on a multi-word request name.
fn history_list_line(entry: &HistoryEntry) -> String {
    let name = entry
        .request_name
        .as_deref()
        .map(|name| name.split_whitespace().collect::<Vec<_>>().join("_"))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "-".into());
    format!(
        "{}  {}  {}  {} {:<6} {}  {}",
        entry.id,
        name,
        entry.at,
        entry.status.map(|s| s.to_string()).unwrap_or_else(|| "---".into()),
        entry.method,
        entry.url,
        entry.time_ms.map(|ms| format!("{ms}ms")).unwrap_or_default()
    )
}

/// The wire request that was actually sent plus the response it got — the
/// history list only keeps the summary, the body lives in the snapshot file.
fn history_show(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let pick = take_value(args, "--pick")?;
    if pick.is_some() && globals.json {
        return Err(CliError::usage(
            "--pick only applies to text output; drop --json",
        ));
    }
    let pick = pick.as_deref().map(parse_pick_selector).transpose()?;
    let request_path = take_value(args, "--request")?;
    let rest = positionals(std::mem::take(args))?;
    if request_path.is_some() && !rest.is_empty() {
        return Err(CliError::usage(
            "--request already picks that request's newest snapshot; drop the <id> argument",
        ));
    }
    if request_path.is_none() && rest.len() != 1 {
        return Err(
            "Usage: yame-cli history show <id>|--request <path> [--pick <selector>]".into(),
        );
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let id = match request_path.as_deref() {
        Some(path) => {
            let request_id = history_request_id(&data, path)?;
            latest_snapshot(&data.history, Some(&request_id))
                .map(|entry| entry.id.as_str())
                .ok_or_else(|| CliError::usage(format!("no snapshot for request: {path}")))?
        }
        None => resolve_history_show_id(&data.history, &rest[0])?,
    };
    let snapshot = storage::read_history_snapshot(&state, &data.workspace.id, id)?.ok_or_else(
        || {
            CliError::usage(format!(
                "No history snapshot for {id}; `yame-cli --json history` lists ids and hasSnapshot"
            ))
        },
    )?;
    if globals.json {
        return print_json(&snapshot);
    }
    if let Some(selector) = &pick {
        for value in history_show_pick(&snapshot.response, selector)? {
            println!("{value}");
        }
        return Ok(());
    }
    if let Some(entry) = data.history.iter().find(|entry| entry.id == id) {
        println!("{}", history_show_header(entry));
    }
    print!("{}", serde_yaml::to_string(&snapshot).map_err(|e| e.to_string())?);
    Ok(())
}

fn history_show_pick(response: &HttpResponse, selector: &PickSelector) -> CliResult<Vec<String>> {
    let picked = pick_values(response, selector);
    if picked.is_empty() {
        return Err(CliError::data(pick_empty_reason(
            response.body_text.as_deref(),
            selector,
        )));
    }
    Ok(picked)
}

/// `run --pick` folds every zero-hit cause into one sentence; a snapshot read
/// later has no status line to explain itself, so the unparseable-body case is
/// named separately for a script that tells "no such key" from "not JSON".
fn pick_empty_reason(body: Option<&str>, selector: &PickSelector) -> &'static str {
    let needs_json = match selector {
        PickSelector::Path(_) => true,
        PickSelector::Leaf(leaf) => leaf.needs_json(),
    };
    let is_json = body
        .and_then(|body| serde_json::from_str::<serde_json::Value>(body).ok())
        .is_some();
    if needs_json && !is_json {
        "响应体不是 JSON，无法按 --pick 路径取值"
    } else {
        PICK_EMPTY
    }
}

/// Legacy JSONPath keeps its run-time zero-hit message on an unparseable body;
/// only an assertion `json(...)` selector names the body as non-JSON.
fn run_pick_empty_reason(body: Option<&str>, selector: &PickSelector) -> &'static str {
    match selector {
        PickSelector::Path(_) => PICK_EMPTY,
        PickSelector::Leaf(_) => pick_empty_reason(body, selector),
    }
}

/// A YAML comment keeps the snapshot itself byte-identical while putting the
/// environment next to the URL recorded that day.
fn history_show_header(entry: &HistoryEntry) -> String {
    format!(
        "# environment: {}  {} {}",
        history_environment(entry),
        entry.method,
        entry.url
    )
}

/// `None`: recorded before environments were tracked. `Some(None)`: sent
/// without one. `Some(Some(name))`: the environment used that day.
fn history_environment(entry: &HistoryEntry) -> &str {
    match &entry.environment_name {
        Some(Some(name)) => name.as_str(),
        Some(None) => "none",
        None => "unrecorded",
    }
}

fn resolve_history_show_id<'a>(history: &'a [HistoryEntry], id: &'a str) -> CliResult<&'a str> {
    if id != "last" {
        return Ok(id);
    }
    latest_snapshot(history, None)
        .map(|entry| entry.id.as_str())
        .ok_or_else(|| {
            CliError::usage(
                "No history entry with a snapshot; run a request first (`yame-cli run <path>`)",
            )
        })
}

/// Newest entry that has a snapshot, narrowed to one request with the same
/// filter `history_page` uses.
fn latest_snapshot<'a>(
    history: &'a [HistoryEntry],
    request_id: Option<&str>,
) -> Option<&'a HistoryEntry> {
    history
        .iter()
        .filter(|entry| request_id.is_none_or(|id| entry.request_id.as_deref() == Some(id)))
        .find(|entry| entry.has_snapshot)
}

/// `history diff --request`: the older snapshot is a and the newer is b, so
/// `added` rows belong to b. The newest-first scan skips entries without a
/// snapshot instead of counting them, so a failed send cannot push the pair
/// apart; a failed send that kept a snapshot counts, as it does for
/// `history show --request`.
fn history_diff_pair<'a>(
    history: &'a [HistoryEntry],
    request_id: &str,
    path: &str,
) -> CliResult<(&'a str, &'a str)> {
    let mut snapshots = history
        .iter()
        .filter(|entry| entry.request_id.as_deref() == Some(request_id) && entry.has_snapshot);
    match (snapshots.next(), snapshots.next()) {
        (None, _) => Err(CliError::usage(format!("no snapshot for request: {path}"))),
        (Some(_), None) => Err(CliError::usage(format!(
            "need two snapshots for request: {path}"
        ))),
        (Some(newer), Some(older)) => Ok((&older.id, &newer.id)),
    }
}

/// `history diff <a> <b>` prints what changed between two response bodies.
/// Both arguments take an id or `last`, mixable; only `response.bodyText` is
/// compared, so the ids may belong to different requests. With `--request
/// <path>` the two newest snapshots of that request are compared instead.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryDiffOutput {
    a: String,
    b: String,
    #[serde(flatten)]
    diff: text_diff::Diff,
}

fn history_diff(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let only_changed = take_switch(args, "--only-changed");
    let request_path = take_value(args, "--request")?;
    let rest = positionals(std::mem::take(args))?;
    if request_path.is_some() && !rest.is_empty() {
        return Err(CliError::usage(
            "--request already picks that request's two newest snapshots; drop the <a> <b> arguments",
        ));
    }
    if request_path.is_none() && rest.len() != 2 {
        return Err("Usage: yame-cli history diff <a> <b>|--request <path> [--only-changed]".into());
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (a, b) = match request_path.as_deref() {
        None => (
            resolve_history_show_id(&data.history, &rest[0])?.to_string(),
            resolve_history_show_id(&data.history, &rest[1])?.to_string(),
        ),
        Some(path) => {
            let request_id = history_request_id(&data, path)?;
            let (older, newer) = history_diff_pair(&data.history, &request_id, path)?;
            (older.to_string(), newer.to_string())
        }
    };
    let left = history_diff_body(&state, &data.workspace.id, &a, "a")?;
    let right = history_diff_body(&state, &data.workspace.id, &b, "b")?;
    let mut output = HistoryDiffOutput {
        a,
        b,
        diff: text_diff::diff_body(&left, &right),
    };
    // Say so instead of letting a byte comparison pass for a JSON one.
    if !output.diff.canonical {
        if output.diff.raw {
            eprintln!(
                "raw line diff: a body is over {} characters, JSON is not normalised",
                text_diff::RAW_LIMIT
            );
        } else {
            eprintln!("raw line diff: a body is not JSON, comparing raw lines");
        }
    }
    if globals.json {
        if only_changed {
            output.diff.rows.retain(|row| row.kind != "equal");
        }
        print_json(&output)?;
    } else {
        print_history_diff(&output, only_changed);
        let _ = std::io::stdout().flush();
    }
    if !output.diff.same {
        // Exit 9 answers "did anything change" without parsing the output. The
        // difference is not an error, so no `error:` line is printed for it.
        std::process::exit(9);
    }
    Ok(())
}

/// The comparison reads `response.bodyText`; every failure names which side it
/// came from, because one bad id otherwise hides whether a or b is wrong.
fn history_diff_body(
    state: &AppState,
    workspace_id: &str,
    id: &str,
    side: &str,
) -> CliResult<String> {
    let snapshot = storage::read_history_snapshot(state, workspace_id, id)
        .map_err(|error| CliError::data(format!("{side}: {id}: {error}")))?
        .ok_or_else(|| {
            CliError::data(format!(
                "{side}: no history snapshot for {id}; `yame-cli --json history` lists ids and hasSnapshot"
            ))
        })?;
    match (snapshot.response.body_text, snapshot.response.body_base64) {
        (Some(text), _) => Ok(text),
        (None, Some(_)) => Err(CliError::data(format!(
            "{side}: {id} has a binary response body, there is no text to diff"
        ))),
        (None, None) => Err(CliError::data(format!("{side}: {id} has no response body"))),
    }
}

fn print_history_diff(output: &HistoryDiffOutput, only_changed: bool) {
    let diff = &output.diff;
    if diff.same {
        if !only_changed {
            println!("same");
        }
        return;
    }
    if !only_changed {
        println!(
            "{} added, {} removed, {} unchanged",
            diff.added, diff.removed, diff.equal
        );
    }
    print!("{}", render_diff_rows(&diff.rows));
}

/// One line per row — a change row shows its removed and added line — with a
/// blank line between blocks, so unchanged runs stay invisible.
fn render_diff_rows(rows: &[text_diff::DiffRow]) -> String {
    let mut out = String::new();
    let mut after_equal = false;
    for row in rows {
        if row.kind == "equal" {
            after_equal = true;
            continue;
        }
        if after_equal && !out.is_empty() {
            out.push('\n');
        }
        after_equal = false;
        match row.kind {
            "change" => {
                push_diff_line(&mut out, '-', row.left.as_ref());
                push_diff_line(&mut out, '+', row.right.as_ref());
            }
            "del" => push_diff_line(&mut out, '-', row.left.as_ref()),
            _ => push_diff_line(&mut out, '+', row.right.as_ref()),
        }
    }
    out
}

fn push_diff_line(out: &mut String, sign: char, line: Option<&text_diff::DiffLine>) {
    if let Some(line) = line {
        out.push_str(&format!("{sign} {} | {}\n", line.no, line.text));
    }
}

/// Replays the stored wire request exactly as it was sent then: no variable
/// re-resolution, no hooks and no assertions. The snapshot is the source of
/// truth, so anything that would need to fall back to a partial request is
/// refused instead of guessed.
async fn history_resend(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let yes = take_switch(args, "--yes");
    let rest = positionals(std::mem::take(args))?;
    let [id] = rest.as_slice() else {
        return Err("Usage: yame-cli history resend <id> [--yes]".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let history_entry = match data.history.iter().find(|entry| entry.id == *id) {
        Some(entry) if entry.has_snapshot => entry,
        Some(_) => {
            return Err(resend_refusal(
                id,
                "this history entry has no snapshot (hasSnapshot is false)",
            ))
        }
        None => return Err(resend_refusal(id, "no history entry has that id")),
    };
    let snapshot = match storage::read_history_snapshot(&state, &data.workspace.id, id) {
        Ok(Some(snapshot)) => snapshot,
        Ok(None) => return Err(resend_refusal(id, "the snapshot file is missing")),
        Err(error) => {
            return Err(resend_refusal(
                id,
                &format!("the snapshot is incomplete or unreadable ({error})"),
            ))
        }
    };
    let request = snapshot.request;
    if let Some(missing) = resend_missing_file(&request.body) {
        return Err(resend_refusal(
            id,
            &format!("the snapshot references a local file that no longer exists: {missing}"),
        ));
    }
    let method = request.method.trim().to_ascii_uppercase();
    let label = if method.is_empty() { "(empty)" } else { method.as_str() };
    if !yes && resend_requires_yes(&request.method) {
        return Err(CliError::usage(format!(
            "Refusing to resend {label} {id} without --yes: re-sending a non-GET/HEAD request \
             can repeat a side effect; re-run with --yes to send it"
        )));
    }
    if yes {
        eprintln!(
            "Resending {label} {} (body {} bytes)",
            request.url,
            body_byte_len(&request.body)
        );
    }
    let response = http::execute(
        &state,
        crate::cookies::CookieScope::Workspace(data.workspace.id.clone()),
        request.clone(),
    )
    .await;
    if let Err(error) = storage::record_send(
        &state,
        &data.workspace.id,
        &request,
        &response,
        history_entry.request_name.clone(),
        history_entry.environment_name.clone(),
    ) {
        return Err(CliError::usage(format!(
            "The request was sent, but writing it to history failed: {error}"
        )));
    }
    print_request_run(globals, &response, &[], &[], None, true)?;
    if let Some(error) = &response.error {
        return Err(CliError::transport(format!(
            "{} {}: {}",
            response.status, response.status_text, error.message
        )));
    }
    Ok(())
}

fn resend_refusal(id: &str, reason: &str) -> CliError {
    CliError::usage(format!("Cannot resend {id}: {reason}"))
}

/// Empty and unknown methods count as unsafe: only GET and HEAD have no
/// side effects to repeat.
fn resend_requires_yes(method: &str) -> bool {
    !matches!(method.trim().to_ascii_uppercase().as_str(), "GET" | "HEAD")
}

fn resend_missing_file(body: &WireBody) -> Option<String> {
    let kind = body.kind.trim().to_ascii_lowercase();
    if kind == "binary" {
        return missing_local_file(body.file_path.as_deref());
    }
    if kind == "form-data" {
        for field in &body.form {
            if !field.enabled || !field.field_type.eq_ignore_ascii_case("file") {
                continue;
            }
            if let Some(missing) = missing_local_file(field.file_path.as_deref()) {
                return Some(format!("form field {}: {missing}", field.key.trim()));
            }
        }
    }
    None
}

fn missing_local_file(path: Option<&str>) -> Option<String> {
    let path = path.unwrap_or("").trim();
    if path.is_empty() {
        return Some("no file selected".into());
    }
    if !Path::new(path).is_file() {
        return Some(path.to_string());
    }
    None
}

fn body_byte_len(body: &WireBody) -> usize {
    let kind = body.kind.trim().to_ascii_lowercase();
    match kind.as_str() {
        "" | "none" => 0,
        "binary" => local_file_len(body.file_path.as_deref()),
        "x-www-form-urlencoded" => {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for field in &body.form {
                if field.enabled && !field.field_type.eq_ignore_ascii_case("file") {
                    let key = field.key.trim();
                    if !key.is_empty() {
                        serializer.append_pair(key, &field.value);
                    }
                }
            }
            serializer.finish().len()
        }
        "form-data" => body
            .form
            .iter()
            .filter(|field| field.enabled && !field.key.trim().is_empty())
            .map(|field| {
                if field.field_type.eq_ignore_ascii_case("file") {
                    local_file_len(field.file_path.as_deref())
                } else {
                    field.value.len()
                }
            })
            .sum(),
        _ => body.raw.as_deref().unwrap_or("").len(),
    }
}

fn local_file_len(path: Option<&str>) -> usize {
    path.map(str::trim)
        .and_then(|path| std::fs::metadata(path).ok())
        .map(|meta| meta.len() as usize)
        .unwrap_or(0)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryClearedOutput {
    cleared: usize,
}

/// Destructive commands never prompt — a CLI has no one to ask — and never run
/// without `--yes`. The refusal says what would be lost, so one more call with
/// the flag is enough to proceed.
fn confirm_destructive(yes: bool, refusal: impl FnOnce() -> String) -> CliResult<()> {
    if yes {
        Ok(())
    } else {
        Err(CliError::usage(refusal()))
    }
}

fn history_clear_refusal(count: usize, workspace: &str) -> String {
    let entries = if count == 1 {
        format!("{count} history entry")
    } else {
        format!("{count} history entries")
    };
    format!(
        "Refusing to clear history in workspace \"{workspace}\": this deletes {entries} and every \
         response snapshot; re-run with --yes to confirm"
    )
}

fn history_clear(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let yes = take_switch(args, "--yes");
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let count = data.history.len();
    confirm_destructive(yes, || {
        history_clear_refusal(count, &data.workspace.name)
    })?;
    storage::clear_history(&state, &data.workspace.id)?;
    if globals.json {
        return print_json(&HistoryClearedOutput { cleared: count });
    }
    println!(
        "Cleared {count} history {}",
        if count == 1 { "entry" } else { "entries" }
    );
    Ok(())
}

const E_HELP: &str = "\
Usage: yame-cli env <action>
  env list [--show-secrets]
  env show   <name> [--show-secrets]
  env set    <name> KEY=VALUE... [--secret|--no-secret] [--disabled|--enabled]
  env unset  <name> KEY...
  env create <name> [--use]
  env rename <name|id> <new-name>
  env duplicate <name|id> [--name NEW]
  env import <name|id> --file <path|->
  env rm     <name> --yes
  env use    <name|id|null>

--secret and --disabled set an absolute state for the keys in this call; leave
them out and an existing key keeps the secret/enabled state it already had.
`env use null` clears the active environment (run then falls back to the first).";

fn env_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(E_HELP.into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "list" => env_list(globals, args),
        "show" => env_show(globals, args),
        "set" => env_set(globals, args),
        "unset" => env_unset(globals, args),
        "create" => env_create(globals, args),
        "rename" => env_rename(globals, args),
        "duplicate" => env_duplicate(globals, args),
        "import" => env_import(globals, args),
        "rm" => env_rm(globals, args),
        "use" => env_use(globals, args),
        other => Err(CliError::usage(format!(
            "Unknown env action: {other}\n\n{E_HELP}"
        ))),
    }
}

/// Secret values never leave the CLI unless the caller asked for them, in any
/// command and in either output mode.
const MASKED_SECRET: &str = "********";

fn mask_secrets(env: &Environment) -> Environment {
    let mut masked = env.clone();
    for variable in &mut masked.variables {
        if variable.secret {
            variable.value = MASKED_SECRET.into();
        }
    }
    masked
}

fn env_list(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let show_secrets = take_switch(args, "--show-secrets");
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let environments: Vec<Environment> = data
        .environments
        .iter()
        .map(|env| if show_secrets { env.clone() } else { mask_secrets(env) })
        .collect();
    if globals.json {
        return print_json(&environments);
    }
    for env in &environments {
        let active = data.workspace.active_environment_id.as_deref() == Some(&env.id);
        println!(
            "{} {:<20} {:>2} vars  {}",
            if active { "*" } else { " " },
            env.name,
            env.variables.len(),
            env.id
        );
    }
    Ok(())
}

fn env_show(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let show_secrets = take_switch(args, "--show-secrets");
    let rest = positionals(std::mem::take(args))?;
    let name = rest.first().ok_or("Usage: yame-cli env show <name>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = data
        .environments
        .iter()
        .find(|item| item.name == *name || item.id == *name)
        .ok_or_else(|| format!("Environment not found: {name}"))?;
    let env = if show_secrets { env.clone() } else { mask_secrets(env) };
    if globals.json {
        return print_json(&env);
    }
    print!("{}", serde_yaml::to_string(&env).map_err(|e| e.to_string())?);
    Ok(())
}

/// One environment by name or id, from its own fresh workspace read.
fn environment_in(
    data: &WorkspaceData,
    selector: &str,
) -> CliResult<Environment> {
    data.environments
        .iter()
        .find(|item| item.name == selector || item.id == selector)
        .cloned()
        .ok_or_else(|| CliError::usage(environment_not_found(data, selector)))
}

/// "Environment not found: X" plus what does exist, so a typo is one retry away.
fn environment_not_found(data: &WorkspaceData, selector: &str) -> String {
    if data.environments.is_empty() {
        return format!(
            "Environment not found: {selector}. This workspace has no environments; \
             create one with `yame-cli env create <name>`"
        );
    }
    let known: Vec<&str> = data
        .environments
        .iter()
        .map(|item| item.name.as_str())
        .collect();
    format!(
        "Environment not found: {selector}. Available: {}",
        known.join(", ")
    )
}

/// A tri-state flag pair such as `--secret` / `--no-secret`. `None` means the
/// caller did not say, which for an existing variable means "leave it alone".
fn take_toggle(args: &mut Vec<String>, on: &str, off: &str) -> CliResult<Option<bool>> {
    let yes = take_switch(args, on);
    let no = take_switch(args, off);
    if yes && no {
        return Err(CliError::usage(format!(
            "{on} and {off} contradict each other"
        )));
    }
    Ok(match (yes, no) {
        (true, _) => Some(true),
        (_, true) => Some(false),
        _ => None,
    })
}

fn env_set(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let secret = take_toggle(args, "--secret", "--no-secret")?;
    let enabled = take_toggle(args, "--enabled", "--disabled")?;
    let rest = positionals(std::mem::take(args))?;
    let mut rest = rest.into_iter();
    let name = rest
        .next()
        .ok_or("Usage: yame-cli env set <name> KEY=VALUE... [--secret|--no-secret]")?;
    let assignments: Vec<(String, String)> = rest
        .map(|pair| {
            pair.split_once('=')
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .ok_or_else(|| format!("Expected KEY=VALUE, got {pair}"))
        })
        .collect::<Result<_, _>>()?;
    if assignments.is_empty() {
        return Err("Provide at least one KEY=VALUE".into());
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_in(&data, &name)?;
    let updates = assignments
        .into_iter()
        .map(|(key, value)| {
            let existing = env.variables.iter().find(|item| item.key == key);
            environment_update(key, value, existing, secret, enabled)
        })
        .collect();
    let env = storage::set_environment_variables(
        &state,
        SetEnvironmentVariablesInput {
            workspace_id: data.workspace.id.clone(),
            env_id: env.id.clone(),
            updates,
        },
    )?;
    if globals.json {
        return print_json(&env);
    }
    println!("Updated {} variables in {}", env.variables.len(), env.name);
    Ok(())
}

/// One `env set` update. The flags are still batch-wide (one call, one set of
/// switches), but each key falls back to its own current state when a switch is
/// left out — rewriting a secret without `--secret` used to un-secret it.
fn environment_update(
    key: String,
    value: String,
    existing: Option<&EnvironmentVariable>,
    secret: Option<bool>,
    enabled: Option<bool>,
) -> EnvironmentVariableUpdate {
    EnvironmentVariableUpdate {
        value,
        secret: secret.unwrap_or_else(|| existing.is_some_and(|item| item.secret)),
        enabled: enabled.unwrap_or_else(|| existing.is_none_or(|item| item.enabled)),
        key,
        remove: false,
    }
}

/// Removing a key that is not there is reported, not fatal: a cleanup script
/// stays idempotent. It is named in the summary and in `--json`'s `missing`.
fn env_unset(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let mut rest = rest.into_iter();
    let name = rest.next().ok_or("Usage: yame-cli env unset <name> KEY...")?;
    let keys: Vec<String> = rest.map(|key| key.trim().to_string()).collect();
    if keys.iter().all(String::is_empty) {
        return Err("Usage: yame-cli env unset <name> KEY... (at least one key)".into());
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_in(&data, &name)?;
    let missing: Vec<String> = keys
        .iter()
        .filter(|key| !env.variables.iter().any(|item| item.key == **key))
        .cloned()
        .collect();
    // A key that was never set removes nothing, so it has nothing to warn about.
    let removable: Vec<String> = keys
        .iter()
        .filter(|key| !key.is_empty() && !missing.contains(key))
        .cloned()
        .collect();
    let (scanned, references) = static_references(&data, &removable);
    let updates = keys
        .iter()
        .filter(|key| !key.is_empty())
        .map(|key| EnvironmentVariableUpdate {
            key: key.clone(),
            remove: true,
            ..Default::default()
        })
        .collect();
    let updated = storage::set_environment_variables(
        &state,
        SetEnvironmentVariablesInput {
            workspace_id: data.workspace.id.clone(),
            env_id: env.id.clone(),
            updates,
        },
    )?;
    let mut referenced_by: Vec<ReferencedBy> = Vec::new();
    for hit in &references {
        if !referenced_by
            .iter()
            .any(|item| item.path == hit.path && item.field == hit.field)
        {
            referenced_by.push(ReferencedBy {
                path: hit.path.clone(),
                field: hit.field,
            });
        }
    }
    if globals.json {
        return print_json(&EnvironmentUnsetOutput {
            environment: updated,
            removed: keys
                .iter()
                .filter(|key| !missing.contains(key))
                .cloned()
                .collect(),
            missing,
            referenced_by,
        });
    }
    let removed = keys.len() - missing.len();
    println!(
        "Removed {removed} variable(s) from {}; {} left",
        updated.name,
        updated.variables.len()
    );
    for key in &missing {
        println!("  {key} was not set; nothing to remove");
    }
    if references.is_empty() {
        eprintln!(
            "No static references to the removed key(s) across {scanned} request(s){REFERENCE_SCOPE_NOTE}"
        );
        return Ok(());
    }
    for key in &removable {
        let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
        for hit in references.iter().filter(|hit| hit.key == *key) {
            match groups.iter_mut().find(|(path, _)| *path == hit.path) {
                Some((_, fields)) => {
                    if !fields.contains(&hit.field) {
                        fields.push(hit.field);
                    }
                }
                None => groups.push((hit.path.as_str(), vec![hit.field])),
            }
        }
        if groups.is_empty() {
            continue;
        }
        let listed: Vec<String> = groups
            .iter()
            .map(|(path, fields)| format!("{path} ({})", fields.join(", ")))
            .collect();
        eprintln!(
            "{} request(s) still reference {key}: {}{REFERENCE_SCOPE_NOTE}",
            groups.len(),
            listed.join(" · ")
        );
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentUnsetOutput {
    environment: Environment,
    removed: Vec<String>,
    missing: Vec<String>,
    referenced_by: Vec<ReferencedBy>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReferencedBy {
    path: String,
    /// One of `url`, `params`, `headers`, `body.raw`, `auth`, `hooks`.
    field: &'static str,
}

/// One statically written `{{key}}` found in the workspace. `path` is the
/// request's display path; workspace-level hooks are reported as `workspace`.
struct StaticReference {
    path: String,
    field: &'static str,
    key: String,
}

const REFERENCE_SCOPE_NOTE: &str = " — checked static {{ident}} references in workspace YAML only; \
     script bodies, dynamic concatenation and external files are not covered";

/// The send path interpolates these fields; scripts and hook destinations are
/// code/names, so a literal `{{ident}}` there is not a reference.
fn static_references(data: &WorkspaceData, keys: &[String]) -> (usize, Vec<StaticReference>) {
    let mut hits = Vec::new();
    let mut scanned = 0;
    for (path, node) in all_nodes(data) {
        let TreeNode::Request(request) = node else {
            continue;
        };
        scanned += 1;
        for (field, texts) in request_fields(request) {
            for key in keys {
                if texts.iter().any(|text| mentions(text, key)) {
                    hits.push(StaticReference {
                        path: path.clone(),
                        field,
                        key: key.clone(),
                    });
                }
            }
        }
    }
    let workspace_hook_texts = hook_texts(&data.hooks);
    for key in keys {
        if workspace_hook_texts.iter().any(|text| mentions(text, key)) {
            hits.push(StaticReference {
                path: "workspace".into(),
                field: "hooks",
                key: key.clone(),
            });
        }
    }
    (scanned, hits)
}

fn request_fields(request: &RequestNode) -> [(&'static str, Vec<&str>); 6] {
    [
        ("url", vec![request.url.as_str()]),
        ("params", pair_texts(&request.params)),
        ("headers", pair_texts(&request.headers)),
        ("body.raw", vec![request.body.raw.as_str()]),
        ("auth", auth_texts(&request.auth)),
        ("hooks", hook_texts(&request.hooks)),
    ]
}

fn pair_texts(pairs: &[KeyValue]) -> Vec<&str> {
    pairs
        .iter()
        .flat_map(|pair| [pair.key.as_str(), pair.value.as_str()])
        .collect()
}

fn auth_texts(auth: &AuthConfig) -> Vec<&str> {
    let mut texts = vec![
        auth.token.as_str(),
        auth.username.as_str(),
        auth.password.as_str(),
        auth.key.as_str(),
        auth.value.as_str(),
    ];
    texts.extend(oauth_texts(&auth.oauth2));
    texts
}

fn oauth_texts(config: &OAuth2Config) -> Vec<&str> {
    vec![
        config.token_url.as_str(),
        config.authorization_url.as_str(),
        config.client_id.as_str(),
        config.client_secret.as_str(),
        config.scope.as_str(),
        config.redirect_uri.as_str(),
    ]
}

fn hook_texts(hooks: &[Hook]) -> Vec<&str> {
    let mut texts = Vec::new();
    for hook in hooks {
        texts.extend(oauth_texts(&hook.oauth2));
        texts.extend(hook.variables.iter().map(|row| row.value.as_str()));
    }
    texts
}

/// Every `{{ ident }}` name in `text`, trimmed for comparison; `{{token}}`
/// matches `token`, `{{tokenSuffix}}` does not.
fn static_idents(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || loop {
        let start = rest.find("{{")?;
        let after = &rest[start + 2..];
        let end = after.find("}}")?;
        rest = &after[end + 2..];
        let name = after[..end].trim();
        if !name.is_empty() {
            return Some(name);
        }
    })
}

fn mentions(text: &str, key: &str) -> bool {
    static_idents(text).any(|ident| ident == key)
}

/// An empty environment, mirroring the app's "new environment" button: no
/// variables, and `--use` points the workspace at it right away.
fn env_create(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let make_active = take_switch(args, "--use");
    let rest = positionals(std::mem::take(args))?;
    let [name] = rest.as_slice() else {
        return Err("Usage: yame-cli env create <name> [--use]".into());
    };
    if name.trim().is_empty() {
        return Err(CliError::usage("The environment name cannot be empty"));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    if let Some(existing) = data
        .environments
        .iter()
        .find(|item| item.name.eq_ignore_ascii_case(name))
    {
        return Err(CliError::usage(format!(
            "Environment \"{}\" already exists ({}). Rename or delete it first — \
             `env set` adds variables to an existing environment",
            existing.name, existing.id
        )));
    }
    // `save_environment` with an id creates a duplicate, so an empty id is what
    // asks storage to mint a fresh one.
    let env = storage::save_environment(
        &state,
        SaveEnvironmentInput {
            workspace_id: data.workspace.id.clone(),
            env: EnvironmentInput {
                id: None,
                name: name.trim().to_string(),
                variables: Vec::new(),
                make_active,
            },
        },
    )?;
    if globals.json {
        return print_json(&env);
    }
    println!(
        "Created environment {} ({}), {} variables{}",
        env.name,
        env.id,
        env.variables.len(),
        if make_active { "; it is now active" } else { "" }
    );
    Ok(())
}

fn env_rename(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [selector, new_name] = rest.as_slice() else {
        return Err("Usage: yame-cli env rename <name|id> <new-name>".into());
    };
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err(CliError::usage("The environment name cannot be empty"));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_in(&data, selector)?;
    let renamed = if env.name == new_name {
        env
    } else {
        ensure_environment_name_free(&data, new_name, Some(&env.id))?;
        storage::save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: data.workspace.id.clone(),
                env: EnvironmentInput {
                    id: Some(env.id),
                    name: new_name.to_string(),
                    variables: env.variables,
                    make_active: false,
                },
            },
        )?
    };
    if globals.json {
        return print_json(&renamed);
    }
    println!("Environment {} ({})", renamed.name, renamed.id);
    Ok(())
}

fn env_duplicate(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let name = take_value(args, "--name")?;
    let rest = positionals(std::mem::take(args))?;
    let [selector] = rest.as_slice() else {
        return Err("Usage: yame-cli env duplicate <name|id> [--name NEW]".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let source = environment_in(&data, selector)?;
    let new_name = match name {
        Some(raw) if !raw.trim().is_empty() => raw.trim().to_string(),
        Some(_) => return Err(CliError::usage("The environment name cannot be empty")),
        None => copy_environment_name(&source.name, &data.environments),
    };
    ensure_environment_name_free(&data, &new_name, None)?;
    let env = storage::save_environment(
        &state,
        SaveEnvironmentInput {
            workspace_id: data.workspace.id.clone(),
            env: EnvironmentInput {
                id: None,
                name: new_name,
                variables: source.variables,
                make_active: false,
            },
        },
    )?;
    if globals.json {
        return print_json(&env);
    }
    println!(
        "Duplicated environment {} as {} ({}), {} variables",
        source.name,
        env.name,
        env.id,
        env.variables.len()
    );
    Ok(())
}

fn ensure_environment_name_free(
    data: &WorkspaceData,
    name: &str,
    except_id: Option<&str>,
) -> CliResult<()> {
    if let Some(existing) = data.environments.iter().find(|item| {
        item.name.eq_ignore_ascii_case(name) && Some(item.id.as_str()) != except_id
    }) {
        return Err(CliError::usage(format!(
            "Environment \"{}\" already exists ({}). Rename or delete it first",
            existing.name, existing.id
        )));
    }
    Ok(())
}

/// The app's copy naming: "Default copy", then "Default copy 2", 3, ...
fn copy_environment_name(source: &str, environments: &[Environment]) -> String {
    let taken = |name: &str| {
        environments
            .iter()
            .any(|item| item.name.eq_ignore_ascii_case(name))
    };
    let first = format!("{source} copy");
    if !taken(&first) {
        return first;
    }
    let mut n = 2;
    loop {
        let candidate = format!("{source} copy {n}");
        if !taken(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn env_import(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let file = take_value(args, "--file")?;
    let rest = positionals(std::mem::take(args))?;
    let [selector] = rest.as_slice() else {
        return Err("Usage: yame-cli env import <name|id> --file <path|->".into());
    };
    let file = file.ok_or("Usage: yame-cli env import <name|id> --file <path|->")?;
    let text = read_file_or_stdin(&file)?;
    let (entries, ignored) = parse_dotenv(&text);
    if entries.is_empty() {
        return Err(CliError::usage(format!(
            "No KEY=VALUE lines found in {file}; nothing was written"
        )));
    }
    let count = entries.len();
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_in(&data, selector)?;
    let updates = entries
        .into_iter()
        .map(|(key, value)| {
            let existing = env.variables.iter().find(|item| item.key == key);
            environment_update(key, value, existing, None, None)
        })
        .collect();
    let env = storage::set_environment_variables(
        &state,
        SetEnvironmentVariablesInput {
            workspace_id: data.workspace.id.clone(),
            env_id: env.id.clone(),
            updates,
        },
    )?;
    if globals.json {
        return print_json(&env);
    }
    println!(
        "Imported {count} variable(s) into {} ({ignored} line(s) ignored)",
        env.name
    );
    Ok(())
}

fn read_file_or_stdin(path: &str) -> Result<String, String> {
    if path == "-" {
        let mut raw = String::new();
        std::io::stdin()
            .read_to_string(&mut raw)
            .map_err(|e| format!("Could not read stdin: {e}"))?;
        Ok(raw)
    } else {
        std::fs::read_to_string(path).map_err(|e| format!("Could not read {path}: {e}"))
    }
}

/// The app's `parseDotEnv` rules: `KEY=VALUE` per line, optional `export`
/// prefix, paired quotes stripped, comments and unparsable lines counted as
/// ignored. Later duplicates win when the storage applies them in order.
fn parse_dotenv(text: &str) -> (Vec<(String, String)>, usize) {
    let mut entries = Vec::new();
    let mut ignored = 0;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let body = match line.strip_prefix("export") {
            Some(rest) if rest.starts_with(char::is_whitespace) => rest.trim_start(),
            _ => line,
        };
        if body.starts_with('#') {
            ignored += 1;
            continue;
        }
        let Some((key, value)) = body.split_once('=') else {
            ignored += 1;
            continue;
        };
        let key = key.trim_end();
        if !is_dotenv_key(key) {
            ignored += 1;
            continue;
        }
        entries.push((key.to_string(), unquote(value.trim()).to_string()));
    }
    (entries, ignored)
}

fn is_dotenv_key(key: &str) -> bool {
    let mut chars = key.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn unquote(value: &str) -> &str {
    let mut chars = value.chars();
    let Some(quote) = chars.next() else {
        return value;
    };
    if value.len() >= 2 && (quote == '"' || quote == '\'') && value.ends_with(quote) {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

/// `delete_environment` already decides which environment becomes active when
/// the deleted one was; the CLI only reports the answer.
fn env_rm(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let yes = take_switch(args, "--yes");
    let rest = positionals(std::mem::take(args))?;
    let [name] = rest.as_slice() else {
        return Err("Usage: yame-cli env rm <name> --yes".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_in(&data, name)?;
    let was_active = data.workspace.active_environment_id.as_deref() == Some(env.id.as_str());
    confirm_destructive(yes, || env_rm_refusal(&env))?;
    let active_id = storage::delete_environment(&state, &data.workspace.id, &env.id)?;
    let after = storage::load_workspace(&state, &data.workspace.id)?;
    let active_name = active_id.as_deref().and_then(|id| {
        after
            .environments
            .iter()
            .find(|item| item.id == id)
            .map(|item| item.name.clone())
    });
    if globals.json {
        return print_json(&EnvironmentRemovedOutput {
            deleted: true,
            name: env.name,
            id: env.id,
            active_environment_id: active_id,
            active_environment_name: active_name,
        });
    }
    println!(
        "Deleted environment {} ({})",
        env.name, env.id
    );
    if was_active {
        match &active_name {
            Some(active) => println!("Active environment is now {active}"),
            None => println!("No environment is active any more"),
        }
    }
    Ok(())
}

fn env_rm_refusal(env: &Environment) -> String {
    let count = env.variables.len();
    format!(
        "Refusing to delete environment \"{}\": this removes its {count} variable(s) together \
         with every secret value stored for it; re-run with --yes to confirm",
        env.name
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentRemovedOutput {
    deleted: bool,
    name: String,
    id: String,
    active_environment_id: Option<String>,
    active_environment_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentUseOutput {
    active_environment_id: Option<String>,
    active_environment_name: Option<String>,
}

fn env_use(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [selector] = rest.as_slice() else {
        return Err("Usage: yame-cli env use <name|id|null>".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    // `null`, `none` and `-` all read as "no environment". `null` is the
    // documented spelling; the others cost nothing and match YAML habits.
    let cleared = matches!(selector.as_str(), "null" | "none" | "-");
    let env = if cleared {
        None
    } else {
        Some(environment_in(&data, selector)?)
    };
    let id = env.as_ref().map(|item| item.id.clone());
    storage::set_active_environment(&state, &data.workspace.id, id.clone())?;
    let output = EnvironmentUseOutput {
        active_environment_id: id,
        active_environment_name: env.as_ref().map(|item| item.name.clone()),
    };
    if globals.json {
        return print_json(&output);
    }
    match &output.active_environment_name {
        Some(name) => println!("Active environment: {name}"),
        None => println!(
            "No active environment; run uses the first one ({})",
            data.environments
                .first()
                .map(|item| item.name.as_str())
                .unwrap_or("none exists")
        ),
    }
    Ok(())
}

/* ------------------------------------------------------------------ */
/* hooks                                                               */
/* ------------------------------------------------------------------ */

const H_HELP: &str = "\
Usage: yame-cli hook <action>
  hook ls     [<request-path>] [--scope workspace]
  hook add    [<request-path>] [--scope workspace] --json <hook|@file|-> | --file <path|->
  hook rm     <selector> [<request-path>] [--scope workspace]
  hook toggle <selector> [<request-path>] [--scope workspace] [--enable|--disable]

  A <request-path> means the request's own hooks. Without one, --scope workspace
  is required; giving both, or neither, is a usage error. <selector> matches the
  hook id, its exact name, or a 1-based index into the list.
  `add` appends one hook and only needs name and type; everything else takes the
  default for that type. Invalid type/timing or a missing required field is a
  data error (exit 4) — nothing is normalised behind your back.";

fn hook_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(H_HELP.into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "ls" => hook_ls(globals, args),
        "add" => hook_add(globals, args),
        "rm" => hook_rm(globals, args),
        "toggle" => hook_toggle(globals, args),
        other => Err(CliError::usage(format!(
            "Unknown hook action: {other}\n\n{H_HELP}"
        ))),
    }
}

/// Where a hook lives. The two scopes are different files — `hooks:` on the
/// request node versus `hooks:` on `workspace.yaml` — and the CLI refuses to
/// guess between them.
#[derive(Clone, Copy, Debug, PartialEq)]
enum HookScope {
    Request,
    Workspace,
}

/// Splits the scope flag from the positionals. `--scope` accepts `workspace` or
/// `request`; a `<request-path>` on its own already means request scope, so the
/// `--scope request` spelling only exists to read naturally. Callers decide how
/// many positionals they own — `hook add`/`ls` take at most a path, while `rm`
/// and `toggle` take a selector and then a path — so `positionals` is left to
/// them.
fn hook_scope_flag(args: &mut Vec<String>) -> CliResult<Option<HookScope>> {
    match take_value(args, "--scope")?.as_deref() {
        None => Ok(None),
        Some("workspace") => Ok(Some(HookScope::Workspace)),
        Some("request") => Ok(Some(HookScope::Request)),
        Some(other) => Err(CliError::usage(format!(
            "Unknown --scope {other}: use `workspace` or `request` (a <request-path> already \
             means request scope)"
        ))),
    }
}

/// Decides request scope versus workspace scope, and refuses to guess when the
/// two ways of asking disagree.
fn hook_scope(
    flag: Option<HookScope>,
    path: Option<&str>,
    usage: &str,
) -> CliResult<(HookScope, Option<String>)> {
    match (flag, path) {
        (Some(HookScope::Workspace), Some(_)) => Err(CliError::usage(format!(
            "--scope workspace and a <request-path> cannot both be given: a path already means \
             request scope (usage: {usage})"
        ))),
        (Some(HookScope::Workspace), None) => Ok((HookScope::Workspace, None)),
        (Some(HookScope::Request), None) => Err(CliError::usage(format!(
            "Scope is request but no <request-path> was given (usage: {usage})"
        ))),
        (_, Some(path)) => Ok((HookScope::Request, Some(path.to_string()))),
        (None, None) => Err(CliError::usage(format!(
            "{usage}\nNo <request-path> was given, so say where the hooks are: --scope workspace"
        ))),
    }
}

/// The hooks a command is about, plus the request they belong to when the
/// scope is a request.
fn hook_target(
    globals: &Globals,
    scope: HookScope,
    path: Option<&str>,
) -> CliResult<(AppState, WorkspaceData, Option<RequestNode>, Vec<Hook>)> {
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    match scope {
        HookScope::Workspace => {
            let hooks = data.hooks.clone();
            Ok((state, data, None, hooks))
        }
        HookScope::Request => {
            let path = path.ok_or("A request path is required for request scope")?;
            let (_, node) = resolve(&data, path)?;
            let TreeNode::Request(request) = node else {
                return Err(CliError::usage(format!(
                    "{path} is not a request; only requests carry their own hooks"
                )));
            };
            let (request, hooks) = (request.clone(), request.hooks.clone());
            Ok((state, data, Some(request), hooks))
        }
    }
}

/// Writes the whole hook list back through the matching storage entry point.
/// Appending is "read all, push, write all" — an environment that reads hooks
/// through the app sees no change until the write lands.
fn write_hooks(
    state: &AppState,
    data: &WorkspaceData,
    request: Option<&RequestNode>,
    hooks: Vec<Hook>,
) -> CliResult<Vec<Hook>> {
    match request {
        Some(request) => {
            let patch = RequestPatch {
                hooks: Some(hooks),
                ..Default::default()
            };
            let node = storage::update_request_with_hint(
                state,
                &data.workspace.id,
                &request.id,
                Some(&request.rel_path),
                patch,
            )?;
            Ok(match node {
                TreeNode::Request(updated) => updated.hooks,
                _ => Vec::new(),
            })
        }
        None => Ok(storage::save_workspace_hooks(
            state,
            SaveWorkspaceHooksInput {
                workspace_id: data.workspace.id.clone(),
                hooks,
            },
        )?),
    }
}

/// `id` > exact `name` > 1-based index, the same order `assert` uses.
fn select_hook(hooks: &[Hook], selector: &str) -> CliResult<usize> {
    if let Some(index) = hooks.iter().position(|hook| hook.id == selector) {
        return Ok(index);
    }
    if let Some(index) = hooks.iter().position(|hook| hook.name == selector) {
        return Ok(index);
    }
    if let Ok(number) = selector.parse::<usize>() {
        if number >= 1 && number <= hooks.len() {
            return Ok(number - 1);
        }
        if hooks.is_empty() {
            return Err(CliError::usage(format!(
                "No hooks at this scope, so index {number} cannot match"
            )));
        }
        return Err(CliError::usage(format!(
            "Hook index {number} is out of range: there are {} hook(s) (1-based)\n{}",
            hooks.len(),
            hook_listing(hooks)
        )));
    }
    Err(CliError::usage(format!(
        "No hook matches \"{selector}\" by id, name or index\n{}",
        hook_listing(hooks)
    )))
}

fn hook_listing(hooks: &[Hook]) -> String {
    if hooks.is_empty() {
        return "  (there are no hooks at this scope yet)".into();
    }
    let mut out = String::from("Pick one:");
    for (index, hook) in hooks.iter().enumerate() {
        out.push_str(&format!(
            "\n  {}  {:<20} {:<8} {}{}",
            index + 1,
            hook.name,
            hook.hook_type,
            hook.timing,
            if hook.enabled { "" } else { " (disabled)" }
        ));
    }
    out
}

const H_LS_USAGE: &str = "Usage: yame-cli hook ls [<request-path>] [--scope workspace]";
const H_ADD_USAGE: &str =
    "Usage: yame-cli hook add [<request-path>] [--scope workspace] --json <hook|@file|->";
const H_RM_USAGE: &str =
    "Usage: yame-cli hook rm <selector> [<request-path>] [--scope workspace]";
const H_TOGGLE_USAGE: &str =
    "Usage: yame-cli hook toggle <selector> [<request-path>] [--scope workspace] [--enable|--disable]";

fn hook_ls(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let flag = hook_scope_flag(args)?;
    let rest = positionals(std::mem::take(args))?;
    if rest.len() > 1 {
        return Err(CliError::usage(H_LS_USAGE));
    }
    let (scope, path) = hook_scope(flag, rest.first().map(String::as_str), H_LS_USAGE)?;
    let (_, _, _, hooks) = hook_target(globals, scope, path.as_deref())?;
    if globals.json {
        return print_json(&hooks);
    }
    if hooks.is_empty() {
        println!("No hooks at this scope");
        return Ok(());
    }
    for (index, hook) in hooks.iter().enumerate() {
        println!("{}", hook_line(index, hook));
    }
    Ok(())
}

/// One row: index, state, name, type|timing, and whatever that type needs.
fn hook_line(index: usize, hook: &Hook) -> String {
    let detail = match hook.hook_type.as_str() {
        "request" => format!("-> {}", hook.request_id.as_deref().unwrap_or("-")),
        "extract" => {
            let variables: Vec<&str> = hook
                .extractions
                .iter()
                .map(|extraction| extraction.variable.as_str())
                .collect();
            format!("-> {}", variables.join(","))
        }
        "oauth" => format!("-> {{{{{}}}}}", hook.variable),
        "delay" => format!("-> {} ms", hook.delay_ms),
        "set" => {
            let keys: Vec<&str> = hook
                .variables
                .iter()
                .map(|variable| variable.key.trim())
                .filter(|key| !key.is_empty())
                .collect();
            format!("-> {}", keys.join(","))
        }
        _ => String::new(),
    };
    format!(
        "{}. [{}] {:<20} {:<8} {:<4} {}",
        index + 1,
        if hook.enabled { "on" } else { "off" },
        hook.name,
        hook.hook_type,
        hook.timing,
        detail
    )
}

/// The six hook types, each with the timing it is allowed to have.
const HOOK_TYPES: [&str; 6] = ["script", "request", "extract", "oauth", "delay", "set"];

/// The timings a hook type may use. `extract` reads the response it just got and
/// `oauth` mints the token the request that follows needs, so neither has a
/// choice; `script` and `request` accept both.
fn allowed_hook_timings(hook_type: &str) -> &'static [&'static str] {
    match hook_type {
        "extract" => &["post"],
        "oauth" => &["pre"],
        _ => &["pre", "post"],
    }
}

/// What `timing` becomes when the hook JSON leaves it out. For a type with only
/// one legal timing that is the answer by definition.
fn default_hook_timing(hook_type: &str) -> &'static str {
    match hook_type {
        "extract" => "post",
        _ => "pre",
    }
}

fn hook_add(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    // `--json` is the documented spelling; `--file` is the same source flag
    // `req update --patch` accepts, for callers that keep hooks on disk.
    let source = match (take_value(args, "--json")?, take_value(args, "--file")?) {
        (Some(_), Some(_)) => {
            return Err(CliError::usage(
                "Give one source: --json <hook|@file|-> or --file <path|->",
            ))
        }
        (Some(source), None) | (None, Some(source)) => Some(source),
        (None, None) => None,
    };
    let flag = hook_scope_flag(args)?;
    let rest = positionals(std::mem::take(args))?;
    if rest.len() > 1 {
        return Err(CliError::usage(H_ADD_USAGE));
    }
    let (scope, path) = hook_scope(flag, rest.first().map(String::as_str), H_ADD_USAGE)?;
    let source = source.ok_or(CliError::usage(H_ADD_USAGE))?;
    let (state, data, request, mut hooks) = hook_target(globals, scope, path.as_deref())?;
    let hook = build_hook(&read_patch(&source)?, &data)?;
    hooks.push(hook);
    let written = write_hooks(&state, &data, request.as_ref(), hooks)?;
    if globals.json {
        return print_json(&written);
    }
    let added = written.last().cloned().unwrap_or_default();
    println!(
        "Added hook \"{}\" ({} {}), {} total",
        added.name,
        added.hook_type,
        added.timing,
        written.len()
    );
    Ok(())
}

/// Validates one hook before anything is written, and returns it with its
/// defaults filled in. Everything here is exit 4: a wrong `type`, a `request`
/// hook without a request that exists, an `extract` hook without a variable, or
/// a `timing` that conflicts with the type.
///
/// `normalize_hooks` in storage is deliberately not the gate: it rewrites bad
/// values into plausible ones (an unknown type becomes `script`), so a typo
/// would only surface much later, at `flow run` time.
fn build_hook(raw: &str, data: &WorkspaceData) -> CliResult<Hook> {
    let raw = raw.trim();
    let parsed: serde_json::Value = serde_json::from_str(raw).map_err(|error| {
        CliError::data(format!(
            "Invalid hook JSON: {error}\n\
             A hook needs at least {{\"name\":\"...\",\"type\":\"script|request|extract|oauth|delay|set\"}}"
        ))
    })?;
    let mut hook: Hook = serde_json::from_value(parsed.clone()).map_err(|error| {
        CliError::data(format!("Invalid hook: {error}"))
    })?;
    let hook_type = hook.hook_type.trim().to_lowercase();
    if !HOOK_TYPES.contains(&hook_type.as_str()) {
        return Err(CliError::data(format!(
            "Invalid hook type {:?}: use one of {}",
            hook.hook_type,
            HOOK_TYPES.join(", ")
        )));
    }
    hook.hook_type = hook_type.clone();
    hook.name = hook.name.trim().to_string();
    if hook.name.is_empty() {
        return Err(CliError::data("A hook needs a name"));
    }
    // Only an explicit `timing` is checked, so leaving it out takes the type's
    // default instead of tripping over the `Hook` default (`pre`).
    let allowed = allowed_hook_timings(&hook_type);
    let explicit_timing = parsed
        .get("timing")
        .and_then(serde_json::Value::as_str)
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    match explicit_timing {
        Some(timing) if !allowed.contains(&timing.as_str()) => {
            return Err(CliError::data(format!(
                "A hook of type {hook_type:?} cannot run at {timing:?}: use {}",
                allowed
                    .iter()
                    .map(|value| format!("{value:?}"))
                    .collect::<Vec<_>>()
                    .join(" or ")
            )))
        }
        Some(timing) => hook.timing = timing,
        // `extract` and `oauth` only have one legal timing and it becomes their
        // default; `script` and `request` default to `pre`.
        None => hook.timing = default_hook_timing(&hook_type).to_string(),
    }
    // Empty extraction rows are dropped, exactly as the app does when a row is
    // added but not filled in — but an extract hook must keep at least one.
    hook.extractions
        .retain(|extraction| !extraction.variable.trim().is_empty());
    match hook_type.as_str() {
        "request" => {
            let id = hook
                .request_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| {
                    CliError::data(
                        "A hook of type \"request\" needs \"requestId\": the id of a request in \
                         this workspace",
                    )
                })?;
            let known = all_nodes(data)
                .into_iter()
                .any(|(_, node)| matches!(node, TreeNode::Request(item) if item.id == id));
            if !known {
                return Err(CliError::data(format!(
                    "requestId {id} is not a request in this workspace; use `yame-cli --json ls -r` \
                     to find the id or pass a request path and resolve its id"
                )));
            }
            hook.request_id = Some(id.to_string());
        }
        "extract" => {
            if hook.extractions.is_empty() {
                return Err(CliError::data(
                    "A hook of type \"extract\" needs at least one extraction with a \"variable\" \
                     (rows without one are dropped)",
                ));
            }
        }
        "oauth" => {
            hook.variable = hook.variable.trim().to_string();
            if hook.variable.is_empty() {
                return Err(CliError::data(
                    "A hook of type \"oauth\" needs \"variable\": the environment variable it \
                     writes the token to",
                ));
            }
        }
        "delay" => {
            let missing = || {
                CliError::data(
                    "A hook of type \"delay\" needs \"delayMs\": milliseconds to wait \
                     (0-600000)",
                )
            };
            let raw = parsed.get("delayMs").ok_or_else(missing)?;
            let ms = raw.as_u64().ok_or_else(|| {
                CliError::data("delayMs must be a whole number of milliseconds between 0 and 600000")
            })?;
            if ms > HOOK_DELAY_MAX_MS {
                return Err(CliError::data(format!(
                    "delayMs {ms} is above the maximum of {HOOK_DELAY_MAX_MS} ms (10 minutes)"
                )));
            }
            hook.delay_ms = ms;
        }
        "set" => {
            hook.variables
                .retain(|variable| !variable.key.trim().is_empty());
            for variable in &mut hook.variables {
                variable.key = variable.key.trim().to_string();
            }
            if hook.variables.is_empty() {
                return Err(CliError::data(
                    "A hook of type \"set\" needs at least one variable with a \"key\" \
                     (rows without one are dropped)",
                ));
            }
        }
        _ => {}
    }
    Ok(hook)
}

fn hook_rm(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let flag = hook_scope_flag(args)?;
    let rest = positionals(std::mem::take(args))?;
    let (scope, selector, path) = hook_selector_and_path(flag, rest, H_RM_USAGE)?;
    let (state, data, request, mut hooks) = hook_target(globals, scope, path.as_deref())?;
    let index = select_hook(&hooks, &selector)?;
    let removed = hooks.remove(index);
    write_hooks(&state, &data, request.as_ref(), hooks)?;
    if globals.json {
        return print_json(&HookRemovedOutput {
            removed: true,
            name: removed.name,
            id: removed.id,
            selector,
        });
    }
    println!("Removed hook \"{}\"", removed.name);
    Ok(())
}

/// `hook rm` and `hook toggle` read `<selector> [<request-path>]`. Two
/// positionals are selector-then-path; one is a bare selector, which still has
/// to resolve its scope — through `hook_scope`, so "both, or neither" is
/// answered in one place.
fn hook_selector_and_path(
    flag: Option<HookScope>,
    rest: Vec<String>,
    usage: &str,
) -> CliResult<(HookScope, String, Option<String>)> {
    match rest.as_slice() {
        [selector, path] => {
            let (scope, path) = hook_scope(flag, Some(path.as_str()), usage)?;
            Ok((scope, selector.clone(), path))
        }
        [selector] => {
            let (scope, path) = hook_scope(flag, None, usage)?;
            Ok((scope, selector.clone(), path))
        }
        _ => Err(CliError::usage(usage)),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HookRemovedOutput {
    removed: bool,
    name: String,
    id: String,
    selector: String,
}

fn hook_toggle(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let enable = take_switch(args, "--enable");
    let disable = take_switch(args, "--disable");
    if enable && disable {
        return Err(CliError::usage("--enable and --disable contradict each other"));
    }
    let flag = hook_scope_flag(args)?;
    let rest = positionals(std::mem::take(args))?;
    let (scope, selector, path) = hook_selector_and_path(flag, rest, H_TOGGLE_USAGE)?;
    let (state, data, request, mut hooks) = hook_target(globals, scope, path.as_deref())?;
    let index = select_hook(&hooks, &selector)?;
    let before = hooks[index].enabled;
    // Without a flag the state flips; with one it is set outright so a script
    // can be idempotent.
    let after = match (enable, disable) {
        (true, _) => true,
        (_, true) => false,
        _ => !before,
    };
    hooks[index].enabled = after;
    let name = hooks[index].name.clone();
    let written = write_hooks(&state, &data, request.as_ref(), hooks)?;
    let updated = written.get(index).cloned().unwrap_or_default();
    if globals.json {
        return print_json(&updated);
    }
    println!(
        "Hook \"{name}\" {}",
        if after { "enabled" } else { "disabled" }
    );
    Ok(())
}

fn import_project(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli import <file>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let summary = importer::import(&state, &data.workspace.id, path)?;
    if globals.json {
        return print_json(&summary);
    }
    println!(
        "Imported {} from {}: {} requests, {} folders, {} environments",
        summary.project, summary.format, summary.requests, summary.containers, summary.environments
    );
    Ok(())
}

async fn git_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli git status|commit".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "status" => {
            positionals(std::mem::take(args))?;
            let (state, boot) = open(globals)?;
            let data = workspace(globals, &state, &boot)?;
            let status = git::status(std::path::Path::new(&data.data_dir));
            if globals.json {
                return print_json(&status);
            }
            if !status.available {
                println!("git is not installed");
                return Ok(());
            }
            if !status.initialized {
                println!("not a git repository");
                return Ok(());
            }
            println!(
                "{}{}",
                status.branch.unwrap_or_else(|| "-".into()),
                if status.clean { "  clean" } else { "" }
            );
            for change in &status.changes {
                println!("{} {}", change.status, change.path);
            }
            Ok(())
        }
        "commit" => {
            let message = take_value(args, "-m")?.unwrap_or_else(|| "chore: update workspace".into());
            positionals(std::mem::take(args))?;
            let (state, boot) = open(globals)?;
            let data = workspace(globals, &state, &boot)?;
            let result = git::commit(
                &state,
                std::path::Path::new(&data.data_dir),
                &message,
            )
            .await?;
            if globals.json {
                return print_json(&result);
            }
            println!("{}", result.message);
            Ok(())
        }
        other => Err(CliError::usage(format!("Unknown git action: {other}"))),
    }
}

/* ------------------------------------------------------------------ */
/* version centre                                                      */
/* ------------------------------------------------------------------ */

fn version_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(
            "Usage: yame-cli version changes|snapshots|show <hash>|diff [<hash>]|restore <hash>"
                .into(),
        );
    }
    let action = args.remove(0);
    match action.as_str() {
        "changes" => version_changes(globals, args),
        "snapshots" => version_snapshots(globals, args),
        "show" => version_show(globals, args),
        "diff" => version_diff(globals, args),
        "restore" => version_restore(globals, args),
        other => Err(CliError::usage(format!("Unknown version action: {other}"))),
    }
}

/// `version changes` carries both halves the app's version panel shows: the
/// entity list (`versionChanges`) and the sensitive-value scan
/// (`versionSensitive`), so an agent does not need two round trips.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VersionChangesOutput {
    changes: Vec<ChangeEntity>,
    sensitive: Vec<SensitiveFinding>,
}

/// One entity plus its field-level diff. Both halves are existing model types;
/// the pair is the only new shape, and `version diff` prints an array of them.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EntityDiffEntry {
    entity: ChangeEntity,
    diff: EntityDiff,
}

fn version_changes(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let changes = version::changes(&state, &data.workspace.id, None)?;
    let sensitive = version::sensitive_findings(&state, &data.workspace.id)?;
    if globals.json {
        return print_json(&VersionChangesOutput { changes, sensitive });
    }
    if changes.is_empty() {
        println!("No uncommitted changes");
    }
    for entity in &changes {
        println!("{}", change_line(entity));
    }
    for finding in &sensitive {
        println!(
            "sensitive {}  {} · {}  {}",
            finding.code,
            finding.name,
            finding.field,
            finding.path.clone().unwrap_or_default()
        );
    }
    Ok(())
}

fn change_line(entity: &ChangeEntity) -> String {
    let name = match entity.container.as_deref() {
        Some(container) if !container.is_empty() => format!("{container}/{name}", name = entity.name),
        _ => entity.name.clone(),
    };
    let detail = entity
        .detail
        .as_deref()
        .map(|detail| format!("  {detail}"))
        .unwrap_or_default();
    format!(
        "{:<3} {:<10} {name}{detail}  {}",
        entity.kind,
        entity.level,
        entity.path.clone().unwrap_or_default()
    )
}

fn version_snapshots(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let limit = take_value(args, "--limit")?
        .map(|value| value.parse::<usize>().map_err(|_| "Invalid --limit"))
        .transpose()?
        .unwrap_or(30);
    let path = take_value(args, "--path")?;
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let snapshots = version::snapshots(&state, &data.workspace.id, limit, path.as_deref())?;
    if globals.json {
        return print_json(&snapshots);
    }
    if snapshots.is_empty() {
        println!("No snapshots yet; `yame-cli git commit -m \"...\"` creates the first one");
        return Ok(());
    }
    for snapshot in &snapshots {
        println!(
            "{}  {}  {}  {}",
            snapshot.short_hash, snapshot.date, snapshot.author, snapshot.subject
        );
    }
    Ok(())
}

/// Resolve `--path` to the workspace-relative path the version queries filter
/// by. Priority: an existing file, a tree address (its current file), then an
/// existing directory prefix. Anything else is a typo, not an empty result.
fn version_path(data: &WorkspaceData, path: &str) -> CliResult<String> {
    let rel = path.trim_start_matches('/');
    let safe = !rel.is_empty()
        && Path::new(rel)
            .components()
            .all(|part| matches!(part, Component::Normal(_)));
    if !safe {
        return Err(CliError::usage(format!("Not a workspace-relative path: {path}")));
    }
    let full = Path::new(&data.data_dir).join(rel);
    if full.is_file() {
        return Ok(rel.to_string());
    }
    if let Ok((_, node)) = resolve(data, rel) {
        return Ok(node_rel_path(node).to_string());
    }
    if full.is_dir() {
        return Ok(rel.to_string());
    }
    Err(CliError::usage(format!(
        "No workspace file, node or folder at path: {path}"
    )))
}

/// A `--path` that selects no change is not an error; the stderr note lets a
/// `--json` caller tell "matched nothing" from "changed nothing".
fn note_empty_path(path: &str) {
    eprintln!("0 changes match path: {path}");
}

fn version_show(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let path = take_value(args, "--path")?;
    let rest = positionals(std::mem::take(args))?;
    let [hash] = rest.as_slice() else {
        return Err("Usage: yame-cli version show <hash> [--path <path>]".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let rel = match path.as_deref() {
        Some(path) => Some(version_path(&data, path)?),
        None => None,
    };
    let entities = version::snapshot_detail(&state, &data.workspace.id, hash, rel.as_deref())?;
    if globals.json {
        if let Some(path) = path.as_deref().filter(|_| entities.is_empty()) {
            note_empty_path(path);
        }
        return print_json(&entities);
    }
    if entities.is_empty() {
        match path.as_deref() {
            Some(path) => {
                note_empty_path(path);
                println!("Nothing to diff");
            }
            None => println!("{hash} changed nothing against its parent"),
        }
        return Ok(());
    }
    for entity in &entities {
        println!("{}", change_line(entity));
    }
    Ok(())
}

fn version_diff(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let entity_id = take_value(args, "--entity")?;
    let path = take_value(args, "--path")?;
    if entity_id.is_some() && path.is_some() {
        return Err(CliError::usage("Use --entity or --path, not both"));
    }
    let rest = positionals(std::mem::take(args))?;
    let hash = match rest.as_slice() {
        [] => None,
        [hash] => Some(hash.as_str()),
        _ => {
            return Err(
                "Usage: yame-cli version diff [<hash>] [--entity <id> | --path <path>]".into(),
            )
        }
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let rel = match path.as_deref() {
        Some(path) => Some(version_path(&data, path)?),
        None => None,
    };
    let workspace_id = data.workspace.id;
    let entities = match hash {
        Some(hash) => version::snapshot_detail(&state, &workspace_id, hash, rel.as_deref())?,
        None => version::changes(&state, &workspace_id, rel.as_deref())?,
    };
    if entities.is_empty() {
        if let Some(path) = path.as_deref() {
            note_empty_path(path);
        }
        if globals.json {
            return print_json(&Vec::<EntityDiffEntry>::new());
        }
        println!("Nothing to diff");
        return Ok(());
    }
    let selected: Vec<&ChangeEntity> = match &entity_id {
        Some(selector) => {
            let found: Vec<&ChangeEntity> = entities
                .iter()
                .filter(|entity| {
                    entity.id == *selector || entity.stable_id.as_deref() == Some(selector.as_str())
                })
                .collect();
            if found.is_empty() {
                let known: Vec<&str> = entities.iter().map(|entity| entity.id.as_str()).collect();
                return Err(CliError::usage(format!(
                    "Not a changed entity: {selector}. Changed entities: {}",
                    known.join(", ")
                )));
            }
            found
        }
        None => entities.iter().collect(),
    };
    let mut entries = Vec::with_capacity(selected.len());
    for entity in selected {
        let diff = version::entity_diff(&state, &workspace_id, &entity.id, hash)?;
        entries.push(EntityDiffEntry {
            entity: entity.clone(),
            diff,
        });
    }
    if globals.json {
        return print_json(&entries);
    }
    for entry in &entries {
        println!("{}  {}", entry.entity.name, entry.diff.summary);
        for section in &entry.diff.sections {
            println!("  {}", section.title);
            for row in &section.rows {
                println!("    {}", diff_row_line(row));
            }
        }
    }
    Ok(())
}

fn diff_row_line(row: &DiffRow) -> String {
    let sign = match row.kind.as_str() {
        "add" => "+",
        "del" => "-",
        "chg" => "~",
        _ => " ",
    };
    let with_key = |body: String| match &row.key {
        Some(key) => format!("{sign} {key}: {body}"),
        None => format!("{sign} {body}"),
    };
    match (&row.old, &row.new, &row.text) {
        (Some(old), Some(new), _) if old != new && old.is_empty() => with_key(new.clone()),
        (Some(old), Some(new), _) if old != new && new.is_empty() => with_key(old.clone()),
        (Some(old), Some(new), _) if old != new => with_key(format!("{old} -> {new}")),
        (_, _, Some(text)) => format!("{sign} {text}"),
        _ => match &row.key {
            Some(key) => format!("{sign} {key}"),
            None => sign.to_string(),
        },
    }
}

fn version_restore(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let force = take_switch(args, "--force");
    let rest = positionals(std::mem::take(args))?;
    let [hash] = rest.as_slice() else {
        return Err("Usage: yame-cli version restore <hash> [--force]".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let outcome = version::restore(&state, &data.workspace.id, hash, force)?;
    if outcome.blocked {
        return Err(CliError::data(sensitive_block_message(
            "restore",
            &outcome.findings,
        )));
    }
    if globals.json {
        return print_json(&outcome);
    }
    println!("{}", restore_sentence(hash, &outcome));
    Ok(())
}

/// The app asks the user in a dialog before restoring over sensitive values.
/// The CLI has nobody to ask, so it refuses with exit 4 and names the flag that
/// means "yes" — the same choice the dialog's second button makes.
fn sensitive_block_message(action: &str, findings: &[SensitiveFinding]) -> String {
    let listed: Vec<String> = findings
        .iter()
        .take(5)
        .map(|finding| format!("{} · {} ({})", finding.name, finding.field, finding.code))
        .collect();
    let more = if findings.len() > listed.len() {
        format!(", +{} more", findings.len() - listed.len())
    } else {
        String::new()
    };
    format!(
        "Refusing to {action}: {} sensitive value(s) would be committed — {}{more}; \
         re-run with --force to {action} anyway",
        findings.len(),
        listed.join(", ")
    )
}

fn restore_sentence(hash: &str, outcome: &RestoreOutcome) -> String {
    let short: String = hash.chars().take(7).collect();
    if outcome.restored {
        format!("Restored the workspace to {short}; the previous state was saved as a snapshot first")
    } else {
        format!("The workspace already matches {short}; nothing to restore")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadOutput {
    downloaded_path: String,
}

fn print_downloaded(globals: &Globals, path: String) -> CliResult<()> {
    if globals.json {
        return print_json(&DownloadOutput {
            downloaded_path: std::fs::canonicalize(&path)
                .map(|absolute| absolute.display().to_string())
                .unwrap_or(path),
        });
    }
    println!("{path}");
    Ok(())
}

async fn update_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli update check|download|install".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "check" => {
            positionals(std::mem::take(args))?;
            let state = open_state(globals);
            let info = update::check(&state.root, env!("CARGO_PKG_VERSION")).await?;
            if globals.json {
                return print_json(&info);
            }
            println!(
                "current {}  latest {}  {}",
                info.current_version,
                info.latest_version.as_deref().unwrap_or("-"),
                if info.available { "update available" } else { "up to date" }
            );
            if let Some(path) = info.downloaded_path {
                println!("downloaded: {path}");
            }
            Ok(())
        }
        "download" => {
            let rest = positionals(std::mem::take(args))?;
            let state = open_state(globals);
            let path = match rest.as_slice() {
                [] => {
                    let info = update::check(&state.root, env!("CARGO_PKG_VERSION")).await?;
                    if let Some(path) = info.downloaded_path {
                        return print_downloaded(globals, path);
                    }
                    if !info.available {
                        return Err("No update available".into());
                    }
                    let (version, name, url) = match (
                        info.latest_version,
                        info.asset_name,
                        info.asset_url,
                    ) {
                        (Some(version), Some(name), Some(url)) => (version, name, url),
                        _ => return Err("The latest release has no matching installer".into()),
                    };
                    update::download(&state.root, &version, &name, &url, None, |_, _| {}).await?
                }
                [version, name, url] => {
                    update::download(&state.root, version, name, url, None, |_, _| {}).await?
                }
                _ => {
                    return Err(
                        "Usage: yame-cli update download [version asset-name asset-url]".into(),
                    )
                }
            };
            print_downloaded(globals, path)
        }
        "install" => {
            let rest = positionals(std::mem::take(args))?;
            let path = rest.first().ok_or("Usage: yame-cli update install <dmg>")?;
            let state = open_state(globals);
            let result = update::install(&state.root, path)?;
            if globals.json {
                return print_json(&result);
            }
            if result.installed {
                println!("Installed. Restart Yame to use the new version.");
            } else {
                println!("The update image was opened; drag Yame into Applications.");
            }
            Ok(())
        }
        other => Err(CliError::usage(format!("Unknown update action: {other}"))),
    }
}

/* ------------------------------------------------------------------ */
/* OAuth                                                               */
/* ------------------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthTokenOutput {
    access_token: String,
    expires_at: Option<u64>,
    grant_type: String,
    cached: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthStatusOutput {
    has_token: bool,
    expires_at: Option<u64>,
    expired: bool,
    refreshable: bool,
    grant_type: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn environment_for<'a>(
    data: &'a WorkspaceData,
    name: Option<&str>,
) -> Result<Option<&'a Environment>, String> {
    match name {
        Some(name) => Ok(Some(
            data.environments
                .iter()
                .find(|item| item.name == name || item.id == name)
                .ok_or_else(|| format!("Environment not found: {name}"))?,
        )),
        None => Ok(wire::active_environment(data)),
    }
}

/// Resolves an OAuth 2.0 request and its token-cache input.
fn oauth_request(
    globals: &Globals,
    args: &mut Vec<String>,
) -> CliResult<(AppState, oauth::OAuthRequestInput)> {
    let env_name = take_value(args, "--env")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli auth status|token <path> [--env NAME]")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!("{path} is not a request")));
    };
    if request.auth.auth_type != "oauth2" {
        return Err(CliError::usage(format!("{path} does not use OAuth 2.0")));
    }
    let env = environment_for(&data, env_name.as_deref())?;
    let input = oauth::request_input_for_auth(
        &data.workspace.id,
        &request.auth,
        &wire::env_variables(env),
    );
    Ok((state, input))
}

async fn auth_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli auth status|token <path> [--env NAME]".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "status" => auth_status(globals, args),
        "token" => auth_token(globals, args).await,
        other => Err(CliError::usage(format!("Unknown auth action: {other}"))),
    }
}

fn auth_status(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let (state, input) = oauth_request(globals, args)?;
    let grant_type = input.config.grant_type.clone();
    let token = oauth::token_status(&state, input)?;
    let expires_at = token.as_ref().and_then(|token| token.expires_at);
    let expired = expires_at.is_some_and(|value| value <= now_ms());
    let has_refresh_token = token
        .as_ref()
        .and_then(|token| token.refresh_token.as_deref())
        .is_some_and(|value| !value.is_empty());
    // client_credentials and password can fetch a token without a browser, so
    // they stay refreshable even before the first token exists.
    let refreshable = has_refresh_token || matches!(grant_type.as_str(), "client_credentials" | "password");
    let output = AuthStatusOutput {
        has_token: token.is_some(),
        expires_at,
        expired,
        refreshable,
        grant_type,
    };
    if globals.json {
        return print_json(&output);
    }
    println!("grantType:   {}", output.grant_type);
    println!("hasToken:    {}", output.has_token);
    println!(
        "expiresAt:   {}",
        output
            .expires_at
            .map(|value| value.to_string())
            .unwrap_or_else(|| "-".into())
    );
    println!("expired:     {}", output.expired);
    println!("refreshable: {}", output.refreshable);
    Ok(())
}

async fn auth_token(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let (state, input) = oauth_request(globals, args)?;
    let grant_type = input.config.grant_type.clone();
    let cached = oauth::token_status(&state, input.clone())?;
    let fresh = cached.as_ref().is_some_and(oauth::token_is_fresh);
    if !fresh && grant_type == "authorization_code" {
        let has_refresh = cached
            .as_ref()
            .and_then(|token| token.refresh_token.as_deref())
            .is_some_and(|value| !value.is_empty());
        if !has_refresh {
            return Err(
                "authorization_code has no cached token or refresh token. Fetch a token in the Yame app first; the CLI does not run the browser flow."
                    .into(),
            );
        }
    }
    let token = if fresh {
        cached.expect("checked above")
    } else {
        oauth::ensure_token(&state, input).await?
    };
    if globals.json {
        return print_json(&AuthTokenOutput {
            access_token: token.access_token,
            expires_at: token.expires_at,
            grant_type,
            cached: fresh,
        });
    }
    println!("{}", token.access_token);
    Ok(())
}

/* ------------------------------------------------------------------ */
/* Cookie Jar                                                          */
/* ------------------------------------------------------------------ */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CookieListRow {
    name: String,
    value: String,
    domain: String,
    path: String,
    expires_at: Option<String>,
    http_only: bool,
    secure: bool,
    same_site: Option<String>,
    source: String,
}

fn masked_cookie_value(value: &str, show_secrets: bool) -> String {
    if show_secrets || value.chars().count() < 3 {
        value.to_string()
    } else {
        "••••••".into()
    }
}

fn cookies_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err(
            "Usage: yame-cli cookies ls|rm|clear [args] (see yame-cli --help)".into(),
        );
    }
    let action = args.remove(0);
    match action.as_str() {
        "ls" => cookies_list(globals, args),
        "rm" => cookies_remove(globals, args),
        "clear" => cookies_clear(globals, args),
        other => Err(CliError::usage(format!("Unknown cookies action: {other}"))),
    }
}

fn cookies_list(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let show_secrets = take_switch(args, "--show-secrets");
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let records = cookies::list_records(&state, &data.workspace.id)?;
    if globals.json {
        let rows: Vec<CookieListRow> = records
            .iter()
            .map(|record| CookieListRow {
                name: record.name.clone(),
                value: masked_cookie_value(&record.value, show_secrets),
                domain: record.domain.clone(),
                path: record.path.clone(),
                expires_at: record.expires_at.clone(),
                http_only: record.http_only,
                secure: record.secure,
                same_site: record.same_site.clone(),
                source: record.source.clone(),
            })
            .collect();
        return print_json(&rows);
    }
    if records.is_empty() {
        println!("No cookies in this workspace.");
        return Ok(());
    }
    println!(
        "{:<20} {:<24} {:<24} {:<18} {:<20} {:<8} {:<6} {:<8} SOURCE",
        "NAME", "VALUE", "DOMAIN", "PATH", "EXPIRES", "HTTPONLY", "SECURE", "SAMESITE"
    );
    for record in records {
        println!(
            "{:<20} {:<24} {:<24} {:<18} {:<20} {:<8} {:<6} {:<8} {}",
            record.name,
            masked_cookie_value(&record.value, show_secrets),
            record.domain,
            record.path,
            record.expires_at.as_deref().unwrap_or("session"),
            record.http_only,
            record.secure,
            record.same_site.as_deref().unwrap_or("-"),
            record.source
        );
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CookieCountOutput {
    removed: u32,
}

fn cookies_remove(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let domain = take_value(args, "--domain")?;
    let path = take_value(args, "--path")?;
    let rest = positionals(std::mem::take(args))?;
    let name = rest
        .first()
        .ok_or("Usage: yame-cli cookies rm <name> [--domain D] [--path P]")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let keys: Vec<cookies::CookieKey> = cookies::list_records(&state, &data.workspace.id)?
        .into_iter()
        .filter(|record| &record.name == name)
        .filter(|record| domain.as_ref().is_none_or(|value| &record.domain == value))
        .filter(|record| path.as_ref().is_none_or(|value| &record.path == value))
        .map(|record| record.key())
        .collect();
    if keys.is_empty() {
        return Err(CliError::usage(format!("No cookie named {name}")));
    }
    let removed = keys.len() as u32;
    cookies::delete_records(&state, &data.workspace.id, &keys)?;
    if globals.json {
        return print_json(&CookieCountOutput { removed });
    }
    println!("Removed {removed} cookie(s).");
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CookieClearOutput {
    cleared: u32,
}

fn cookies_clear(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let domain = take_value(args, "--domain")?;
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let cleared = cookies::clear_records(&state, &data.workspace.id, domain.as_deref())?;
    if globals.json {
        return print_json(&CookieClearOutput { cleared });
    }
    println!("Cleared {cleared} cookie(s).");
    Ok(())
}

/* ------------------------------------------------------------------ */
/* check                                                               */
/* ------------------------------------------------------------------ */

/// One static problem. The text form is `<path>:<position>: <message>`; the
/// JSON form is a flat array of these.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckFinding {
    path: String,
    position: String,
    /// `variable`, `flow-step`, `hook`, `file` or `assertion`.
    kind: &'static str,
    message: String,
}

fn check(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    const USAGE: &str = "Usage: yame-cli check [path] [--env NAME]";
    let env_name = take_value(args, "--env")?;
    let rest = positionals(std::mem::take(args))?;
    if rest.len() > 1 {
        return Err(CliError::usage(USAGE));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let env = environment_for(&data, env_name.as_deref())?;
    let env_vars = wire::env_variables(env);
    let all = all_nodes(&data);
    let request_ids: HashSet<&str> = all
        .iter()
        .filter_map(|(_, node)| match node {
            TreeNode::Request(request) => Some(request.id.as_str()),
            _ => None,
        })
        .collect();

    // Every enabled hook that writes a variable counts as a possible supplier,
    // in any request and at either scope. Order is not inferred: a value a hook
    // writes after some request ran is still a name that may resolve.
    let mut hook_writes = HashSet::new();
    for hook in &data.hooks {
        flow::collect_hook_keys(hook, &mut hook_writes, false);
    }
    for (_, node) in &all {
        if let TreeNode::Request(request) = node {
            for hook in &request.hooks {
                flow::collect_hook_keys(hook, &mut hook_writes, false);
            }
        }
    }

    let mut requests: Vec<(String, &RequestNode)> = Vec::new();
    let mut flows: Vec<(String, &FlowNode)> = Vec::new();
    match rest.first() {
        None => {
            for (path, node) in &all {
                push_checked_node(path, node, &mut requests, &mut flows);
            }
        }
        Some(selector) => {
            let (resolved, node) = resolve(&data, selector)?;
            match node {
                TreeNode::Request(request) => requests.push((resolved, request)),
                TreeNode::Folder(folder) => {
                    let mut nodes = Vec::new();
                    walk(&folder.children, &resolved, &mut nodes);
                    for (path, node) in nodes {
                        push_checked_node(&path, node, &mut requests, &mut flows);
                    }
                }
                TreeNode::Flow(flow) => {
                    flows.push((resolved, flow));
                    // A flow is only as healthy as the requests it names, so
                    // check those too even when they sit outside its folder.
                    let mut seen = HashSet::new();
                    for step in &flow.steps {
                        for (path, node) in &all {
                            let TreeNode::Request(request) = node else {
                                continue;
                            };
                            if request.id == step.request_id.trim()
                                && seen.insert(request.id.as_str())
                            {
                                requests.push((path.clone(), request));
                            }
                        }
                    }
                }
            }
        }
    }

    let mut findings = Vec::new();
    for (index, hook) in data.hooks.iter().enumerate() {
        check_hook("workspace", index, hook, &request_ids, &mut findings);
    }
    for (path, request) in &requests {
        check_request(path, request, &env_vars, &hook_writes, &request_ids, &mut findings);
    }
    for (path, flow) in &flows {
        check_flow(path, flow, &request_ids, &mut findings);
    }

    if globals.json {
        print_json(&findings)?;
    } else {
        for finding in &findings {
            println!("{}:{}: {}", finding.path, finding.position, finding.message);
        }
    }
    for (path, flow) in &flows {
        for note in flow_notes(&data, path, flow, &all, &env_vars) {
            eprintln!("{note}");
        }
    }
    if !findings.is_empty() {
        return Err(CliError::data(format!(
            "{} check finding(s); nothing was sent",
            findings.len()
        )));
    }
    Ok(())
}

fn push_checked_node<'a>(
    path: &str,
    node: &'a TreeNode,
    requests: &mut Vec<(String, &'a RequestNode)>,
    flows: &mut Vec<(String, &'a FlowNode)>,
) {
    match node {
        TreeNode::Request(request) => requests.push((path.to_string(), request)),
        TreeNode::Flow(flow) => flows.push((path.to_string(), flow)),
        TreeNode::Folder(_) => {}
    }
}

/// Every `{{name}}` the wire builder would interpolate, with the field it sits
/// in. The field list mirrors `wire::build_send_input_with_variables`; the
/// parsing itself is that module's `interpolate`, not a second grammar.
fn request_variable_refs(request: &RequestNode) -> Vec<(&'static str, String)> {
    fn collect(position: &'static str, text: &str, refs: &mut Vec<(&'static str, String)>) {
        let mut names = Vec::new();
        wire::interpolate(text, &HashMap::new(), &mut names);
        refs.extend(names.into_iter().map(|name| (position, name)));
    }
    let mut refs = Vec::new();
    collect("url", &request.url, &mut refs);
    for param in &request.params {
        if param.enabled && !param.key.trim().is_empty() {
            collect("params", &param.key, &mut refs);
            collect("params", &param.value, &mut refs);
        }
    }
    for header in &request.headers {
        if header.enabled && !header.key.trim().is_empty() {
            collect("headers", &header.key, &mut refs);
            collect("headers", &header.value, &mut refs);
        }
    }
    collect("body", &request.body.raw, &mut refs);
    for field in &request.body.form {
        collect("body", &field.key, &mut refs);
        collect("body", &field.value, &mut refs);
    }
    let auth = &request.auth;
    match auth.auth_type.as_str() {
        "bearer" => collect("auth", &auth.token, &mut refs),
        "basic" => {
            collect("auth", &auth.username, &mut refs);
            collect("auth", &auth.password, &mut refs);
        }
        "apiKey" => {
            collect("auth", &auth.key, &mut refs);
            collect("auth", &auth.value, &mut refs);
        }
        "oauth2" => {
            for text in [
                &auth.token,
                &auth.username,
                &auth.password,
                &auth.key,
                &auth.value,
                &auth.oauth2.token_url,
                &auth.oauth2.authorization_url,
                &auth.oauth2.client_id,
                &auth.oauth2.client_secret,
                &auth.oauth2.scope,
                &auth.oauth2.redirect_uri,
            ] {
                collect("auth", text, &mut refs);
            }
        }
        _ => {}
    }
    refs
}

fn check_request(
    path: &str,
    request: &RequestNode,
    env_vars: &HashMap<String, String>,
    hook_writes: &HashSet<String>,
    request_ids: &HashSet<&str>,
    findings: &mut Vec<CheckFinding>,
) {
    let mut seen = HashSet::new();
    for (position, name) in request_variable_refs(request) {
        if env_vars.contains_key(&name) || hook_writes.contains(&name) {
            continue;
        }
        if !seen.insert((position, name.clone())) {
            continue;
        }
        findings.push(CheckFinding {
            path: path.to_string(),
            position: position.to_string(),
            kind: "variable",
            message: format!(
                "variable {{{{{name}}}}} is not defined in the selected environment and no \
                 enabled hook writes it"
            ),
        });
    }
    check_body_files(path, &request.body, findings);
    for (index, assertion) in request.assertions.iter().enumerate() {
        if !assertion.enabled {
            continue;
        }
        if let Err(error) = assertions::check_expression(&assertion.expression) {
            let label = if assertion.name.trim().is_empty() {
                format!("#{}", index + 1)
            } else {
                assertion.name.trim().to_string()
            };
            findings.push(CheckFinding {
                path: path.to_string(),
                position: format!("assertions[{index}]"),
                kind: "assertion",
                message: format!("assertion {label:?} expression does not parse: {error}"),
            });
        }
    }
    for (index, hook) in request.hooks.iter().enumerate() {
        check_hook(path, index, hook, request_ids, findings);
    }
}

fn check_hook(
    path: &str,
    index: usize,
    hook: &Hook,
    request_ids: &HashSet<&str>,
    findings: &mut Vec<CheckFinding>,
) {
    if !hook.enabled {
        return;
    }
    let finding = |suffix: &str, message: String, findings: &mut Vec<CheckFinding>| {
        findings.push(CheckFinding {
            path: path.to_string(),
            position: format!("hooks[{index}].{suffix}"),
            kind: "hook",
            message,
        });
    };
    match hook.hook_type.trim().to_ascii_lowercase().as_str() {
        "request" => {
            let id = hook.request_id.as_deref().unwrap_or("").trim();
            if id.is_empty() {
                finding(
                    "requestId",
                    "a request hook needs requestId: the id of a request in this workspace".into(),
                    findings,
                );
            } else if !request_ids.contains(id) {
                finding(
                    "requestId",
                    format!("requestId {id} is not a request in this workspace"),
                    findings,
                );
            }
        }
        "oauth" => {
            if hook.variable.trim().is_empty() {
                finding(
                    "variable",
                    "an oauth hook must name the variable it writes".into(),
                    findings,
                );
            }
        }
        "extract" => {
            if hook.extractions.iter().all(|row| row.variable.trim().is_empty()) {
                finding(
                    "extractions",
                    "an extract hook needs at least one extraction with a variable".into(),
                    findings,
                );
            }
        }
        "set" => {
            if hook.variables.iter().all(|row| row.key.trim().is_empty()) {
                finding(
                    "variables",
                    "a set hook needs at least one variable with a key".into(),
                    findings,
                );
            }
        }
        _ => {}
    }
}

fn check_body_files(path: &str, body: &RequestBody, findings: &mut Vec<CheckFinding>) {
    let kind = body.body_type.trim().to_ascii_lowercase();
    if kind == "binary" {
        check_file_field(path, "body.filePath", body.file_path.as_deref(), findings);
    }
    if kind == "form-data" {
        for (index, field) in body.form.iter().enumerate() {
            if !field.enabled || !field.field_type.eq_ignore_ascii_case("file") {
                continue;
            }
            let position = if field.key.trim().is_empty() {
                format!("body.form[{index}].filePath")
            } else {
                format!("body.form[{}].filePath", field.key.trim())
            };
            check_file_field(path, &position, field.file_path.as_deref(), findings);
        }
    }
}

fn check_file_field(
    path: &str,
    position: &str,
    file_path: Option<&str>,
    findings: &mut Vec<CheckFinding>,
) {
    let raw = file_path.unwrap_or("").trim();
    if raw.is_empty() {
        findings.push(CheckFinding {
            path: path.to_string(),
            position: position.to_string(),
            kind: "file",
            message: "no local file selected for this field".into(),
        });
    } else if !Path::new(raw).is_file() {
        findings.push(CheckFinding {
            path: path.to_string(),
            position: position.to_string(),
            kind: "file",
            message: format!(
                "local file is missing on this machine (the path may come from another computer): \
                 {raw}"
            ),
        });
    }
}

fn check_flow(
    path: &str,
    flow: &FlowNode,
    request_ids: &HashSet<&str>,
    findings: &mut Vec<CheckFinding>,
) {
    for (index, step) in flow.steps.iter().enumerate() {
        let position = format!("step {}", index + 1);
        let id = step.request_id.trim();
        if id.is_empty() {
            findings.push(CheckFinding {
                path: path.to_string(),
                position,
                kind: "flow-step",
                message: "this step has no requestId".into(),
            });
        } else if !request_ids.contains(id) {
            findings.push(CheckFinding {
                path: path.to_string(),
                position,
                kind: "flow-step",
                message: format!("requestId {id} is not a request in this workspace"),
            });
        }
    }
}

/// Notes, not problems: a variable the environment lacks but an earlier step's
/// hook writes is expected to resolve at run time. No ordering is enforced —
/// only the earliest step that writes the name is named.
fn flow_notes(
    data: &WorkspaceData,
    path: &str,
    flow: &FlowNode,
    all: &[(String, &TreeNode)],
    env_vars: &HashMap<String, String>,
) -> Vec<String> {
    let request = |id: &str| {
        all.iter().find_map(|(_, node)| match node {
            TreeNode::Request(request) if request.id == id => Some(request),
            _ => None,
        })
    };
    let mut writers: HashMap<String, (usize, String)> = HashMap::new();
    for (index, step) in flow.steps.iter().enumerate() {
        let Some(request) = request(step.request_id.trim()) else {
            continue;
        };
        let mut keys = HashSet::new();
        for hook in flow::applicable_hooks(data, request) {
            flow::collect_hook_keys(hook, &mut keys, false);
        }
        for key in keys {
            writers
                .entry(key)
                .or_insert_with(|| (index + 1, request.name.clone()));
        }
    }
    let mut notes = Vec::new();
    let mut seen = HashSet::new();
    for (index, step) in flow.steps.iter().enumerate() {
        let step_number = index + 1;
        let Some(request) = request(step.request_id.trim()) else {
            continue;
        };
        for (_, name) in request_variable_refs(request) {
            if env_vars.contains_key(&name) {
                continue;
            }
            let Some((written_at, writer)) = writers.get(&name) else {
                continue;
            };
            if *written_at >= step_number || !seen.insert((step_number, name.clone())) {
                continue;
            }
            notes.push(format!(
                "note: {path}: step {step_number}: {{{{{name}}}}} is provided by step {written_at} ({writer})"
            ));
        }
    }
    notes
}

/* ------------------------------------------------------------------ */
/* output                                                              */
/* ------------------------------------------------------------------ */

fn print_json<T: Serialize>(value: &T) -> CliResult<()> {
    println!(
        "{}",
        serde_json::to_string_pretty(value).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn print_node(globals: &Globals, node: &TreeNode) -> CliResult<()> {
    if globals.json {
        return print_json(node);
    }
    println!("{} {} ({})", node_kind(node), node_name(node), node_id(node));
    Ok(())
}

fn node_kind(node: &TreeNode) -> &'static str {
    match node {
        TreeNode::Folder(_) => "folder",
        TreeNode::Request(_) => "request",
        TreeNode::Flow(_) => "flow",
    }
}

#[cfg(test)]
mod tests {
    use super::{
        batch_entry_failure, batch_summary, body_byte_len, build_assertion, build_hook,
        change_line, confirm_destructive,
        default_hook_timing, diff_row_line, dry_run_variables, environment_update, env_rm_refusal,
flow_failure_code, has_oauth_work, history_clear_refusal, history_diff, history_diff_pair,
        history_list_line, history_page,
        history_show, history_show_header, history_show_pick, hook_scope, hook_scope_flag,
hook_selector_and_path, http_failure, normalize_method, parse, parse_patch,
        parse_pick_selector, parse_vars, pick_values,
        references_secret, request_run_error, resend_missing_file, mentions, static_references,
        reject_live_only_flags, resend_requires_yes, resolve_history_show_id, restore_sentence,
        latest_snapshot,
        select_assertion,
        select_hook, sensitive_block_message, shell_quote, split_globals, split_parent, step_index,
take_switch, take_toggle, take_value, take_values, ws_index, ws_rm_refusal, BatchResult,
        CliError, Globals, HookScope, Parsed, Pick, PickSelector, Picked, SentRun, PICK_EMPTY,
    };
    use crate::models::{
        Assertion, AssertionRun, AuthConfig, ChangeEntity, DiffRow, Environment,
        EnvironmentVariable, FormField, HistoryEntry, Hook, HookVariable, HttpError, HttpResponse,
        FlowPatch, KeyValue, OAuth2Config, RequestNode, RequestPatch, RestoreOutcome,
        SensitiveFinding, TreeNode, WireBody,
        WorkspaceData,
    };

    #[test]
    fn repeatable_var_flags_keep_the_last_value_and_reject_bad_pairs() {
        let mut args: Vec<String> = ["run", "Demo", "--var", "id=1", "--var", "id=42", "--var", "x=a=b"]
            .into_iter()
            .map(String::from)
            .collect();
        let vars = parse_vars(take_values(&mut args, "--var").unwrap()).unwrap();
        assert_eq!(args, ["run", "Demo"]);
        assert_eq!(vars.get("id").map(String::as_str), Some("42"));
        assert_eq!(vars.get("x").map(String::as_str), Some("a=b"));
        for raw in ["nope", "=1"] {
            let error = parse_vars(vec![raw.into()]).unwrap_err();
            assert_eq!(error.code, 3);
            assert!(error.message.contains("--var"), "{}", error.message);
        }
    }

    #[test]
    fn global_options_are_accepted_after_the_command() {
        let parsed = parse(
            ["ls", "Demo", "--json", "--home", "/tmp/yame"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        let Parsed::Run(globals, command, args) = parsed else {
            panic!("expected a command");
        };
        assert_eq!(globals.home.as_deref(), Some("/tmp/yame"));
        assert!(globals.json);
        assert_eq!(command, "ls");
        assert_eq!(args, ["Demo"]);
    }

    #[test]
    fn a_stdin_patch_dash_is_not_a_global_option() {
        let parsed = parse(
            ["req", "update", "Demo/Req", "--patch", "-", "--json"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        let Parsed::Run(globals, _, args) = parsed else {
            panic!("expected a command");
        };
        assert!(globals.json);
        assert_eq!(args, ["update", "Demo/Req", "--patch", "-"]);
    }

    #[test]
    fn global_options_stop_at_the_command() {
        let parsed = parse(
            ["--home", "/tmp/yame", "--json", "ls", "Demo"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        let Parsed::Run(globals, command, args) = parsed else {
            panic!("expected a command");
        };
        assert_eq!(globals.home.as_deref(), Some("/tmp/yame"));
        assert!(globals.json);
        assert_eq!(command, "ls");
        assert_eq!(args, ["Demo"]);
    }

    #[test]
    fn flags_are_removed_before_positionals() {
        let mut args = vec!["Demo/Req".to_string(), "--method".into(), "POST".into()];
        assert_eq!(take_value(&mut args, "--method").unwrap().as_deref(), Some("POST"));
        assert!(!take_switch(&mut args, "--secret"));
        assert_eq!(args, ["Demo/Req"]);
    }

    #[test]
    fn methods_are_uppercased_and_limited_to_the_app_list() {
        assert_eq!(normalize_method(" post ".into()).unwrap(), "POST");
        assert_eq!(normalize_method("GET".into()).unwrap(), "GET");
        for bad in ["", "git", "not a method"] {
            let error = normalize_method(bad.into()).unwrap_err();
            assert_eq!(error.code, 4);
            assert!(error.message.contains("Unknown method"), "{}", error.message);
        }
    }

    #[test]
    fn parent_paths_split_on_the_last_slash() {
        assert_eq!(split_parent("Demo/Inner/Req").unwrap(), ("Demo/Inner", "Req"));
        assert!(split_parent("Req").is_err());
    }

    fn assertions() -> Vec<Assertion> {
        [
            ("ast_code", "code is 0"),
            ("ast_items", "has items"),
            ("ast_status", "status is PAID"),
        ]
        .into_iter()
        .map(|(id, name)| Assertion {
            id: id.into(),
            name: name.into(),
            enabled: true,
            expression: r#"json("$.code")"#.into(),
            operator: "equals".into(),
            expected: "0".into(),
        })
        .collect()
    }

    #[test]
    fn a_selector_tries_id_then_name_then_index() {
        let list = assertions();
        assert_eq!(select_assertion(&list, "ast_items").unwrap(), 1);
        assert_eq!(select_assertion(&list, "status is PAID").unwrap(), 2);
        assert_eq!(select_assertion(&list, "1").unwrap(), 0);
        assert_eq!(select_assertion(&list, "3").unwrap(), 2);
    }

    #[test]
    fn an_unknown_selector_lists_what_can_be_picked() {
        let error = select_assertion(&assertions(), "nope").unwrap_err();
        assert_eq!(error.code, 3);
        for name in ["code is 0", "has items", "status is PAID"] {
            assert!(error.message.contains(name), "{} missing {name}", error.message);
        }
        assert!(error.message.contains(r#"json("$.code")"#));
        assert_eq!(
            select_assertion(&[], "1").unwrap_err().message,
            "No assertions on this request, so index 1 cannot match"
        );
        let out_of_range = select_assertion(&assertions(), "9").unwrap_err();
        assert!(out_of_range.message.contains("9 is out of range"), "{}", out_of_range.message);
        assert!(out_of_range.message.contains("3 assertion(s)"));
        assert!(out_of_range.message.contains("code is 0"));
    }

    #[test]
    fn an_id_wins_over_a_name_that_looks_like_one() {
        let mut list = assertions();
        list[0].id = "has items".into();
        list[1].name = "code is 0".into();
        assert_eq!(select_assertion(&list, "has items").unwrap(), 0);
    }

    #[test]
    fn add_accepts_a_valid_expression_and_operator() {
        let ((name, expression), operator, expected) =
            build_assertion(r#"json("$.code")"#, "equals", Some("0"), Some("code is 0")).unwrap();
        assert_eq!(name, "code is 0");
        assert_eq!(expression, r#"json("$.code")"#);
        assert_eq!(operator, "equals");
        assert_eq!(expected, "0");
    }

    #[test]
    fn add_names_an_assertion_so_it_can_be_selected_later() {
        let ((name, _), _, _) =
            build_assertion(r#"json("$.data.items")"#, "gt", Some("0"), None).unwrap();
        assert_eq!(name, r#"json("$.data.items") gt 0"#);
    }

    #[test]
    fn add_drops_expected_for_exists_and_requires_it_elsewhere() {
        let (_, _, expected) =
            build_assertion(r#"json("$.code")"#, "exists", Some("ignored"), None).unwrap();
        assert!(expected.is_empty(), "exists kept {expected:?}");
        let error = build_assertion(r#"json("$.code")"#, "equals", None, None).unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("--expected is required"), "{}", error.message);
        let probe = build_assertion(r#"json("$.a")"#, "notExists", None, None);
        assert!(probe.is_ok(), "notExists failed: {:?}", probe.err());
    }

    #[test]
    fn add_rejects_a_bad_expression_with_the_parser_error() {
        for expression in ["bogus()", "", "json(", "length(status)", r#"header("")"#] {
            let error = build_assertion(expression, "equals", Some("0"), None).unwrap_err();
            assert_eq!(error.code, 4, "{expression}");
            assert!(
                error.message.contains(&format!("Invalid expression \"{expression}\"")),
                "{}",
                error.message
            );
        }
    }

    #[test]
    fn add_rejects_an_unknown_operator_and_lists_the_legal_ones() {
        let error = build_assertion(r#"json("$.a")"#, "wat", Some("1"), None).unwrap_err();
        assert_eq!(error.code, 4);
        for operator in crate::suggestions::OPERATORS {
            assert!(error.message.contains(operator), "{} missing {operator}", error.message);
        }
    }

    #[test]
    fn every_suggested_expression_passes_the_add_validation() {
        let body = r#"{"code":0,"ok":true,"id":"x","items":[{"n":1}],"meta":{"a":1},"n":null}"#;
        let set = crate::suggestions::suggest(body, crate::suggestions::WalkLimit::default())
            .expect("body parses");
        assert!(set.candidates.len() > 3);
        for candidate in &set.candidates {
            for suggestion in &candidate.suggest {
                let built = build_assertion(
                    &suggestion.expression,
                    &suggestion.op,
                    suggestion.expected.as_deref(),
                    None,
                );
                assert!(built.is_ok(), "{} {}: {:?}", candidate.path, suggestion.op, built.err());
            }
        }
    }

    #[test]
    fn step_indexes_are_one_based_and_report_the_step_count() {
        assert_eq!(step_index("1", "step", 3).unwrap(), 0);
        assert_eq!(step_index("3", "step", 3).unwrap(), 2);
        let zero = step_index("0", "step", 3).unwrap_err();
        assert_eq!(zero.code, 3);
        assert!(zero.message.contains("the flow has 3 step(s)"), "{}", zero.message);
        let past_end = step_index("4", "step", 3).unwrap_err();
        assert!(past_end.message.contains("out of range"), "{}", past_end.message);
        assert!(step_index("x", "step", 3).unwrap_err().message.contains("must be a number"));
        // Appending to an empty flow targets position 1.
        assert_eq!(step_index("1", "step", 1).unwrap(), 0);
    }

    #[test]
    fn dotenv_import_matches_the_app_parser() {
        let (entries, ignored) = super::parse_dotenv(
            "# comment\n\nexport API_URL=https://x.test\nTOKEN = 'abc'\nDB=\"a=b\"\nnot a line\n",
        );
        assert_eq!(
            entries,
            vec![
                ("API_URL".to_string(), "https://x.test".to_string()),
                ("TOKEN".to_string(), "abc".to_string()),
                ("DB".to_string(), "a=b".to_string()),
            ]
        );
        // One comment and one unparsable line; blank lines are not counted.
        assert_eq!(ignored, 2);
        assert!(super::is_dotenv_key("A_1.x-y"));
        assert!(!super::is_dotenv_key("1A"));
        assert!(!super::is_dotenv_key("A B"));
    }

    #[test]
    fn copy_environment_names_skip_taken_ones() {
        let environment = |name: &str| Environment {
            id: name.to_string(),
            name: name.into(),
            order: 0,
            variables: Vec::new(),
            rel_path: String::new(),
        };
        let taken = vec![environment("Default"), environment("Default copy")];
        assert_eq!(super::copy_environment_name("Default", &taken), "Default copy 2");
        let free = vec![environment("Default")];
        assert_eq!(super::copy_environment_name("Default", &free), "Default copy");
    }

    #[test]
    fn quoted_expressions_survive_a_shell() {
        assert_eq!(shell_quote(r#"json("$.code")"#), r#"'json("$.code")'"#);
        assert_eq!(shell_quote("a'b"), r#"'a'\''b'"#);
    }

    #[test]
    fn a_shown_body_is_masked_before_it_is_cut() {
        let token = "tok_plain_value";
        // The token starts two bytes before the 8192-byte cut.
        let body = format!("{}{token}", "x".repeat(super::FLOW_RESPONSE_LIMIT - 2));
        let masked = super::mask_response_body(&body, vec![token.into()]);
        let (shown, truncated) = super::truncate_at_char_boundary(&masked, super::FLOW_RESPONSE_LIMIT);
        assert!(truncated);
        assert_eq!(shown.len(), super::FLOW_RESPONSE_LIMIT);
        assert!(
            !shown.contains("tok_plain"),
            "half a token leaked: {shown:?}"
        );
        assert!(shown.ends_with("**"), "mask kept whole before the cut");
    }

    #[test]
    fn a_cut_never_splits_a_multibyte_character() {
        let body = "汉".repeat(3000);
        let (shown, truncated) = super::truncate_at_char_boundary(&body, super::FLOW_RESPONSE_LIMIT);
        assert!(truncated);
        assert_eq!(shown, "汉".repeat(super::FLOW_RESPONSE_LIMIT / 3));
    }

    #[test]
    fn short_secret_values_are_not_masked() {
        let mut values = Vec::new();
        super::push_secret_value("ab", &mut values);
        super::push_secret_value("abc", &mut values);
        super::push_secret_value("abc", &mut values);
        assert_eq!(values, ["abc"]);
    }

    #[test]
    fn exit_codes_follow_the_error_class() {
        assert_eq!(CliError::assertion("x").code, 1);
        assert_eq!(CliError::transport("x").code, 2);
        assert_eq!(CliError::from("unclassified".to_string()).code, 3);
        assert_eq!(CliError::data("x").code, 4);
    }

    #[test]
    fn patch_field_typos_are_rejected_by_name() {
        let error = serde_json::from_str::<crate::models::RequestPatch>(r#"{"urls":"x"}"#)
            .expect_err("unknown field must not parse");
        assert!(error.to_string().contains("unknown field `urls`"), "{error}");
        let error = serde_json::from_str::<crate::models::FlowPatch>(r#"{"stepz":[]}"#)
            .expect_err("unknown field must not parse");
        assert!(error.to_string().contains("unknown field `stepz`"), "{error}");
    }

    #[test]
    fn a_show_json_node_round_trips_through_a_patch() {
        let patch: RequestPatch = parse_patch(
            r#"{"type":"request","id":"req_1","order":2,"createdAt":"2026-01-01T00:00:00Z","relPath":"a/b.yaml","url":"https://example.com"}"#,
            true,
        )
        .unwrap();
        assert_eq!(patch.url.as_deref(), Some("https://example.com"));
        assert_eq!(patch.method, None);
        let patch: FlowPatch = parse_patch(
            r#"{"type":"flow","id":"flow_1","relPath":"a/f.yaml","name":"x"}"#,
            true,
        )
        .unwrap();
        assert_eq!(patch.name.as_deref(), Some("x"));
    }

    #[test]
    fn a_patch_of_only_read_only_fields_has_nothing_to_write() {
        let error = parse_patch::<RequestPatch>(
            r#"{"type":"request","id":"req_1","order":0,"createdAt":"x","relPath":"y"}"#,
            true,
        )
        .unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("没有可写字段"), "{}", error.message);
    }

    #[test]
    fn a_create_patch_of_only_read_only_fields_stays_default() {
        let patch: RequestPatch =
            parse_patch(r#"{"type":"request","id":"req_1"}"#, false).unwrap();
        assert_eq!(patch.name, None);
        assert_eq!(patch.url, None);
    }

    #[test]
    fn a_read_only_field_does_not_hide_a_real_typo() {
        let error = parse_patch::<RequestPatch>(r#"{"id":"req_1","urls":"x"}"#, true).unwrap_err();
        assert!(error.message.contains("unknown field `urls`"), "{}", error.message);
    }

    #[test]
    fn a_transport_failure_outranks_a_failed_assertion() {
        use crate::models::*;
        let step = |error: Option<&str>| FlowStepRun {
            request_id: "req_1".into(),
            request_name: "Orders/Create".into(),
            status: "failed".into(),
            skip_reason: None,
            sent_request: None,
            response: error.map(|message| HttpResponse {
                request_id: "req_1".into(),
                ok: false,
                status: 0,
                status_text: String::new(),
                http_version: String::new(),
                headers: Vec::new(),
                body_text: None,
                body_base64: None,
                content_type: None,
                size: 0,
                time_ms: 0,
                header_time_ms: 0,
                final_url: String::new(),
                truncated: false,
                cookies: Vec::new(),
                cookie_jar: None,
                error: Some(HttpError {
                    kind: "connection".into(),
                    message: message.into(),
                }),
            }),
            hooks: Vec::new(),
            assertions: Vec::new(),
            error: Some("failed".into()),
            duration_ms: 1,
        };
        let result = |step: FlowStepRun| FlowRunResult {
            flow_id: "flow_1".into(),
            flow_name: "E2E/Checkout".into(),
            status: "failed".into(),
            mode: "stop".into(),
            from_step: 1,
            to_step: None,
            steps: vec![step],
            variables: Default::default(),
        };
        assert_eq!(flow_failure_code(&result(step(Some("Connection failed"))), None), 2);
        assert_eq!(flow_failure_code(&result(step(None)), None), 1);
    }

    #[test]
    fn fail_on_http_codes_parse_into_the_statuses_they_reject() {
        let bare = crate::flow::HttpFailPolicy::parse(None).unwrap();
        assert!(bare.matches(500) && bare.matches(503));
        assert!(!bare.matches(404) && !bare.matches(200));
        let listed = crate::flow::HttpFailPolicy::parse(Some("4xx, 5xx")).unwrap();
        assert!(listed.matches(404) && listed.matches(500));
        assert!(!listed.matches(302));
        let exact = crate::flow::HttpFailPolicy::parse(Some("404,500")).unwrap();
        assert!(exact.matches(404) && exact.matches(500));
        assert!(!exact.matches(405) && !exact.matches(501));
        for bad in ["", "4x", "700", "abc", "0xx", "6xx", "4xx,"] {
            let error = crate::flow::HttpFailPolicy::parse(Some(bad)).unwrap_err();
            assert!(error.contains("--fail-on-http"), "{bad}: {error}");
        }
    }

    fn finding(name: &str, field: &str, code: &str) -> SensitiveFinding {
        SensitiveFinding {
            name: name.into(),
            field: field.into(),
            code: code.into(),
            ..Default::default()
        }
    }

    #[test]
    fn a_blocked_restore_counts_the_values_and_names_the_escape_hatch() {
        let findings = [finding("Shop/Get", "Authorization", "header-token")];
        let message = sensitive_block_message("restore", &findings);
        assert!(message.contains("1 sensitive value"), "{message}");
        assert!(
            message.contains("Shop/Get · Authorization (header-token)"),
            "{message}"
        );
        assert!(message.contains("--force"), "{message}");
    }

    #[test]
    fn a_long_finding_list_is_summarised_instead_of_dumped() {
        let findings: Vec<SensitiveFinding> = (0..7)
            .map(|index| finding(&format!("R{index}"), "token", "auth-token"))
            .collect();
        let message = sensitive_block_message("restore", &findings);
        assert!(message.contains("7 sensitive value(s)"), "{message}");
        assert!(message.contains("+2 more"), "{message}");
        assert!(message.contains("R4"), "{message}");
        assert!(!message.contains("R5"), "{message}");
    }

    #[test]
    fn the_restore_sentence_says_whether_anything_moved() {
        let restored = RestoreOutcome {
            restored: true,
            ..Default::default()
        };
        let sentence = restore_sentence("73a5f3d81b42", &restored);
        assert!(sentence.contains("Restored"), "{sentence}");
        assert!(sentence.contains("73a5f3d"), "{sentence}");
        let unchanged = RestoreOutcome::default();
        assert!(restore_sentence("73a5f3d", &unchanged).contains("already matches"));
    }

    #[test]
    fn a_change_line_carries_the_container_and_the_path() {
        let entity = ChangeEntity {
            id: "request:tree/shop/get.req.yaml".into(),
            level: "request".into(),
            kind: "mod".into(),
            name: "Get".into(),
            container: Some("Shop".into()),
            path: Some("tree/shop/get.req.yaml".into()),
            ..Default::default()
        };
        let line = change_line(&entity);
        assert!(line.starts_with("mod"), "{line}");
        assert!(line.contains("Shop/Get"), "{line}");
        assert!(line.contains("tree/shop/get.req.yaml"), "{line}");
        // A root-level request has no container and must not grow a stray slash.
        let root = ChangeEntity {
            id: "request:tree/get.req.yaml".into(),
            level: "request".into(),
            kind: "mod".into(),
            name: "Get".into(),
            container: None,
            path: Some("tree/get.req.yaml".into()),
            ..Default::default()
        };
        assert!(change_line(&root).contains(" Get"), "{root:?}");
        // A project-level entity has no container either.
        let project = ChangeEntity {
            level: "project".into(),
            kind: "mod".into(),
            name: "Default".into(),
            ..Default::default()
        };
        assert!(change_line(&project).contains(" Default"), "{project:?}");
    }

    #[test]
    fn diff_rows_render_adds_removes_and_changes() {
        let changed = DiffRow {
            kind: "chg".into(),
            key: Some("地址".into()),
            old: Some("https://a".into()),
            new: Some("https://b".into()),
            text: None,
            sensitive: false,
        };
        assert_eq!(diff_row_line(&changed), "~ 地址: https://a -> https://b");
        let added = DiffRow {
            kind: "add".into(),
            key: Some("Authorization".into()),
            old: Some(String::new()),
            new: Some("••••".into()),
            text: None,
            sensitive: true,
        };
        assert_eq!(diff_row_line(&added), "+ Authorization: ••••");
        let removed = DiffRow {
            kind: "del".into(),
            key: Some("X-Trace".into()),
            old: Some("1".into()),
            new: Some(String::new()),
            text: None,
            sensitive: false,
        };
        assert_eq!(diff_row_line(&removed), "- X-Trace: 1");
        // Header/env rows carry the whole text instead of old/new.
        let text = DiffRow {
            kind: "add".into(),
            key: None,
            old: None,
            new: None,
            text: Some("Authorization: ••••".into()),
            sensitive: true,
        };
        assert_eq!(diff_row_line(&text), "+ Authorization: ••••");
    }

    #[test]
    fn a_destructive_command_without_yes_refuses_with_exit_three() {
        let refused = confirm_destructive(false, || "no".to_string()).unwrap_err();
        assert_eq!(refused.code, 3);
        assert_eq!(refused.message, "no");
        assert!(confirm_destructive(true, || "no".to_string()).is_ok());
    }

    #[test]
    fn clearing_history_states_how_many_entries_would_go() {
        let one = history_clear_refusal(1, "Sandbox");
        assert!(one.contains("1 history entry"), "{one}");
        assert!(one.contains("Sandbox"), "{one}");
        assert!(one.contains("--yes"), "{one}");
        let many = history_clear_refusal(42, "Sandbox");
        assert!(many.contains("42 history entries"), "{many}");
    }

    #[test]
    fn resend_requires_yes_for_anything_but_get_and_head() {
        assert!(!resend_requires_yes("get"));
        assert!(!resend_requires_yes(" HEAD "));
        assert!(resend_requires_yes("post"));
        assert!(resend_requires_yes("DELETE"));
        assert!(resend_requires_yes(""));
        assert!(resend_requires_yes("CUSTOM"));
    }

    #[test]
    fn resend_refuses_snapshots_whose_local_file_is_gone() {
        let dir = std::env::temp_dir().join(format!("yame-resend-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("body.bin");
        std::fs::write(&file, b"abc").unwrap();
        let binary = |path: &str| WireBody {
            kind: "binary".into(),
            file_path: Some(path.into()),
            ..Default::default()
        };
        assert_eq!(
            resend_missing_file(&binary(file.to_string_lossy().as_ref())),
            None
        );
        let missing = dir.join("missing.bin");
        assert_eq!(
            resend_missing_file(&binary(missing.to_string_lossy().as_ref())),
            Some(missing.to_string_lossy().into_owned())
        );
        assert_eq!(
            resend_missing_file(&binary("")),
            Some("no file selected".into())
        );
        let form = WireBody {
            kind: "form-data".into(),
            form: vec![FormField {
                key: "avatar".into(),
                enabled: true,
                field_type: "file".into(),
                file_path: Some(missing.to_string_lossy().into_owned()),
                ..Default::default()
            }],
            ..Default::default()
        };
        assert!(resend_missing_file(&form).unwrap().contains("avatar"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resend_summary_counts_body_bytes_by_kind() {
        let json = WireBody {
            kind: "json".into(),
            raw: Some("{\"a\":1}".into()),
            ..Default::default()
        };
        assert_eq!(body_byte_len(&json), 7);
        let none = WireBody {
            kind: "none".into(),
            raw: Some("ignored".into()),
            ..Default::default()
        };
        assert_eq!(body_byte_len(&none), 0);
        let form = WireBody {
            kind: "x-www-form-urlencoded".into(),
            form: vec![FormField {
                key: "a".into(),
                value: "b c".into(),
                enabled: true,
                ..Default::default()
            }],
            ..Default::default()
        };
        assert_eq!(body_byte_len(&form), 5);
    }

    #[test]
    fn workspace_positions_are_zero_based_numbers() {
        // `move_workspace` indexes the `ws list` order, so 0 means "first".
        assert_eq!(ws_index("0", 3).unwrap(), 0);
        assert_eq!(ws_index("2", 3).unwrap(), 2);
        let bad = ws_index("first", 3).unwrap_err();
        assert_eq!(bad.code, 3);
        assert!(bad.message.contains("0-based"), "{}", bad.message);
        assert!(bad.message.contains("3 workspace(s)"), "{}", bad.message);
        let negative = ws_index("-1", 3).unwrap_err();
        assert_eq!(negative.code, 3);
        assert!(negative.message.contains("start at 0"), "{}", negative.message);
    }

    #[test]
    fn a_workspace_delete_names_the_directory_it_would_remove() {
        let refusal = ws_rm_refusal("Sandbox", "sandbox", std::path::Path::new("/tmp/yame"));
        assert!(refusal.contains("Sandbox"), "{refusal}");
        assert!(refusal.contains("/tmp/yame/workspaces/sandbox"), "{refusal}");
        assert!(refusal.contains("--yes"), "{refusal}");
    }

    /* hooks                                                           */

    fn hook_named(id: &str, name: &str, hook_type: &str) -> Hook {
        Hook {
            id: id.into(),
            name: name.into(),
            hook_type: hook_type.into(),
            enabled: true,
            timing: default_hook_timing(hook_type).into(),
            ..Default::default()
        }
    }

    /// A workspace with one request, which is all `build_hook` needs to check a
    /// `request` hook's id.
    fn workspace_with(request_ids: &[&str]) -> WorkspaceData {
        let requests: Vec<TreeNode> = request_ids
            .iter()
            .map(|id| {
                TreeNode::Request(RequestNode {
                    id: (*id).into(),
                    name: id.to_uppercase(),
                    method: "GET".into(),
                    url: String::new(),
                    params: Vec::new(),
                    headers: Vec::new(),
                    body: Default::default(),
                    auth: Default::default(),
                    docs: String::new(),
                    hooks: Vec::new(),
                    assertions: Vec::new(),
                    disabled_global_hook_ids: Vec::new(),
                    use_cookie_jar: true,
                    timeout_ms: None,
                    order: 0,
                    created_at: String::new(),
                    rel_path: String::new(),
                })
            })
            .collect();
        WorkspaceData {
            workspace: crate::models::WorkspaceMeta {
                id: "ws_1".into(),
                name: "Sandbox".into(),
                slug: "sandbox".into(),
                created_at: String::new(),
                active_environment_id: None,
                color: String::new(),
                mark: String::new(),
            },
            tree: vec![TreeNode::Folder(crate::models::FolderNode {
                id: "dir_1".into(),
                name: "Demo".into(),
                description: String::new(),
                order: 0,
                rel_path: "tree/demo".into(),
                children: requests,
            })],
            environments: Vec::new(),
            history: Vec::new(),
            hooks: Vec::new(),
            data_dir: String::new(),
        }
    }

    #[test]
    fn static_references_match_the_identifier_exactly() {
        assert!(mentions("https://api/{{token}}", "token"));
        assert!(mentions("{{ token }}", "token"));
        assert!(!mentions("{{tokenSuffix}}", "token"));
        assert!(!mentions("{{prefix token}}", "token"));
        assert!(!mentions("token", "token"));
    }

    #[test]
    fn unset_scan_names_the_request_path_and_field_of_each_reference() {
        let mut data = workspace_with(&["req_1"]);
        let TreeNode::Folder(folder) = &mut data.tree[0] else {
            unreachable!()
        };
        let TreeNode::Request(request) = &mut folder.children[0] else {
            unreachable!()
        };
        request.url = "https://api.example.com/{{token}}".into();
        request.headers = vec![KeyValue {
            key: "X-Key".into(),
            value: "{{ token }}".into(),
            enabled: true,
            description: None,
        }];
        request.body.raw = r#"{"key":"{{tokenSuffix}}"}"#.into();
        data.hooks = vec![Hook {
            hook_type: "set".into(),
            variables: vec![HookVariable {
                key: "t".into(),
                value: "{{token}}".into(),
                secret: false,
            }],
            ..Default::default()
        }];
        let (scanned, references) = static_references(&data, &["token".to_string()]);
        assert_eq!(scanned, 1);
        let found: Vec<(&str, &str)> = references
            .iter()
            .map(|hit| (hit.path.as_str(), hit.field))
            .collect();
        assert_eq!(
            found,
            [("Demo/REQ_1", "url"), ("Demo/REQ_1", "headers"), ("workspace", "hooks")]
        );
        let (_, none) = static_references(&data, &["absent".to_string()]);
        assert!(none.is_empty());
    }

    #[test]
    fn a_hook_needs_only_a_name_and_a_type() {
        let data = workspace_with(&["req_1"]);
        let hook = build_hook(r#"{"name":"note","type":"script"}"#, &data).unwrap();
        assert_eq!(hook.hook_type, "script");
        assert_eq!(hook.timing, "pre");
        assert!(hook.enabled);
        assert_eq!(hook.name, "note");
    }

    #[test]
    fn a_hook_type_with_one_legal_timing_defaults_to_it() {
        let data = workspace_with(&["req_1"]);
        let extract = build_hook(
            r#"{"name":"e","type":"extract","extractions":[{"variable":"etag"}]}"#,
            &data,
        )
        .unwrap();
        assert_eq!(extract.timing, "post");
        let oauth = build_hook(r#"{"name":"o","type":"oauth","variable":"token"}"#, &data).unwrap();
        assert_eq!(oauth.timing, "pre");
        assert_eq!(default_hook_timing("request"), "pre");
        assert_eq!(default_hook_timing("extract"), "post");
    }

    #[test]
    fn a_timing_that_contradicts_the_type_is_refused_not_normalised() {
        let data = workspace_with(&["req_1"]);
        let extract = build_hook(
            r#"{"name":"e","type":"extract","timing":"pre","extractions":[{"variable":"etag"}]}"#,
            &data,
        )
        .unwrap_err();
        assert_eq!(extract.code, 4);
        assert!(extract.message.contains("cannot run at \"pre\""), "{}", extract.message);
        assert!(extract.message.contains("\"post\""), "{}", extract.message);
        let oauth = build_hook(
            r#"{"name":"o","type":"oauth","timing":"post","variable":"token"}"#,
            &data,
        )
        .unwrap_err();
        assert_eq!(oauth.code, 4);
        assert!(oauth.message.contains("\"pre\""), "{}", oauth.message);
        // A script hook may use either timing.
        assert!(build_hook(r#"{"name":"s","type":"script","timing":"post"}"#, &data).is_ok());
    }

    #[test]
    fn an_unknown_hook_type_lists_the_legal_ones() {
        let data = workspace_with(&["req_1"]);
        let error = build_hook(r#"{"name":"x","type":"http"}"#, &data).unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("\"http\""), "{}", error.message);
        for hook_type in ["script", "request", "extract", "oauth", "delay", "set"] {
            assert!(error.message.contains(hook_type), "{} missing {hook_type}", error.message);
        }
        // Case does not decide legality.
        assert_eq!(
            build_hook(r#"{"name":"x","type":"OAUTH","variable":"t"}"#, &data)
                .unwrap()
                .hook_type,
            "oauth"
        );
    }

    #[test]
    fn a_hook_without_a_name_is_a_data_error() {
        let data = workspace_with(&["req_1"]);
        let error = build_hook(r#"{"type":"script"}"#, &data).unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("needs a name"), "{}", error.message);
        assert!(build_hook(r#"{"name":"   ","type":"script"}"#, &data).is_err());
    }

    #[test]
    fn a_request_hook_needs_a_request_that_exists() {
        let data = workspace_with(&["req_1"]);
        let missing = build_hook(r#"{"name":"r","type":"request"}"#, &data).unwrap_err();
        assert_eq!(missing.code, 4);
        assert!(missing.message.contains("requestId"), "{}", missing.message);
        let unknown = build_hook(r#"{"name":"r","type":"request","requestId":"req_9"}"#, &data)
            .unwrap_err();
        assert_eq!(unknown.code, 4);
        assert!(unknown.message.contains("req_9"), "{}", unknown.message);
        let ok = build_hook(r#"{"name":"r","type":"request","requestId":" req_1 "}"#, &data)
            .unwrap();
        assert_eq!(ok.request_id.as_deref(), Some("req_1"));
    }

    #[test]
    fn an_extract_hook_needs_at_least_one_variable() {
        let data = workspace_with(&["req_1"]);
        let none = build_hook(r#"{"name":"e","type":"extract"}"#, &data).unwrap_err();
        assert_eq!(none.code, 4);
        assert!(none.message.contains("variable"), "{}", none.message);
        // Blank rows are dropped the way the app drops them, which leaves
        // nothing behind.
        let blank = build_hook(
            r#"{"name":"e","type":"extract","extractions":[{"jsonPath":"$.a","variable":"  "}]}"#,
            &data,
        )
        .unwrap_err();
        assert_eq!(blank.code, 4);
        let kept = build_hook(
            r#"{"name":"e","type":"extract","extractions":[{"jsonPath":"$.a","variable":"a"},{"jsonPath":"$.b","variable":""}]}"#,
            &data,
        )
        .unwrap();
        assert_eq!(kept.extractions.len(), 1);
        assert_eq!(kept.extractions[0].variable, "a");
    }

    #[test]
    fn an_oauth_hook_needs_a_variable_but_no_oauth2_block() {
        let data = workspace_with(&["req_1"]);
        let missing = build_hook(r#"{"name":"o","type":"oauth"}"#, &data).unwrap_err();
        assert_eq!(missing.code, 4);
        assert!(missing.message.contains("variable"), "{}", missing.message);
        let minimal = build_hook(r#"{"name":"o","type":"oauth","variable":" token "}"#, &data)
            .unwrap();
        assert_eq!(minimal.variable, "token");
        // The defaults storage will fill in are already there.
        assert_eq!(minimal.oauth2, OAuth2Config::default());
        assert_eq!(minimal.timing, "pre");
    }

    #[test]
    fn a_delay_hook_needs_a_delay_within_range() {
        let data = workspace_with(&["req_1"]);
        let missing = build_hook(r#"{"name":"d","type":"delay"}"#, &data).unwrap_err();
        assert_eq!(missing.code, 4);
        assert!(missing.message.contains("delayMs"), "{}", missing.message);
        for bad in ["\"500\"", "-1", "1.5"] {
            let raw = format!(r#"{{"name":"d","type":"delay","delayMs":{bad}}}"#);
            let error = build_hook(&raw, &data).unwrap_err();
            assert_eq!(error.code, 4, "{raw}");
            assert!(error.message.contains("Invalid hook"), "{raw}: {}", error.message);
        }
        let over = build_hook(r#"{"name":"d","type":"delay","delayMs":600001}"#, &data).unwrap_err();
        assert_eq!(over.code, 4);
        assert!(over.message.contains("delayMs"), "{}", over.message);
        assert!(over.message.contains("600000"), "{}", over.message);
        let ok = build_hook(
            r#"{"name":"d","type":"delay","delayMs":500,"timing":"post"}"#,
            &data,
        )
        .unwrap();
        assert_eq!(ok.delay_ms, 500);
        assert_eq!(ok.timing, "post");
        let pre = build_hook(r#"{"name":"d","type":"delay","delayMs":0}"#, &data).unwrap();
        assert_eq!(pre.timing, "pre");
        assert_eq!(pre.delay_ms, 0);
    }

    #[test]
    fn a_set_hook_needs_at_least_one_keyed_variable() {
        let data = workspace_with(&["req_1"]);
        let none = build_hook(r#"{"name":"s","type":"set"}"#, &data).unwrap_err();
        assert_eq!(none.code, 4);
        assert!(none.message.contains("key"), "{}", none.message);
        let blank = build_hook(
            r#"{"name":"s","type":"set","variables":[{"key":"  ","value":"x"}]}"#,
            &data,
        )
        .unwrap_err();
        assert_eq!(blank.code, 4);
        let kept = build_hook(
            r#"{"name":"s","type":"set","variables":[{"key":" debug ","value":"true"},{"key":"","value":"x"}]}"#,
            &data,
        )
        .unwrap();
        assert_eq!(kept.variables.len(), 1);
        assert_eq!(kept.variables[0].key, "debug");
        assert_eq!(kept.variables[0].value, "true");
        assert_eq!(kept.timing, "pre");
    }

    #[test]
    fn invalid_hook_json_names_the_minimum_shape() {
        let data = workspace_with(&["req_1"]);
        let error = build_hook(r#"{"name":"unterminated"#, &data).unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("Invalid hook JSON"), "{}", error.message);
        assert!(error.message.contains("\"type\""), "{}", error.message);
    }

    #[test]
    fn a_hook_selector_tries_id_then_name_then_index() {
        let hooks = [
            hook_named("hook_1", "save etag", "extract"),
            hook_named("hook_2", "token", "oauth"),
            hook_named("hook_3", "call next", "request"),
        ];
        assert_eq!(select_hook(&hooks, "hook_2").unwrap(), 1);
        assert_eq!(select_hook(&hooks, "call next").unwrap(), 2);
        assert_eq!(select_hook(&hooks, "1").unwrap(), 0);
        assert_eq!(select_hook(&hooks, "3").unwrap(), 2);
    }

    #[test]
    fn an_unknown_hook_selector_lists_what_can_be_picked() {
        let hooks = [
            hook_named("hook_1", "save etag", "extract"),
            hook_named("hook_2", "token", "oauth"),
        ];
        let unknown = select_hook(&hooks, "nope").unwrap_err();
        assert_eq!(unknown.code, 3);
        assert!(unknown.message.contains("save etag"), "{}", unknown.message);
        assert!(unknown.message.contains("token"), "{}", unknown.message);
        let past_end = select_hook(&hooks, "9").unwrap_err();
        assert_eq!(past_end.code, 3);
        assert!(past_end.message.contains("9 is out of range"), "{}", past_end.message);
        assert!(past_end.message.contains("2 hook(s)"), "{}", past_end.message);
        assert_eq!(
            select_hook(&[], "1").unwrap_err().message,
            "No hooks at this scope, so index 1 cannot match"
        );
    }

    #[test]
    fn a_name_that_looks_like_an_index_is_still_a_name() {
        let hooks = [hook_named("hook_1", "1", "script"), hook_named("hook_2", "other", "script")];
        assert_eq!(select_hook(&hooks, "1").unwrap(), 0);
        // Only an unmatched number falls back to the index.
        assert_eq!(select_hook(&hooks, "2").unwrap(), 1);
    }

    #[test]
    fn hook_scope_needs_exactly_one_way_of_asking() {
        // A path means request scope.
        let (scope, path) = hook_scope(None, Some("Demo/Req"), "usage").unwrap();
        assert!(matches!(scope, HookScope::Request));
        assert_eq!(path.as_deref(), Some("Demo/Req"));
        // No path needs --scope workspace.
        let (scope, path) = hook_scope(Some(HookScope::Workspace), None, "usage").unwrap();
        assert!(matches!(scope, HookScope::Workspace));
        assert!(path.is_none());
        // Both is a usage error, and says why.
        let both = hook_scope(Some(HookScope::Workspace), Some("Demo/Req"), "usage").unwrap_err();
        assert_eq!(both.code, 3);
        assert!(both.message.contains("cannot both be given"), "{}", both.message);
        // Neither is a usage error too.
        let neither = hook_scope(None, None, "usage").unwrap_err();
        assert_eq!(neither.code, 3);
        assert!(neither.message.contains("--scope workspace"), "{}", neither.message);
        let request_without_path = hook_scope(Some(HookScope::Request), None, "usage").unwrap_err();
        assert_eq!(request_without_path.code, 3);
        assert!(
            request_without_path.message.contains("no <request-path>"),
            "{}",
            request_without_path.message
        );
    }

    #[test]
    fn the_scope_flag_accepts_workspace_and_request_only() {
        let mut args = vec!["--scope".to_string(), "workspace".into()];
        assert!(matches!(
            hook_scope_flag(&mut args).unwrap(),
            Some(HookScope::Workspace)
        ));
        assert!(args.is_empty());
        let mut args = vec!["--scope".to_string(), "collection".into()];
        let error = hook_scope_flag(&mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("collection"), "{}", error.message);
        assert!(hook_scope_flag(&mut vec![]).unwrap().is_none());
    }

    #[test]
    fn rm_and_toggle_take_the_selector_before_the_path() {
        let flag = None;
        let (scope, selector, path) =
            hook_selector_and_path(flag, vec!["pre".into(), "Demo/Req".into()], "usage").unwrap();
        assert!(matches!(scope, HookScope::Request));
        assert_eq!(selector, "pre");
        assert_eq!(path.as_deref(), Some("Demo/Req"));
        // A bare selector with --scope workspace has no path.
        let (scope, selector, path) =
            hook_selector_and_path(Some(HookScope::Workspace), vec!["pre".into()], "usage").unwrap();
        assert!(matches!(scope, HookScope::Workspace));
        assert_eq!(selector, "pre");
        assert!(path.is_none());
        // A bare selector without --scope is a usage error, not an empty scope.
        let bare = hook_selector_and_path(None, vec!["pre".into()], "usage").unwrap_err();
        assert_eq!(bare.code, 3);
        // Three positionals never fit.
        let too_many = hook_selector_and_path(
            None,
            vec!["a".into(), "b".into(), "c".into()],
            "usage",
        )
        .unwrap_err();
        assert_eq!(too_many.code, 3);
    }

    /* env                                                             */

    fn variable(key: &str, secret: bool, enabled: bool) -> EnvironmentVariable {
        EnvironmentVariable {
            key: key.into(),
            value: "v".into(),
            enabled,
            secret,
        }
    }

    #[test]
    fn rewriting_a_secret_without_the_flag_keeps_it_secret() {
        let existing = variable("token", true, true);
        let update = environment_update("token".into(), "new".into(), Some(&existing), None, None);
        assert!(update.secret, "a plain rewrite un-secreted the variable");
        assert!(update.enabled);
        assert!(!update.remove);
        assert_eq!(update.value, "new");
    }

    #[test]
    fn rewriting_a_plain_variable_without_the_flag_keeps_it_plain() {
        let existing = variable("baseUrl", false, false);
        let update = environment_update("baseUrl".into(), "x".into(), Some(&existing), None, None);
        assert!(!update.secret);
        // `enabled` rides along with the same "leave it alone" rule.
        assert!(!update.enabled);
    }

    #[test]
    fn a_new_variable_defaults_to_plain_and_enabled() {
        let update = environment_update("fresh".into(), "x".into(), None, None, None);
        assert!(!update.secret);
        assert!(update.enabled);
    }

    #[test]
    fn an_explicit_flag_wins_over_the_existing_state() {
        let existing = variable("token", true, true);
        let unsecret = environment_update(
            "token".into(),
            "x".into(),
            Some(&existing),
            Some(false),
            Some(false),
        );
        assert!(!unsecret.secret);
        assert!(!unsecret.enabled);
        let secret = environment_update(
            "token".into(),
            "x".into(),
            Some(&existing),
            Some(true),
            None,
        );
        assert!(secret.secret);
        assert!(secret.enabled, "an untouched --enabled must stay as it was");
    }

    #[test]
    fn the_secret_and_enabled_flag_pairs_are_tri_state() {
        let mut args: Vec<String> = vec![];
        assert_eq!(take_toggle(&mut args, "--secret", "--no-secret").unwrap(), None);
        let mut args: Vec<String> = vec!["--secret".into()];
        assert_eq!(take_toggle(&mut args, "--secret", "--no-secret").unwrap(), Some(true));
        let mut args: Vec<String> = vec!["--no-secret".into()];
        assert_eq!(take_toggle(&mut args, "--secret", "--no-secret").unwrap(), Some(false));
        let mut args: Vec<String> = vec!["--disabled".into()];
        assert_eq!(take_toggle(&mut args, "--enabled", "--disabled").unwrap(), Some(false));
        let mut args: Vec<String> = vec!["--secret".into(), "--no-secret".into()];
        let error = take_toggle(&mut args, "--secret", "--no-secret").unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("contradict"), "{}", error.message);
    }

    #[test]
    fn an_environment_delete_states_what_would_go() {
        let env = Environment {
            id: "env_1".into(),
            name: "Staging".into(),
            order: 1,
            variables: vec![variable("token", true, true), variable("baseUrl", false, true)],
            rel_path: String::new(),
        };
        let refusal = env_rm_refusal(&env);
        assert!(refusal.contains("Staging"), "{refusal}");
        assert!(refusal.contains("2 variable(s)"), "{refusal}");
        assert!(refusal.contains("--yes"), "{refusal}");
    }

    /* argument lifting                                                */

    #[test]
    fn a_json_object_after_a_hook_command_stays_with_the_command() {
        let (globals, rest) = split_globals(
            ["hook", "add", "Demo/Req", "--json", r#"{"name":"x","type":"script"}"#]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        assert!(!globals.json);
        assert_eq!(
            rest,
            ["hook", "add", "Demo/Req", "--json", r#"{"name":"x","type":"script"}"#]
        );
    }

    #[test]
    fn a_bare_json_after_any_other_command_is_still_the_global() {
        let (globals, rest) = split_globals(
            ["ls", "Demo", "--json"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        assert!(globals.json);
        assert_eq!(rest, ["ls", "Demo"]);
        // `--json` before the group keeps its global meaning too.
        let (globals, rest) = split_globals(
            ["--json", "hook", "ls", "Demo/Req"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        assert!(globals.json);
        assert_eq!(rest, ["hook", "ls", "Demo/Req"]);
        // A value the hook group does not take as JSON is not swallowed.
        let (globals, rest) = split_globals(
            ["hook", "ls", "--json", "Demo/Req"]
                .into_iter()
                .map(String::from)
                .collect(),
        )
        .unwrap();
        assert!(globals.json);
        assert_eq!(rest, ["hook", "ls", "Demo/Req"]);
    }

    fn history_entry(id: &str, request_name: Option<&str>, has_snapshot: bool) -> HistoryEntry {
        HistoryEntry {
            id: id.into(),
            at: "2026-12-28T00:00:00Z".into(),
            method: "GET".into(),
            url: "http://example.test/".into(),
            status: Some(200),
            time_ms: Some(5),
            size: None,
            request_id: None,
            request_name: request_name.map(str::to_string),
            error: None,
            environment_name: None,
            has_snapshot,
        }
    }

    #[test]
    fn history_list_line_starts_with_id_and_a_single_token_name() {
        let line = history_list_line(&history_entry("hist_abc", Some("Get user\nlist"), true));
        assert!(
            line.starts_with("hist_abc  Get_user_list  2026-12-28T00:00:00Z  200 GET"),
            "{line}"
        );
        let unnamed = history_list_line(&history_entry("hist_def", None, false));
        assert!(unnamed.starts_with("hist_def  -  2026-12-28T00:00:00Z"), "{unnamed}");
    }

    #[test]
    fn history_page_filters_before_the_limit() {
        let mut other = history_entry("hist_other", None, true);
        other.request_id = Some("req_other".into());
        let mut mine_new = history_entry("hist_mine_new", None, true);
        mine_new.request_id = Some("req_mine".into());
        let mut mine_old = history_entry("hist_mine_old", None, true);
        mine_old.request_id = Some("req_mine".into());
        let unattributed = history_entry("hist_orphan", None, true);
        let history = vec![other, mine_new, mine_old, unattributed];

        let (page, total) = history_page(&history, Some("req_mine"), 1);
        assert_eq!(
            page.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>(),
            ["hist_mine_new"]
        );
        assert_eq!(total, 2, "filtering must happen before take(limit)");

        let (none, total) = history_page(&history, Some("req_missing"), 20);
        assert!(none.is_empty());
        assert_eq!(total, 0);

        let (all, total) = history_page(&history, None, 2);
        assert_eq!(all.len(), 2);
        assert_eq!(total, 4);
    }

    #[test]
    fn history_show_header_keeps_unrecorded_and_no_environment_apart() {
        let mut entry = history_entry("hist_abc", None, true);
        entry.environment_name = Some(Some("prod".into()));
        assert_eq!(
            history_show_header(&entry),
            "# environment: prod  GET http://example.test/"
        );
        entry.environment_name = Some(None);
        assert!(
            history_show_header(&entry).starts_with("# environment: none  "),
            "{}",
            history_show_header(&entry)
        );
        entry.environment_name = None;
        assert!(
            history_show_header(&entry).starts_with("# environment: unrecorded  "),
            "{}",
            history_show_header(&entry)
        );
    }

    #[test]
    fn history_show_last_picks_the_newest_entry_with_a_snapshot() {
        let history = vec![
            history_entry("hist_new", None, false),
            history_entry("hist_old", None, true),
        ];
        assert_eq!(resolve_history_show_id(&history, "last").unwrap(), "hist_old");
        assert_eq!(resolve_history_show_id(&history, "hist_new").unwrap(), "hist_new");
        let error = resolve_history_show_id(&[history_entry("hist_new", None, false)], "last")
            .unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("snapshot"), "{}", error.message);
    }

    #[test]
    fn history_show_request_takes_only_that_requests_newest_snapshot() {
        let mut older = history_entry("hist_mine_old", None, true);
        older.request_id = Some("req_mine".into());
        let mut newer_without = history_entry("hist_mine_new", None, false);
        newer_without.request_id = Some("req_mine".into());
        let mut other = history_entry("hist_other", None, true);
        other.request_id = Some("req_other".into());
        let history = vec![other, newer_without, older];

        assert_eq!(
            latest_snapshot(&history, Some("req_mine")).unwrap().id,
            "hist_mine_old",
            "a snapshot-less newest entry must not hide the newest one that has a snapshot"
        );
        assert!(latest_snapshot(&history, Some("req_missing")).is_none());
        assert_eq!(latest_snapshot(&history, None).unwrap().id, "hist_other");
    }

    #[test]
    fn history_diff_request_takes_the_older_snapshot_as_a_and_skips_snapshotless_entries() {
        let mine = |id: &str, has_snapshot| {
            let mut entry = history_entry(id, None, has_snapshot);
            entry.request_id = Some("req_mine".into());
            entry
        };
        let mut other = history_entry("hist_other", None, true);
        other.request_id = Some("req_other".into());
        // Newest first, with a snapshot-less send between the pair.
        let history = vec![
            mine("hist_new", true),
            mine("hist_no_snapshot", false),
            mine("hist_old", true),
            other.clone(),
        ];
        let (a, b) = history_diff_pair(&history, "req_mine", "Demo/Req").unwrap();
        assert_eq!((a, b), ("hist_old", "hist_new"), "a must be the older snapshot of b");

        let none = history_diff_pair(&[other.clone()], "req_missing", "Demo/Req").unwrap_err();
        assert_eq!(none.code, 3);
        assert!(none.message.starts_with("no snapshot for request:"), "{}", none.message);

        let one = history_diff_pair(&[mine("hist_only", true)], "req_mine", "Demo/Req").unwrap_err();
        assert_eq!(one.code, 3);
        assert!(
            one.message.starts_with("need two snapshots for request:"),
            "{}",
            one.message
        );
    }

    #[test]
    fn history_diff_refuses_request_together_with_ids() {
        let home = std::env::temp_dir().join(format!("yame-diff-{}", std::process::id()));
        let globals = Globals { home: Some(home.to_string_lossy().into_owned()), workspace: None, json: false };
        let mut args = vec![
            "hist_a".into(),
            "hist_b".into(),
            "--request".into(),
            "Demo/Req".into(),
        ];
        let error = history_diff(&globals, &mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("--request"), "{}", error.message);
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn history_show_refuses_request_together_with_an_id() {
        let globals = Globals { home: None, workspace: None, json: false };
        let mut args = vec!["hist_abc".into(), "--request".into(), "Demo/Req".into()];
        let error = history_show(&globals, &mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("--request"), "{}", error.message);
    }

    #[test]
    fn from_rejects_flags_that_only_shape_a_live_send() {
        let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        assert!(reject_live_only_flags(&args(&["Demo/Req", "--depth", "3"])).is_ok());
        for flag in ["--env", "--timeout", "--var"] {
            let error = reject_live_only_flags(&args(&["Demo/Req", flag, "x"])).unwrap_err();
            assert_eq!(error.code, 3);
            assert!(error.message.contains(flag), "{}", error.message);
        }
    }

    #[test]
    fn history_show_pick_prints_one_json_literal_per_hit() {
        let body = Some(r#"{"id":42,"name":"x","nil":null,"obj":{"a":1},"items":[1,2]}"#);
        let response = body_response(body);
        let pick = |raw: &str| history_show_pick(&response, &selector(raw));
        assert_eq!(pick("$.id").unwrap(), ["42"]);
        assert_eq!(pick("$.name").unwrap(), [r#""x""#]);
        assert_eq!(pick("$.nil").unwrap(), ["null"]);
        assert_eq!(pick("$.obj").unwrap(), [r#"{"a":1}"#]);
        assert_eq!(pick("$.items").unwrap(), ["[1,2]"]);
        assert_eq!(pick("$.items[1]").unwrap(), ["2"]);
    }

    #[test]
    fn history_show_pick_names_a_non_json_body_apart_from_a_miss() {
        let response = body_response(Some(r#"{"items":[]}"#));
        let error = history_show_pick(&response, &selector("$.nope")).unwrap_err();
        assert_eq!(error.code, 4);
        assert_eq!(error.message, PICK_EMPTY);
        let error = history_show_pick(&response, &selector("$.items[*]")).unwrap_err();
        assert_eq!(error.code, 4);
        assert_eq!(error.message, PICK_EMPTY);
        for body in [Some("not json"), Some(""), None] {
            let response = body_response(body);
            let error = history_show_pick(&response, &selector("$.a")).unwrap_err();
            assert_eq!(error.code, 4);
            assert!(error.message.contains("不是 JSON"), "{}", error.message);
        }
    }

    #[test]
    fn history_show_pick_is_refused_before_the_snapshot_is_read() {
        let mut args = vec!["last".into(), "--pick".into(), "$.message".into()];
        let json = Globals { home: None, workspace: None, json: true };
        assert_eq!(history_show(&json, &mut args).unwrap_err().code, 3);
        let text = Globals { home: None, workspace: None, json: false };
        let mut args = vec!["last".into(), "--pick".into(), "$..message".into()];
        let error = history_show(&text, &mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.starts_with("Invalid --pick path"), "{}", error.message);
        let text = Globals { home: None, workspace: None, json: false };
        let mut args = vec!["last".into(), "--pick".into(), "status == 200".into()];
        let error = history_show(&text, &mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.starts_with("Invalid --pick selector"), "{}", error.message);
        // `run --pick` repeats; a snapshot read stays one selector.
        let mut args = vec!["last".into(), "--pick".into(), "$.a".into(), "--pick".into(), "$.b".into()];
        let error = history_show(&text, &mut args).unwrap_err();
        assert_eq!(error.code, 3);
        assert!(error.message.contains("--pick"), "{}", error.message);
    }

    #[test]
    fn a_stdin_dash_is_never_mistaken_for_a_json_payload() {
        assert!(!super::is_json_payload("-"));
        assert!(!super::is_json_payload("--json"));
        assert!(super::is_json_payload(r#"{"a":1}"#));
        assert!(super::is_json_payload("  [1,2]"));
        assert!(!super::is_json_payload("Demo/Req"));
    }

    /* dry-run                                                        */

    #[test]
    fn dry_run_masks_secrets_by_reference_only() {
        let env = Environment {
            id: "env_1".into(),
            name: "Default".into(),
            order: 0,
            variables: vec![
                EnvironmentVariable {
                    key: "token".into(),
                    value: "s3cr3t".into(),
                    enabled: true,
                    secret: true,
                },
                EnvironmentVariable {
                    key: "baseUrl".into(),
                    value: "https://api.test".into(),
                    enabled: true,
                    secret: false,
                },
                variable("off", true, false),
            ],
            rel_path: String::new(),
        };
        let masked = dry_run_variables(Some(&env), false);
        assert_eq!(masked.get("token").map(String::as_str), Some("********"));
        assert_eq!(
            masked.get("baseUrl").map(String::as_str),
            Some("https://api.test")
        );
        assert!(!masked.contains_key("off"));
        let shown = dry_run_variables(Some(&env), true);
        assert_eq!(shown.get("token").map(String::as_str), Some("s3cr3t"));
        assert!(dry_run_variables(None, false).is_empty());
    }

    #[test]
    fn basic_auth_secret_references_are_detected() {
        assert!(references_secret("{{ token }}", &["token"]));
        assert!(references_secret("user-{{token}}", &["token"]));
        assert!(!references_secret("{{baseUrl}}", &["token"]));
        assert!(!references_secret("literal", &["token"]));
    }

    #[test]
    fn dry_run_warns_only_for_oauth_work_it_would_skip() {
        let request = |auth_type: &str, hooks: Vec<Hook>, disabled: Vec<String>| RequestNode {
            id: "req_1".into(),
            name: "Req".into(),
            method: "GET".into(),
            url: String::new(),
            params: Vec::new(),
            headers: Vec::new(),
            body: Default::default(),
            auth: AuthConfig {
                auth_type: auth_type.into(),
                ..Default::default()
            },
            docs: String::new(),
            hooks,
            assertions: Vec::new(),
            disabled_global_hook_ids: disabled,
            use_cookie_jar: true,
            timeout_ms: None,
            order: 0,
            created_at: String::new(),
            rel_path: String::new(),
        };
        let data = |hooks: Vec<Hook>| WorkspaceData {
            workspace: crate::models::WorkspaceMeta {
                id: "ws_1".into(),
                name: "Sandbox".into(),
                slug: "sandbox".into(),
                created_at: String::new(),
                active_environment_id: None,
                color: String::new(),
                mark: String::new(),
            },
            tree: Vec::new(),
            environments: Vec::new(),
            history: Vec::new(),
            hooks,
            data_dir: String::new(),
        };
        let oauth_hook = |id: &str| Hook {
            id: id.into(),
            hook_type: "oauth".into(),
            timing: "pre".into(),
            enabled: true,
            ..Default::default()
        };
        let plain = request("bearer", Vec::new(), Vec::new());
        assert!(!has_oauth_work(&data(Vec::new()), &plain));
        assert!(has_oauth_work(&data(Vec::new()), &request("oauth2", Vec::new(), Vec::new())));
        assert!(has_oauth_work(&data(vec![oauth_hook("h1")]), &plain));
        assert!(!has_oauth_work(&data(vec![oauth_hook("h1")]), &request("bearer", Vec::new(), vec!["h1".into()])));
        assert!(!has_oauth_work(
            &data(Vec::new()),
            &request("bearer", vec![Hook { enabled: false, ..oauth_hook("h2") }], Vec::new())
        ));
    }

    /* --pick                                                         */

    fn selector(raw: &str) -> PickSelector {
        parse_pick_selector(raw).unwrap()
    }

    fn body_response(body: Option<&str>) -> HttpResponse {
        let mut response = pick_response(None);
        response.body_text = body.map(str::to_string);
        response
    }

    fn picked(body: Option<&str>, raw: &str) -> Vec<String> {
        pick_values(&body_response(body), &selector(raw))
    }

    fn picks(raws: &[&str]) -> Vec<Pick> {
        raws.iter()
            .map(|raw| Pick { raw: (*raw).into(), selector: selector(raw) })
            .collect()
    }

    fn picked_for(body: Option<&str>, raws: &[&str]) -> Picked {
        Picked::read(&body_response(body), &picks(raws))
    }

    #[test]
    fn pick_prints_json_literals_in_evaluator_order() {
        let body = Some(r#"{"data":{"id":42,"name":"x","nil":null,"tags":["a","b"]}}"#);
        assert_eq!(picked(body, "$.data.id"), ["42"]);
        assert_eq!(picked(body, "$.data.name"), [r#""x""#]);
        assert_eq!(picked(body, "$.data.nil"), ["null"]);
        assert_eq!(picked(body, "$.data.tags[*]"), [r#""a""#, r#""b""#]);
        assert_eq!(picked(body, "$.data.tags"), [r#"["a","b"]"#]);
    }

    #[test]
    fn pick_treats_a_missing_key_an_empty_array_and_a_non_json_body_as_no_match() {
        let body = Some(r#"{"items":[]}"#);
        assert!(picked(body, "$.nope").is_empty());
        assert!(picked(body, "$.items[*]").is_empty());
        assert!(picked(Some("not json"), "$.a").is_empty());
        assert!(picked(None, "$.a").is_empty());
        assert!(crate::jsonpath::is_valid("$.items[0]"));
        assert!(!crate::jsonpath::is_valid("$..nope"));
        assert!(!crate::jsonpath::is_valid(""));
    }

    #[test]
    fn pick_accepts_assertion_leaves_over_the_whole_response() {
        let mut response = pick_response(None);
        response.headers = vec![
            ("content-type".into(), "application/json".into()),
            ("X-Tag".into(), "one".into()),
            ("x-multi".into(), "a".into()),
            ("X-Multi".into(), "b".into()),
        ];
        response.body_text =
            Some(r#"{"data":{"id":42,"tags":["a","b"]}}"#.into());
        response.size = 77;
        response.time_ms = 12;
        let value = |raw: &str| pick_values(&response, &selector(raw));
        assert_eq!(value("status"), ["200"]);
        assert_eq!(value("duration"), ["12"]);
        assert_eq!(value("size"), ["77"]);
        assert_eq!(value("contentType"), [r#""application/json""#]);
        assert_eq!(
            value("text"),
            [serde_json::to_string(response.body_text.as_ref().unwrap()).unwrap()]
        );
        assert_eq!(value(r#"header("x-tag")"#), [r#""one""#]);
        assert_eq!(value(r#"header("X-MULTI")"#), [r#"["a","b"]"#]);
        assert!(value(r#"header("x-missing")"#).is_empty());
        assert_eq!(value(r#"json("$.data.id")"#), ["42"]);
        assert_eq!(value(r#"json("$.data.tags[*]")"#), [r#"["a","b"]"#]);
        assert!(value(r#"json("$.nope")"#).is_empty());
        assert_eq!(value(r#"length(json("$.data.tags"))"#), ["2"]);
    }

    #[test]
    fn pick_leaves_work_on_a_non_json_body() {
        let mut response = pick_response(None);
        response.headers = vec![("X-Tag".into(), "plain".into())];
        response.content_type = Some("text/plain".into());
        response.body_text = Some("hello".into());
        let value = |raw: &str| pick_values(&response, &selector(raw));
        assert_eq!(value(r#"header("x-tag")"#), [r#""plain""#]);
        assert_eq!(value("contentType"), [r#""text/plain""#]);
        assert_eq!(value("text"), [r#""hello""#]);
        assert!(value(r#"json("$.a")"#).is_empty());
        let error = history_show_pick(&response, &selector(r#"json("$.a")"#)).unwrap_err();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("不是 JSON"), "{}", error.message);
        let error = history_show_pick(&response, &selector(r#"header("x-nope")"#)).unwrap_err();
        assert_eq!(error.code, 4);
        assert_eq!(error.message, PICK_EMPTY);
    }

    #[test]
    fn pick_rejects_bad_paths_and_combinations_before_sending() {
        for raw in ["$..nope", "$[", "$."] {
            let error = parse_pick_selector(raw).unwrap_err();
            assert_eq!(error.code, 3, "{raw}");
            assert!(error.message.starts_with("Invalid --pick path"), "{raw}: {}", error.message);
        }
        for raw in [
            "status == 200",
            "status && size",
            "duration > 1",
            "bogus",
            "bogus()",
            "length(status)",
            "",
        ] {
            let error = parse_pick_selector(raw).unwrap_err();
            assert_eq!(error.code, 3, "{raw}");
            assert!(
                error.message.starts_with("Invalid --pick selector"),
                "{raw}: {}",
                error.message
            );
        }
        for raw in [
            "$",
            "$.a",
            "$['a']",
            "$[0]",
            "$[*]",
            "status",
            r#"header("Location")"#,
            r#"json("$.a")"#,
            "length(text)",
        ] {
            assert!(parse_pick_selector(raw).is_ok(), "{raw}");
        }
    }

    fn pick_response(error: Option<&str>) -> HttpResponse {
        HttpResponse {
            request_id: "req_1".into(),
            ok: error.is_none(),
            status: if error.is_some() { 0 } else { 200 },
            status_text: if error.is_some() { String::new() } else { "OK".into() },
            http_version: "HTTP/2".into(),
            headers: Vec::new(),
            body_text: Some(r#"{"ok":true}"#.into()),
            body_base64: None,
            content_type: Some("application/json".into()),
            size: 11,
            time_ms: 5,
            header_time_ms: 3,
            final_url: "https://api.test".into(),
            truncated: false,
            cookies: Vec::new(),
            cookie_jar: None,
            error: error.map(|message| HttpError {
                kind: "connect".into(),
                message: message.into(),
            }),
        }
    }

    fn assertion_run(status: &str) -> AssertionRun {
        AssertionRun {
            assertion_id: "ast_1".into(),
            name: "ok is false".into(),
            expression: r#"json("$.ok") equals false"#.into(),
            status: status.into(),
            actual: None,
            expected: None,
            message: None,
        }
    }

    #[test]
    fn a_failed_assertion_outranks_an_empty_pick() {
        let run = |status: &str| SentRun {
            response: pick_response(None),
            assertion_runs: vec![assertion_run(status)],
            hook_failure: None,
            hooks: Vec::new(),
        };
        let miss = picked_for(Some(r#"{"ok":true}"#), &["$.nope"]);
        assert_eq!(request_run_error(&run("failed"), Some(&miss)).unwrap().code, 1);
        let none = request_run_error(&run("ok"), Some(&miss)).unwrap();
        assert_eq!(none.code, 4);
        assert_eq!(none.message, PICK_EMPTY);
        let transport = SentRun {
            response: pick_response(Some("refused")),
            assertion_runs: Vec::new(),
            hook_failure: None,
            hooks: Vec::new(),
        };
        assert_eq!(request_run_error(&transport, Some(&miss)).unwrap().code, 2);
        let hit = picked_for(Some(r#"{"data":{"id":42}}"#), &["$.data.id"]);
        assert!(request_run_error(&run("ok"), Some(&hit)).is_none());
        assert!(request_run_error(&run("ok"), None).is_none());
        // A json() leaf names a non-JSON body; a legacy path keeps its message.
        let text = SentRun {
            response: body_response(Some("not json")),
            assertion_runs: Vec::new(),
            hook_failure: None,
            hooks: Vec::new(),
        };
        let error = request_run_error(
            &text,
            Some(&picked_for(Some("not json"), &[r#"json("$.a")"#])),
        )
        .unwrap();
        assert_eq!(error.code, 4);
        assert!(error.message.contains("不是 JSON"), "{}", error.message);
        let error = request_run_error(&text, Some(&picked_for(Some("not json"), &["$.a"])))
            .unwrap();
        assert_eq!(error.message, PICK_EMPTY);
    }

    #[test]
    fn several_picks_keep_argument_order_and_name_every_selector_that_missed() {
        let body = Some(r#"{"data":{"id":42},"items":[]}"#);
        let hit = picked_for(body, &["$.data.id", "$.items", "$"]);
        assert_eq!(
            hit.entries,
            [
                ("$.data.id".to_string(), vec!["42".to_string()]),
                ("$.items".to_string(), vec!["[]".to_string()]),
                ("$".to_string(), vec![r#"{"data":{"id":42},"items":[]}"#.to_string()]),
            ]
        );
        assert!(hit.miss.is_none());
        // One miss names itself; a hit prints nothing about it here.
        let one_miss = picked_for(body, &["$.data.id", "$.nope"]);
        assert_eq!(one_miss.miss.as_deref(), Some("--pick $.nope 没有命中"));
        let two_misses = picked_for(body, &["$.nope", "$.items[*]", "$.data.id"]);
        assert_eq!(
            two_misses.miss.as_deref(),
            Some("--pick $.nope 没有命中\n--pick $.items[*] 没有命中")
        );
        // A single --pick keeps the sentence it always printed.
        assert_eq!(
            picked_for(body, &["$.nope"]).miss.as_deref(),
            Some(PICK_EMPTY)
        );
    }

    fn batch_sent(picked: Option<Picked>) -> BatchResult {
        BatchResult::Sent {
            run: SentRun {
                response: pick_response(None),
                assertion_runs: Vec::new(),
                hook_failure: None,
            hooks: Vec::new(),
            },
            picked,
        }
    }

    #[test]
    fn a_batch_pick_hit_passes_and_a_miss_fails_with_code_4() {
        let body = Some(r#"{"data":{"id":42},"items":[]}"#);
        let (error, miss) =
            batch_entry_failure(&batch_sent(Some(picked_for(body, &["$.data.id"]))));
        assert!(error.is_none() && !miss);
        assert_eq!(picked(body, "$.data.id"), ["42"]);

        // An empty wildcard and a missing key are both "path does not exist".
        for path in ["$.items[*]", "$.nope"] {
            let (error, miss) = batch_entry_failure(&batch_sent(Some(picked_for(body, &[path]))));
            assert_eq!(error.as_ref().map(|error| error.code), Some(4), "{path}");
            assert!(miss, "{path}");
        }
        // Several selectors miss as a whole once any of them does.
        let (error, miss) =
            batch_entry_failure(&batch_sent(Some(picked_for(body, &["$.data.id", "$.nope"]))));
        assert_eq!(error.map(|error| error.code), Some(4));
        assert!(miss);

        // No --pick at all keeps the old semantics.
        let (error, miss) = batch_entry_failure(&batch_sent(None));
        assert!(error.is_none() && !miss);
    }

    #[test]
    fn fail_on_http_reports_a_status_only_the_flag_rejects() {
        let policy = crate::flow::HttpFailPolicy::parse(None).unwrap();
        let mut response = pick_response(None);
        response.status = 500;
        assert_eq!(
            http_failure("Demo/Boom", Some(&policy), &response).as_deref(),
            Some("HTTP 500: Demo/Boom (--fail-on-http)")
        );
        // 4xx is not in the bare policy; a transport error has no status to judge.
        response.status = 404;
        assert!(http_failure("Demo/Boom", Some(&policy), &response).is_none());
        let transport = pick_response(Some("refused"));
        assert!(http_failure("Demo/Dead", Some(&policy), &transport).is_none());
        assert!(http_failure("Demo/Boom", None, &response).is_none());
    }

    #[test]
    fn a_failed_assertion_is_not_counted_again_as_a_pick_miss() {
        let result = BatchResult::Sent {
            run: SentRun {
                response: pick_response(None),
                assertion_runs: vec![assertion_run("failed")],
                hook_failure: None,
            hooks: Vec::new(),
            },
            picked: Some(picked_for(Some(r#"{"ok":true}"#), &["$.nope"])),
        };
        let (error, miss) = batch_entry_failure(&result);
        assert_eq!(error.unwrap().code, 1);
        assert!(!miss);
    }

    #[test]
    fn the_batch_summary_breaks_out_pick_misses_beside_passed() {
        assert_eq!(batch_summary(2, 2, 2, 0, 0, false), "passed 2/2");
        assert_eq!(
            batch_summary(1, 2, 2, 1, 0, false),
            "passed 1/2 · pick 未命中 1 条"
        );
        assert_eq!(
            batch_summary(1, 2, 2, 0, 1, false),
            "passed 1/2 · http 失败 1 条"
        );
        assert_eq!(
            batch_summary(1, 2, 2, 1, 1, true),
            "previewed 1/2 · pick 未命中 1 条 · http 失败 1 条"
        );
        assert_eq!(
            batch_summary(1, 3, 2, 0, 0, false),
            "passed 1/3 · 中途停止，已跑 2/3"
        );
    }
}
