//! Workspace-scoped version history built on the system `git` CLI.
//!
//! The data directory (`YAME_HOME`, usually `~/.yame`) is one repository that
//! can contain several workspaces. Snapshots are committed with a pathspec so
//! a commit only contains the current workspace, while history/restore are
//! also path-filtered. Pushing and fetching remain repository-wide; the UI
//! warns before pushing when the repository contains more than one workspace.

use crate::models::*;
use crate::state::AppState;
use crate::storage;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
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

fn ensure_ready(state: &AppState) -> Result<(), String> {
    if !crate::git::git_available() {
        return Err("Git command not found".into());
    }
    if !is_repo(&state.root) {
        return Err("Git repository is not initialized".into());
    }
    Ok(())
}

fn workspace_rel(state: &AppState, workspace_id: &str) -> Result<String, String> {
    let dir = storage::workspace_dir(state, workspace_id)?;
    let rel = dir
        .strip_prefix(&state.root)
        .map_err(|_| "Workspace is outside the data directory".to_string())?;
    Ok(rel.to_string_lossy().replace('\\', "/"))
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
    collection_dir: Option<String>,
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
    disabled_global_hook_ids: Vec<String>,
    order: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CollectionDoc {
    name: String,
    description: String,
    order: i64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct FolderDoc {
    name: String,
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
    active_environment_id: Option<String>,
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
    path.split('/')
        .filter(|part| !part.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

fn request_fallback_name(path: &str) -> String {
    let segment = last_segment(path);
    segment.trim_end_matches(".req.yaml").replace('-', " ")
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
        "request" => 0,
        "collection" => 1,
        _ => 2,
    }
}

struct Mapper<'a> {
    root: &'a Path,
    old: Option<Side>,
    new: Option<Side>,
    old_cache: HashMap<String, Option<String>>,
    new_cache: HashMap<String, Option<String>>,
    collection_names: HashMap<String, String>,
}

impl<'a> Mapper<'a> {
    fn new(root: &'a Path, old: Option<Side>, new: Option<Side>) -> Self {
        Self {
            root,
            old,
            new,
            old_cache: HashMap::new(),
            new_cache: HashMap::new(),
            collection_names: HashMap::new(),
        }
    }

    /// Loads every changed path (plus collection metadata needed to label
    /// them) from the commit sides in one `git cat-file` call. Without this,
    /// each path costs its own `git show` subprocess.
    fn prefetch(&mut self, ws_rel: &str, paths: &[String]) {
        let collection_prefix = format!("{ws_rel}/collections/");
        let mut wanted: BTreeSet<String> = BTreeSet::new();
        for path in paths {
            wanted.insert(path.clone());
            if let Some(rest) = path.strip_prefix(&collection_prefix) {
                if let Some((collection, _)) = rest.split_once('/') {
                    wanted.insert(format!("{collection_prefix}{collection}/collection.yaml"));
                }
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

    fn collection_name(&mut self, ws_rel: &str, collection: &str) -> String {
        let key = format!("{ws_rel}/collections/{collection}");
        if let Some(name) = self.collection_names.get(&key) {
            return name.clone();
        }
        let name = self
            .read(&format!("{key}/collection.yaml"))
            .and_then(|text| parse_named(&text))
            .unwrap_or_else(|| collection.to_string());
        self.collection_names.insert(key, name.clone());
        name
    }

    fn map(&mut self, ws_rel: &str, raw: &RawChange) -> Option<Mapped> {
        let path = raw.path.as_str();
        let rel = path.strip_prefix(&format!("{ws_rel}/"))?;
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
                    collection: None,
                    method: None,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id,
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                collection_dir: None,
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
                    collection: None,
                    method: None,
                    detail: Some("environment".into()),
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                collection_dir: None,
            });
        }

        let rest = rel.strip_prefix("collections/")?;
        let parts: Vec<&str> = rest.split('/').filter(|part| !part.is_empty()).collect();
        if parts.is_empty() {
            return None;
        }
        let collection = parts[0];
        let collection_dir = format!("{ws_rel}/collections/{collection}");
        let collection_name = self.collection_name(ws_rel, collection);

        if parts.len() == 2 && parts[1] == "collection.yaml" {
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<NamedId>(&text).ok())
                .unwrap_or_default();
            let name = if meta.name.trim().is_empty() {
                collection_name.clone()
            } else {
                meta.name.trim().to_string()
            };
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("collection:{collection_dir}"),
                    level: "collection".into(),
                    kind,
                    name,
                    collection: None,
                    method: None,
                    detail: None,
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                collection_dir: Some(collection_dir),
            });
        }

        if parts.len() == 3 && parts[2] == "folder.yaml" {
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<NamedId>(&text).ok())
                .unwrap_or_default();
            let folder_name = if meta.name.trim().is_empty() {
                parts[1].to_string()
            } else {
                meta.name.trim().to_string()
            };
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("collection:{collection_dir}/{}", parts[1]),
                    level: "collection".into(),
                    kind,
                    name: folder_name,
                    collection: Some(collection_name),
                    method: None,
                    detail: Some("folder".into()),
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                collection_dir: Some(collection_dir),
            });
        }

        if rel.ends_with(".req.yaml") {
            let meta = self
                .read(path)
                .and_then(|text| serde_yaml::from_str::<RequestMeta>(&text).ok())
                .unwrap_or_default();
            let name = if meta.name.trim().is_empty() {
                request_fallback_name(path)
            } else {
                meta.name.trim().to_string()
            };
            let method = if meta.method.trim().is_empty() {
                None
            } else {
                Some(meta.method.trim().to_uppercase())
            };
            let folder = if parts.len() > 2 {
                Some(parts[parts.len() - 2].to_string())
            } else {
                None
            };
            return Some(Mapped {
                entity: ChangeEntity {
                    id: format!("request:{path}"),
                    level: "request".into(),
                    kind,
                    name,
                    collection: Some(collection_name),
                    method,
                    detail: folder,
                    cascade: Vec::new(),
                    stable_id: Some(meta.id.trim().to_string()).filter(|id| !id.is_empty()),
                    path: Some(path.to_string()),
                    old_path: raw.old_path.clone(),
                },
                collection_dir: Some(collection_dir),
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

fn finalize(map: BTreeMap<String, Mapped>) -> Vec<ChangeEntity> {
    let deleted_collections: BTreeSet<String> = map
        .values()
        .filter(|mapped| {
            mapped.entity.level == "collection"
                && mapped.entity.kind == "del"
                && mapped.entity.id.starts_with("collection:")
                && mapped.entity.collection.is_none()
        })
        .filter_map(|mapped| mapped.collection_dir.clone())
        .collect();

    let mut entities: Vec<Mapped> = Vec::new();
    let mut cascade: HashMap<String, Vec<ChangeEntity>> = HashMap::new();

    for mapped in map.into_values() {
        if mapped.entity.level == "request" {
            if let Some(dir) = &mapped.collection_dir {
                if deleted_collections.contains(dir) {
                    cascade
                        .entry(format!("collection:{dir}"))
                        .or_default()
                        .push(ChangeEntity {
                            id: mapped.entity.id.clone(),
                            level: "request".into(),
                            kind: "del".into(),
                            name: mapped.entity.name.clone(),
                            collection: mapped.entity.collection.clone(),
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

fn status_changes(root: &Path, rel: &str) -> Result<Vec<RawChange>, String> {
    let output = run_git(
        root,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "-z",
            "--",
            rel,
        ],
    )?;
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

fn diff_changes(root: &Path, from: Option<&str>, to: &str, rel: &str) -> Result<Vec<RawChange>, String> {
    let output = match from {
        Some(from) => run_git(
            root,
            &[
                "-c",
                "core.quotepath=false",
                "diff",
                "--name-status",
                "-M",
                &format!("{from}..{to}"),
                "--",
                rel,
            ],
        )?,
        None => run_git(
            root,
            &[
                "-c",
                "core.quotepath=false",
                "diff-tree",
                "--no-commit-id",
                "--name-status",
                "-r",
                "-M",
                "--root",
                to,
                "--",
                rel,
            ],
        )?,
    };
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
fn diff_worktree_changes(root: &Path, commit: &str, rel: &str) -> Result<Vec<RawChange>, String> {
    let output = run_git(
        root,
        &[
            "-c",
            "core.quotepath=false",
            "diff",
            "--name-status",
            "-M",
            commit,
            "--",
            rel,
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
    for change in status_changes(root, rel)? {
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

fn changed_paths(ws_rel: &str, raw: &[RawChange]) -> Vec<String> {
    let prefix = format!("{ws_rel}/");
    raw.iter()
        .filter(|change| change.path.starts_with(&prefix))
        .map(|change| change.path.clone())
        .collect()
}

fn map_changes(
    root: &Path,
    old: Option<Side>,
    new: Option<Side>,
    ws_rel: &str,
    raw: &[RawChange],
) -> Vec<ChangeEntity> {
    let mut mapper = Mapper::new(root, old, new);
    mapper.prefetch(ws_rel, &changed_paths(ws_rel, raw));
    let mut map: BTreeMap<String, Mapped> = BTreeMap::new();
    for change in raw {
        if let Some(mapped) = mapper.map(ws_rel, change) {
            insert_entity(&mut map, mapped);
        }
    }
    finalize(map)
}

fn worktree_entities(state: &AppState, ws_rel: &str) -> Result<Vec<(RawChange, ChangeEntity)>, String> {
    let raw = status_changes(&state.root, ws_rel)?;
    let mut mapper = Mapper::new(
        &state.root,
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
    mapper.prefetch(ws_rel, &deleted);
    let mut output = Vec::new();
    for change in raw {
        if let Some(mapped) = mapper.map(ws_rel, &change) {
            output.push((change, mapped.entity));
        }
    }
    Ok(output)
}

/* ------------------------------------------------------------------ */
/* public: changes + sensitive scan                                    */
/* ------------------------------------------------------------------ */

pub fn changes(state: &AppState, workspace_id: &str) -> Result<Vec<ChangeEntity>, String> {
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let raw = status_changes(&state.root, &ws_rel)?;
    // `git show HEAD:...` already fails gracefully on an unborn branch, so a
    // separate `rev-parse` probe is not needed.
    Ok(map_changes(
        &state.root,
        Some(Side::Commit("HEAD".into())),
        Some(Side::Worktree),
        &ws_rel,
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let entries = worktree_entities(state, &ws_rel)?;
    let mut findings = Vec::new();

    for (raw, entity) in entries {
        if kind_of(&raw.status) == "del" {
            continue;
        }
        let text = match fs::read_to_string(state.root.join(&raw.path)) {
            Ok(text) => text,
            Err(_) => continue,
        };
        let rel = raw.path.strip_prefix(&format!("{ws_rel}/")).unwrap_or(&raw.path);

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
                        collection: entity.collection.clone(),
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
                        collection: entity.collection.clone(),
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
                        collection: None,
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

fn collection_diff(old: &CollectionDoc, new: &CollectionDoc) -> Vec<DiffSection> {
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
    push_section(&mut sections, "集合信息", rows);
    sections
}

fn folder_diff(old: &FolderDoc, new: &FolderDoc) -> Vec<DiffSection> {
    let mut rows = Vec::new();
    if let Some(row) = changed_row("名称", &old.name, &new.name, false) {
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
    if let Some(row) = changed_row(
        "当前环境",
        old.active_environment_id.as_deref().unwrap_or_default(),
        new.active_environment_id.as_deref().unwrap_or_default(),
        false,
    ) {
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
    if rel.contains("/environments/") && rel.ends_with(".yaml") {
        let old_doc: EnvironmentDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: EnvironmentDoc = serde_yaml::from_str(new).unwrap_or_default();
        return environment_diff(&old_doc, &new_doc);
    }
    if rel.ends_with("collection.yaml") {
        let old_doc: CollectionDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: CollectionDoc = serde_yaml::from_str(new).unwrap_or_default();
        return collection_diff(&old_doc, &new_doc);
    }
    if rel.ends_with("folder.yaml") {
        let old_doc: FolderDoc = serde_yaml::from_str(old).unwrap_or_default();
        let new_doc: FolderDoc = serde_yaml::from_str(new).unwrap_or_default();
        return folder_diff(&old_doc, &new_doc);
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;

    let (entities, old_side, new_side) = match hash {
        Some(hash) => {
            let resolved = git_ok(
                &state.root,
                &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
                "Resolve snapshot",
            )?
            .trim()
            .to_string();
            let parent = run_git(
                &state.root,
                &["rev-parse", "--verify", "--quiet", &format!("{resolved}^")],
            )
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
            let raw = diff_changes(&state.root, parent.as_deref(), &resolved, &ws_rel)?;
            let entities = map_changes(
                &state.root,
                parent.clone().map(Side::Commit),
                Some(Side::Commit(resolved.clone())),
                &ws_rel,
                &raw,
            );
            (
                entities,
                parent.map(Side::Commit),
                Some(Side::Commit(resolved)),
            )
        }
        None => {
            let entries = worktree_entities(state, &ws_rel)?;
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
        (Some(side), Some(path)) => read_text(&state.root, side, path),
        _ => None,
    };
    let new_text = match (&new_side, new_path) {
        (Some(side), Some(path)) => read_text(&state.root, side, path),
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

fn staged_changes(root: &Path, rel: &str) -> Result<bool, String> {
    let output = run_git(root, &["diff", "--cached", "--quiet", "--", rel])?;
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
    rel: &str,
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

    let output = run_git(root, &["add", "-A", "--", rel])?;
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
    let output = run_git(root, &["commit", "-m", message, "--", rel])?;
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    commit_paths(
        &state.root,
        &ws_rel,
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let rel = match path {
        Some(path) => format!("{ws_rel}/{}", path.trim_start_matches('/')),
        None => ws_rel,
    };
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
    args.push("--".into());
    args.push(rel);
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let output = run_git(&state.root, &refs)?;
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
) -> Result<Vec<ChangeEntity>, String> {
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let resolved = git_ok(
        &state.root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();
    let parent = run_git(
        &state.root,
        &["rev-parse", "--verify", "--quiet", &format!("{resolved}^")],
    )
    .ok()
    .filter(|output| output.status.success())
    .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string());
    let raw = diff_changes(
        &state.root,
        parent.as_deref(),
        &resolved,
        &ws_rel,
    )?;
    Ok(map_changes(
        &state.root,
        parent.map(Side::Commit),
        Some(Side::Commit(resolved)),
        &ws_rel,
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let resolved = git_ok(
        &state.root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();
    let snapshot =
        snapshot_info_at(&state.root, &resolved).ok_or_else(|| "找不到这个快照".to_string())?;
    let target_files = git_ok(
        &state.root,
        &["ls-tree", "-r", "--name-only", &resolved, "--", &ws_rel],
        "Read snapshot files",
    )?;
    if target_files.lines().all(|line| line.trim().is_empty()) {
        return Err("这个快照里没有当前项目的内容，无法恢复".into());
    }
    let raw = diff_worktree_changes(&state.root, &resolved, &ws_rel)?;
    let entities = map_changes(
        &state.root,
        Some(Side::Worktree),
        Some(Side::Commit(resolved)),
        &ws_rel,
        &raw,
    );
    let findings = sensitive_findings(state, workspace_id)?;
    Ok(RestorePreview {
        snapshot,
        entities,
        findings,
    })
}

fn workspace_path(ws_rel: &str, path: &str) -> Result<String, String> {
    if path.trim().is_empty() || Path::new(path).is_absolute() {
        return Err("文件路径不合法".into());
    }
    if path.split('/').any(|part| part == "..") {
        return Err("文件路径不合法".into());
    }
    if !path.ends_with(".yaml") {
        return Err("只能恢复 YAML 文件".into());
    }
    let prefix = format!("{ws_rel}/");
    let full = if path.starts_with(&prefix) {
        path.to_string()
    } else {
        format!("{prefix}{}", path.trim_start_matches('/'))
    };
    if !full.starts_with(&prefix) {
        return Err("文件路径不合法".into());
    }
    if full.ends_with(".secrets.yaml") || full.ends_with("/history.yaml") {
        return Err("这个文件不参与版本历史".into());
    }
    Ok(full)
}

/// Restore one file from a snapshot into the current worktree.
///
/// `source_path` is the path inside the snapshot (repo-relative). `target_path`
/// is where the content should be written now; it may differ when the request
/// was renamed or moved since the snapshot.
pub fn restore_file(
    state: &AppState,
    workspace_id: &str,
    hash: &str,
    source_path: &str,
    target_path: &str,
    force: bool,
) -> Result<RestoreOutcome, String> {
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let source = workspace_path(&ws_rel, source_path)?;
    let target = workspace_path(&ws_rel, target_path)?;
    let resolved = git_ok(
        &state.root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();

    let output = run_git(
        &state.root,
        &["show", &format!("{resolved}:{source}")],
    )?;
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

    let previous_head = last_commit(&state.root);
    let backup = commit_paths(
        &state.root,
        &ws_rel,
        "恢复前自动保存",
        true,
        None,
        None,
    )?;

    let absolute = state.root.join(&target);
    if let Some(parent) = absolute.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Create restore directory: {err}"))?;
    }
    fs::write(&absolute, content).map_err(|err| format!("Write restored file: {err}"))?;

    let short = resolved.chars().take(7).collect::<String>();
    let label = target.rsplit('/').next().unwrap_or(&target);
    let outcome = commit_paths(
        &state.root,
        &target,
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
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let resolved = git_ok(
        &state.root,
        &["rev-parse", "--verify", &format!("{hash}^{{commit}}")],
        "Resolve snapshot",
    )?
    .trim()
    .to_string();

    let target_files = git_ok(
        &state.root,
        &["ls-tree", "-r", "--name-only", &resolved, "--", &ws_rel],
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
    let previous_head = last_commit(&state.root);
    let backup = commit_paths(
        &state.root,
        &ws_rel,
        "恢复前自动保存",
        true,
        None,
        None,
    )?;

    let tracked = git_ok(&state.root, &["ls-files", "--", &ws_rel], "List tracked files")?;
    let untracked = git_ok(
        &state.root,
        &["ls-files", "--others", "--exclude-standard", "--", &ws_rel],
        "List untracked files",
    )?;
    let mut current: BTreeSet<String> = BTreeSet::new();
    for line in tracked.lines().chain(untracked.lines()) {
        let line = line.trim();
        if !line.is_empty() {
            current.insert(line.to_string());
        }
    }
    for path in current.difference(&target) {
        let absolute = state.root.join(path);
        if absolute.is_file() {
            let _ = fs::remove_file(&absolute);
        }
    }

    let output = run_git(&state.root, &["checkout", &resolved, "--", &ws_rel])?;
    if !output.status.success() {
        return Err(format!(
            "Restore files: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let short = resolved.chars().take(7).collect::<String>();
    let outcome = commit_paths(
        &state.root,
        &ws_rel,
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

pub fn remote_status(state: &AppState) -> RemoteStatus {
    if ensure_ready(state).is_err() {
        return RemoteStatus::default();
    }
    let Some(remote) = remote_name(&state.root) else {
        return RemoteStatus {
            configured: false,
            ..RemoteStatus::default()
        };
    };
    let remote_url = git_ok(
        &state.root,
        &["remote", "get-url", &remote],
        "Read remote URL",
    )
    .ok()
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty());
    let branch = current_branch(&state.root);
    let upstream = branch
        .as_ref()
        .map(|branch| upstream_ref(&state.root, &remote, branch));
    let (ahead, behind) = upstream
        .as_deref()
        .map(|upstream| ahead_behind_or_total(&state.root, upstream))
        .unwrap_or((0, 0));
    RemoteStatus {
        configured: true,
        remote: Some(remote),
        remote_url,
        branch,
        upstream,
        ahead,
        behind,
        last_backup: read_last_backup(&state.root),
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

pub fn set_remote(state: &AppState, url: &str) -> Result<RemoteStatus, String> {
    ensure_ready(state)?;
    let url = url.trim();
    if url.is_empty() {
        return Err("备份位置不能为空".into());
    }
    if let Some(existing) = remote_name(&state.root) {
        git_ok(
            &state.root,
            &["remote", "set-url", &existing, url],
            "Update remote",
        )?;
    } else {
        git_ok(
            &state.root,
            &["remote", "add", "origin", url],
            "Add remote",
        )?;
    }
    if let Some(remote) = remote_name(&state.root) {
        clear_remote_refs(&state.root, &remote);
    }
    let _ = fs::remove_file(state.root.join(".git").join("yame-last-backup"));
    Ok(remote_status(state))
}

pub fn push(state: &AppState, force: bool) -> Result<PushOutcome, String> {
    ensure_ready(state)?;
    let workspaces: Vec<String> = storage::list_workspaces(&state.root)?
        .into_iter()
        .map(|record| record.file.name)
        .collect();
    if workspaces.len() > 1 && !force {
        return Ok(PushOutcome {
            pushed: false,
            needs_confirmation: true,
            workspaces,
            ahead: 0,
            behind: 0,
            message: "Repository contains multiple workspaces".into(),
        });
    }

    let status = remote_status(state);
    if !status.configured {
        return Err("还没有配置备份位置".into());
    }
    let remote = status.remote.clone().unwrap_or_else(|| "origin".into());
    let branch = status.branch.clone().unwrap_or_else(|| "main".into());

    // Refresh the remote-tracking ref before deciding whether a push is safe.
    let fetch = run_git(&state.root, &["fetch", "--prune", &remote])?;
    if !fetch.status.success() {
        return Err(format!(
            "Fetch failed: {}",
            String::from_utf8_lossy(&fetch.stderr).trim()
        ));
    }
    let status = remote_status(state);
    let upstream = status
        .upstream
        .clone()
        .unwrap_or_else(|| format!("{remote}/{branch}"));
    let exists = upstream_exists(&state.root, &upstream);
    let (ahead, behind) = ahead_behind_or_total(&state.root, &upstream);
    if behind > 0 {
        return Ok(PushOutcome {
            pushed: false,
            needs_confirmation: false,
            workspaces,
            ahead,
            behind,
            message: "Remote has new snapshots".into(),
        });
    }
    if ahead == 0 && exists {
        return Ok(PushOutcome {
            pushed: false,
            needs_confirmation: false,
            workspaces,
            ahead,
            behind,
            message: "Nothing to back up".into(),
        });
    }

    let upstream_configured = run_git(
        &state.root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .map(|output| output.status.success())
    .unwrap_or(false);
    let output = if upstream_configured {
        run_git(&state.root, &["push", &remote, &branch])?
    } else {
        run_git(&state.root, &["push", "-u", &remote, &branch])?
    };
    if !output.status.success() {
        return Err(format!(
            "Backup failed: {}{}",
            String::from_utf8_lossy(&output.stderr).trim(),
            String::from_utf8_lossy(&output.stdout).trim()
        ));
    }
    write_last_backup(&state.root);
    Ok(PushOutcome {
        pushed: true,
        needs_confirmation: false,
        workspaces,
        ahead,
        behind: 0,
        message: "Pushed".into(),
    })
}

fn workspace_names(state: &AppState) -> Result<Vec<String>, String> {
    Ok(storage::list_workspaces(&state.root)?
        .into_iter()
        .map(|record| record.file.name)
        .collect())
}

fn workspace_prefix(path: &str) -> Option<String> {
    let mut parts = path.split('/');
    if parts.next()? != "workspaces" {
        return None;
    }
    let slug = parts.next()?;
    if slug.is_empty() {
        return None;
    }
    Some(format!("workspaces/{slug}"))
}

fn workspace_name_at(root: &Path, ws_rel: &str, commit: &str) -> String {
    read_commit_file(root, commit, &format!("{ws_rel}/workspace.yaml"))
        .and_then(|text| parse_named(&text))
        .unwrap_or_else(|| last_segment(ws_rel))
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
    let mut groups: BTreeMap<String, Vec<RawChange>> = BTreeMap::new();
    for path in paths {
        if let Some(ws_rel) = workspace_prefix(path) {
            groups.entry(ws_rel).or_default().push(RawChange {
                status: "M".into(),
                path: path.clone(),
                old_path: None,
            });
        }
    }
    let mut output = Vec::new();
    for (ws_rel, raws) in groups {
        let workspace = workspace_name_at(root, &ws_rel, new);
        let mut mapper = Mapper::new(
            root,
            Some(Side::Commit(old.into())),
            Some(Side::Commit(new.into())),
        );
        let paths: Vec<String> = raws.iter().map(|change| change.path.clone()).collect();
        mapper.prefetch(&ws_rel, &paths);
        for raw in raws {
            if let Some(mapped) = mapper.map(&ws_rel, &raw) {
                output.push(ConflictPath {
                    path: raw.path,
                    entity_id: mapped.entity.id.clone(),
                    workspace: workspace.clone(),
                    entity: mapped.entity,
                });
            }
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

pub fn update_preview(state: &AppState, workspace_id: &str) -> Result<UpdatePreview, String> {
    ensure_ready(state)?;
    let ws_rel = workspace_rel(state, workspace_id)?;
    let names = workspace_names(state)?;
    let status = remote_status(state);
    if !status.configured {
        return Ok(UpdatePreview {
            workspaces: names,
            error: Some("还没有配置备份位置".into()),
            ..UpdatePreview::default()
        });
    }
    let Some(upstream) = status.upstream.clone() else {
        return Ok(UpdatePreview {
            workspaces: names,
            error: None,
            ..UpdatePreview::default()
        });
    };

    let fetch = run_git(
        &state.root,
        &[
            "fetch",
            "--prune",
            status.remote.as_deref().unwrap_or("origin"),
        ],
    )?;
    if !fetch.status.success() {
        return Ok(UpdatePreview {
            workspaces: names,
            error: Some(format!(
                "Fetch failed: {}",
                String::from_utf8_lossy(&fetch.stderr).trim()
            )),
            ..UpdatePreview::default()
        });
    }
    if !upstream_exists(&state.root, &upstream) {
        return Ok(UpdatePreview {
            available: 0,
            upstream: Some(upstream),
            workspaces: names,
            entities: Vec::new(),
            conflicts: Vec::new(),
            error: None,
        });
    }

    let available = git_ok(
        &state.root,
        &["rev-list", "--count", &format!("HEAD..{upstream}")],
        "Count remote commits",
    )?
    .trim()
    .parse()
    .unwrap_or(0);

    let raw = diff_changes(
        &state.root,
        Some("HEAD"),
        &upstream,
        &ws_rel,
    )?;
    let entities = map_changes(
        &state.root,
        Some(Side::Commit("HEAD".into())),
        Some(Side::Commit(upstream.clone())),
        &ws_rel,
        &raw,
    );

    let merge_base = git_ok(
        &state.root,
        &["merge-base", "HEAD", &upstream],
        "Find merge base",
    )
    .map(|value| value.trim().to_string())
    .unwrap_or_else(|_| "HEAD".into());

    let remote_paths = git_ok(
        &state.root,
        &[
            "diff",
            "--name-only",
            &format!("{merge_base}..{upstream}"),
        ],
        "List remote paths",
    )?;
    let local_paths = git_ok(
        &state.root,
        &["diff", "--name-only", &format!("{merge_base}..HEAD")],
        "List local paths",
    )?;
    let mut local: BTreeSet<String> = local_paths
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    for change in status_changes(&state.root, ".")? {
        local.insert(change.path);
    }
    let remote: BTreeSet<String> = remote_paths
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    let overlap: Vec<String> = local
        .intersection(&remote)
        .filter(|path| workspace_prefix(path).is_some())
        .cloned()
        .collect();
    let mapped = map_conflict_paths(&state.root, &merge_base, &upstream, &overlap);
    let mut seen = BTreeSet::new();
    let conflicts = mapped
        .into_iter()
        .filter(|item| seen.insert(item.entity_id.clone()))
        .map(|item| ConflictEntity {
            id: item.entity_id,
            workspace: Some(item.workspace),
            level: item.entity.level,
            name: item.entity.name,
            collection: item.entity.collection,
            method: item.entity.method,
            local: "modified".into(),
            remote: "modified".into(),
        })
        .collect();

    Ok(UpdatePreview {
        available,
        upstream: Some(upstream),
        workspaces: names,
        entities,
        conflicts,
        error: None,
    })
}

pub fn apply_update(
    state: &AppState,
    _workspace_id: &str,
    resolutions: Vec<UpdateResolution>,
) -> Result<UpdateOutcome, String> {
    ensure_ready(state)?;
    let status = remote_status(state);
    let Some(upstream) = status.upstream.clone() else {
        return Err("远端还没有可用的分支".into());
    };

    // Keep every workspace recoverable before merging; the merge itself is
    // repository-wide because push/fetch are repository-wide.
    for record in storage::list_workspaces(&state.root)? {
        let rel = record
            .dir
            .strip_prefix(&state.root)
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if rel.is_empty() {
            continue;
        }
        if !status_changes(&state.root, &rel)?.is_empty() {
            let findings = sensitive_findings(state, &record.file.id)?;
            if !findings.is_empty() {
                return Err(format!(
                    "项目「{}」有敏感值可能被提交，请先在环境变量里处理后再更新",
                    record.file.name
                ));
            }
            let _ = commit_paths(
                &state.root,
                &rel,
                "更新前自动保存",
                true,
                None,
                None,
            )?;
        }
    }
    for record in storage::list_workspaces(&state.root)? {
        let rel = record
            .dir
            .strip_prefix(&state.root)
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if !rel.is_empty() && !status_changes(&state.root, &rel)?.is_empty() {
            return Err("还有未保存的更改，暂时无法更新".into());
        }
    }

    let output = run_git(
        &state.root,
        &["merge", "--no-commit", "--no-ff", &upstream],
    )?;
    let merge_head = run_git(
        &state.root,
        &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
    )
    .map(|value| value.status.success())
    .unwrap_or(false);
    if !output.status.success() && output.status.code() != Some(1) {
        abort_merge(&state.root);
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
        &state.root,
        &["diff", "--name-only", "--diff-filter=U"],
        "List conflicts",
    )?;
    let paths: Vec<String> = conflicted
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    if !paths.is_empty() {
        let merge_base = git_ok(
            &state.root,
            &["merge-base", "HEAD", &upstream],
            "Find merge base",
        )
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|_| "HEAD".into());
        let mapped = map_conflict_paths(&state.root, &merge_base, &upstream, &paths);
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
                abort_merge(&state.root);
                return Err(format!("无法处理冲突文件：{path}"));
            };
            let choice = choices.get(entity_id).map(String::as_str).unwrap_or("mine");
            match choice {
                "theirs" => {
                    let checkout = run_git(
                        &state.root,
                        &["checkout", "--theirs", "--", path],
                    )?;
                    if !checkout.status.success() {
                        let _ = run_git(&state.root, &["rm", "-f", "--", path]);
                    }
                    let _ = run_git(&state.root, &["add", "--", path]);
                }
                "merge" => {
                    let content = merge_stages(&state.root, path)?;
                    fs::write(state.root.join(path), content)
                        .map_err(|err| format!("Write merged file: {err}"))?;
                    let _ = run_git(&state.root, &["add", "--", path]);
                }
                _ => {
                    let checkout = run_git(
                        &state.root,
                        &["checkout", "--ours", "--", path],
                    )?;
                    if !checkout.status.success() {
                        let _ = run_git(&state.root, &["rm", "-f", "--", path]);
                    }
                    let _ = run_git(&state.root, &["add", "--", path]);
                }
            }
        }
    }

    let commit = run_git(
        &state.root,
        &["commit", "--allow-empty", "-m", "获取远端更新"],
    )?;
    if !commit.status.success() {
        abort_merge(&state.root);
        return Err(format!(
            "提交更新失败：{}",
            String::from_utf8_lossy(&commit.stderr).trim()
        ));
    }
    Ok(UpdateOutcome {
        updated: true,
        commit: last_commit(&state.root),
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
            fs_lock: std::sync::Mutex::new(()),
            git: GitRuntime::default(),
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
            ".gitignore",
            "**/.secrets.yaml\n**/history.yaml\n*.tmp\n.DS_Store\n",
        );
        write(
            &root,
            "workspaces/test/workspace.yaml",
            "id: ws_test\nname: Test\ncreatedAt: 2026-01-01T00:00:00Z\norder: 1\nactiveEnvironmentId: env_1\n",
        );
        write(
            &root,
            "workspaces/test/environments/production.yaml",
            "id: env_1\nname: Production\norder: 1\nvariables:\n  - {key: API_KEY, value: \"{{apiKey}}\", enabled: true, secret: true}\n",
        );
        write(
            &root,
            "workspaces/test/collections/billing/collection.yaml",
            "id: col_billing\nname: Billing\ndescription: ''\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/collections/legacy/collection.yaml",
            "id: col_legacy\nname: Legacy\ndescription: ''\norder: 2\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/collections/legacy/old.req.yaml",
            "id: req_old\nname: Old request\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&root, &["init", "-b", "main"]);
        run(&root, &["config", "user.email", "test@example.com"]);
        run(&root, &["config", "user.name", "Test"]);
        run(&root, &["add", "-A"]);
        run(&root, &["commit", "-m", "initial"]);
        let _ = ws;
        Some((test_state(root.clone()), root))
    }

    #[test]
    fn maps_request_collection_and_cascade_changes() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/collections/billing/create-refund.req.yaml",
            "id: req_2\nname: Create refund\nmethod: POST\nurl: https://example.com/refunds\norder: 2\ncreatedAt: 2026-01-02T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\nauth:\n  type: bearer\n  token: mock-bearer-token\n",
        );
        fs::remove_dir_all(root.join("workspaces/test/collections/legacy")).unwrap();

        let changes = changes(&state, "ws_test").unwrap();
        let request = changes
            .iter()
            .find(|entity| entity.name == "Get invoices v2")
            .expect("modified request");
        assert_eq!(request.kind, "mod");
        assert_eq!(request.collection.as_deref(), Some("Billing"));

        let added = changes
            .iter()
            .find(|entity| entity.name == "Create refund")
            .expect("added request");
        assert_eq!(added.kind, "add");

        let legacy = changes
            .iter()
            .find(|entity| entity.name == "Legacy")
            .expect("deleted collection");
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

        let detail = snapshot_detail(&state, "ws_test", &hash).unwrap();
        assert!(detail.iter().any(|entity| entity.name == "Create refund"));

        let snapshots = snapshots(&state, "ws_test", 10, None).unwrap();
        assert!(snapshots.iter().any(|snapshot| snapshot.hash == hash));
    }

    #[test]
    fn batches_commit_file_reads() {
        let Some((_state, root)) = setup() else { return };
        let mut paths = Vec::new();
        for index in 0..10 {
            let rel = format!("workspaces/test/batch/file-{index}.txt");
            write(&root, &rel, &format!("content-{index}"));
            paths.push(rel);
        }
        paths.push("workspaces/test/batch/missing.txt".into());
        run(&root, &["add", "-A"]);
        run(&root, &["commit", "-m", "batch"]);

        let files = batch_read_commit_files(&root, "HEAD", &paths).expect("batched read");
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
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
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
            "id: req_1\nname: Changed again\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-03T00:00:00Z\n",
        );
        restore(&state, "ws_test", &hash, true).unwrap();
        assert_eq!(fs::read_to_string(root.join(file)).unwrap(), original);
        assert!(root.join("workspaces/test/.secrets.yaml").is_file());
        assert!(root.join("workspaces/test/history.yaml").is_file());
    }

    #[test]
    fn classifies_paths_and_statuses() {
        assert_eq!(workspace_prefix("workspaces/demo/a.yaml").as_deref(), Some("workspaces/demo"));
        assert_eq!(workspace_prefix("config.yaml"), None);
        assert_eq!(kind_of("??"), "add");
        assert_eq!(kind_of(" A"), "add");
        assert_eq!(kind_of(" D"), "del");
        assert_eq!(kind_of("R "), "ren");
        assert_eq!(kind_of(" M"), "mod");
        assert_eq!(request_fallback_name("a/get-invoices.req.yaml"), "get invoices");
    }

    #[test]
    fn diffs_request_fields_and_masks_tokens() {
        let Some((state, root)) = setup() else { return };
        write(
            &root,
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: POST\nurl: https://example.com/invoices?limit=50\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\nparams:\n  - {key: limit, value: \"50\", enabled: true}\nheaders:\n  - {key: Authorization, value: \"Bearer sk_live_123\", enabled: true}\n",
        );

        let changes = changes(&state, "ws_test").unwrap();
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
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        let original = fs::read_to_string(root.join(file)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        write(
            &root,
            file,
            "id: req_1\nname: Get invoices\nmethod: GET\nurl: https://example.com/invoices?limit=99\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\nauth:\n  type: bearer\n  token: \"sk_live_123\"\n",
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
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change invoices", true).unwrap();
        write(
            &root,
            "workspaces/test/collections/legacy/old.req.yaml",
            "id: req_old\nname: Old request v2\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change legacy", true).unwrap();

        let filtered = snapshots(
            &state,
            "ws_test",
            10,
            Some("collections/billing/get-invoices.req.yaml"),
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
        let changes = changes(&state, "ws_test").unwrap();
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
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Get invoices v2\nmethod: GET\nurl: https://example.com/invoices?limit=50\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );
        commit(&state, "ws_test", "change invoices", true).unwrap();
        let snapshots = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = snapshots[0].hash.clone();
        let detail = snapshot_detail(&state, "ws_test", &hash).unwrap();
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
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        let other = "workspaces/test/collections/legacy/old.req.yaml";
        let original = fs::read_to_string(root.join(file)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        write(
            &root,
            file,
            "id: req_1\nname: Get invoices\nmethod: POST\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\nauth:\n  type: bearer\n  token: \"sk_live_123\"\n",
        );
        write(
            &root,
            other,
            "id: req_old\nname: Other change\nmethod: GET\nurl: https://example.com/old\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );

        let blocked = restore_file(
            &state,
            "ws_test",
            &hash,
            file,
            "collections/billing/get-invoices.req.yaml",
            false,
        )
        .unwrap();
        assert!(blocked.blocked);
        assert!(!blocked.restored);

        let outcome = restore_file(
            &state,
            "ws_test",
            &hash,
            file,
            "collections/billing/get-invoices.req.yaml",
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
        let old = "workspaces/test/collections/billing/get-invoices.req.yaml";
        let new = "workspaces/test/collections/billing/get-invoices-v2.req.yaml";
        let original = fs::read_to_string(root.join(old)).unwrap();
        let initial = snapshots(&state, "ws_test", 10, None).unwrap();
        let hash = initial.last().unwrap().hash.clone();

        fs::rename(root.join(old), root.join(new)).unwrap();
        write(
            &root,
            new,
            "id: req_1\nname: Renamed\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n",
        );

        let outcome = restore_file(
            &state,
            "ws_test",
            &hash,
            old,
            "collections/billing/get-invoices-v2.req.yaml",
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
            fs_lock: std::sync::Mutex::new(()),
            git: GitRuntime::default(),
        }
    }

    struct Fixture {
        state: AppState,
        root: PathBuf,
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
        let remote = base.join("remote.git");
        let clone = base.join("clone");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&root).unwrap();
        write(
            &root,
            ".gitignore",
            "**/.secrets.yaml\n**/history.yaml\n*.tmp\n.DS_Store\n",
        );
        write(
            &root,
            "workspaces/test/workspace.yaml",
            "id: ws_test\nname: Test\ncreatedAt: 2026-01-01T00:00:00Z\norder: 1\n",
        );
        write(
            &root,
            "workspaces/test/collections/billing/collection.yaml",
            "id: col_billing\nname: Billing\ndescription: ''\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\n",
        );
        write(
            &root,
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            "id: req_1\nname: Original\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-01T00:00:00Z\n",
        );
        run(&root, &["init", "-b", "main"]);
        run(&root, &["config", "user.email", "test@example.com"]);
        run(&root, &["config", "user.name", "Test"]);
        run(&root, &["add", "-A"]);
        run(&root, &["commit", "-m", "initial"]);
        run_global(&["init", "--bare", remote.to_string_lossy().as_ref()]);
        run(
            &root,
            &["remote", "add", "origin", remote.to_string_lossy().as_ref()],
        );
        seed_remote(&root, &remote);
        run(&root, &["fetch", "origin"]);
        run(&root, &["branch", "--set-upstream-to=origin/main", "main"]);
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
            remote,
            clone,
        })
    }

    fn request_yaml(name: &str) -> String {
        format!(
            "id: req_1\nname: {name}\nmethod: GET\nurl: https://example.com/invoices\norder: 1\ncreatedAt: 2026-01-01T00:00:00Z\nupdatedAt: 2026-01-02T00:00:00Z\n"
        )
    }

    #[test]
    fn fast_forward_update_applies_remote_entities() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        write(&fixture.clone, file, &request_yaml("Remote change"));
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
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Local change"));
        commit(&fixture.state, "ws_test", "local", true).unwrap();

        write(&fixture.clone, file, &request_yaml("Remote change"));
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
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        write(&fixture.root, file, &request_yaml("Local change"));
        commit(&fixture.state, "ws_test", "local", true).unwrap();

        write(&fixture.clone, file, &request_yaml("Remote change"));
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
    fn push_warns_when_the_repository_has_several_workspaces() {
        let Some(fixture) = fixture() else { return };
        write(
            &fixture.root,
            "workspaces/other/workspace.yaml",
            "id: ws_other\nname: Other\ncreatedAt: 2026-01-01T00:00:00Z\norder: 2\n",
        );
        let outcome = push(&fixture.state, false).unwrap();
        assert!(!outcome.pushed);
        assert!(outcome.needs_confirmation);
        assert_eq!(outcome.workspaces.len(), 2);
        let _ = fixture.remote;
    }

    #[test]
    fn push_fetches_first_and_reports_behind() {
        let Some(fixture) = fixture() else { return };
        let file = "workspaces/test/collections/billing/get-invoices.req.yaml";
        write(&fixture.clone, file, &request_yaml("Remote change"));
        run(&fixture.clone, &["add", "-A"]);
        run(&fixture.clone, &["commit", "-m", "remote update"]);
        seed_remote(&fixture.clone, &fixture.remote);

        let outcome = push(&fixture.state, false).unwrap();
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
            "workspaces/test/collections/billing/get-invoices.req.yaml",
            &request_yaml("Local change"),
        );
        commit(&fixture.state, "ws_test", "local change", true).unwrap();
        let outcome = push(&fixture.state, false).unwrap();
        assert!(outcome.pushed);
        assert!(outcome.ahead >= 1);
        let status = remote_status(&fixture.state);
        assert!(status.last_backup.is_some());
    }
}
