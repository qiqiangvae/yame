//! `yame-cli` — file operations, requests and updates for Yame data.
//!
//! Every command works directly on the same `~/.yame` (or `YAME_HOME`) tree
//! the app uses, through the storage, HTTP, import and Git modules. Node paths
//! are display-name paths such as `Collection/Folder/Request`; a bare name is
//! accepted when it is unique in the workspace.

use crate::models::*;
use crate::state::AppState;
use crate::wire::{self, WireOverrides};
use crate::{assertions, cookies, flow, git, http, importer, oauth, storage, update};
use serde::Serialize;
use std::io::Read;
use std::path::Path;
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
  3  usage error (unknown command or option, missing or invalid argument)
  4  data error (invalid patch JSON, unknown patch field, bad assertion)

Workspaces:
  ws list
  ws current
  ws create <name>
  ws use <name|id>

Tree:
  ls [path] [-r]                  list one level, or the whole subtree with -r
  show <path>                     print a request, collection or folder
  col create <name>
  folder create <path>
  req create <path> [--method M] [--url U]
  req update <path> --patch <json|@file|->
  mv <path> <parent-path>
  rm <path>

Requests:
  run <path> [--env NAME] [--timeout MS] [--no-follow-redirects] [--no-cookie-jar]
                                  runs oauth pre-hooks (global then request) before sending;
                                  other hook types run in `flow run` or the app
  history [--limit N]

Environments:
  env list
  env show <name> [--show-secrets]
  env set <name> KEY=VALUE... [--secret] [--disabled]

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

Flows:
  flow create <parent>/<name> [--steps id,id]  create a flow; steps are request ids or paths
  flow update <path> --patch <json|@file|->    patch name/steps (JSON FlowPatch)
  flow run <path> [--env NAME] [--timeout MS] [--no-cookie-jar]
                                              run steps in order; stops at the first failure
                                              oauth / extract / request hooks run here; script hooks
                                              need the app

Import and Git:
  import <file>
  git status
  git commit [-m message]

Updates:
  update check
  update download [version asset-name asset-url]
  update install <dmg>
";

/// A CLI failure plus the exit code it maps to. Every command still returns
/// `Result<(), String>` internally; `error.into()` defaults to `Usage`, which
/// is what an unclassified message (a missing path, an unknown name) is.
struct CliError {
    message: String,
    code: i32,
}

impl CliError {
    fn usage(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 3 }
    }

    fn assertion(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 1 }
    }

    fn transport(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 2 }
    }

    fn data(message: impl Into<String>) -> Self {
        Self { message: message.into(), code: 4 }
    }
}

impl From<String> for CliError {
    fn from(message: String) -> Self {
        Self::usage(message)
    }
}

impl From<&str> for CliError {
    fn from(message: &str) -> Self {
        Self::usage(message)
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
    if let Err(error) = run() {
        eprintln!("error: {}", error.message);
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
        "col" => create_collection(&globals, &mut args),
        "folder" => create_folder(&globals, &mut args),
        "req" => request_command(&globals, &mut args),
        "mv" => move_node(&globals, &mut args),
        "rm" => remove_node(&globals, &mut args),
        "run" => run_request(&globals, &mut args).await,
        "flow" => flow_command(&globals, &mut args).await,
        "history" => history(&globals, &mut args),
        "env" => env_command(&globals, &mut args),
        "auth" => auth_command(&globals, &mut args).await,
        "cookies" => cookies_command(&globals, &mut args),
        "import" => import_project(&globals, &mut args),
        "git" => git_command(&globals, &mut args).await,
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
/// --show-secrets --secret --disabled --domain --path --port --role`).
fn split_globals(args: Vec<String>) -> Result<(Globals, Vec<String>), String> {
    let mut globals = Globals {
        home: None,
        workspace: None,
        json: false,
    };
    let mut rest = Vec::with_capacity(args.len());
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--home" => globals.home = Some(next_value(&mut iter, "--home")?),
            "--workspace" => {
                globals.workspace = Some(next_value(&mut iter, "--workspace")?)
            }
            "--json" => globals.json = true,
            _ => rest.push(arg),
        }
    }
    Ok((globals, rest))
}

fn parse(args: Vec<String>) -> Result<Parsed, String> {
    let (globals, args) = split_globals(args)?;
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "-h" | "--help" => return Ok(Parsed::Help),
            "-V" | "--version" => return Ok(Parsed::Version),
            other if other.starts_with('-') => {
                return Err(format!("Unknown global option: {other}"))
            }
            other => {
                return Ok(Parsed::Run(globals, other.to_string(), iter.collect()));
            }
        }
    }
    Ok(Parsed::Help)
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

