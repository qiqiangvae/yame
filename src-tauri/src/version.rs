//! Workspace-scoped version history built on the system `git` CLI.
//!
//! The data directory (`YAME_HOME`, usually `~/.yame`) is one repository that
//! can contain several workspaces. Snapshots are committed with a pathspec so
//! a commit only contains the current workspace, while history/restore are
//! also path-filtered. Pushing and fetching remain repository-wide; the UI
//! warns before pushing when the repository contains more than one workspace.

use crate::models::*;
use crate::state::AppState;
use crate::storage::{self, TREE_DIR};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

const LOG_FORMAT: &str = "%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e";
const SNAPSHOT_LOG_FORMAT: &str = "%H%x1f%h%x1f%an%x1f%ar%x1f%at%x1f%s%x1e";
const MAX_LOG_LIMIT: usize = 500;

/* ------------------------------------------------------------------ */
/* git helpers                                                         */
/* ------------------------------------------------------------------ */

fn run_git(root: &Path, args: &[&str]) -> Result<Output, String> {
    Command::new("git")
        .args(["-c", "core.quotepath=false"])
        .args(args)
        .current_dir(root)
        .output()
        .map_err(|err| format!("Could not run git: {err}"))
}

fn git_ok(root: &Path, args: &[&str], context: &str) -> Result<String, String> {
    let output = run_git(root, args)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("{context}: {}", stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn is_repo(root: &Path) -> bool {
    root.join(".git").exists()
}

fn ensure_ready(state: &AppState, workspace_id: &str) -> Result<PathBuf, String> {
    if !crate::git::git_available() {
        return Err("Git command not found".into());
    }
    let root = storage::workspace_dir(state, workspace_id)?;
    if !is_repo(&root) {
        crate::git::ensure_workspace_repo(&root)?;
    }
    Ok(root)
}

/* ------------------------------------------------------------------ */
/* change model                                                        */
/* ------------------------------------------------------------------ */

#[derive(Debug, Clone)]
struct RawChange {
    status: String,
    path: String,
    old_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Side {
    Worktree,
    Commit(String),
}

#[derive(Debug, Clone)]
struct Mapped {
    entity: ChangeEntity,
    /// Repo-relative directory of the container the entity lives in.
    container_dir: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct NamedFile {
    name: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct NamedId {
    id: String,
    name: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RequestMeta {
    id: String,
    name: String,
    method: String,
    headers: Vec<KeyValueMeta>,
    auth: AuthMeta,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct KeyValueMeta {
    key: String,
    value: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AuthMeta {
    #[serde(rename = "type")]
    auth_type: String,
    token: String,
    password: String,
    key: String,
    value: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct EnvironmentMeta {
    id: String,
    name: String,
    variables: Vec<EnvironmentVariableMeta>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct EnvironmentVariableMeta {
    key: String,
    value: String,
    secret: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct RequestDoc {
    name: String,
    method: String,
    url: String,
    params: Vec<KeyValue>,
    headers: Vec<KeyValue>,
    body: RequestBody,
    auth: AuthConfig,
    docs: String,
    hooks: Vec<Hook>,
    assertions: Vec<Assertion>,
    disabled_global_hook_ids: Vec<String>,
    order: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct ContainerDoc {
    name: String,
    description: String,
    order: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct EnvironmentDoc {
    name: String,
    order: i64,
    variables: Vec<EnvVariableDoc>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct EnvVariableDoc {
    key: String,
    value: String,
    enabled: bool,
    secret: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct WorkspaceDoc {
    id: String,
    name: String,
    color: String,
    order: i64,
    hooks: Vec<Hook>,
}

fn read_text(root: &Path, side: &Side, path: &str) -> Option<String> {
    match side {
        Side::Worktree => fs::read_to_string(root.join(path)).ok(),
        Side::Commit(hash) => {
            let spec = format!("{hash}:{path}");
            let output = run_git(root, &["show", &spec]).ok()?;
            if output.status.success() {
                Some(String::from_utf8_lossy(&output.stdout).into_owned())
            } else {
                None
            }
        }
    }
}

/// Reads many `commit:path` blobs through a single `git cat-file --batch`
/// process. Returns `None` when the batch cannot be used, so callers fall back
/// to per-file `git show`.
fn batch_read_commit_files(
    root: &Path,
    commit: &str,
    paths: &[String],
) -> Option<HashMap<String, Option<String>>> {
    if paths.len() < 8 {
        return None;
    }
    if paths
        .iter()
        .any(|path| path.contains('\n') || path.contains('\0'))
    {
        return None;
    }

    let mut child = Command::new("git")
        .args(["cat-file", "--batch"])
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let specs: Vec<String> = paths
        .iter()
        .map(|path| format!("{commit}:{path}"))
        .collect();
    // Write specs on a separate thread so a large batch cannot deadlock on
    // full pipe buffers.
    let writer = std::thread::spawn(move || {
        for spec in specs {
            if writeln!(stdin, "{spec}").is_err() {
                break;
            }
        }
    });

    let stdout = child.stdout.take()?;
    let mut reader = BufReader::new(stdout);
    let mut files = HashMap::with_capacity(paths.len());
    let parsed = (|| -> Option<()> {
        for path in paths {
            let mut header = String::new();
            if reader.read_line(&mut header).ok()? == 0 {
                return None;
            }
            let header = header.trim_end_matches(['\n', '\r']);
            if header.ends_with(" missing") {
                files.insert(path.clone(), None);
                continue;
            }
            let size = header.rsplit(' ').next()?.parse::<usize>().ok()?;
            let mut buffer = vec![0u8; size];
            reader.read_exact(&mut buffer).ok()?;
            let mut terminator = [0u8; 1];
            let _ = reader.read_exact(&mut terminator);
            files.insert(
                path.clone(),
                Some(String::from_utf8_lossy(&buffer).into_owned()),
            );
        }
        Some(())
    })();

    drop(reader);
    let _ = writer.join();
    let _ = child.wait();
    parsed?;
    Some(files)
}

fn parse_named(text: &str) -> Option<String> {
    serde_yaml::from_str::<NamedFile>(text)
        .ok()
        .map(|file| file.name.trim().to_string())
        .filter(|name| !name.is_empty())
}

fn last_segment(path: &str) -> String {
    path.rsplit('/')
        .find(|part| !part.is_empty())
        .unwrap_or(path)
        .to_string()
}

fn file_fallback_name(path: &str, suffix: &str) -> String {
    last_segment(path).trim_end_matches(suffix).replace('-', " ")
}

fn kind_of(status: &str) -> String {
    if status.contains('?') || status.contains('A') {
        "add".into()
    } else if status.contains('D') {
        "del".into()
    } else if status.contains('R') || status.contains('C') {
        "ren".into()
    } else {
        "mod".into()
    }
}

fn merge_kind(current: &str, next: &str) -> String {
    if current == "del" || next == "del" {
        "del".into()
    } else if current == "add" || next == "add" {
        "add".into()
    } else if current == "ren" || next == "ren" {
        "ren".into()
    } else {
        "mod".into()
    }
}

fn level_order(level: &str) -> u8 {
    match level {
        "request" | "flow" => 0,
        "folder" => 1,
        _ => 2,
    }
}

struct Mapper<'a> {
    root: &'a Path,
    old: Option<Side>,
    new: Option<Side>,
    old_cache: HashMap<String, Option<String>>,
    new_cache: HashMap<String, Option<String>>,
    container_names: HashMap<String, String>,
}

impl<'a> Mapper<'a> {
    fn new(root: &'a Path, old: Option<Side>, new: Option<Side>) -> Self {
        Self {
            root,
            old,
            new,
            old_cache: HashMap::new(),
            new_cache: HashMap::new(),
            container_names: HashMap::new(),
        }
    }

    /// Loads every changed path (plus the folder metadata needed to label
    /// them) from the commit sides in one `git cat-file` call. Without this,
    /// each path costs its own `git show` subprocess.
    fn prefetch(&mut self, paths: &[String]) {
        let mut wanted: BTreeSet<String> = BTreeSet::new();
        for path in paths {
            wanted.insert(path.clone());
            // Any folder above a changed path may be renamed, so its metadata
            // is needed to label the parent even when the file itself is not
            // part of the change.
            let mut dir = Path::new(path).parent();
            while let Some(parent) = dir {
                if parent.as_os_str().is_empty() {
                    break;
                }
                wanted.insert(format!("{}/folder.yaml", parent.to_string_lossy()));
                dir = parent.parent();
            }
        }
        let wanted: Vec<String> = wanted.into_iter().collect();
        if let Some(Side::Commit(hash)) = &self.old {
            if let Some(files) = batch_read_commit_files(self.root, hash, &wanted) {
                self.old_cache = files;
            }
        }
        if let Some(Side::Commit(hash)) = &self.new {
            if let Some(files) = batch_read_commit_files(self.root, hash, &wanted) {
                self.new_cache = files;
            }
        }
    }

    fn read_side(
        &self,
        side: &Side,
        cache: &HashMap<String, Option<String>>,
        path: &str,
    ) -> Option<String> {
        match side {
            Side::Worktree => fs::read_to_string(self.root.join(path)).ok(),
            Side::Commit(_) => match cache.get(path) {
                Some(text) => text.clone(),
                None => read_text(self.root, side, path),
            },
        }
    }

    fn read(&self, path: &str) -> Option<String> {
        if let Some(new) = &self.new {
            if let Some(text) = self.read_side(new, &self.new_cache, path) {
                return Some(text);
            }
        }
        self.old
            .as_ref()
            .and_then(|old| self.read_side(old, &self.old_cache, path))
    }

    /// Display name of the folder living at `dir` (repo-relative); the slug
    /// when its metadata has no name or is not readable.
    fn container_name(&mut self, dir: &str) -> String {
        if let Some(name) = self.container_names.get(dir) {
            return name.clone();
        }
        let name = self
            .read(&format!("{dir}/folder.yaml"))
            .and_then(|text| parse_named(&text))
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| {
                last_segment(dir)
                    .trim_end_matches(".yaml")
                    .to_string()
            });
        self.container_names.insert(dir.to_string(), name.clone());
        name
    }

    fn map(&mut self, raw: &RawChange) -> Option<Mapped> {
        let path = raw.path.as_str();
        let rel = path;
        let kind = kind_of(&raw.status);

        if rel == "history.yaml"
            || rel == ".secrets.yaml"
            || rel.starts_with("snapshots/")
            || rel.starts_with('.')
        {
            return None;
        }

        if rel == "workspace.yaml" {
            let stable_id = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<WorkspaceDoc>(&text).ok())
                .map(|doc| doc.id.trim().to_string())
                .filter(|id| !id.is_empty());
            return Some(Mapped {
                entity: ChangeEntity {
                    id: "project:workspace".into(),
                    level: "project".into(),
                    kind,
                    name: "project".into(),
                    container: None,
                    method: None,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id,
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                container_dir: None,
            });
        }

        if let Some(file) = rel.strip_prefix("environments/") {
            if !file.ends_with(".yaml") {
                return None;
            }
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<EnvironmentMeta>(&text).ok())
                .unwrap_or_default();
            let name = if meta.name.trim().is_empty() {
                file.trim_end_matches(".yaml").to_string()
            } else {
                meta.name.trim().to_string()
            };
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("project:{path}"),
                    level: "project".into(),
                    kind,
                    name,
                    container: None,
                    method: None,
                    detail: Some("environment".into()),
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                container_dir: None,
            });
        }

        let rest = rel.strip_prefix(TREE_DIR)?;
        let parts: Vec<&str> = rest.split('/').filter(|part| !part.is_empty()).collect();
        if parts.is_empty() {
            return None;
        }

        // `folder.yaml` is the only container metadata file, so one branch
        // covers the root level and every nesting depth.
        if parts.last() == Some(&"folder.yaml") {
            let container_dir = format!("{TREE_DIR}/{}", parts[..parts.len() - 1].join("/"));
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<NamedId>(&text).ok())
                .unwrap_or_default();
            let slug = parts[parts.len() - 2];
            let name = if meta.name.trim().is_empty() {
                slug.to_string()
            } else {
                meta.name.trim().to_string()
            };
            let container = if parts.len() > 2 {
                let parent_dir = format!("{TREE_DIR}/{}", parts[..parts.len() - 2].join("/"));
                Some(self.container_name(&parent_dir))
            } else {
                None
            };
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("folder:{container_dir}"),
                    level: "folder".into(),
                    kind,
                    name,
                    container,
                    method: None,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                container_dir: Some(container_dir),
            });
        }

        // A flow is a leaf file with no references, so one path is its whole
        // identity; renames arrive here split into a delete plus an add.
        if rel.ends_with(".flow.yaml") {
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<NamedId>(&text).ok())
                .unwrap_or_default();
            let name = if meta.name.trim().is_empty() {
                file_fallback_name(path, ".flow.yaml")
            } else {
                meta.name.trim().to_string()
            };
            let container_dir = format!("{TREE_DIR}/{}", parts[..parts.len() - 1].join("/"));
            let container = self.container_name(&container_dir);
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("flow:{path}"),
                    level: "flow".into(),
                    kind,
                    name,
                    container: Some(container),
                    method: None,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                container_dir: Some(container_dir),
            });
        }

        if rel.ends_with(".req.yaml") {
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<RequestMeta>(&text).ok())
                .unwrap_or_default();
            let name = if meta.name.trim().is_empty() {
                file_fallback_name(path, ".req.yaml")
            } else {
                meta.name.trim().to_string()
            };
            let method = if meta.method.trim().is_empty() {
                None
            } else {
                Some(meta.method.trim().to_uppercase())
            };
            let container_dir = format!("{TREE_DIR}/{}", parts[..parts.len() - 1].join("/"));
            let container = self.container_name(&container_dir);
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("request:{path}"),
                    level: "request".into(),
                    kind,
                    name,
                    container: Some(container),
                    method,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                container_dir: Some(container_dir),
            });
        }

        None
    }
}

fn insert_entity(map: &mut BTreeMap<String, Mapped>, mapped: Mapped) {
    if let Some(existing) = map.get_mut(&mapped.entity.id) {
        existing.entity.kind = merge_kind(&existing.entity.kind, &mapped.entity.kind);
        if existing.entity.name.trim().is_empty() {
            existing.entity.name = mapped.entity.name.clone();
        }
        if existing.entity.method.is_none() {
            existing.entity.method = mapped.entity.method.clone();
        }
        if existing.entity.stable_id.is_none() {
            existing.entity.stable_id = mapped.entity.stable_id.clone();
        }
        if existing.entity.path.is_none() {
            existing.entity.path = mapped.entity.path.clone();
        }
        if existing.entity.old_path.is_none() {
            existing.entity.old_path = mapped.entity.old_path.clone();
        }
    } else {
        map.insert(mapped.entity.id.clone(), mapped);
    }
}

/// Collapses "delete a whole folder" into one `del` folder entity carrying the
/// deletions below it as cascade.
///
/// A folder counts as wholly deleted when its own metadata is deleted and no
/// change inside its directory survives. Without the second half an empty
/// folder deleted in the same commit as a new request inside it would collapse
/// and the request would vanish from the panel, so a non-deletion anywhere in
/// the subtree keeps every entity on its own. Only the outermost such folder
/// becomes the entity; nested folders fold into its cascade instead of forming
/// their own entry.
fn finalize(map: BTreeMap<String, Mapped>) -> Vec<ChangeEntity> {
    let dir_of = |entity: &ChangeEntity| -> Option<String> {
        if entity.level == "folder" {
            entity.id.strip_prefix("folder:").map(str::to_string)
        } else {
            entity
                .path
                .as_deref()
                .and_then(|path| path.rsplit_once('/'))
                .map(|(dir, _)| dir.to_string())
        }
    };

    let live_dirs: BTreeSet<String> = map
        .values()
        .filter(|mapped| mapped.entity.kind != "del")
        .filter_map(|mapped| dir_of(&mapped.entity))
        .collect();

    let wholly_deleted = |dir: &str| -> bool {
        !live_dirs
            .iter()
            .any(|changed| changed == dir || changed.starts_with(&format!("{dir}/")))
    };

    let mut deleted_containers: Vec<String> = map
        .values()
        .filter(|mapped| mapped.entity.level == "folder" && mapped.entity.kind == "del")
        .filter_map(|mapped| mapped.container_dir.clone())
        .filter(|dir| wholly_deleted(dir))
        .collect();
    // Outermost first, so a nested deleted folder is claimed by its ancestor.
    deleted_containers.sort();
    let mut roots: Vec<String> = Vec::new();
    for dir in deleted_containers {
        if !roots
            .iter()
            .any(|root| dir.starts_with(&format!("{root}/")))
        {
            roots.push(dir);
        }
    }

    let mut entities: Vec<Mapped> = Vec::new();
    let mut cascade: HashMap<String, Vec<ChangeEntity>> = HashMap::new();

    for mapped in map.into_values() {
        if mapped.entity.kind == "del" && mapped.entity.level != "project" {
            if let Some(dir) = dir_of(&mapped.entity) {
                if let Some(root) = roots.iter().find(|root| {
                    *root == &dir || dir.starts_with(&format!("{root}/"))
                }) {
                    if root != &dir || mapped.entity.level != "folder" {
                        cascade
                            .entry(format!("folder:{root}"))
                            .or_default()
                            .push(ChangeEntity {
                                id: mapped.entity.id.clone(),
                                level: mapped.entity.level.clone(),
                                kind: "del".into(),
                                name: mapped.entity.name.clone(),
                                container: mapped.entity.container.clone(),
                                method: mapped.entity.method.clone(),
                                detail: None,
                                cascade: Vec::new(),
                                stable_id: mapped.entity.stable_id.clone(),
                                path: mapped.entity.path.clone(),
                                old_path: mapped.entity.old_path.clone(),
                            });
                        continue;
                    }
                }
            }
        }
        entities.push(mapped);
    }

    let mut output: Vec<ChangeEntity> = entities
        .into_iter()
        .map(|mut mapped| {
            if let Some(items) = cascade.remove(&mapped.entity.id) {
                let mut items = items;
                items.sort_by(|a, b| a.name.cmp(&b.name));
                mapped.entity.cascade = items;
            }
            mapped.entity
        })
        .collect();

    output.sort_by(|a, b| {
        level_order(&a.level)
            .cmp(&level_order(&b.level))
            .then_with(|| a.name.cmp(&b.name))
    });
    output
}

/* ------------------------------------------------------------------ */
/* status + diff parsing                                               */
/* ------------------------------------------------------------------ */

fn status_changes(root: &Path, rel: Option<&str>) -> Result<Vec<RawChange>, String> {
    let mut args = vec![
        "-c",
        "core.quotepath=false",
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "-z",
    ];
    if let Some(rel) = rel {
        args.push("--");
        args.push(rel);
    }
    let output = run_git(root, &args)?;
    if !output.status.success() {
        return Err(format!(
            "Read Git status: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut fields = text.split('\0').filter(|field| !field.is_empty());
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        if entry.len() < 4 {
            continue;
        }
        let status = entry[..2].to_string();
        let path = entry[3..].to_string();
        let old_path = if status.contains('R') || status.contains('C') {
            // The original path follows as a separate NUL-delimited field.
            fields.next().map(|value| value.to_string())
        } else {
            None
        };
        changes.push(RawChange { status, path, old_path });
    }
    Ok(changes)
}

fn diff_changes(
    root: &Path,
    from: Option<&str>,
    to: &str,
    rel: Option<&str>,
) -> Result<Vec<RawChange>, String> {
    let range = from.map(|from| format!("{from}..{to}"));
    let mut args = vec!["-c", "core.quotepath=false"];
    if let Some(range) = &range {
        args.extend(["diff", "--name-status", "-M", range.as_str()]);
    } else {
        args.extend([
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "--root",
            to,
        ]);
    }
    if let Some(rel) = rel {
        args.push("--");
        args.push(rel);
    }
    let output = run_git(root, &args)?;
    if !output.status.success() {
        return Err(format!(
            "Read Git diff: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(parse_name_status(&String::from_utf8_lossy(&output.stdout)))
}

fn parse_name_status(text: &str) -> Vec<RawChange> {
    let mut changes = Vec::new();
    for line in text.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 2 {
            continue;
        }
        let status = parts[0].to_string();
        let renamed = parts.len() >= 3 && (status.starts_with('R') || status.starts_with('C'));
        let path = if renamed {
            parts[2].to_string()
        } else {
            parts[1].to_string()
        };
        let old_path = if renamed {
            Some(parts[1].to_string())
        } else {
            None
        };
        changes.push(RawChange { status, path, old_path });
    }
    changes
}

fn reverse_status(status: &str) -> String {
    let mut chars = status.chars();
    let Some(first) = chars.next() else {
        return "M".into();
    };
    let rest: String = chars.collect();
    match first {
        'A' => format!("D{rest}"),
        'D' => format!("A{rest}"),
        _ => format!("{first}{rest}"),
    }
}

/// Changes that restoring `commit` would apply to the worktree.
fn diff_worktree_changes(root: &Path, commit: &str) -> Result<Vec<RawChange>, String> {
    let output = run_git(
        root,
        &[
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-status",
            "-M",
            commit,
        ],
    )?;
    if !output.status.success() {
        return Err(format!(
            "Read Git diff: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let raw = parse_name_status(&String::from_utf8_lossy(&output.stdout));
    let mut seen: BTreeSet<String> = raw.iter().map(|change| change.path.clone()).collect();
    let mut changes: Vec<RawChange> = raw
        .into_iter()
        .map(|change| {
            if change.status.starts_with('R') || change.status.starts_with('C') {
                RawChange {
                    status: reverse_status(&change.status),
                    path: change.old_path.clone().unwrap_or_else(|| change.path.clone()),
                    old_path: Some(change.path),
                }
            } else {
                RawChange {
                    status: reverse_status(&change.status),
                    ..change
                }
            }
        })
        .collect();
    // `git diff <commit>` ignores untracked files; restoring removes ones absent
    // from the target, so surface them as deletions here.
    for change in status_changes(root, None)? {
        if change.status == "??" && seen.insert(change.path.clone()) {
            changes.push(RawChange {
                status: "D".into(),
                path: change.path,
                old_path: None,
            });
        }
    }
    Ok(changes)
}

/// Flow identity is its path, so a rename or move is a delete plus an add.
/// Rewriting the raw change keeps one entity per path everywhere downstream.
fn split_flow_renames(raw: &[RawChange]) -> Vec<RawChange> {
    let mut output = Vec::with_capacity(raw.len());
    for change in raw {
        if change.status.contains('R') && change.path.ends_with(".flow.yaml") {
            if let Some(old_path) = change
                .old_path
                .as_ref()
                .filter(|path| path.ends_with(".flow.yaml"))
            {
                output.push(RawChange {
                    status: "D ".into(),
                    path: old_path.clone(),
                    old_path: None,
                });
                output.push(RawChange {
                    status: "A ".into(),
                    path: change.path.clone(),
                    old_path: None,
                });
                continue;
            }
        }
        output.push(change.clone());
    }
    output
}

fn map_changes(
    root: &Path,
    old: Option<Side>,
    new: Option<Side>,
    raw: &[RawChange],
) -> Vec<ChangeEntity> {
    let raw = split_flow_renames(raw);
    let mut mapper = Mapper::new(root, old, new);
    let paths: Vec<String> = raw.iter().map(|change| change.path.clone()).collect();
    mapper.prefetch(&paths);
    let mut map: BTreeMap<String, Mapped> = BTreeMap::new();
    for change in &raw {
        if let Some(mapped) = mapper.map(change) {
            insert_entity(&mut map, mapped);
        }
    }
    finalize(map)
}

fn worktree_entities(root: &Path) -> Result<Vec<(RawChange, ChangeEntity)>, String> {
    let raw = split_flow_renames(&status_changes(root, None)?);
    let mut mapper = Mapper::new(
        root,
        Some(Side::Commit("HEAD".into())),
        Some(Side::Worktree),
    );
    // Only deleted paths need their HEAD content; everything else is read from
    // the worktree directly.
    let deleted: Vec<String> = raw
        .iter()
        .filter(|change| change.status.contains('D'))
        .map(|change| change.path.clone())
        .collect();
    mapper.prefetch(&deleted);
    let mut output = Vec::new();
    for change in raw {
        if let Some(mapped) = mapper.map(&change) {
            output.push((change, mapped.entity));
        }
    }
    Ok(output)
}

/* ------------------------------------------------------------------ */
/* public: changes + sensitive scan                                    */
/* ------------------------------------------------------------------ */

pub fn changes(
    state: &AppState,
    workspace_id: &str,
    rel: Option<&str>,
) -> Result<Vec<ChangeEntity>, String> {
    let root = ensure_ready(state, workspace_id)?;
    let raw = status_changes(&root, rel)?;
    // `git show HEAD:...` already fails gracefully on an unborn branch, so a
    // separate `rev-parse` probe is not needed.
    Ok(map_changes(
        &root,
        Some(Side::Commit("HEAD".into())),
        Some(Side::Worktree),
        &raw,
    ))
}

fn is_placeholder(value: &str) -> bool {
    // shortcut: any value containing "{{" counts as a template. A literal
    // secret mixed with a template variable is not detected; tighten if needed.
    let trimmed = value.trim();
    trimmed.is_empty() || trimmed.contains("{{")
}

fn sensitive_code_for_header(key: &str) -> Option<&'static str> {
    match key.trim().to_ascii_lowercase().as_str() {
        "authorization" | "proxy-authorization" | "x-api-key" | "api-key" | "x-auth-token" => {
            Some("header-token")
        }
        _ => None,
    }
}

fn sensitive_header_key(key: &str) -> bool {
    sensitive_code_for_header(key).is_some() || looks_sensitive_key(key)
}

fn looks_sensitive_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "passwd",
        "api_key",
        "apikey",
        "access_key",
        "private_key",
        "client_secret",
    ]
    .iter()
    .any(|needle| key.contains(needle))
}

pub fn sensitive_findings(
    state: &AppState,
    workspace_id: &str,
) -> Result<Vec<SensitiveFinding>, String> {
    let root = ensure_ready(state, workspace_id)?;
    let entries = worktree_entities(&root)?;
    let mut findings = Vec::new();

    for (raw, entity) in entries {
        if kind_of(&raw.status) == "del" {
            continue;
        }
        let text = match fs::read_to_string(root.join(&raw.path)) {
            Ok(text) => text,
            Err(_) => continue,
        };
        let rel = raw.path.as_str();

        if rel.ends_with(".req.yaml") {
            let meta: RequestMeta = serde_yaml::from_str(&text).unwrap_or_default();
            let auth_type = meta.auth.auth_type.trim().to_ascii_lowercase();
            let auth_value = if auth_type == "bearer" {
                Some((&meta.auth.token, "auth-token", "token"))
            } else if auth_type == "basic" {
                Some((&meta.auth.password, "auth-password", "password"))
            } else if auth_type == "apikey" {
                Some((&meta.auth.value, "auth-apikey", "value"))
            } else {
                None
            };
            if let Some((value, code, field)) = auth_value {
                if !is_placeholder(value) {
                    findings.push(SensitiveFinding {
                        id: format!("{code}:{}", raw.path),
                        level: "request".into(),
                        name: entity.name.clone(),
                        container: entity.container.clone(),
                        request_id: Some(meta.id.clone()).filter(|id| !id.trim().is_empty()),
                        field: if field == "value" {
                            if meta.auth.key.trim().is_empty() {
                                "value".into()
                            } else {
                                meta.auth.key.clone()
                            }
                        } else {
                            field.into()
                        },
                        code: code.into(),
                        path: Some(raw.path.clone()),
                    });
                }
            }
            for header in &meta.headers {
                if sensitive_header_key(&header.key) && !is_placeholder(&header.value) {
                    findings.push(SensitiveFinding {
                        id: format!("header-token:{}:{}", raw.path, header.key),
                        level: "request".into(),
                        name: entity.name.clone(),
                        container: entity.container.clone(),
                        request_id: Some(meta.id.clone()).filter(|id| !id.trim().is_empty()),
                        field: header.key.clone(),
                        code: "header-token".into(),
                        path: Some(raw.path.clone()),
                    });
                }
            }
        } else if rel.starts_with("environments/") && rel.ends_with(".yaml") {
            let meta: EnvironmentMeta = serde_yaml::from_str(&text).unwrap_or_default();
            for variable in &meta.variables {
                if !variable.secret
                    && looks_sensitive_key(&variable.key)
                    && !is_placeholder(&variable.value)
                {
                    findings.push(SensitiveFinding {
                        id: format!("unmarked-secret:{}:{}", raw.path, variable.key),
                        level: "project".into(),
                        name: meta.name.trim().to_string(),
                        container: None,
                        request_id: None,
                        field: variable.key.clone(),
                        code: "unmarked-secret".into(),
                        path: Some(raw.path.clone()),
                    });
                }
            }
        }
    }

    findings.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.field.cmp(&b.field)));
    findings.dedup_by(|a, b| a.id == b.id);
    Ok(findings)
}


/* ------------------------------------------------------------------ */
/* field-level diff                                                    */
/* ------------------------------------------------------------------ */

const MAX_DIFF_LINES: usize = 300;

fn mask_secret(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("{{") {
        return value.to_string();
    }
    "••••".into()
}

fn display_secret(value: &str, sensitive: bool) -> String {
    if sensitive {
        mask_secret(value)
    } else {
        value.to_string()
    }
}

fn changed_row(key: &str, old: &str, new: &str, sensitive: bool) -> Option<DiffRow> {
    if old == new {
        return None;
    }
    let kind = if old.is_empty() {
        "add"
    } else if new.is_empty() {
        "del"
    } else {
        "chg"
    };
    Some(DiffRow {
        kind: kind.into(),
        key: Some(key.into()),
        old: Some(display_secret(old, sensitive)),
        new: Some(display_secret(new, sensitive)),
        text: None,
        sensitive,
    })
}

fn text_row(kind: &str, text: impl Into<String>, sensitive: bool) -> DiffRow {
    DiffRow {
        kind: kind.into(),
        key: None,
        old: None,
        new: None,
        text: Some(text.into()),
        sensitive,
    }
}

fn push_section(sections: &mut Vec<DiffSection>, title: &str, rows: Vec<DiffRow>) {
    if !rows.is_empty() {
        sections.push(DiffSection {
            title: title.into(),
            rows,
        });
    }
}

fn summarize(sections: &[DiffSection]) -> String {
    let count = sections
        .iter()
        .flat_map(|section| &section.rows)
        .filter(|row| row.kind != "ctx")
        .count();
    if count == 0 {
        "没有变化".into()
    } else {
        format!("{count} 处变化")
    }
}

fn kv_diff(old: &[KeyValue], new: &[KeyValue], sensitive_key: fn(&str) -> bool) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let mut used = vec![false; new.len()];
    for item in old {
        let matched = new
            .iter()
            .enumerate()
            .position(|(index, candidate)| !used[index] && candidate.key == item.key);
        let sensitive = sensitive_key(&item.key);
        match matched {
            Some(index) => {
                used[index] = true;
                let next = &new[index];
                if let Some(row) = changed_row(&item.key, &item.value, &next.value, sensitive) {
                    rows.push(row);
                }
                if item.enabled != next.enabled {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{} · 启用", item.key)),
                        old: Some(if item.enabled { "是" } else { "否" }.into()),
                        new: Some(if next.enabled { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
            }
            None => rows.push(text_row(
                "del",
                format!(
                    "{}: {}",
                    item.key,
                    display_secret(&item.value, sensitive)
                ),
                sensitive,
            )),
        }
    }
    for (index, item) in new.iter().enumerate() {
        if used[index] {
            continue;
        }
        let sensitive = sensitive_key(&item.key);
        let suffix = if item.enabled { "" } else { "（已停用）" };
        rows.push(text_row(
            "add",
            format!(
                "{}: {}{}",
                item.key,
                display_secret(&item.value, sensitive),
                suffix
            ),
            sensitive,
        ));
    }
    rows
}

fn form_diff(old: &[FormField], new: &[FormField]) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let mut used = vec![false; new.len()];
    for item in old {
        let matched = new
            .iter()
            .enumerate()
            .position(|(index, candidate)| !used[index] && candidate.key == item.key);
        match matched {
            Some(index) => {
                used[index] = true;
                let next = &new[index];
                if let Some(row) = changed_row(&item.key, &item.value, &next.value, false) {
                    rows.push(row);
                }
                if let Some(row) = changed_row(
                    &format!("{} · 类型", item.key),
                    &item.field_type,
                    &next.field_type,
                    false,
                ) {
                    rows.push(row);
                }
                if item.enabled != next.enabled {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{} · 启用", item.key)),
                        old: Some(if item.enabled { "是" } else { "否" }.into()),
                        new: Some(if next.enabled { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
                for (label, before, after) in [
                    (
                        "文件路径",
                        item.file_path.as_deref().unwrap_or_default(),
                        next.file_path.as_deref().unwrap_or_default(),
                    ),
                    (
                        "文件名",
                        item.file_name.as_deref().unwrap_or_default(),
                        next.file_name.as_deref().unwrap_or_default(),
                    ),
                ] {
                    if let Some(row) =
                        changed_row(&format!("{} · {label}", item.key), before, after, false)
                    {
                        rows.push(row);
                    }
                }
            }
            None => rows.push(text_row("del", format!("{}: {}", item.key, item.value), false)),
        }
    }
    for (index, item) in new.iter().enumerate() {
        if used[index] {
            continue;
        }
        let suffix = if item.enabled { "" } else { "（已停用）" };
        rows.push(text_row(
            "add",
            format!("{}: {}{}", item.key, item.value, suffix),
            false,
        ));
    }
    rows
}

fn line_diff(old: &str, new: &str) -> Vec<DiffRow> {
    let old_lines: Vec<&str> = old.lines().collect();
    let new_lines: Vec<&str> = new.lines().collect();
    if old_lines.len() > MAX_DIFF_LINES || new_lines.len() > MAX_DIFF_LINES {
        let mut rows = Vec::new();
        for line in &old_lines {
            rows.push(text_row("del", *line, false));
        }
        for line in &new_lines {
            rows.push(text_row("add", *line, false));
        }
        return rows;
    }

    let mut table = vec![vec![0usize; new_lines.len() + 1]; old_lines.len() + 1];
    for i in (0..old_lines.len()).rev() {
        for j in (0..new_lines.len()).rev() {
            table[i][j] = if old_lines[i] == new_lines[j] {
                table[i + 1][j + 1] + 1
            } else {
                table[i + 1][j].max(table[i][j + 1])
            };
        }
    }

    let mut rows = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < old_lines.len() && j < new_lines.len() {
        if old_lines[i] == new_lines[j] {
            rows.push(text_row("ctx", old_lines[i], false));
            i += 1;
            j += 1;
        } else if table[i + 1][j] >= table[i][j + 1] {
            rows.push(text_row("del", old_lines[i], false));
            i += 1;
        } else {
            rows.push(text_row("add", new_lines[j], false));
            j += 1;
        }
    }
    while i < old_lines.len() {
        rows.push(text_row("del", old_lines[i], false));
        i += 1;
    }
    while j < new_lines.len() {
        rows.push(text_row("add", new_lines[j], false));
        j += 1;
    }
    rows
}

fn auth_diff(old: &AuthConfig, new: &AuthConfig) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let default_none = old.auth_type.trim().is_empty()
        && (new.auth_type.trim().is_empty() || new.auth_type == "none");
    if !default_none {
        if let Some(row) = changed_row("类型", &old.auth_type, &new.auth_type, false) {
            rows.push(row);
        }
    }
    let fields = [
        ("用户名", old.username.as_str(), new.username.as_str(), false),
        ("Token", old.token.as_str(), new.token.as_str(), true),
        ("密码", old.password.as_str(), new.password.as_str(), true),
        ("Key", old.key.as_str(), new.key.as_str(), false),
        ("Value", old.value.as_str(), new.value.as_str(), true),
        ("添加到", old.add_to.as_str(), new.add_to.as_str(), false),
    ];
    for (label, before, after, sensitive) in fields {
        if let Some(row) = changed_row(label, before, after, sensitive) {
            rows.push(row);
        }
    }
    rows
}

fn extraction_summary(items: &[HookExtraction]) -> String {
    items
        .iter()
        .map(|item| format!("{}→{}", item.json_path, item.variable))
        .collect::<Vec<_>>()
        .join(", ")
}

fn hook_diff(old: &[Hook], new: &[Hook]) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let mut used = vec![false; new.len()];
    for hook in old {
        let matched = new.iter().enumerate().position(|(index, candidate)| {
            !used[index]
                && if hook.id.is_empty() {
                    candidate.name == hook.name
                } else {
                    candidate.id == hook.id
                }
        });
        let label = if hook.name.trim().is_empty() {
            hook.id.clone()
        } else {
            hook.name.clone()
        };
        match matched {
            Some(index) => {
                used[index] = true;
                let next = &new[index];
                for (field, before, after) in [
                    ("名称", hook.name.as_str(), next.name.as_str()),
                    ("时机", hook.timing.as_str(), next.timing.as_str()),
                    ("类型", hook.hook_type.as_str(), next.hook_type.as_str()),
                    ("脚本", hook.script.as_str(), next.script.as_str()),
                    (
                        "请求",
                        hook.request_id.as_deref().unwrap_or_default(),
                        next.request_id.as_deref().unwrap_or_default(),
                    ),
                ] {
                    if let Some(row) =
                        changed_row(&format!("{label} · {field}"), before, after, false)
                    {
                        rows.push(row);
                    }
                }
                if hook.enabled != next.enabled {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{label} · 启用")),
                        old: Some(if hook.enabled { "是" } else { "否" }.into()),
                        new: Some(if next.enabled { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
                if hook.continue_on_error != next.continue_on_error {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{label} · 失败继续")),
                        old: Some(if hook.continue_on_error { "是" } else { "否" }.into()),
                        new: Some(if next.continue_on_error { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
                let before = extraction_summary(&hook.extractions);
                let after = extraction_summary(&next.extractions);
                if let Some(row) = changed_row(&format!("{label} · 提取"), &before, &after, false) {
                    rows.push(row);
                }
            }
            None => rows.push(text_row("del", format!("Hook: {label}"), false)),
        }
    }
    for (index, hook) in new.iter().enumerate() {
        if used[index] {
            continue;
        }
        let label = if hook.name.trim().is_empty() {
            hook.id.clone()
        } else {
            hook.name.clone()
        };
        rows.push(text_row("add", format!("Hook: {label}"), false));
    }
    rows
}

fn assertion_diff(old: &[Assertion], new: &[Assertion]) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let mut used = vec![false; new.len()];
    for assertion in old {
        let matched = new.iter().enumerate().position(|(index, candidate)| {
            !used[index]
                && if assertion.id.is_empty() {
                    candidate.name == assertion.name && candidate.expression == assertion.expression
                } else {
                    candidate.id == assertion.id
                }
        });
        let label = if assertion.name.trim().is_empty() {
            assertion.expression.clone()
        } else {
            assertion.name.clone()
        };
        match matched {
            Some(index) => {
                used[index] = true;
                let next = &new[index];
                for (field, before, after) in [
                    ("名称", assertion.name.as_str(), next.name.as_str()),
                    ("表达式", assertion.expression.as_str(), next.expression.as_str()),
                    ("操作符", assertion.operator.as_str(), next.operator.as_str()),
                    ("期望值", assertion.expected.as_str(), next.expected.as_str()),
                ] {
                    if let Some(row) =
                        changed_row(&format!("{label} · {field}"), before, after, false)
                    {
                        rows.push(row);
                    }
                }
                if assertion.enabled != next.enabled {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{label} · 启用")),
                        old: Some(if assertion.enabled { "是" } else { "否" }.into()),
                        new: Some(if next.enabled { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
            }
            None => rows.push(text_row("del", format!("断言: {label}"), false)),
        }
    }
    for (index, assertion) in new.iter().enumerate() {
        if used[index] {
            continue;
        }
        let label = if assertion.name.trim().is_empty() {
            assertion.expression.clone()
        } else {
            assertion.name.clone()
        };
        rows.push(text_row("add", format!("断言: {label}"), false));
    }
    rows
}

fn request_diff(old: &RequestDoc, new: &RequestDoc) -> Vec<DiffSection> {
    let mut sections = Vec::new();
    let mut basic = Vec::new();
    for (label, before, after) in [
        ("名称", old.name.as_str(), new.name.as_str()),
        ("方法", old.method.as_str(), new.method.as_str()),
        ("地址", old.url.as_str(), new.url.as_str()),
        ("说明", old.docs.as_str(), new.docs.as_str()),
    ] {
        if let Some(row) = changed_row(label, before, after, false) {
            basic.push(row);
        }
    }
    if old.order != new.order {
        basic.push(DiffRow {
            kind: "chg".into(),
            key: Some("排序".into()),
            old: Some(old.order.to_string()),
            new: Some(new.order.to_string()),
            text: None,
            sensitive: false,
        });
    }
    push_section(&mut sections, "基本信息", basic);
    push_section(
        &mut sections,
        "查询参数",
        kv_diff(&old.params, &new.params, |_| false),
    );
    push_section(
        &mut sections,
        "请求头",
        kv_diff(&old.headers, &new.headers, sensitive_header_key),
    );

    let mut body = Vec::new();
    if let Some(row) = changed_row("类型", &old.body.body_type, &new.body.body_type, false) {
        body.push(row);
    }
    if old.body.raw != new.body.raw {
        body.extend(line_diff(&old.body.raw, &new.body.raw));
    }
    body.extend(form_diff(&old.body.form, &new.body.form));
    for (label, before, after) in [
        ("文件路径", old.body.file_path.as_deref(), new.body.file_path.as_deref()),
        ("文件名", old.body.file_name.as_deref(), new.body.file_name.as_deref()),
    ] {
        if let Some(row) = changed_row(
            label,
            before.unwrap_or_default(),
            after.unwrap_or_default(),
            false,
        ) {
            body.push(row);
        }
    }
    push_section(&mut sections, "请求体", body);

    push_section(&mut sections, "认证", auth_diff(&old.auth, &new.auth));

    let mut hooks = hook_diff(&old.hooks, &new.hooks);
    if old.disabled_global_hook_ids != new.disabled_global_hook_ids {
        hooks.push(DiffRow {
            kind: "chg".into(),
            key: Some("停用的全局 Hooks".into()),
            old: Some(old.disabled_global_hook_ids.len().to_string()),
            new: Some(new.disabled_global_hook_ids.len().to_string()),
            text: None,
            sensitive: false,
        });
    }
    push_section(&mut sections, "Hooks", hooks);
    push_section(&mut sections, "断言", assertion_diff(&old.assertions, &new.assertions));

    sections
}

fn env_var_diff(old: &[EnvVariableDoc], new: &[EnvVariableDoc]) -> Vec<DiffRow> {
    let mut rows = Vec::new();
    let mut used = vec![false; new.len()];
    for item in old {
        let matched = new
            .iter()
            .enumerate()
            .position(|(index, candidate)| !used[index] && candidate.key == item.key);
        let sensitive = item.secret || looks_sensitive_key(&item.key);
        match matched {
            Some(index) => {
                used[index] = true;
                let next = &new[index];
                let next_sensitive = next.secret || looks_sensitive_key(&next.key);
                let sensitive = sensitive || next_sensitive;
                if item.value != next.value {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(item.key.clone()),
                        old: Some(display_secret(&item.value, sensitive)),
                        new: Some(display_secret(&next.value, sensitive)),
                        text: None,
                        sensitive,
                    });
                }
                if item.secret != next.secret {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{} · 敏感值", item.key)),
                        old: Some(if item.secret { "是" } else { "否" }.into()),
                        new: Some(if next.secret { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
                if item.enabled != next.enabled {
                    rows.push(DiffRow {
                        kind: "chg".into(),
                        key: Some(format!("{} · 启用", item.key)),
                        old: Some(if item.enabled { "是" } else { "否" }.into()),
                        new: Some(if next.enabled { "是" } else { "否" }.into()),
                        text: None,
                        sensitive: false,
                    });
                }
            }
            None => rows.push(text_row(
                "del",
                format!(
                    "{}: {}",
                    item.key,
                    display_secret(&item.value, sensitive)
                ),
                sensitive,
            )),
        }
    }
    for (index, item) in new.iter().enumerate() {
        if used[index] {
            continue;
        }
        let sensitive = item.secret || looks_sensitive_key(&item.key);
        let suffix = if item.enabled { "" } else { "（已停用）" };
        rows.push(text_row(
            "add",
            format!(
                "{}: {}{}",
                item.key,
                display_secret(&item.value, sensitive),
                suffix
            ),
            sensitive,
        ));
    }
    rows
}

fn environment_diff(old: &EnvironmentDoc, new: &EnvironmentDoc) -> Vec<DiffSection> {
    let mut sections = Vec::new();
    let mut info = Vec::new();
    if let Some(row) = changed_row("名称", &old.name, &new.name, false) {
        info.push(row);
    }
    if old.order != new.order {
        info.push(DiffRow {
            kind: "chg".into(),
            key: Some("排序".into()),
            old: Some(old.order.to_string()),
            new: Some(new.order.to_string()),
            text: None,
            sensitive: false,
        });
    }
    push_section(&mut sections, "环境信息", info);
    push_section(&mut sections, "环境变量", env_var_diff(&old.variables, &new.variables));
    sections
}

fn container_diff(old: &ContainerDoc, new: &ContainerDoc) -> Vec<DiffSection> {
    let mut rows = Vec::new();
    if let Some(row) = changed_row("名称", &old.name, &new.name, false) {
        rows.push(row);
    }
    if let Some(row) = changed_row("说明", &old.description, &new.description, false) {
        rows.push(row);
    }
    if old.order != new.order {
        rows.push(DiffRow {
            kind: "chg".into(),
            key: Some("排序".into()),
            old: Some(old.order.to_string()),
            new: Some(new.order.to_string()),
            text: None,
            sensitive: false,
        });
    }
    let mut sections = Vec::new();
    push_section(&mut sections, "文件夹信息", rows);
    sections
}

fn workspace_diff(old: &WorkspaceDoc, new: &WorkspaceDoc) -> Vec<DiffSection> {
    let mut rows = Vec::new();
    if let Some(row) = changed_row("名称", &old.name, &new.name, false) {
        rows.push(row);
    }
    if let Some(row) = changed_row("颜色", &old.color, &new.color, false) {
        rows.push(row);
    }
    if old.order != new.order {
        rows.push(DiffRow {
            kind: "chg".into(),
            key: Some("排序".into()),
            old: Some(old.order.to_string()),
            new: Some(new.order.to_string()),
            text: None,
            sensitive: false,
        });
    }
    let mut sections = Vec::new();
    push_section(&mut sections, "项目设置", rows);
    push_section(&mut sections, "Hooks", hook_diff(&old.hooks, &new.hooks));
    sections
}

fn file_sections(rel: &str, old: &str, new: &str) -> Vec<DiffSection> {
    if rel.ends_with(".req.yaml") {
        let old_doc: RequestDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: RequestDoc = serde_yaml::from_str(new).unwrap_or_default();
        return request_diff(&old_doc, &new_doc);
    }
    if rel.starts_with("environments/") && rel.ends_with(".yaml") {
        let old_doc: EnvironmentDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: EnvironmentDoc = serde_yaml::from_str(new).unwrap_or_default();
        return environment_diff(&old_doc, &new_doc);
    }
    if rel.ends_with("folder.yaml") {
        let old_doc: ContainerDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: ContainerDoc = serde_yaml::from_str(new).unwrap_or_default();
        return container_diff(&old_doc, &new_doc);
    }
    if rel.ends_with("workspace.yaml") {
        let old_doc: WorkspaceDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: WorkspaceDoc = serde_yaml::from_str(new).unwrap_or_default();
        return workspace_diff(&old_doc, &new_doc);
    }
    let rows = line_diff(old, new);
    if rows.is_empty() {
        Vec::new()
    } else {
        vec![DiffSection {
            title: "文件内容".into(),
            rows,
        }]
    }
}

fn build_file_diff(rel: &str, old: Option<&str>, new: Option<&str>) -> EntityDiff {
    let before = old.unwrap_or_default();
    let after = new.unwrap_or_default();
    let sections = file_sections(rel, before, after);
    let summary = if old.is_none() && new.is_some() {
        "新增".into()
    } else if old.is_some() && new.is_none() {
        "删除".into()
    } else {
        summarize(&sections)
    };
    EntityDiff { summary, sections }
}

pub fn entity_diff(
    state: &AppState,
    workspace_id: &str,
    entity_id: &str,
    hash: Option<&str>,
) -> Result<EntityDiff, String> {
    let root = ensure_ready(state, workspace_id)?;

    let (entities, old_side, new_side) = match hash {
        Some(hash) => {
            let resolved = git_ok(
                &root,
                &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
                "Resolve snapshot",
            )?
            .trim()
            .to_string();
            let parent = run_git(
                &root,
                &["rev-parse", "--verify", "--quiet", &format!("{resolved}^")],
            )
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
            let raw = diff_changes(&root, parent.as_deref(), &resolved, None)?;
            let entities = map_changes(
                &root,
                parent.clone().map(Side::Commit),
                Some(Side::Commit(resolved.clone())),
                &raw,
            );
            (
                entities,
                parent.map(Side::Commit),
                Some(Side::Commit(resolved)),
            )
        }
        None => {
            let entries = worktree_entities(&root)?;
            (
                entries.into_iter().map(|(_, entity)| entity).collect(),
                Some(Side::Commit("HEAD".into())),
                Some(Side::Worktree),
            )
        }
    };

    let entity = entities
        .iter()
        .find(|entity| entity.id == entity_id)
        .ok_or_else(|| "找不到这个变更".to_string())?;
    let old_path = entity.old_path.as_deref().or(entity.path.as_deref());
    let new_path = entity.path.as_deref();
    let old_text = match (&old_side, old_path) {
        (Some(side), Some(path)) => read_text(&root, side, path),
        _ => None,
    };
    let new_text = match (&new_side, new_path) {
        (Some(side), Some(path)) => read_text(&root, side, path),
        _ => None,
    };
    let rel = entity
        .path
        .as_deref()
        .or(entity.old_path.as_deref())
        .unwrap_or_default();
    Ok(build_file_diff(rel, old_text.as_deref(), new_text.as_deref()))
}

/* ------------------------------------------------------------------ */
/* public: commit + snapshots + restore                                */
/* ------------------------------------------------------------------ */

fn staged_changes(root: &Path, rel: Option<&str>) -> Result<bool, String> {
    let mut args = vec!["diff", "--cached", "--quiet"];
    if let Some(rel) = rel {
        args.push("--");
        args.push(rel);
    }
    let output = run_git(root, &args)?;
    match output.status.code() {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err(format!(
            "Check staged changes: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )),
    }
}

fn last_commit(root: &Path) -> Option<GitCommit> {
    let output = run_git(
        root,
        &[
            "--no-pager",
            "log",
            "-n",
            "1",
            &format!("--pretty=format:{LOG_FORMAT}"),
        ],
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let record = text.trim_matches(|c| c == '\n' || c == '\r');
    let fields: Vec<&str> = record.split('\x1f').collect();
    if fields.len() < 5 {
        return None;
    }
    Some(GitCommit {
        hash: fields[0].into(),
        subject: fields[4].into(),
        author: fields[2].into(),
        date: fields[3].into(),
    })
}

fn commit_paths(
    root: &Path,
    rel: Option<&str>,
    message: &str,
    force: bool,
    workspace_id: Option<&str>,
    state: Option<&AppState>,
) -> Result<CommitOutcome, String> {
    if !force {
        if let (Some(state), Some(workspace_id)) = (state, workspace_id) {
            let findings = sensitive_findings(state, workspace_id)?;
            if !findings.is_empty() {
                return Ok(CommitOutcome {
                    committed: false,
                    commit: None,
                    blocked: true,
                    findings,
                    message: "Sensitive values detected".into(),
                });
            }
        }
    }

    let mut add = vec!["add", "-A"];
    if let Some(rel) = rel {
        add.push("--");
        add.push(rel);
    }
    let output = run_git(root, &add)?;
    if !output.status.success() {
        return Err(format!(
            "Stage changes: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if !staged_changes(root, rel)? {
        return Ok(CommitOutcome {
            committed: false,
            commit: None,
            blocked: false,
            findings: Vec::new(),
            message: "Nothing to commit".into(),
        });
    }
    let message = if message.trim().is_empty() {
        "保存快照"
    } else {
        message.trim()
    };
    let mut commit = vec!["commit", "-m", message];
    if let Some(rel) = rel {
        commit.push("--");
        commit.push(rel);
    }
    let output = run_git(root, &commit)?;
    if !output.status.success() {
        return Err(format!(
            "Commit changes: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(CommitOutcome {
        committed: true,
        commit: last_commit(root),
        blocked: false,
        findings: Vec::new(),
        message: "Committed".into(),
    })
}

pub fn commit(
    state: &AppState,
    workspace_id: &str,
    message: &str,
    force: bool,
) -> Result<CommitOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    commit_paths(
        &root,
        None,
        message,
        force,
        Some(workspace_id),
        Some(state),
    )
}

pub fn snapshots(
    state: &AppState,
    workspace_id: &str,
    limit: usize,
    path: Option<&str>,
) -> Result<Vec<SnapshotInfo>, String> {
    let root = ensure_ready(state, workspace_id)?;
    let rel = path.map(|path| path.trim_start_matches('/').to_string());
    let limit = limit.clamp(1, MAX_LOG_LIMIT).to_string();
    let mut args = vec![
        "--no-pager".to_string(),
        "log".to_string(),
        "-n".to_string(),
        limit,
        format!("--pretty=format:{SNAPSHOT_LOG_FORMAT}"),
    ];
    if path.is_some() {
        args.push("--follow".into());
    }
    if let Some(rel) = &rel {
        args.push("--".into());
        args.push(rel.clone());
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = run_git(&root, &refs)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("does not have any commits") {
            return Ok(Vec::new());
        }
        return Err(format!("Read Git log: {}", stderr.trim()));
    }
    let mut snapshots = Vec::new();
    for record in String::from_utf8_lossy(&output.stdout)
        .split('\x1e')
        .map(|value| value.trim_matches(|c| c == '\n' || c == '\r'))
        .filter(|value| !value.is_empty())
    {
        let fields: Vec<&str> = record.split('\x1f').collect();
        if fields.len() < 6 {
            continue;
        }
        snapshots.push(SnapshotInfo {
            hash: fields[0].into(),
            short_hash: fields[1].into(),
            author: fields[2].into(),
            date: fields[3].into(),
            timestamp: fields[4].parse().unwrap_or(0),
            subject: fields[5].into(),
        });
    }
    Ok(snapshots)
}

pub fn snapshot_detail(
    state: &AppState,
    workspace_id: &str,
    hash: &str,
    rel: Option<&str>,
) -> Result<Vec<ChangeEntity>, String> {
    let root = ensure_ready(state, workspace_id)?;
    let resolved = git_ok(
        &root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();
    let parent = run_git(
        &root,
        &["rev-parse", "--verify", "--quiet", &format!("{resolved}^")],
    )
    .ok()
    .filter(|output| output.status.success())
    .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
    let raw = diff_changes(&root, parent.as_deref(), &resolved, rel)?;
    Ok(map_changes(
        &root,
        parent.map(Side::Commit),
        Some(Side::Commit(resolved)),
        &raw,
    ))
}

fn snapshot_info_at(root: &Path, hash: &str) -> Option<SnapshotInfo> {
    let output = run_git(
        root,
        &[
            "--no-pager",
            "log",
            "-n",
            "1",
            &format!("--pretty=format:{SNAPSHOT_LOG_FORMAT}"),
            hash,
        ],
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let record = text.trim_matches(|c| c == '\n' || c == '\r');
    let fields: Vec<&str> = record.split('\x1f').collect();
    if fields.len() < 6 {
        return None;
    }
    Some(SnapshotInfo {
        hash: fields[0].into(),
        short_hash: fields[1].into(),
        author: fields[2].into(),
        date: fields[3].into(),
        timestamp: fields[4].parse().unwrap_or(0),
        subject: fields[5].into(),
    })
}

pub fn restore_preview(
    state: &AppState,
    workspace_id: &str,
    hash: &str,
) -> Result<RestorePreview, String> {
    let root = ensure_ready(state, workspace_id)?;
    let resolved = git_ok(
        &root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();
    let snapshot =
        snapshot_info_at(&root, &resolved).ok_or_else(|| "找不到这个快照".to_string())?;
    let target_files = git_ok(
        &root,
        &["ls-tree", "-r", "--name-only", &resolved],
        "Read snapshot files",
    )?;
    if target_files.lines().all(|line| line.trim().is_empty()) {
        return Err("这个快照里没有当前项目的内容，无法恢复".into());
    }
    let raw = diff_worktree_changes(&root, &resolved)?;
    let entities = map_changes(
        &root,
        Some(Side::Worktree),
        Some(Side::Commit(resolved)),
        &raw,
    );
    let findings = sensitive_findings(state, workspace_id)?;
    Ok(RestorePreview {
        snapshot,
        entities,
        findings,
    })
}

fn workspace_path(path: &str) -> Result<String, String> {
    if path.trim().is_empty() || Path::new(path).is_absolute() {
        return Err("文件路径不合法".into());
    }
    if path.split('/').any(|part| part == "..") {
        return Err("文件路径不合法".into());
    }
    if !path.ends_with(".yaml") {
        return Err("只能恢复 YAML 文件".into());
    }
    let path = path.trim_start_matches('/').to_string();
    if path.ends_with(".secrets.yaml") || path == "history.yaml" {
        return Err("这个文件不参与版本历史".into());
    }
    Ok(path)
}

/// Restore one file from a snapshot into the current worktree.
///
/// `source_path` is the path inside the snapshot (workspace-relative).
/// `target_path` is where the content should be written now; it may differ
/// when the request was renamed or moved since the snapshot.
pub fn restore_file(
    state: &AppState,
    workspace_id: &str,
    hash: &str,
    source_path: &str,
    target_path: &str,
    force: bool,
) -> Result<RestoreOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    let source = workspace_path(source_path)?;
    let target = workspace_path(target_path)?;
    let resolved = git_ok(
        &root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();

    let output = run_git(&root, &["show", &format!("{resolved}:{source}")])?;
    if !output.status.success() {
        return Err("目标快照中没有这个文件".into());
    }
    let content = output.stdout;

    if !force {
        let findings = sensitive_findings(state, workspace_id)?;
        if !findings.is_empty() {
            return Ok(RestoreOutcome {
                restored: false,
                blocked: true,
                findings,
                backup_commit: None,
                commit: None,
                message: "Sensitive values detected".into(),
            });
        }
    }

    let previous_head = last_commit(&root);
    let backup = commit_paths(&root, None, "恢复前自动保存", true, None, None)?;

    let absolute = root.join(&target);
    if let Some(parent) = absolute.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Create restore directory: {err}"))?;
    }
    // A restore replaces the file on purpose (the state it replaces is in the
    // backup commit above), so it writes through the lock and skips the
    // baseline check: the snapshot content is what the user asked for.
    let _guard = storage::write_guard(&state.root)?;
    fs::write(&absolute, &content).map_err(|err| format!("Write restored file: {err}"))?;
    storage::remember_replace(&absolute, &content);

    let short = resolved.chars().take(7).collect::<String>();
    let label = target.rsplit('/').next().unwrap_or(&target);
    let outcome = commit_paths(
        &root,
        Some(&target),
        &format!("恢复 {label} 至 {short}"),
        true,
        None,
        None,
    )?;
    Ok(RestoreOutcome {
        restored: outcome.committed,
        blocked: false,
        findings: Vec::new(),
        backup_commit: backup.commit.or(previous_head),
        commit: outcome.commit,
        message: if outcome.committed {
            "Restored".into()
        } else {
            "Already at this snapshot".into()
        },
    })
}

pub fn restore(
    state: &AppState,
    workspace_id: &str,
    hash: &str,
    force: bool,
) -> Result<RestoreOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    let resolved = git_ok(
        &root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();

    let target_files = git_ok(
        &root,
        &["ls-tree", "-r", "--name-only", &resolved],
        "Read snapshot files",
    )?;
    let target: BTreeSet<String> = target_files
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if target.is_empty() {
        return Err("这个快照里没有当前项目的内容，无法恢复".into());
    }

    if !force {
        let findings = sensitive_findings(state, workspace_id)?;
        if !findings.is_empty() {
            return Ok(RestoreOutcome {
                restored: false,
                blocked: true,
                findings,
                backup_commit: None,
                commit: None,
                message: "Sensitive values detected".into(),
            });
        }
    }

    // Keep the current state recoverable before replacing anything.
    let previous_head = last_commit(&root);
    let backup = commit_paths(&root, None, "恢复前自动保存", true, None, None)?;

    let tracked = git_ok(&root, &["ls-files"], "List tracked files")?;
    let untracked = git_ok(
        &root,
        &["ls-files", "--others", "--exclude-standard"],
        "List untracked files",
    )?;
    let mut current: BTreeSet<String> = BTreeSet::new();
    for line in tracked.lines().chain(untracked.lines()) {
        let line = line.trim();
        if !line.is_empty() {
            current.insert(line.to_string());
        }
    }
    // Whole-workspace restore: same reasoning as `restore_file`, one lock for
    // the delete + checkout pair so the other process never saves into a file
    // this is about to replace.
    let _guard = storage::write_guard(&state.root)?;
    for path in current.difference(&target) {
        let absolute = root.join(path);
        if absolute.is_file() {
            let _ = fs::remove_file(&absolute);
            storage::forget(&absolute);
        }
    }

    let output = run_git(&root, &["checkout", &resolved, "--", "."])?;
    if !output.status.success() {
        return Err(format!(
            "Restore files: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    // Whatever the checkout wrote is now the content this process knows.
    for path in &target {
        if let Ok(content) = fs::read(root.join(path)) {
            storage::remember_replace(&root.join(path), &content);
        }
    }

    let short = resolved.chars().take(7).collect::<String>();
    let outcome = commit_paths(
        &root,
        None,
        &format!("恢复至 {short}"),
        true,
        None,
        None,
    )?;
    Ok(RestoreOutcome {
        restored: outcome.committed,
        blocked: false,
        findings: Vec::new(),
        backup_commit: backup.commit.or(previous_head),
        commit: outcome.commit,
        message: if outcome.committed {
            "Restored".into()
        } else {
            "Already at this snapshot".into()
        },
    })
}

/* ------------------------------------------------------------------ */
/* remote: status, fetch, push, update                                 */
/* ------------------------------------------------------------------ */

fn remote_name(root: &Path) -> Option<String> {
    let output = run_git(root, &["remote"]).ok()?;
    if !output.status.success() {
        return None;
    }
    let remotes: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if remotes.is_empty() {
        return None;
    }
    if remotes.iter().any(|name| name == "origin") {
        Some("origin".into())
    } else {
        remotes.first().cloned()
    }
}

fn current_branch(root: &Path) -> Option<String> {
    let output = run_git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() || branch == "HEAD" {
        None
    } else {
        Some(branch)
    }
}

fn upstream_ref(root: &Path, remote: &str, branch: &str) -> String {
    let configured = run_git(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .ok()
    .filter(|output| output.status.success())
    .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    .filter(|value| !value.is_empty());
    configured.unwrap_or_else(|| format!("{remote}/{branch}"))
}

fn commit_count(root: &Path) -> u32 {
    git_ok(root, &["rev-list", "--count", "HEAD"], "Count commits")
        .ok()
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(0)
}

fn upstream_exists(root: &Path, upstream: &str) -> bool {
    run_git(root, &["rev-parse", "--verify", "--quiet", upstream])
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn ahead_behind_or_total(root: &Path, upstream: &str) -> (u32, u32) {
    if upstream_exists(root, upstream) {
        ahead_behind(root, upstream)
    } else {
        (commit_count(root), 0)
    }
}

fn ahead_behind(root: &Path, upstream: &str) -> (u32, u32) {
    let output = match run_git(
        root,
        &["rev-list", "--left-right", "--count", &format!("HEAD...{upstream}")],
    ) {
        Ok(output) if output.status.success() => output,
        _ => return (0, 0),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut parts = text.split_whitespace();
    let ahead = parts.next().and_then(|value| value.parse().ok()).unwrap_or(0);
    let behind = parts.next().and_then(|value| value.parse().ok()).unwrap_or(0);
    (ahead, behind)
}

fn read_last_backup(root: &Path) -> Option<String> {
    fs::read_to_string(root.join(".git").join("yame-last-backup"))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn write_last_backup(root: &Path) {
    let _ = fs::write(
        root.join(".git").join("yame-last-backup"),
        chrono::Utc::now().to_rfc3339(),
    );
}

pub fn remote_status(state: &AppState, workspace_id: &str) -> RemoteStatus {
    let Ok(root) = ensure_ready(state, workspace_id) else {
        return RemoteStatus::default();
    };
    let branch = current_branch(&root);
    let Some(remote) = remote_name(&root) else {
        return RemoteStatus {
            configured: false,
            branch,
            ..RemoteStatus::default()
        };
    };
    let remote_url = git_ok(&root, &["remote", "get-url", &remote], "Read remote URL")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let upstream = branch
        .as_ref()
        .map(|branch| upstream_ref(&root, &remote, branch));
    let (ahead, behind) = upstream
        .as_deref()
        .map(|upstream| ahead_behind_or_total(&root, upstream))
        .unwrap_or((0, 0));
    RemoteStatus {
        configured: true,
        remote: Some(remote),
        remote_url,
        branch,
        upstream,
        ahead,
        behind,
        last_backup: read_last_backup(&root),
        error: None,
    }
}

fn clear_remote_refs(root: &Path, remote: &str) {
    let prefix = format!("refs/remotes/{remote}/");
    let Ok(output) = run_git(root, &["for-each-ref", "--format=%(refname)", &prefix]) else {
        return;
    };
    if !output.status.success() {
        return;
    }
    for refname in String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let _ = run_git(root, &["update-ref", "-d", refname]);
    }
}

pub fn set_remote(
    state: &AppState,
    workspace_id: &str,
    url: &str,
) -> Result<RemoteStatus, String> {
    let root = ensure_ready(state, workspace_id)?;
    let url = url.trim();
    if url.is_empty() {
        return Err("备份位置不能为空".into());
    }
    if let Some(existing) = remote_name(&root) {
        git_ok(&root, &["remote", "set-url", &existing, url], "Update remote")?;
    } else {
        git_ok(&root, &["remote", "add", "origin", url], "Add remote")?;
    }
    if let Some(remote) = remote_name(&root) {
        clear_remote_refs(&root, &remote);
    }
    let _ = fs::remove_file(root.join(".git").join("yame-last-backup"));
    Ok(remote_status(state, workspace_id))
}

pub fn push(state: &AppState, workspace_id: &str) -> Result<PushOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    let status = remote_status(state, workspace_id);
    if !status.configured {
        return Err("还没有配置备份位置".into());
    }
    let remote = status.remote.clone().unwrap_or_else(|| "origin".into());
    let branch = status.branch.clone().unwrap_or_else(|| "main".into());

    // Refresh the remote-tracking ref before deciding whether a push is safe.
    let fetch = run_git(&root, &["fetch", "--prune", &remote])?;
    if !fetch.status.success() {
        return Err(format!(
            "Fetch failed: {}",
            String::from_utf8_lossy(&fetch.stderr).trim()
        ));
    }
    let status = remote_status(state, workspace_id);
    let upstream = status
        .upstream
        .clone()
        .unwrap_or_else(|| format!("{remote}/{branch}"));
    let exists = upstream_exists(&root, &upstream);
    let (ahead, behind) = ahead_behind_or_total(&root, &upstream);
    if behind > 0 {
        return Ok(PushOutcome {
            pushed: false,
            ahead,
            behind,
            message: "Remote has new snapshots".into(),
        });
    }
    if ahead == 0 && exists {
        return Ok(PushOutcome {
            pushed: false,
            ahead,
            behind,
            message: "Nothing to back up".into(),
        });
    }

    let upstream_configured = run_git(
        &root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .map(|output| output.status.success())
    .unwrap_or(false);
    let output = if upstream_configured {
        run_git(&root, &["push", &remote, &branch])?
    } else {
        run_git(&root, &["push", "-u", &remote, &branch])?
    };
    if !output.status.success() {
        return Err(format!(
            "Backup failed: {}{}",
            String::from_utf8_lossy(&output.stderr).trim(),
            String::from_utf8_lossy(&output.stdout).trim()
        ));
    }
    write_last_backup(&root);
    Ok(PushOutcome {
        pushed: true,
        ahead,
        behind: 0,
        message: "Pushed".into(),
    })
}

fn ref_exists(root: &Path, refname: &str) -> bool {
    run_git(root, &["show-ref", "--verify", "--quiet", refname])
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn validate_branch_name(root: &Path, name: &str) -> Result<(), String> {
    let output = run_git(root, &["check-ref-format", "--branch", name])?;
    if output.status.success() {
        Ok(())
    } else {
        Err("分支名不合法".into())
    }
}

pub fn branches(state: &AppState, workspace_id: &str) -> Result<Vec<BranchInfo>, String> {
    let root = ensure_ready(state, workspace_id)?;
    let current = current_branch(&root);
    let local = git_ok(
        &root,
        &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        "List branches",
    )?;
    let mut locals = BTreeSet::new();
    let mut output = Vec::new();
    for name in local.lines().map(str::trim).filter(|name| !name.is_empty()) {
        locals.insert(name.to_string());
        output.push(BranchInfo {
            name: name.to_string(),
            current: current.as_deref() == Some(name),
            remote: false,
        });
    }
    if let Some(remote) = remote_name(&root) {
        let prefix = format!("{remote}/");
        let remote_refs = git_ok(
            &root,
            &["for-each-ref", "--format=%(refname:short)", "refs/remotes"],
            "List remote branches",
        )
        .unwrap_or_default();
        for name in remote_refs
            .lines()
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            let Some(short) = name.strip_prefix(&prefix) else {
                continue;
            };
            if short == "HEAD" || locals.contains(short) {
                continue;
            }
            output.push(BranchInfo {
                name: short.to_string(),
                current: current.as_deref() == Some(short),
                remote: true,
            });
        }
    }
    output.sort_by(|a, b| {
        b.current
            .cmp(&a.current)
            .then(a.remote.cmp(&b.remote))
            .then(a.name.cmp(&b.name))
    });
    Ok(output)
}

pub fn switch_branch(
    state: &AppState,
    workspace_id: &str,
    branch: &str,
    force: bool,
) -> Result<BranchSwitchOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    let branch = branch.trim();
    if branch.is_empty() {
        return Err("分支名不能为空".into());
    }
    validate_branch_name(&root, branch)?;
    let current = current_branch(&root);
    if current.as_deref() == Some(branch) {
        return Ok(BranchSwitchOutcome {
            switched: false,
            blocked: false,
            findings: Vec::new(),
            branch: current,
            message: "Already on this branch".into(),
        });
    }

    let dirty = !status_changes(&root, None)?.is_empty();
    if dirty && !force {
        let findings = sensitive_findings(state, workspace_id)?;
        if !findings.is_empty() {
            return Ok(BranchSwitchOutcome {
                switched: false,
                blocked: true,
                findings,
                branch: current,
                message: "Sensitive values detected".into(),
            });
        }
    }
    if dirty {
        commit_paths(&root, None, "切换分支前自动保存", true, None, None)?;
    }
    if !status_changes(&root, None)?.is_empty() {
        return Err("还有未保存的更改，暂时无法切换分支".into());
    }

    let remote = remote_name(&root);
    let local_ref = format!("refs/heads/{branch}");
    let remote_ref = remote
        .as_ref()
        .map(|remote| format!("refs/remotes/{remote}/{branch}"));
    let mut args: Vec<String> = vec!["switch".into(), branch.into()];
    if !ref_exists(&root, &local_ref) {
        args = match remote_ref.filter(|remote_ref| ref_exists(&root, remote_ref)) {
            Some(_) => vec![
                "switch".into(),
                "-c".into(),
                branch.into(),
                "--track".into(),
                format!("{}/{}", remote.as_deref().unwrap_or("origin"), branch),
            ],
            None => vec!["switch".into(), "-c".into(), branch.into()],
        };
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = run_git(&root, &refs)?;
    if !output.status.success() {
        return Err(format!(
            "切换分支失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(BranchSwitchOutcome {
        switched: true,
        blocked: false,
        findings: Vec::new(),
        branch: current_branch(&root),
        message: "Switched".into(),
    })
}

fn workspace_name_at(root: &Path, commit: &str) -> String {
    read_commit_file(root, commit, "workspace.yaml")
        .and_then(|text| parse_named(&text))
        .unwrap_or_default()
}

struct ConflictPath {
    path: String,
    entity_id: String,
    workspace: String,
    entity: ChangeEntity,
}

fn map_conflict_paths(
    root: &Path,
    old: &str,
    new: &str,
    paths: &[String],
) -> Vec<ConflictPath> {
    let workspace = workspace_name_at(root, new);
    let raws: Vec<RawChange> = paths
        .iter()
        .map(|path| RawChange {
            status: "M".into(),
            path: path.clone(),
            old_path: None,
        })
        .collect();
    let mut mapper = Mapper::new(
        root,
        Some(Side::Commit(old.into())),
        Some(Side::Commit(new.into())),
    );
    mapper.prefetch(paths);
    let mut output = Vec::new();
    for raw in raws {
        if let Some(mapped) = mapper.map(&raw) {
            output.push(ConflictPath {
                path: raw.path,
                entity_id: mapped.entity.id.clone(),
                workspace: workspace.clone(),
                entity: mapped.entity,
            });
        }
    }
    output
}

fn read_commit_file(root: &Path, commit: &str, path: &str) -> Option<String> {
    let spec = format!("{commit}:{path}");
    let output = run_git(root, &["show", &spec]).ok()?;
    if output.status.success() {
        Some(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        None
    }
}

fn stage_file(root: &Path, stage: u8, path: &str) -> Option<Vec<u8>> {
    let spec = format!(":{stage}:{path}");
    let output = run_git(root, &["show", &spec]).ok()?;
    if output.status.success() {
        Some(output.stdout)
    } else {
        None
    }
}

fn merge_stages(root: &Path, path: &str) -> Result<Vec<u8>, String> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "yame-merge-{}-{}",
        std::process::id(),
        sequence
    ));
    fs::create_dir_all(&dir).map_err(|err| format!("Create merge temp dir: {err}"))?;
    let ours_path = dir.join("ours");
    let base_path = dir.join("base");
    let theirs_path = dir.join("theirs");

    let ours = stage_file(root, 2, path);
    let base = stage_file(root, 1, path);
    let theirs = stage_file(root, 3, path);
    let (Some(ours), Some(theirs)) = (ours, theirs) else {
        let _ = fs::remove_dir_all(&dir);
        return Err("无法自动合并这项修改，请选择保留我的或使用远端的版本".into());
    };
    let base = base.unwrap_or_default();
    fs::write(&ours_path, ours).map_err(|err| err.to_string())?;
    fs::write(&base_path, base).map_err(|err| err.to_string())?;
    fs::write(&theirs_path, theirs).map_err(|err| err.to_string())?;

    let ours_arg = ours_path.to_string_lossy().to_string();
    let base_arg = base_path.to_string_lossy().to_string();
    let theirs_arg = theirs_path.to_string_lossy().to_string();
    let output = Command::new("git")
        .args(["merge-file", "-p", &ours_arg, &base_arg, &theirs_arg])
        .output()
        .map_err(|err| format!("Run merge: {err}"))?;
    let _ = fs::remove_dir_all(&dir);
    if !output.status.success() {
        return Err("无法自动合并这项修改，请选择保留我的或使用远端的版本".into());
    }
    Ok(output.stdout)
}

fn abort_merge(root: &Path) {
    let _ = run_git(root, &["merge", "--abort"]);
}

/// Files that merging `upstream` would conflict on. Runs in a detached
/// worktree of HEAD, so the merge (including the autosave apply_update makes)
/// happens for real and the workspace itself is left alone.
fn preview_conflict_paths(root: &Path, upstream: &str) -> Result<Vec<String>, String> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!(
        "yame-merge-preview-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        if !status_changes(root, None)?.is_empty() {
            commit_paths(root, None, "更新前自动保存", true, None, None)?;
        }
        let dir_arg = dir.to_string_lossy().to_string();
        let added = run_git(root, &["worktree", "add", "--quiet", "--detach", &dir_arg, "HEAD"])?;
        if !added.status.success() {
            return Err(format!(
                "获取远端更新失败：{}",
                String::from_utf8_lossy(&added.stderr).trim()
            ));
        }
        // The fetch update_preview just made is newer than the local branch, and
        // a worktree does not inherit the upstream ref, so the merge names the
        // fetched commit from here.
        let fetched = git_ok(
            root,
            &["rev-parse", &format!("refs/remotes/{upstream}")],
            "Read upstream",
        )?;
        let merge = run_git(&dir, &["merge", "--no-commit", "--no-ff", fetched.trim()])?;
        if !merge.status.success() && merge.status.code() != Some(1) {
            return Err(format!(
                "获取远端更新失败：{}",
                String::from_utf8_lossy(&merge.stderr).trim()
            ));
        }
        let unmerged = git_ok(&dir, &["ls-files", "--unmerged"], "List conflicts")?;
        Ok(unmerged
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .map(|(_, path)| path.to_string())
            .collect())
    })();
    let _ = run_git(root, &["worktree", "remove", "--force", &dir.to_string_lossy()]);
    let _ = fs::remove_dir_all(&dir);
    result
}

pub fn update_preview(state: &AppState, workspace_id: &str) -> Result<UpdatePreview, String> {
    let root = ensure_ready(state, workspace_id)?;
    let status = remote_status(state, workspace_id);
    if !status.configured {
        return Ok(UpdatePreview {
            error: Some("还没有配置备份位置".into()),
            ..UpdatePreview::default()
        });
    }
    let Some(upstream) = status.upstream.clone() else {
        return Ok(UpdatePreview::default());
    };

    let fetch = run_git(
        &root,
        &[
            "fetch",
            "--prune",
            status.remote.as_deref().unwrap_or("origin"),
        ],
    )?;
    if !fetch.status.success() {
        return Ok(UpdatePreview {
            error: Some(format!(
                "Fetch failed: {}",
                String::from_utf8_lossy(&fetch.stderr).trim()
            )),
            ..UpdatePreview::default()
        });
    }
    if !upstream_exists(&root, &upstream) {
        return Ok(UpdatePreview {
            available: 0,
            upstream: Some(upstream),
            entities: Vec::new(),
            conflicts: Vec::new(),
            error: None,
        });
    }

    let available = git_ok(
        &root,
        &["rev-list", "--count", &format!("HEAD..{upstream}")],
        "Count remote commits",
    )?
    .trim()
    .parse()
    .unwrap_or(0);

    let raw = diff_changes(&root, Some("HEAD"), &upstream, None)?;
    let entities = map_changes(
        &root,
        Some(Side::Commit("HEAD".into())),
        Some(Side::Commit(upstream.clone())),
        &raw,
    );

    let paths = preview_conflict_paths(&root, &upstream)?;
    let merge_base = git_ok(&root, &["merge-base", "HEAD", &upstream], "Find merge base")
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|_| "HEAD".into());
    let mapped = map_conflict_paths(&root, &merge_base, &upstream, &paths);
    let mut seen = BTreeSet::new();
    let conflicts = mapped
        .into_iter()
        .filter(|item| seen.insert(item.entity_id.clone()))
        .map(|item| ConflictEntity {
            id: item.entity_id,
            workspace: Some(item.workspace),
            level: item.entity.level,
            name: item.entity.name,
            container: item.entity.container,
            method: item.entity.method,
            local: "modified".into(),
            remote: "modified".into(),
        })
        .collect();

    Ok(UpdatePreview {
        available,
        upstream: Some(upstream),
        entities,
        conflicts,
        error: None,
    })
}

pub fn apply_update(
    state: &AppState,
    workspace_id: &str,
    resolutions: Vec<UpdateResolution>,
) -> Result<UpdateOutcome, String> {
    let root = ensure_ready(state, workspace_id)?;
    let status = remote_status(state, workspace_id);
    let Some(upstream) = status.upstream.clone() else {
        return Err("远端还没有可用的分支".into());
    };

    // Keep the current workspace recoverable before merging. The preview
    // already autosaved, so only check sensitivity when something is left.
    if !status_changes(&root, None)?.is_empty() {
        if !sensitive_findings(state, workspace_id)?.is_empty() {
            return Err(
                "当前工作区有敏感值可能被提交，请先在环境变量里处理后再更新".into(),
            );
        }
        let _ = commit_paths(&root, None, "更新前自动保存", true, None, None)?;
    }
    if !status_changes(&root, None)?.is_empty() {
        return Err("还有未保存的更改，暂时无法更新".into());
    }

    let output = run_git(&root, &["merge", "--no-commit", "--no-ff", &upstream])?;
    let merge_head = run_git(&root, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])
        .map(|value| value.status.success())
        .unwrap_or(false);
    if !output.status.success() && output.status.code() != Some(1) {
        abort_merge(&root);
        return Err(format!(
            "获取远端更新失败：{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if !merge_head {
        return Ok(UpdateOutcome {
            updated: false,
            commit: None,
            message: "Already up to date".into(),
        });
    }

    let conflicted = git_ok(
        &root,
        &["diff", "--name-only", "--diff-filter=U"],
        "List conflicts",
    )?;
    let paths: Vec<String> = conflicted
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if !paths.is_empty() {
        let merge_base = git_ok(&root, &["merge-base", "HEAD", &upstream], "Find merge base")
            .map(|value| value.trim().to_string())
            .unwrap_or_else(|_| "HEAD".into());
        let mapped = map_conflict_paths(&root, &merge_base, &upstream, &paths);
        let mut by_path: HashMap<String, String> = HashMap::new();
        for item in mapped {
            by_path.insert(item.path, item.entity_id);
        }
        let choices: HashMap<String, String> = resolutions
            .into_iter()
            .map(|item| (item.id, item.choice))
            .collect();
        for path in &paths {
            let Some(entity_id) = by_path.get(path) else {
                abort_merge(&root);
                return Err(format!("无法处理冲突文件：{path}"));
            };
            let Some(choice) = choices.get(entity_id).map(String::as_str) else {
                abort_merge(&root);
                return Err("无法自动合并这项修改，请选择保留我的或使用远端的版本".into());
            };
            match choice {
                "theirs" => {
                    let checkout = run_git(&root, &["checkout", "--theirs", "--", path])?;
                    if !checkout.status.success() {
                        let _ = run_git(&root, &["rm", "-f", "--", path]);
                    }
                    let _ = run_git(&root, &["add", "--", path]);
                }
                "merge" => {
                    let content = merge_stages(&root, path)?;
                    fs::write(root.join(path), content)
                        .map_err(|err| format!("Write merged file: {err}"))?;
                    let _ = run_git(&root, &["add", "--", path]);
                }
                _ => {
                    let checkout = run_git(&root, &["checkout", "--ours", "--", path])?;
                    if !checkout.status.success() {
                        let _ = run_git(&root, &["rm", "-f", "--", path]);
                    }
                    let _ = run_git(&root, &["add", "--", path]);
                }
            }
        }
    }

    let commit = run_git(&root, &["commit", "--allow-empty", "-m", "获取远端更新"])?;
    if !commit.status.success() {
        abort_merge(&root);
        return Err(format!(
            "提交更新失败：{}",
            String::from_utf8_lossy(&commit.stderr).trim()
        ));
    }
    Ok(UpdateOutcome {
        updated: true,
        commit: last_commit(&root),
        message: "Updated".into(),
    })
}

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::AppConfig;
    use std::path::PathBuf;
    use crate::state::{AppState, GitRuntime};

    fn git_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn run(root: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .expect("git command");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn write(root: &Path, rel: &str, contents: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn test_state(root: PathBuf) -> AppState {
        AppState {
            root,
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn setup() -> Option<(AppState, PathBuf)> {
        if !git_available() {
            return None;
        }
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, Ordering::SeqCst);
        let root = std::env::temp_dir().join(format!(
            "yame-version-test-{}-{}",
            std::process::id(),
            sequence
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let ws = root.join("workspaces/test");
        write(
            &root,
            "workspaces/test/.gitignore",
            ".secrets.yaml\nhistory.yaml\nsnapshots/\n*.tmp\n.DS_Store\n",
        );
        write(
            &root,
            "workspaces/test/workspace.yaml",
            "id: ws_test\nname: Test\ncreatedAt: 2026-01-01T00:00:00Z\norder: 1\n",
        );
        write(
            &root,
            "workspaces/test/environments/production.yaml",
            "id: env_1\nname: Production\norder: 1\nvariables:\n  - {key: API_KEY, value: \"{{apiKey}}\", enabled: true, secret: true}\n",
        );
        write(
            &root,
            "workspaces/test/tree/billing/folder.yaml",
            "id: dir_billing\nname: Billing\ndescription: ''\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/tree/legacy/folder.yaml",
            "id: dir_legacy\nname: Legacy\ndescription: ''\norder: 2\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/tree/legacy/old.req.yaml",
            "id: req_old\nname: Old request\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&ws, &["init", "-b", "main"]);
        run(&ws, &["config", "user.email", "test@example.com"]);
        run(&ws, &["config", "user.name", "Test"]);
        run(&ws, &["add", "-A"]);
        run(&ws, &["commit", "-m", "initial"]);
        Some((test_state(root.clone()), root))
    }

    #[test]
    fn maps_request_folder_and_cascade_changes() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/tree/billing/create-refund.req.yaml",
            "id: req_2\nname: Create refund\nmethod: POST\nurl: https://example.com/refunds\norder: 2\ncreatedAt: 2026-01-02T00:00:00Z\nauth:\n  type: bearer\n  token: mock-bearer-token\n",
        );
        fs::remove_dir_all(root.join("workspaces/test/tree/legacy")).unwrap();

        let changes = changes(&state, "ws_test", None).unwrap();
        let request = changes
            .iter()
            .find(|entity| entity.name == "Get invoices v2")
            .expect("modified request");
        assert_eq!(request.kind, "mod");
        assert_eq!(request.container.as_deref(), Some("Billing"));

        let added = changes
            .iter()
            .find(|entity| entity.name == "Create refund")
            .expect("added request");
        assert_eq!(added.kind, "add");

        let legacy = changes
            .iter()
            .find(|entity| entity.name == "Legacy")
            .expect("deleted folder");
        assert_eq!(legacy.kind, "del");
        assert_eq!(legacy.cascade.len(), 1);
        assert_eq!(legacy.cascade[0].name, "Old request");

        let findings = sensitive_findings(&state, "ws_test").unwrap();
        assert!(findings.iter().any(|finding| finding.code == "auth-token"));

        let blocked = commit(&state, "ws_test", "snapshot", false).unwrap();
        assert!(blocked.blocked);
        assert!(!blocked.committed);

        let forced = commit(&state, "ws_test", "snapshot", true).unwrap();
        assert!(forced.committed);
        let hash = forced.commit.as_ref().unwrap().hash.clone();

        let detail = snapshot_detail(&state, "ws_test", &hash, None).unwrap();
        assert!(detail.iter().any(|entity| entity.name == "Create refund"));

        let snapshots = snapshots(&state, "ws_test", 10, None).unwrap();
        assert!(snapshots.iter().any(|snapshot| snapshot.hash == hash));
    }

    #[test]
    fn maps_flow_changes_and_splits_rename_into_delete_and_add() {
        let Some((state, root)) = setup() else { return };
        let ws = root.join("workspaces/test");
        let flow = "tree/billing/checkout.flow.yaml";
        write(
            &root,
            &format!("workspaces/test/{flow}"),
            "id: flow_1\nname: Checkout\nsteps:\n  - requestId: req_1\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );

        let added = changes(&state, "ws_test", None).unwrap();
        let entity = added
            .iter()
            .find(|entity| entity.id == format!("flow:{flow}"))
            .expect("added flow");
        assert_eq!(entity.level, "flow");
        assert_eq!(entity.kind, "add");
        assert_eq!(entity.name, "Checkout");
        assert_eq!(entity.container.as_deref(), Some("Billing"));

        run(&ws, &["add", "-A"]);
        run(&ws, &["commit", "-m", "add flow"]);
        write(
            &root,
            &format!("workspaces/test/{flow}"),
            "id: flow_1\nname: Checkout\nsteps:\n  - requestId: req_2\n  - requestId: req_1\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        let modified = changes(&state, "ws_test", None).unwrap();
        assert_eq!(modified[0].kind, "mod");

        run(&ws, &["add", "-A"]);
        run(&ws, &["commit", "-m", "reorder"]);
        let renamed = "tree/billing/order.flow.yaml";
        fs::rename(ws.join(flow), ws.join(renamed)).unwrap();
        run(&ws, &["add", "-A"]);

        let entries = changes(&state, "ws_test", None).unwrap();
        let old = entries
            .iter()
            .find(|entity| entity.id == format!("flow:{flow}"))
            .expect("deleted side of rename");
        assert_eq!(old.kind, "del");
        assert_eq!(old.level, "flow");
        let new = entries
            .iter()
            .find(|entity| entity.id == format!("flow:{renamed}"))
            .expect("added side of rename");
        assert_eq!(new.kind, "add");
        assert_eq!(new.name, "Checkout");

        run(&ws, &["commit", "-m", "rename flow"]);
        fs::remove_file(ws.join(renamed)).unwrap();
        let deleted = changes(&state, "ws_test", None).unwrap();
        let entity = deleted
            .iter()
            .find(|entity| entity.id == format!("flow:{renamed}"))
            .expect("deleted flow");
        assert_eq!(entity.kind, "del");
    }

    /// Deleting a folder collapses into one `del` folder entity with everything
    /// below it as cascade — but only when the whole subtree went away in the
    /// same diff. A surviving change inside the folder has to keep its own row.
    #[test]
    fn a_folder_collapses_only_when_the_whole_subtree_disappeared() {
        let Some((state, root)) = setup() else { return };
        // `billing` gains a request while `legacy` is deleted wholesale.
        write(
            &root,
            "workspaces/test/tree/billing/create-refund.req.yaml",
            "id: req_2\nname: Create refund\nmethod: POST\nurl: https://example.com/refunds\norder: 2\ncreatedAt: 2026-01-02T00:00:00Z\n",
        );
        // `billing/legacy` is removed while `billing` itself stays alive.
        write(
            &root,
            "workspaces/test/tree/billing/legacy/folder.yaml",
            "id: dir_nested\nname: Nested\norder: 3\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/tree/billing/legacy/deep.req.yaml",
            "id: req_deep\nname: Deep request\nmethod: GET\nurl: https://example.com/deep\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&root.join("workspaces/test"), &["add", "-A"]);
        run(&root.join("workspaces/test"), &["commit", "-m", "nested"]);

        fs::remove_dir_all(root.join("workspaces/test/tree/legacy")).unwrap();
        fs::remove_dir_all(root.join("workspaces/test/tree/billing/legacy")).unwrap();

        let changes = changes(&state, "ws_test", None).unwrap();
        let deleted: Vec<&ChangeEntity> = changes
            .iter()
            .filter(|entity| entity.kind == "del" && entity.level == "folder")
            .collect();
        let legacy = deleted
            .iter()
            .find(|entity| entity.name == "Legacy")
            .expect("deleted root folder");
        assert_eq!(legacy.container, None);
        assert_eq!(legacy.cascade.len(), 1);
        assert_eq!(legacy.cascade[0].name, "Old request");

        let nested = deleted
            .iter()
            .find(|entity| entity.name == "Nested")
            .expect("deleted nested folder");
        assert_eq!(nested.container.as_deref(), Some("Billing"));
        assert_eq!(nested.cascade.len(), 1);
        assert_eq!(nested.cascade[0].name, "Deep request");
        // A surviving change inside `billing` keeps that folder out of the
        // collapse, so its own deletion does not turn into a folder entity.
        assert!(!deleted.iter().any(|entity| entity.name == "Billing"));
    }

    #[test]
    fn batches_commit_file_reads() {
        let Some((_state, root)) = setup() else { return };
        let ws = root.join("workspaces/test");
        let mut paths = Vec::new();
        for index in 0..10 {
            let rel = format!("batch/file-{index}.txt");
            write(&root, &format!("workspaces/test/{rel}"), &format!("content-{index}"));
            paths.push(rel);
        }
        paths.push("batch/missing.txt".into());
        run(&ws, &["add", "-A"]);
        run(&ws, &["commit", "-m", "batch"]);

        let files = batch_read_commit_files(&ws, "HEAD", &paths).expect("batched read");
        for (index, path) in paths.iter().take(10).enumerate() {
            assert_eq!(
                files.get(path).and_then(|text| text.clone()),
                Some(format!("content-{index}"))
            );
        }
        assert_eq!(files.get(paths.last().unwrap()).cloned(), Some(None));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_replaces_only_the_workspace_and_keeps_ignored_files() {
        let Some((state, root)) = setup() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        let original = fs::read_to_string(root.join(file)).unwrap();
        write(
            &root,
            "workspaces/test/.secrets.yaml",
            "env_1:\n  API_KEY: local-secret\n",
        );
        write(&root, "workspaces/test/history.yaml", "history: []\n");

        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();
        write(
            &root,
            file,
            "id: req_1\nname: Changed again\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        restore(&state, "ws_test", &hash, true).unwrap();
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), original);
        assert!(root.join("workspaces/test/.secrets.yaml").is_file());
        assert!(root.join("workspaces/test/history.yaml").is_file());
    }

    #[test]
    fn restores_files_with_non_ascii_paths() {
        let Some((state, root)) = setup() else { return };
        let file = "workspaces/test/tree/中文/请求.req.yaml";
        let original = "id: req_cn\nname: 中文请求\nmethod: GET\nurl: https://example.com/cn\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n";
        write(
            &root,
            "workspaces/test/tree/中文/folder.yaml",
            "id: col_cn\nname: 中文集合\ndescription: ''\norder: 3\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(&root, file, original);
        commit(&state, "ws_test", "add chinese", true).unwrap();
        let hash = snapshots(&state, "ws_test", 10, None)
            .unwrap()
            .into_iter()
            .find(|snapshot| snapshot.subject == "add chinese")
            .expect("chinese snapshot")
            .hash;

        write(
            &root,
            file,
            "id: req_cn\nname: 已修改\nmethod: GET\nurl: https://example.com/cn\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        restore(&state, "ws_test", &hash, true).unwrap();
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), original);
    }

    #[test]
    fn classifies_paths_and_statuses() {
        assert_eq!(kind_of("??"), "add");
        assert_eq!(kind_of(" A"), "add");
        assert_eq!(kind_of(" D"), "del");
        assert_eq!(kind_of("R "), "ren");
        assert_eq!(kind_of(" M"), "mod");
        assert_eq!(
            file_fallback_name("a/get-invoices.req.yaml", ".req.yaml"),
            "get invoices"
        );
    }

    #[test]
    fn diffs_request_fields_and_masks_tokens() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: POST\nurl: https://example.com/invoices?limit=50\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nparams:\n  - {key: limit, value: \"50\", enabled: true}\nheaders:\n  - {key: Authorization, value: \"Bearer sk_live_123\", enabled: true}\n",
        );

        let changes = changes(&state, "ws_test", None).unwrap();
        let entity = changes
            .iter()
            .find(|entity| entity.name == "Get invoices v2")
            .expect("modified request");
        let diff = entity_diff(&state, "ws_test", &entity.id, None).unwrap();
        assert!(diff.sections.iter().any(|section| section.title == "请求头"));
        let header = diff
            .sections
            .iter()
            .flat_map(|section| &section.rows)
            .find(|row| row.text.as_deref().unwrap_or_default().contains("Authorization"))
            .expect("authorization row");
        assert!(header.sensitive);
        assert!(header.text.as_deref().unwrap_or_default().contains("••••"));
        assert!(!serde_json::to_string(&diff).unwrap().contains("sk_live_123"));
        assert!(diff
            .sections
            .iter()
            .flat_map(|section| &section.rows)
            .any(|row| row.key.as_deref() == Some("地址")));
    }

    #[test]
    fn restore_preview_blocks_sensitive_values_until_forced() {
        let Some((state, root)) = setup() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        let original = fs::read_to_string(root.join(file)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        write(
            &root,
            file,
            "id: req_1\nname: Get invoices\nmethod: GET\nurl: https://example.com/invoices?limit=99\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nauth:\n  type: bearer\n  token: \"sk_live_123\"\n",
        );

        let preview = restore_preview(&state, "ws_test", &hash).unwrap();
        assert_eq!(preview.snapshot.hash, hash);
        assert!(!preview.entities.is_empty());
        assert!(preview.findings.iter().any(|finding| finding.code == "auth-token"));

        let blocked = restore(&state, "ws_test", &hash, false).unwrap();
        assert!(blocked.blocked);
        assert!(!blocked.restored);
        assert!(blocked.backup_commit.is_none());
        assert!(fs::read_to_string(root.join(file)).unwrap().contains("limit=99"));

        let restored = restore(&state, "ws_test", &hash, true).unwrap();
        assert!(restored.restored);
        assert!(restored.backup_commit.is_some());
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), original);
    }

    #[test]
    fn snapshots_can_be_filtered_by_request_path() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change invoices", true).unwrap();
        write(
            &root,
            "workspaces/test/tree/legacy/old.req.yaml",
            "id: req_old\nname: Old request v2\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change legacy", true).unwrap();

        let filtered = snapshots(
            &state,
            "ws_test",
            10,
            Some("tree/billing/get-invoices.req.yaml"),
        )
        .unwrap();
        assert!(filtered.iter().any(|snapshot| snapshot.subject == "change invoices"));
        assert!(!filtered.iter().any(|snapshot| snapshot.subject == "change legacy"));
    }

    #[test]
    fn diffs_environment_variables() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/environments/production.yaml",
            "id: env_1\nname: Production\norder: 1\nvariables:\n  - {key: API_KEY, value: \"{{apiKey}}\", enabled: true, secret: true}\n  - {key: REGION, value: us-east-1, enabled: true, secret: false}\n",
        );
        let changes = changes(&state, "ws_test", None).unwrap();
        let entity = changes
            .iter()
            .find(|entity| entity.name == "Production")
            .expect("modified environment");
        let diff = entity_diff(&state, "ws_test", &entity.id, None).unwrap();
        assert!(diff
            .sections
            .iter()
            .any(|section| section.title == "环境变量"));
        assert!(diff
            .sections
            .iter()
            .flat_map(|section| &section.rows)
            .any(|row| row.text.as_deref().unwrap_or_default().contains("REGION")));
    }

    #[test]
    fn snapshot_entity_diff_reads_parent_and_commit() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices?limit=50\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change invoices", true).unwrap();
        let snapshots = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = snapshots[0].hash.clone();
        let detail = snapshot_detail(&state, "ws_test", &hash, None).unwrap();
        let entity = detail
            .iter()
            .find(|entity| entity.name == "Get invoices v2")
            .expect("modified request");
        let diff = entity_diff(&state, "ws_test", &entity.id, Some(&hash)).unwrap();
        assert!(diff
            .sections
            .iter()
            .flat_map(|section| &section.rows)
            .any(|row| row.key.as_deref() == Some("地址")));
    }

    #[test]
    fn restore_file_only_touches_one_file_and_guards_sensitive() {
        let Some((state, root)) = setup() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        let source = "tree/billing/get-invoices.req.yaml";
        let other = "workspaces/test/tree/legacy/old.req.yaml";
        let original = fs::read_to_string(root.join(file)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        write(
            &root,
            file,
            "id: req_1\nname: Get invoices\nmethod: POST\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nauth:\n  type: bearer\n  token: \"sk_live_123\"\n",
        );
        write(
            &root,
            other,
            "id: req_old\nname: Other change\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );

        let blocked = restore_file(
            &state,
            "ws_test",
            &hash,
            source,
            "tree/billing/get-invoices.req.yaml",
            false,
        )
        .unwrap();
        assert!(blocked.blocked);
        assert!(!blocked.restored);

        let outcome = restore_file(
            &state,
            "ws_test",
            &hash,
            source,
            "tree/billing/get-invoices.req.yaml",
            true,
        )
        .unwrap();
        assert!(outcome.restored);
        assert!(outcome.backup_commit.is_some());
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), original);
        assert!(fs::read_to_string(root.join(other))
            .unwrap()
            .contains("Other change"));
    }

    #[test]
    fn restore_file_writes_to_the_current_path_after_a_rename() {
        let Some((state, root)) = setup() else { return };
        let old = "workspaces/test/tree/billing/get-invoices.req.yaml";
        let source = "tree/billing/get-invoices.req.yaml";
        let new = "workspaces/test/tree/billing/get-invoices-v2.req.yaml";
        let original = fs::read_to_string(root.join(old)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        fs::rename(root.join(old), root.join(new)).unwrap();
        write(
            &root,
            new,
            "id: req_1\nname: Renamed\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );

        let outcome = restore_file(
            &state,
            "ws_test",
            &hash,
            source,
            "tree/billing/get-invoices-v2.req.yaml",
            true,
        )
        .unwrap();
        assert!(outcome.restored);
        assert_eq!(fs::read_to_string(root.join(new)).unwrap(), original);
        assert!(!root.join(old).exists());
    }
}

#[cfg(test)]
mod remote_tests {
    use super::*;
    use crate::models::AppConfig;
    use crate::state::{AppState, GitRuntime};
    use std::path::PathBuf;

    fn git_available() -> bool {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn run(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git");
        assert!(
            output.status.success(),
            "git {:?} in {} failed: {}",
            args,
            dir.display(),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn run_global(args: &[&str]) {
        let output = Command::new("git").args(args).output().expect("git");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn seed_remote(repo: &Path, remote: &Path) {
        let output = Command::new("git")
            .args([
                "--git-dir",
                remote.to_string_lossy().as_ref(),
                "fetch",
                repo.to_string_lossy().as_ref(),
                "main:refs/heads/main",
            ])
            .output()
            .expect("git fetch into bare remote");
        assert!(
            output.status.success(),
            "seed remote failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let head = Command::new("git")
            .args([
                "--git-dir",
                remote.to_string_lossy().as_ref(),
                "symbolic-ref",
                "HEAD",
                "refs/heads/main",
            ])
            .output()
            .expect("set bare HEAD");
        assert!(head.status.success());
    }

    fn write(root: &Path, rel: &str, contents: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn state_for(root: PathBuf) -> AppState {
        AppState {
            root,
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    struct Fixture {
        state: AppState,
        root: PathBuf,
        repo: PathBuf,
        remote: PathBuf,
        clone: PathBuf,
    }

    fn fixture() -> Option<Fixture> {
        if !git_available() {
            return None;
        }
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, Ordering::SeqCst);
        let base = std::env::temp_dir().join(format!(
            "yame-remote-test-{}-{}",
            std::process::id(),
            sequence
        ));
        let root = base.join("repo");
        let repo = root.join("workspaces/test");
        let remote = base.join("remote.git");
        let clone = base.join("clone");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&repo).unwrap();
        write(
            &repo,
            ".gitignore",
            ".secrets.yaml\nhistory.yaml\nsnapshots/\n*.tmp\n.DS_Store\n",
        );
        write(
            &repo,
            "workspace.yaml",
            "id: ws_test\nname: Test\ncreatedAt: 2026-01-01T00:00:00Z\norder: 1\n",
        );
        write(
            &repo,
            "tree/billing/folder.yaml",
            "id: dir_billing\nname: Billing\ndescription: ''\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &repo,
            "tree/billing/get-invoices.req.yaml",
            "id: req_1\nname: Original\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&repo, &["init", "-b", "main"]);
        run(&repo, &["config", "user.email", "test@example.com"]);
        run(&repo, &["config", "user.name", "Test"]);
        run(&repo, &["add", "-A"]);
        run(&repo, &["commit", "-m", "initial"]);
        run_global(&["init", "--bare", remote.to_string_lossy().as_ref()]);
        run(
            &repo,
            &["remote", "add", "origin", remote.to_string_lossy().as_ref()],
        );
        seed_remote(&repo, &remote);
        run(&repo, &["fetch", "origin"]);
        run(&repo, &["branch", "--set-upstream-to=origin/main", "main"]);
        run_global(&[
            "clone",
            remote.to_string_lossy().as_ref(),
            clone.to_string_lossy().as_ref(),
        ]);
        run(&clone, &["config", "user.email", "other@example.com"]);
        run(&clone, &["config", "user.name", "Other"]);
        Some(Fixture {
            state: state_for(root.clone()),
            root,
            repo,
            remote,
            clone,
        })
    }

    fn request_yaml(name: &str) -> String {
        format!(
            "id: req_1\nname: {name}\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n"
        )
    }

    #[test]
    fn fast_forward_update_applies_remote_entities() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(
            &fixture.clone,
            "tree/billing/get-invoices.req.yaml",
            &request_yaml("Remote change"),
        );
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let preview = update_preview(&fixture.state, "ws_test").unwrap();
        assert!(preview.error.is_none(), "{:?}", preview.error);
        assert!(preview.available >= 1);
        assert!(preview
            .entities
            .iter()
            .any(|entity| entity.name == "Remote change"));

        let outcome = apply_update(&fixture.state, "ws_test", Vec::new()).unwrap();
        assert!(outcome.updated);
        let text = fs::read_to_string(fixture.root.join(file)).unwrap();
        assert!(text.contains("name: Remote change"));
        let _ = fixture.remote;
    }

    #[test]
    fn conflict_can_take_the_remote_version() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Local change"));
        commit(&fixture.state, "ws_test", "local", true).unwrap();

        write(
            &fixture.clone,
            "tree/billing/get-invoices.req.yaml",
            &request_yaml("Remote change"),
        );
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let preview = update_preview(&fixture.state, "ws_test").unwrap();
        assert_eq!(preview.conflicts.len(), 1);
        let conflict_id = preview.conflicts[0].id.clone();
        let outcome = apply_update(
            &fixture.state,
            "ws_test",
            vec![UpdateResolution {
                id: conflict_id,
                choice: "theirs".into(),
            }],
        )
        .unwrap();
        assert!(outcome.updated);
        let text = fs::read_to_string(fixture.root.join(file)).unwrap();
        assert!(text.contains("name: Remote change"));
        let _ = fixture.remote;
    }

    /// Local edits that were never committed (and touch a line the remote also
    /// changed) must still show up, otherwise the merge fails with no choice UI.
    #[test]
    fn uncommitted_local_change_reports_a_conflict() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Local change"));
        write(
            &fixture.clone,
            "tree/billing/get-invoices.req.yaml",
            &request_yaml("Remote change"),
        );
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let preview = update_preview(&fixture.state, "ws_test").unwrap();
        assert_eq!(preview.conflicts.len(), 1);
        let conflict_id = preview.conflicts[0].id.clone();
        let outcome = apply_update(
            &fixture.state,
            "ws_test",
            vec![UpdateResolution {
                id: conflict_id,
                choice: "theirs".into(),
            }],
        )
        .unwrap();
        assert!(outcome.updated);
        let text = fs::read_to_string(fixture.root.join(file)).unwrap();
        assert!(text.contains("name: Remote change"));
        let _ = fixture.remote;
    }

    #[test]
    fn conflict_can_keep_the_local_version() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Local change"));
        commit(&fixture.state, "ws_test", "local", true).unwrap();

        write(
            &fixture.clone,
            "tree/billing/get-invoices.req.yaml",
            &request_yaml("Remote change"),
        );
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let preview = update_preview(&fixture.state, "ws_test").unwrap();
        let conflict_id = preview.conflicts[0].id.clone();
        let outcome = apply_update(
            &fixture.state,
            "ws_test",
            vec![UpdateResolution {
                id: conflict_id,
                choice: "mine".into(),
            }],
        )
        .unwrap();
        assert!(outcome.updated);
        let text = fs::read_to_string(fixture.root.join(file)).unwrap();
        assert!(text.contains("name: Local change"));
        let _ = fixture.remote;
    }

    #[test]
    fn workspace_repositories_are_isolated() {
        let Some(fixture) = fixture() else { return };
        write(
            &fixture.root,
            "workspaces/other/workspace.yaml",
            "id: ws_other\nname: Other\ncreatedAt: 2026-01-01T00:00:00Z\norder: 2\n",
        );
        let other = fixture.root.join("workspaces/other");
        write(
            &fixture.root,
            "workspaces/other/tree/other/folder.yaml",
            "id: col_other\nname: Other\ndescription: ''\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&other, &["init", "-b", "main"]);
        run(&other, &["config", "user.email", "other@example.com"]);
        run(&other, &["config", "user.name", "Other"]);
        run(&other, &["add", "-A"]);
        run(&other, &["commit", "-m", "other initial"]);

        let test_changes = changes(&fixture.state, "ws_test", None).unwrap();
        assert!(test_changes.is_empty());
        let other_changes = changes(&fixture.state, "ws_other", None).unwrap();
        assert!(other_changes.is_empty());

        let test_snapshots = snapshots(&fixture.state, "ws_test", 10, None).unwrap();
        let other_snapshots = snapshots(&fixture.state, "ws_other", 10, None).unwrap();
        assert!(test_snapshots.iter().all(|item| item.subject == "initial"));
        assert!(other_snapshots
            .iter()
            .all(|item| item.subject == "other initial"));
        let other_status = remote_status(&fixture.state, "ws_other");
        assert!(!other_status.configured);
        assert_eq!(other_status.branch.as_deref(), Some("main"));
        let _ = fixture.remote;
    }

    #[test]
    fn branches_list_local_and_remote_refs() {
        let Some(fixture) = fixture() else { return };
        run(&fixture.repo, &["branch", "staging"]);
        run_global(&[
            "--git-dir",
            fixture.remote.to_string_lossy().as_ref(),
            "branch",
            "feature",
            "main",
        ]);
        run(&fixture.repo, &["fetch", "origin"]);

        let list = branches(&fixture.state, "ws_test").unwrap();
        let main = list.iter().find(|item| item.name == "main").unwrap();
        assert!(main.current);
        assert!(!main.remote);
        let staging = list.iter().find(|item| item.name == "staging").unwrap();
        assert!(!staging.current);
        assert!(!staging.remote);
        let feature = list.iter().find(|item| item.name == "feature").unwrap();
        assert!(feature.remote);
        let _ = fixture.remote;
    }

    #[test]
    fn switch_branch_creates_and_isolates_history() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Main change"));
        commit(&fixture.state, "ws_test", "main change", true).unwrap();

        let outcome = switch_branch(&fixture.state, "ws_test", "staging", false).unwrap();
        assert!(outcome.switched);
        assert_eq!(outcome.branch.as_deref(), Some("staging"));
        assert!(current_branch(&fixture.repo).as_deref() == Some("staging"));

        write(&fixture.root, file, &request_yaml("Staging change"));
        commit(&fixture.state, "ws_test", "staging change", true).unwrap();

        let staged = snapshots(&fixture.state, "ws_test", 10, None).unwrap();
        assert!(staged.iter().any(|item| item.subject == "staging change"));
        switch_branch(&fixture.state, "ws_test", "main", false).unwrap();
        let main = snapshots(&fixture.state, "ws_test", 10, None).unwrap();
        assert!(main.iter().any(|item| item.subject == "main change"));
        assert!(!main.iter().any(|item| item.subject == "staging change"));
        assert!(fs::read_to_string(fixture.root.join(file))
            .unwrap()
            .contains("Main change"));
        let _ = fixture.remote;
    }

    #[test]
    fn switch_branch_auto_saves_dirty_worktree() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Dirty change"));

        let outcome = switch_branch(&fixture.state, "ws_test", "staging", false).unwrap();
        assert!(outcome.switched);
        switch_branch(&fixture.state, "ws_test", "main", false).unwrap();
        let snapshots = snapshots(&fixture.state, "ws_test", 10, None).unwrap();
        assert!(snapshots
            .iter()
            .any(|item| item.subject == "切换分支前自动保存"));
        assert!(fs::read_to_string(fixture.root.join(file))
            .unwrap()
            .contains("Dirty change"));
        let _ = fixture.remote;
    }

    #[test]
    fn switch_branch_blocks_sensitive_values_until_forced() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(
            &fixture.root,
            file,
            "id: req_1\nname: Secret\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nauth:\n  type: bearer\n  token: sk_live_secret\n",
        );
        let blocked = switch_branch(&fixture.state, "ws_test", "staging", false).unwrap();
        assert!(blocked.blocked);
        assert!(!blocked.switched);
        assert!(!blocked.findings.is_empty());
        assert_eq!(current_branch(&fixture.repo).as_deref(), Some("main"));

        let forced = switch_branch(&fixture.state, "ws_test", "staging", true).unwrap();
        assert!(forced.switched);
        assert_eq!(current_branch(&fixture.repo).as_deref(), Some("staging"));
        let _ = fixture.remote;
    }

    #[test]
    fn switch_branch_tracks_an_existing_remote_branch() {
        let Some(fixture) = fixture() else { return };
        run_global(&[
            "--git-dir",
            fixture.remote.to_string_lossy().as_ref(),
            "branch",
            "feature",
            "main",
        ]);
        run(&fixture.repo, &["fetch", "origin"]);

        let outcome = switch_branch(&fixture.state, "ws_test", "feature", false).unwrap();
        assert!(outcome.switched);
        assert_eq!(current_branch(&fixture.repo).as_deref(), Some("feature"));
        let status = remote_status(&fixture.state, "ws_test");
        assert_eq!(status.branch.as_deref(), Some("feature"));
        assert_eq!(status.upstream.as_deref(), Some("origin/feature"));
        let _ = fixture.remote;
    }

    #[test]
    fn push_fetches_first_and_reports_behind() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/tree/billing/get-invoices.req.yaml";
        write(
            &fixture.clone,
            "tree/billing/get-invoices.req.yaml",
            &request_yaml("Remote change"),
        );
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let outcome = push(&fixture.state, "ws_test").unwrap();
        assert!(!outcome.pushed);
        assert_eq!(outcome.behind, 1);
        assert_eq!(outcome.ahead, 0);
        assert_eq!(outcome.message, "Remote has new snapshots");
        let local = fs::read_to_string(fixture.root.join(file)).unwrap();
        assert!(local.contains("name: Original"));
    }

    #[test]
    #[ignore = "git push is blocked in this test environment"]
    fn push_records_last_backup() {
        let Some(fixture) = fixture() else { return };
        write(
            &fixture.root,
            "workspaces/test/tree/billing/get-invoices.req.yaml",
            &request_yaml("Local change"),
        );
        commit(&fixture.state, "ws_test", "local change", true).unwrap();
        let outcome = push(&fixture.state, "ws_test").unwrap();
        assert!(outcome.pushed);
        assert!(outcome.ahead >= 1);
        let status = remote_status(&fixture.state, "ws_test");
        assert!(status.last_backup.is_some());
    }
}