fn take_switch(args: &mut Vec<String>, flag: &str) -> bool {
    if let Some(index) = args.iter().position(|arg| arg == flag) {
        args.remove(index);
        return true;
    }
    false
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
    let rest = positionals(std::mem::take(args))?;
    let (action, name) = match rest.as_slice() {
        [action] => (action.as_str(), None),
        [action, name] => (action.as_str(), Some(name.as_str())),
        _ => return Err("Usage: yame-cli ws list|current|create <name>|use <name>".into()),
    };
    let (state, boot) = open(globals)?;
    match action {
        "list" => {
            if globals.json {
                return print_json(&boot.workspaces);
            }
            for item in &boot.workspaces {
                let active = boot
                    .config
                    .active_workspace_id
                    .as_deref()
                    .is_some_and(|id| id == item.id);
                println!(
                    "{} {:<24} {}",
                    if active { "*" } else { " " },
                    item.name,
                    item.id
                );
            }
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
        "create" => {
            let name = name.ok_or("Usage: yame-cli ws create <name>")?;
            let meta = storage::create_workspace(&state, name)?;
            if globals.json {
                print_json(&meta)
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
        TreeNode::Collection(item) => NodeSummary {
            node_type: "collection".into(),
            name: item.name.clone(),
            path: path.into(),
            id: item.id.clone(),
            method: None,
            url: None,
        },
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
        TreeNode::Collection(item) => &item.name,
        TreeNode::Folder(item) => &item.name,
        TreeNode::Request(item) => &item.name,
        TreeNode::Flow(item) => &item.name,
    }
}

fn node_id(node: &TreeNode) -> &str {
    match node {
        TreeNode::Collection(item) => &item.id,
        TreeNode::Folder(item) => &item.id,
        TreeNode::Request(item) => &item.id,
        TreeNode::Flow(item) => &item.id,
    }
}

fn node_rel_path(node: &TreeNode) -> &str {
    match node {
        TreeNode::Collection(item) => &item.rel_path,
        TreeNode::Folder(item) => &item.rel_path,
        TreeNode::Request(item) => &item.rel_path,
        TreeNode::Flow(item) => &item.rel_path,
    }
}

fn children(node: &TreeNode) -> Option<&[TreeNode]> {
    match node {
        TreeNode::Collection(item) => Some(&item.children),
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
) -> Result<(String, &'a TreeNode), String> {
    let nodes = all_nodes(data);
    if path.contains('/') {
        return nodes
            .into_iter()
            .find(|(candidate, _)| candidate == path)
            .ok_or_else(|| format!("Node not found: {path}"));
    }
    let matches: Vec<_> = nodes
        .into_iter()
        .filter(|(_, node)| node_name(node) == path)
        .collect();
    match matches.len() {
        0 => Err(format!("Node not found: {path}")),
        1 => Ok(matches.into_iter().next().expect("one match")),
        _ => {
            let candidates: Vec<_> = matches
                .iter()
                .map(|(candidate, _)| candidate.as_str())
                .collect();
            Err(format!(
                "Ambiguous name: {path}. Use a full path: {}",
                candidates.join(", ")
            ))
        }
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
            TreeNode::Collection(_) => ("col", String::new()),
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

fn create_collection(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [action, name] = rest.as_slice() else {
        return Err("Usage: yame-cli col create <name>".into());
    };
    if action.as_str() != "create" {
        return Err(CliError::usage(format!("Unknown col action: {action}")));
    }
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id,
            parent_id: None,
            node_type: "collection".into(),
            name: name.clone(),
        },
    )?;
    print_node(globals, &node)
}

fn create_folder(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [action, path] = rest.as_slice() else {
        return Err("Usage: yame-cli folder create <path>".into());
    };
    if action.as_str() != "create" {
        return Err(CliError::usage(format!("Unknown folder action: {action}")));
    }
    let (parent, name) = split_parent(path)?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, parent) = resolve(&data, parent)?;
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id: Some(node_id(parent).to_string()),
            node_type: "folder".into(),
            name: name.to_string(),
        },
    )?;
    print_node(globals, &node)
}

fn request_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli req create|update <path>".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "create" => req_create(globals, args),
        "update" => req_update(globals, args),
        other => Err(CliError::usage(format!("Unknown req action: {other}"))),
    }
}

fn req_create(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let method = take_value(args, "--method")?;
    let url = take_value(args, "--url")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli req create <path>")?;
    let (parent, name) = split_parent(path)?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, parent_node) = resolve(&data, parent)?;
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id: Some(node_id(parent_node).to_string()),
            node_type: "request".into(),
            name: name.to_string(),
        },
    )?;
    if method.is_some() || url.is_some() {
        let (rel_path, id) = (node_rel_path(&node).to_string(), node_id(&node).to_string());
        let patch = RequestPatch {
            method,
            url,
            ..Default::default()
        };
        let node =
            storage::update_request_with_hint(&state, &data.workspace.id, &id, Some(&rel_path), patch)?;
        return print_node(globals, &node);
    }
    print_node(globals, &node)
}

fn req_update(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let patch_source = take_value(args, "--patch")?
        .ok_or("Usage: yame-cli req update <path> --patch <json|@file|->")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli req update <path> --patch ...")?;
    let raw = read_patch(&patch_source)?;
    let patch: RequestPatch =
        serde_json::from_str(&raw).map_err(|e| CliError::data(format!("Invalid patch JSON: {e}")))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!("{path} is not a request")));
    };
    let updated = storage::update_request_with_hint(
        &state,
        &data.workspace.id,
        &request.id,
        Some(&request.rel_path),
        patch,
    )?;
    print_node(globals, &updated)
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

fn move_node(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let rest = positionals(std::mem::take(args))?;
    let [path, parent] = rest.as_slice() else {
        return Err("Usage: yame-cli mv <path> <parent-path>".into());
    };
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    if matches!(node, TreeNode::Collection(_)) {
        return Err("Collections stay at the workspace root".into());
    }
    let (resolved_parent, parent_node) = resolve(&data, parent)?;
    storage::move_node(
        &state,
        MoveNodeInput {
            workspace_id: data.workspace.id.clone(),
            node_id: node_id(node).to_string(),
            parent_id: Some(node_id(parent_node).to_string()),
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

/// Single `run` executes OAuth hooks only: they mint the token a request's
/// headers reference. Other hook types stay a `flow run` / app concern.
async fn apply_oauth_hooks(
    state: &AppState,
    data: &WorkspaceData,
    request: &RequestNode,
    variables: &mut std::collections::HashMap<String, String>,
) -> Result<(), String> {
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
    for hook in globals.chain(locals) {
        if !hook.enabled {
            continue;
        }
        let variable = hook.variable.trim();
        let input = crate::oauth::request_input_for_hook(
            &data.workspace.id,
            &hook.oauth2,
            variables,
        );
        let grant = input.config.grant_type.clone();
        let outcome = if variable.is_empty() {
            Err("OAuth hook has no variable to write the token to".to_string())
        } else {
            crate::oauth::ensure_token(state, input)
                .await
                .map(|token| (variable.to_string(), token.access_token))
        };
        match outcome {
            Ok((variable, token)) => {
                variables.insert(variable, token);
            }
            Err(error) => {
                if hook.continue_on_error {
                    continue;
                }
                if grant == "authorization_code" {
                    return Err(format!(
                        "{error} Fetch a token in the Yame app first; OAuth hooks cannot open a browser."
                    ));
                }
                return Err(error);
            }
        }
    }
    Ok(())
}

async fn run_request(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let env_name = take_value(args, "--env")?;
    let timeout = take_value(args, "--timeout")?
        .map(|value| value.parse::<u64>().map_err(|_| "Invalid --timeout"))
        .transpose()?;
    let no_redirects = take_switch(args, "--no-follow-redirects");
    let no_cookie_jar = take_switch(args, "--no-cookie-jar");
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli run <path>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    if let TreeNode::Flow(flow) = node {
        return print_flow_run(
            globals,
            &state,
            &data,
            flow,
            env_name.as_deref(),
            WireOverrides {
                timeout_ms: timeout,
                follow_redirects: no_redirects.then_some(false),
                use_cookie_jar: no_cookie_jar.then_some(false),
                ..Default::default()
            },
        )
        .await;
    }
    let TreeNode::Request(request) = node else {
        return Err(CliError::usage(format!("{path} is not a request or flow")));
    };
    let env = match env_name {
        Some(name) => Some(
            data.environments
                .iter()
                .find(|item| item.name == name || item.id == name)
                .ok_or_else(|| format!("Environment not found: {name}"))?,
        ),
        None => wire::active_environment(&data),
    };
    let mut overrides = WireOverrides {
        timeout_ms: timeout,
        follow_redirects: no_redirects.then_some(false),
        use_cookie_jar: no_cookie_jar.then_some(false),
        ..Default::default()
    };
    let mut variables = wire::env_variables(env);
    apply_oauth_hooks(&state, &data, request, &mut variables).await?;
    if request.auth.auth_type == "oauth2" {
        overrides.oauth_token = crate::oauth::ensure_token_for_auth(
            &state,
            &data.workspace.id,
            &request.auth,
            &variables,
        )
        .await?;
    }
    let (input, missing) = wire::build_send_input_with_variables(
        request,
        &variables,
        &state.config(),
        &request.id,
        overrides,
    )?;
    if !missing.is_empty() {
        eprintln!("unresolved variables: {}", missing.join(", "));
    }
    let snapshot_input = input.clone();
    let response = http::execute(
        &state,
        crate::cookies::CookieScope::Workspace(data.workspace.id.clone()),
        input,
    )
    .await;
    let assertion_runs = if response.error.is_none() {
        assertions::evaluate_all(
            &request.assertions,
            &response,
            &wire::env_variables(env),
        )
    } else {
        Vec::new()
    };
    storage::record_send(
        &state,
        &data.workspace.id,
        &snapshot_input,
        &response,
        Some(request.name.clone()),
    )?;
    let failed_assertion = assertion_runs.iter().find(|run| run.status == "failed");
    if globals.json {
        print_json(&RequestRunOutput {
            response: &response,
            assertions: &assertion_runs,
        })
        .map_err(CliError::from)?;
    } else {
        match &response.error {
            Some(error) => println!("{} {}: {}", response.status, response.status_text, error.message),
            None => println!(
                "{} {}  {}ms  {}",
                response.status,
                response.status_text,
                response.time_ms,
                response.size
            ),
        }
        if let Some(body) = &response.body_text {
            println!("{body}");
        } else if response.body_base64.is_some() {
            println!(
                "[binary {} bytes: {}]",
                response.size,
                response.content_type.as_deref().unwrap_or("unknown")
            );
        }
        if !assertion_runs.is_empty() {
            let enabled = assertion_runs
                .iter()
                .filter(|run| run.status != "skipped")
                .count();
            let passed = assertion_runs
                .iter()
                .filter(|run| run.status == "ok")
                .count();
            println!("Assertions: {passed}/{enabled} passed");
            for run in &assertion_runs {
                let detail = run
                    .message
                    .clone()
                    .unwrap_or_else(|| run.expression.clone());
                println!("  {:<7} {} · {}", run.status, run.name, detail);
            }
        }
    }
    // A transport error means assertions were never evaluated; report it as
    // such instead of pretending the request succeeded against a dead host.
    if let Some(error) = &response.error {
        return Err(CliError::transport(format!(
            "{} {}: {}",
            response.status, response.status_text, error.message
        )));
    }
    if let Some(failed) = failed_assertion {
        return Err(CliError::assertion(assertions::failure_summary(failed)));
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestRunOutput<'a> {
    #[serde(flatten)]
    response: &'a HttpResponse,
    assertions: &'a [AssertionRun],
}

async fn flow_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli flow create|update|run <path>".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "create" => flow_create(globals, args),
        "update" => flow_update(globals, args),
        "run" => flow_run(globals, args).await,
        other => Err(CliError::usage(format!("Unknown flow action: {other}"))),
    }
}

fn parse_steps(data: &WorkspaceData, raw: &str) -> Result<Vec<FlowStep>, String> {
    let nodes = all_nodes(data);
    let mut steps = Vec::new();
    for token in raw.split(',').map(str::trim).filter(|token| !token.is_empty()) {
        let by_id = nodes
            .iter()
            .find(|(_, node)| node_id(node) == token)
            .map(|(_, node)| *node);
        let id = match by_id {
            Some(TreeNode::Request(request)) => request.id.clone(),
            Some(_) => return Err(format!("{token} is not a request")),
            None => {
                let (_, node) = resolve(data, token)?;
                match node {
                    TreeNode::Request(request) => request.id.clone(),
                    _ => return Err(format!("{token} is not a request")),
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
    let (_, parent_node) = resolve(&data, parent)?;
    let node = storage::create_node(
        &state,
        CreateNodeInput {
            workspace_id: data.workspace.id.clone(),
            parent_id: Some(node_id(parent_node).to_string()),
            node_type: "flow".into(),
            name: name.to_string(),
        },
    )?;
    if let Some(raw) = steps_raw {
        let steps = parse_steps(&data, &raw)?;
        let updated = storage::update_flow(
            &state,
            &data.workspace.id,
            node_id(&node),
            FlowPatch {
                steps: Some(steps),
                ..Default::default()
            },
        )?;
        return print_node(globals, &updated);
    }
    print_node(globals, &node)
}

fn flow_update(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let patch_source = take_value(args, "--patch")?
        .ok_or("Usage: yame-cli flow update <path> --patch <json|@file|->")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli flow update <path> --patch ...")?;
    let raw = read_patch(&patch_source)?;
    let patch: FlowPatch =
        serde_json::from_str(&raw).map_err(|e| CliError::data(format!("Invalid patch JSON: {e}")))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Flow(flow) = node else {
        return Err(CliError::usage(format!("{path} is not a flow")));
    };
    let updated = storage::update_flow(&state, &data.workspace.id, &flow.id, patch)?;
    print_node(globals, &updated)
}

async fn flow_run(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let env_name = take_value(args, "--env")?;
    let timeout = take_value(args, "--timeout")?
        .map(|value| value.parse::<u64>().map_err(|_| "Invalid --timeout"))
        .transpose()?;
    let no_redirects = take_switch(args, "--no-follow-redirects");
    let no_cookie_jar = take_switch(args, "--no-cookie-jar");
    let rest = positionals(std::mem::take(args))?;
    let path = rest.first().ok_or("Usage: yame-cli flow run <path>")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Flow(flow) = node else {
        return Err(CliError::usage(format!("{path} is not a flow")));
    };
    print_flow_run(
        globals,
        &state,
        &data,
        flow,
        env_name.as_deref(),
        WireOverrides {
            timeout_ms: timeout,
            follow_redirects: no_redirects.then_some(false),
            use_cookie_jar: no_cookie_jar.then_some(false),
            ..Default::default()
        },
    )
    .await
}

async fn print_flow_run(
    globals: &Globals,
    state: &AppState,
    data: &WorkspaceData,
    flow: &FlowNode,
    env_name: Option<&str>,
    overrides: WireOverrides,
) -> CliResult<()> {
    let result = flow::run_flow(state, data, flow, env_name, overrides)
        .await
        .map_err(CliError::from)?;
    if globals.json {
        print_json(&result)?;
    } else {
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
        }
    }
    if result.status != "ok" {
        return Err(CliError {
            message: flow_failure_summary(&result),
            code: flow_failure_code(&result),
        });
    }
    Ok(())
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
/// never given a response to judge.
fn flow_failure_code(result: &FlowRunResult) -> i32 {
    let transport = result.steps.iter().any(|step| {
        step.status == "failed" && step.response.as_ref().is_some_and(|r| r.error.is_some())
    });
    if transport { 2 } else { 1 }
}

fn history(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let limit = take_value(args, "--limit")?
        .map(|value| value.parse::<usize>().map_err(|_| "Invalid --limit"))
        .transpose()?
        .unwrap_or(20);
    positionals(std::mem::take(args))?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let entries: Vec<_> = data.history.iter().take(limit).collect();
    if globals.json {
        return print_json(&entries);
    }
    for entry in entries {
        println!(
            "{}  {} {:<6} {}  {}",
            entry.at,
            entry.status.map(|s| s.to_string()).unwrap_or_else(|| "---".into()),
            entry.method,
            entry.url,
            entry.time_ms.map(|ms| format!("{ms}ms")).unwrap_or_default()
        );
    }
    Ok(())
}

fn env_command(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    if args.is_empty() {
        return Err("Usage: yame-cli env list|show <name>|set <name> KEY=VALUE...".into());
    }
    let action = args.remove(0);
    match action.as_str() {
        "list" => env_list(globals, args),
        "show" => env_show(globals, args),
        "set" => env_set(globals, args),
        other => Err(CliError::usage(format!("Unknown env action: {other}"))),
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

fn env_set(globals: &Globals, args: &mut Vec<String>) -> CliResult<()> {
    let secret = take_switch(args, "--secret");
    let disabled = take_switch(args, "--disabled");
    let rest = positionals(std::mem::take(args))?;
    let mut rest = rest.into_iter();
    let name = rest
        .next()
        .ok_or("Usage: yame-cli env set <name> KEY=VALUE...")?;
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
    let env = data
        .environments
        .iter()
        .find(|item| item.name == name || item.id == name)
        .ok_or_else(|| format!("Environment not found: {name}"))?;
    let updates = assignments
        .into_iter()
        .map(|(key, value)| EnvironmentVariableUpdate {
            key,
            value,
            enabled: !disabled,
            secret,
            remove: false,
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
        summary.project, summary.format, summary.requests, summary.folders, summary.environments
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
                    update::download(&state.root, &version, &name, &url).await?
                }
                [version, name, url] => update::download(&state.root, version, name, url).await?,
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
) -> Result<(AppState, oauth::OAuthRequestInput), String> {
    let env_name = take_value(args, "--env")?;
    let rest = positionals(std::mem::take(args))?;
    let path = rest
        .first()
        .ok_or("Usage: yame-cli auth status|token <path> [--env NAME]")?;
    let (state, boot) = open(globals)?;
    let data = workspace(globals, &state, &boot)?;
    let (_, node) = resolve(&data, path)?;
    let TreeNode::Request(request) = node else {
        return Err(format!("{path} is not a request"));
    };
    if request.auth.auth_type != "oauth2" {
        return Err(format!("{path} does not use OAuth 2.0"));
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
        "{:<20} {:<24} {:<24} {:<18} {:<20} {:<8} {:<6} {:<8} {}",
        "NAME", "VALUE", "DOMAIN", "PATH", "EXPIRES", "HTTPONLY", "SECURE", "SAMESITE", "SOURCE"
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
        TreeNode::Collection(_) => "collection",
        TreeNode::Folder(_) => "folder",
        TreeNode::Request(_) => "request",
        TreeNode::Flow(_) => "flow",
    }
}

#[cfg(test)]
mod tests {
    use super::{flow_failure_code, parse, split_parent, take_switch, take_value, CliError, Parsed};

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
    fn parent_paths_split_on_the_last_slash() {
        assert_eq!(split_parent("Demo/Inner/Req").unwrap(), ("Demo/Inner", "Req"));
        assert!(split_parent("Req").is_err());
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
    fn a_transport_failure_outranks_a_failed_assertion() {
        use crate::models::*;
        let step = |error: Option<&str>| FlowStepRun {
            request_id: "req_1".into(),
            request_name: "Orders/Create".into(),
            status: "failed".into(),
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
            steps: vec![step],
            variables: Default::default(),
        };
        assert_eq!(flow_failure_code(&result(step(Some("Connection failed")))), 2);
        assert_eq!(flow_failure_code(&result(step(None))), 1);
    }
}