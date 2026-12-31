//! Local YAML storage for Yame.
//!
//! Everything lives under `YAME_HOME` (or `~/.yame`):
//!
//! ```text
//! config.yaml
//! README.md
//! workspaces/<ws-slug>/
//!   .git/
//!   .gitignore
//!   workspace.yaml
//!   history.yaml
//!   .secrets.yaml
//!   tree/<folder-slug>/
//!     folder.yaml
//!     <folder-slug>/folder.yaml
//!     <request-slug>.req.yaml
//!     <flow-slug>.flow.yaml
//!   environments/<env-slug>.yaml
//! ```
//!
//! `tree/` holds the root-level folders; a folder may sit at the root or
//! inside another folder, and `folder.yaml` is the only container metadata
//! file. Internal DTOs (`RequestFile`, `ContainerFile`, …) only contain the
//! fields that are persisted; API-only fields such as `type`, `relPath`
//! and `children` never reach the disk.
//!
//! Two mechanisms keep the app and `yame-cli` from losing each other's edits,
//! and both are invisible to callers:
//!
//! * [`write_guard`] takes one data-root-wide lock — a `Mutex` for threads of
//!   this process, `flock` on `<root>/.write.lock` for other processes. It is
//!   re-entrant per thread, because one write (moving a node) rewrites several
//!   files. It brackets every write entry point, not [`atomic_write`]: the
//!   unit that has to stay consistent is the command, not the file.
//! * [`KNOWN_HASHES`] records the content hash of every file this process read
//!   or wrote. [`atomic_write`] re-reads the file first and refuses with a
//!   [`WRITE_CONFLICT`] error when the disk no longer matches what we last saw
//!   — another process wrote in between, so the caller's data is stale. A
//!   scope of [`WriteScope::Force`] skips that check, which is what the user
//!   picks when they choose to keep their edit.

use crate::models::*;
use crate::state::{AppState, WriteScope};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{hash_map::DefaultHasher, BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_segmentation::UnicodeSegmentation;

const REQUEST_SUFFIX: &str = ".req.yaml";
const FLOW_SUFFIX: &str = ".flow.yaml";
/// Root-level folder directory inside a workspace.
pub(crate) const TREE_DIR: &str = "tree";
/// Only container metadata file; every folder carries one.
const FOLDER_META: &str = "folder.yaml";
/// Pre-merge layout: `<ws>/collections/<slug>/collection.yaml`. Only named
/// here so a leftover copy produces an actionable error instead of an empty tree.
const LEGACY_COLLECTIONS_DIR: &str = "collections";
const LEGACY_COLLECTION_META: &str = "collection.yaml";
/// Upper bound for the configurable history limit, keeps the YAML small.
const MAX_HISTORY_LIMIT: u32 = 1000;
/// Response snapshots kept per workspace, oldest evicted first.
const MAX_SNAPSHOT_BYTES: u64 = 500 * 1024 * 1024;
const SNAPSHOTS_DIR: &str = "snapshots";
const DEFAULT_BASE_URL: &str = "http://localhost:8080";

const SELF_WRITE_WINDOW_MS: u64 = 10_000;

/// Lock file at the data root. It is never renamed (unlike the files it
/// guards, whose `atomic_write` replaces the inode), and it lives outside every
/// workspace so no Git repository ever sees it.
pub const LOCK_FILE: &str = ".write.lock";

/// Prefix of the error [`atomic_write`] returns when the file on disk is not
/// the one this process last read. Callers compare with
/// [`is_write_conflict`] instead of matching the text.
pub const WRITE_CONFLICT: &str = "write-conflict";

/// Prefixes of [`RequestOps`] failures. The CLI maps them to exit codes:
/// both are "your data is wrong", but a predicate that does not hit exactly
/// one assertion gets its own code because re-reading the request is the fix.
pub const OPS_INVALID: &str = "ops-invalid: ";
pub const OPS_NO_MATCH: &str = "ops-no-match: ";

/// What this process believes each file contains: the hash of the bytes it
/// last read or wrote. `None` means we read it and it did not exist.
static KNOWN_HASHES: LazyLock<Mutex<HashMap<PathBuf, Option<u64>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Paths written by this process, with the hash of the content we wrote.
/// The watcher ignores an event only when the file still matches one of these
/// writes; a CLI overwrite of the same path has different content and still
/// triggers a reload.
static SELF_WRITES: LazyLock<Mutex<HashMap<PathBuf, (u64, u64)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Serialises the data root between threads of this process; the file lock
/// does the same between processes. Both are held for as long as one write
/// entry point runs.
static WRITE_LOCK: LazyLock<Mutex<Option<(std::thread::ThreadId, fs::File)>>> =
    LazyLock::new(|| Mutex::new(None));

thread_local! {
    /// Nesting depth of `write_guard` on this thread. Only the outermost guard
    /// touches the mutex and the file lock.
    static WRITE_DEPTH: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    /// Lock files flocked by guards still alive on this thread, so a second
    /// data root cannot deadlock against the first.
    static HELD_LOCKS: std::cell::RefCell<Vec<PathBuf>> = const {
        std::cell::RefCell::new(Vec::new())
    };
}

/// Holds one write for the lifetime of the guard. Dropping the outermost guard
/// releases the file lock and the mutex, including on an error path.
pub struct WriteGuard {
    _private: (),
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn content_hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/* ------------------------------------------------------------------ */
/* process-wide write lock                                             */
/* ------------------------------------------------------------------ */

/// Cross-process and cross-thread mutual exclusion for one write command.
/// Re-entrant: nested calls on the same thread return immediately.
/// Takes the data-root write lock; callers outside storage (cookies, Git
/// setup, a restore) bracket one logical write with it.
pub(crate) fn write_guard(root: &Path) -> Result<WriteGuard, String> {
    let depth = WRITE_DEPTH.with(|depth| depth.get());
    if depth > 0 {
        WRITE_DEPTH.with(|depth| depth.set(depth.get() + 1));
        return Ok(WriteGuard { _private: () });
    }
    let lock_path = root.join(LOCK_FILE);
    if let Some(parent) = lock_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create {}: {e}", parent.display()))?;
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&lock_path)
        .map_err(|e| format!("Failed to open {}: {e}", lock_path.display()))?;
    let mut held = WRITE_LOCK
        .lock()
        .map_err(|_| "Storage is busy; please retry".to_string())?;
    // A guard taken through a closure on another thread (a test helper) leaves
    // the depth at 0 here while this thread already owns the lock.
    let owned_here = held
        .as_ref()
        .is_some_and(|(owner, _)| *owner == std::thread::current().id());
    if !owned_here {
        flock_exclusive(&file)
            .map_err(|e| format!("Failed to lock {}: {e}", lock_path.display()))?;
    }
    *held = Some((std::thread::current().id(), file));
    HELD_LOCKS.with(|locks| locks.borrow_mut().push(lock_path));
    WRITE_DEPTH.with(|depth| depth.set(1));
    Ok(WriteGuard { _private: () })
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        let depth = WRITE_DEPTH.with(|depth| depth.get());
        if depth > 1 {
            WRITE_DEPTH.with(|depth| depth.set(depth.get() - 1));
            return;
        }
        WRITE_DEPTH.with(|depth| depth.set(0));
        SCOPE.with(|scope| scope.set(false));
        HELD_LOCKS.with(|locks| locks.borrow_mut().pop());
        let mut held = match WRITE_LOCK.lock() {
            Ok(held) => held,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some((_, file)) = held.take() {
            let _ = flock_shared_release(&file);
        }
    }
}

#[cfg(unix)]
fn flock_exclusive(file: &fs::File) -> std::io::Result<()> {
    use std::os::unix::io::AsRawFd;
    loop {
        // SAFETY: `file` owns the descriptor for the duration of the call.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) };
        if rc == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

#[cfg(unix)]
fn flock_shared_release(file: &fs::File) -> std::io::Result<()> {
    use std::os::unix::io::AsRawFd;
    // SAFETY: `file` owns the descriptor for the duration of the call.
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(unix))]
fn flock_exclusive(_file: &fs::File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(not(unix))]
fn flock_shared_release(_file: &fs::File) -> std::io::Result<()> {
    Ok(())
}

/// True when `error` is the baseline conflict produced by [`atomic_write`],
/// i.e. the file changed on disk since this process read it.
pub fn is_write_conflict(error: &str) -> bool {
    error.starts_with(WRITE_CONFLICT)
}

/// The file a conflict error names, for the message shown to the user.
pub fn conflict_path(error: &str) -> Option<&str> {
    let rest = error.strip_prefix(WRITE_CONFLICT)?;
    let (path, _) = rest.trim_start_matches(": ").split_once(" was ")?;
    (!path.is_empty()).then_some(path)
}

/* ------------------------------------------------------------------ */
/* baseline check                                                      */
/* ------------------------------------------------------------------ */

fn known_hash(path: &Path) -> Option<Option<u64>> {
    KNOWN_HASHES
        .lock()
        .ok()
        .and_then(|hashes| hashes.get(path).copied())
}

fn remember_hash(path: &Path, hash: Option<u64>) {
    if let Ok(mut hashes) = KNOWN_HASHES.lock() {
        hashes.insert(path.to_path_buf(), hash);
    }
}

fn forget_hash(path: &Path) {
    if let Ok(mut hashes) = KNOWN_HASHES.lock() {
        hashes.remove(path);
    }
}

fn disk_hash(path: &Path) -> Option<u64> {
    fs::read(path).ok().map(|bytes| content_hash(&bytes))
}

/// Records the baseline a later write is checked against.
///
/// Only the first read of a file in this process counts. A save re-reads its
/// file right before writing, and if that read moved the baseline, a change
/// made by another process in between would be adopted instead of reported.
fn note_read(path: &Path, bytes: Option<&[u8]>) {
    if known_hash(path).is_some() {
        return;
    }
    remember_hash(path, bytes.map(content_hash));
}

/// Drops the baselines under `root`, so the next reads become the reference.
///
/// Called when a workspace is reloaded from disk on purpose: after that the
/// in-memory copy is the disk, so nothing of ours can be lost by a write.
/// Scoped to one root so loading another workspace cannot widen the window.
pub(crate) fn reset_baselines(root: &Path) {
    if let Ok(mut hashes) = KNOWN_HASHES.lock() {
        hashes.retain(|path, _| !path.starts_with(root));
    }
}

/// Refuses to write when the file is no longer what this process last saw.
/// An unread file is written as-is: nothing of ours can be lost by it.
fn stale(path: &Path) -> bool {
    match known_hash(path) {
        // Never read here: there is no copy of ours to lose.
        None => false,
        Some(known) => known != disk_hash(path),
    }
}

fn conflict_error(path: &Path) -> String {
    format!(
        "{WRITE_CONFLICT}: {} was changed by another process since it was read",
        path.display()
    )
}

/// Refuses a write whose baseline moved, unless the caller forced it.
fn check_baseline(path: &Path) -> Result<(), String> {
    if !scope_is_forced() && stale(path) {
        return Err(conflict_error(path));
    }
    Ok(())
}

fn mark_write(path: &Path, bytes: &[u8]) {
    let now = now_ms();
    let Ok(mut writes) = SELF_WRITES.lock() else {
        return;
    };
    writes.retain(|_, (at, _)| now.saturating_sub(*at) < SELF_WRITE_WINDOW_MS);
    writes.insert(path.to_path_buf(), (now, content_hash(bytes)));
}

pub fn is_self_write(path: &Path) -> bool {
    let now = now_ms();
    let Ok(mut writes) = SELF_WRITES.lock() else {
        return false;
    };
    writes.retain(|_, (at, _)| now.saturating_sub(*at) < SELF_WRITE_WINDOW_MS);
    let Some((at, hash)) = writes.get(path) else {
        return false;
    };
    if now.saturating_sub(*at) >= SELF_WRITE_WINDOW_MS {
        return false;
    }
    fs::read(path)
        .map(|bytes| content_hash(&bytes) == *hash)
        .unwrap_or(false)
}

/* ------------------------------------------------------------------ */
/* lifecycle                                                           */
/* ------------------------------------------------------------------ */

pub fn init(state: &AppState) -> Result<(), String> {
    ensure_layout(state)?;
    let config = load_config(&state.root)?;
    state.set_config(config);
    Ok(())
}

fn ensure_layout(state: &AppState) -> Result<(), String> {
    let _guard = lock_fs(state)?;
    fs::create_dir_all(&state.root)
        .map_err(|e| format!("Failed to create data directory {}: {e}", state.root.display()))?;
    fs::create_dir_all(state.root.join("workspaces"))
        .map_err(|e| format!("Failed to create workspaces directory: {e}"))?;

    let readme = state.root.join("README.md");
    if !readme.exists() {
        atomic_write(&readme, README_CONTENT)?;
    }

    let config_path = config_path(&state.root);
    if !config_path.exists() {
        write_config_file(&state.root, &AppConfig::default())?;
    }
    Ok(())
}

pub fn bootstrap(state: &AppState) -> Result<Bootstrap, String> {
    ensure_layout(state)?;

    let (config, records) = {
        let _guard = lock_fs(state)?;
        let mut config = load_config(&state.root)?;
        let mut records = list_workspaces(&state.root)?;
        let mut config_dirty = false;
        if records.is_empty() {
            create_workspace_inner(state, "Playground", true, &mut config)?;
            records = list_workspaces(&state.root)?;
            config_dirty = true;
        }

        // A workspace left on the pre-merge layout would otherwise parse as an
        // empty tree; fail loudly at startup instead.
        for record in &records {
            check_legacy_layout(&record.dir)?;
        }

        // Older workspaces stored the active environment in workspace.yaml;
        // move it into the local config and drop it from the synced file.
        for record in &mut records {
            if config.ui.active_environment_ids.contains_key(&record.file.id) {
                continue;
            }
            if let Some(legacy) = record.file.active_environment_id.clone() {
                config
                    .ui
                    .active_environment_ids
                    .insert(record.file.id.clone(), legacy);
                record.file.active_environment_id = None;
                write_workspace_file(&record.dir, &record.file)?;
                config_dirty = true;
            }
        }

        // Workspaces created before colours were stored get one once, fixed
        // to their current rail position.
        for (index, record) in records.iter_mut().enumerate() {
            if !record.file.color.is_empty() {
                continue;
            }
            record.file.color = workspace_color(index);
            write_workspace_file(&record.dir, &record.file)?;
        }

        let active_is_valid = config
            .active_workspace_id
            .as_ref()
            .map(|id| records.iter().any(|record| &record.file.id == id))
            .unwrap_or(false);
        if !active_is_valid {
            config.active_workspace_id = records.first().map(|record| record.file.id.clone());
            config_dirty = true;
        }
        if config_dirty {
            write_config_file(&state.root, &config)?;
        }
        state.set_config(config.clone());
        (config, records)
    };

    crate::cookies::apply_session_policy(state);

    let active_workspace = match config.active_workspace_id.as_deref() {
        Some(id) => Some(load_workspace(state, id)?),
        None => None,
    };

    Ok(Bootstrap {
        root: state.root.display().to_string(),
        config,
        workspaces: records
            .iter()
            .map(|record| meta_with_config(record, &state.config()))
            .collect(),
        active_workspace,
        platform: std::env::consts::OS.to_string(),
        git_available: crate::git::available(),
    })
}

/* ------------------------------------------------------------------ */
/* config                                                              */
/* ------------------------------------------------------------------ */

pub fn patch_config(state: &AppState, patch: serde_json::Value) -> Result<AppConfig, String> {
    let config = {
        let _guard = lock_fs(state)?;
        let path = config_path(&state.root);
        let mut merged = default_config_value()?;
        if let Some(current) = read_yaml_opt::<serde_json::Value>(&path)? {
            deep_merge(&mut merged, current);
        }
        let mut patch = patch;
        // The frontend sends whole config snapshots; active environments are
        // owned by the environment commands, so ignore stale copies here.
        if let Some(ui) = patch.get_mut("ui").and_then(serde_json::Value::as_object_mut) {
            ui.remove("activeEnvironmentIds");
        }
        deep_merge(&mut merged, patch);
        let config: AppConfig = serde_json::from_value(merged.clone())
            .map_err(|e| format!("Invalid config patch: {e}"))?;
        write_yaml(&path, &merged)?;
        state.set_config(config.clone());
        config
    };
    Ok(config)
}

fn load_config(root: &Path) -> Result<AppConfig, String> {
    let mut merged = default_config_value()?;
    let path = config_path(root);
    if let Some(mut current) = read_yaml_opt::<serde_json::Value>(&path)? {
        // Older builds defaulted to a visible folder; migrate an untouched default in place.
        if current
            .pointer("/agent/skillsDir")
            .and_then(|value| value.as_str())
            == Some("~/agents/skills")
        {
            current["agent"]["skillsDir"] = serde_json::json!("~/.agents/skills");
            write_yaml(&path, &current)?;
        }
        deep_merge(&mut merged, current);
    }
    serde_json::from_value(merged).map_err(|e| format!("Invalid config.yaml: {e}"))
}

/// Write known config fields while keeping unknown top-level/nested keys
/// from the existing file for forward compatibility.
fn write_config_file(root: &Path, config: &AppConfig) -> Result<(), String> {
    let path = config_path(root);
    let mut value = read_yaml_opt::<serde_json::Value>(&path)?.unwrap_or_else(|| serde_json::json!({}));
    let known = serde_json::to_value(config)
        .map_err(|e| format!("Failed to serialize config: {e}"))?;
    deep_merge(&mut value, known);
    // Workspace-keyed maps must mirror the in-memory config so removed
    // entries disappear from disk instead of surviving the deep merge.
    if let Some(ui) = value.get_mut("ui").and_then(serde_json::Value::as_object_mut) {
        let active = serde_json::to_value(&config.ui.active_environment_ids)
            .map_err(|e| format!("Failed to serialize config: {e}"))?;
        ui.insert("activeEnvironmentIds".into(), active);
    }
    write_yaml(&path, &value)
}

fn config_path(root: &Path) -> PathBuf {
    root.join("config.yaml")
}

fn default_config_value() -> Result<serde_json::Value, String> {
    serde_json::to_value(AppConfig::default())
        .map_err(|e| format!("Failed to serialize default config: {e}"))
}

fn deep_merge(base: &mut serde_json::Value, patch: serde_json::Value) {
    match (base, patch) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(patch_map)) => {
            for (key, value) in patch_map {
                if let Some(slot) = base_map.get_mut(&key) {
                    deep_merge(slot, value);
                } else {
                    base_map.insert(key, value);
                }
            }
        }
        (slot, value) => *slot = value,
    }
}

/* ------------------------------------------------------------------ */
/* workspaces                                                          */
/* ------------------------------------------------------------------ */

pub fn create_workspace(state: &AppState, name: &str) -> Result<WorkspaceMeta, String> {
    let meta = {
        let _guard = lock_fs(state)?;
        let mut config = state.config();
        let meta = create_workspace_inner(state, name, false, &mut config)?;
        write_config_file(&state.root, &config)?;
        state.set_config(config);
        meta
    };
    Ok(meta)
}

fn create_workspace_inner(
    state: &AppState,
    raw_name: &str,
    with_examples: bool,
    config: &mut AppConfig,
) -> Result<WorkspaceMeta, String> {
    let name = normalize_name(raw_name, "Workspace");
    let workspaces_root = state.root.join("workspaces");
    fs::create_dir_all(&workspaces_root)
        .map_err(|e| format!("Failed to create workspaces directory: {e}"))?;

    let records = list_workspaces(&state.root)?;
    let order = records.iter().map(|record| record.file.order).max().unwrap_or(0) + 1;

    let dir = unique_path_except(&workspaces_root, &slugify(&name), "", None);
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create workspace {}: {e}", dir.display()))?;

    let env_id = seed_default_environment(&dir)?;
    let file = WorkspaceFile {
        id: new_id("ws_"),
        name,
        created_at: now_iso(),
        order,
        active_environment_id: None,
        hooks: Vec::new(),
        color: workspace_color(records.len()),
        mark: String::new(),
    };
    write_workspace_file(&dir, &file)?;
    config
        .ui
        .active_environment_ids
        .insert(file.id.clone(), env_id.clone());
    if with_examples {
        seed_examples(&dir)?;
    }
    Ok(workspace_meta(&dir, &file, Some(env_id)))
}

pub fn rename_workspace(
    state: &AppState,
    workspace_id: &str,
    name: &str,
) -> Result<WorkspaceMeta, String> {
    let meta = {
        let _guard = lock_fs(state)?;
        let record = find_workspace(state, workspace_id)?
            .ok_or_else(|| format!("Workspace not found: {workspace_id}"))?;
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Workspace name cannot be empty".into());
        }
        let new_name = trimmed.to_string();
        let parent = record
            .dir
            .parent()
            .ok_or_else(|| "Invalid workspace directory".to_string())?;
        let target = unique_path_except(parent, &slugify(&new_name), "", Some(&record.dir));
        if target != record.dir {
            fs::rename(&record.dir, &target)
                .map_err(|e| format!("Failed to rename workspace directory: {e}"))?;
        }
        let mut file = record.file;
        file.name = new_name;
        write_workspace_file(&target, &file)?;
        let active = active_environment_for(&state.config(), &file);
        workspace_meta(&target, &file, active)
    };
    Ok(meta)
}

pub fn delete_workspace(state: &AppState, workspace_id: &str) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let records = list_workspaces(&state.root)?;
        let record = records
            .iter()
            .find(|record| record.file.id == workspace_id)
            .ok_or_else(|| format!("Workspace not found: {workspace_id}"))?;
        if records.len() <= 1 {
            return Err("At least one workspace must be kept".into());
        }
        fs::remove_dir_all(&record.dir)
            .map_err(|e| format!("Failed to delete workspace: {e}"))?;
        crate::cookies::forget_workspace(state, workspace_id);

        let mut config = state.config();
        let mut changed = config.ui.active_environment_ids.remove(workspace_id).is_some();
        if config.active_workspace_id.as_deref() == Some(workspace_id) {
            config.active_workspace_id = records
                .iter()
                .find(|record| record.file.id != workspace_id)
                .map(|record| record.file.id.clone());
            changed = true;
        }
        if changed {
            write_config_file(&state.root, &config)?;
            state.set_config(config);
        }
    }
    Ok(())
}

pub fn move_workspace(state: &AppState, workspace_id: &str, index: i64) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let mut records = list_workspaces(&state.root)?;
        let current = records
            .iter()
            .position(|record| record.file.id == workspace_id)
            .ok_or_else(|| format!("Workspace not found: {workspace_id}"))?;
        let record = records.remove(current);
        let at = (index.max(0) as usize).min(records.len());
        records.insert(at, record);
        for (position, record) in records.iter_mut().enumerate() {
            let order = position as i64 + 1;
            if record.file.order == order {
                continue;
            }
            record.file.order = order;
            write_workspace_file(&record.dir, &record.file)?;
        }
    }
    Ok(())
}

pub fn set_active_workspace(
    state: &AppState,
    workspace_id: &str,
) -> Result<WorkspaceMeta, String> {
    let meta = {
        let _guard = lock_fs(state)?;
        let record = find_workspace(state, workspace_id)?
            .ok_or_else(|| format!("Workspace not found: {workspace_id}"))?;
        let mut config = state.config();
        config.active_workspace_id = Some(record.file.id.clone());
        let active = active_environment_for(&config, &record.file);
        write_config_file(&state.root, &config)?;
        state.set_config(config);
        workspace_meta(&record.dir, &record.file, active)
    };
    Ok(meta)
}

pub fn save_workspace_hooks(
    state: &AppState,
    input: SaveWorkspaceHooksInput,
) -> Result<Vec<Hook>, String> {
    let hooks = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, &input.workspace_id)?;
        let path = ws_dir.join("workspace.yaml");
        let mut file: WorkspaceFile =
            read_yaml_opt(&path)?.ok_or_else(|| format!("Missing {}", path.display()))?;
        file.hooks = normalize_hooks(input.hooks);
        write_yaml(&path, &file)?;
        file.hooks
    };
    Ok(hooks)
}

pub fn load_workspace(state: &AppState, workspace_id: &str) -> Result<WorkspaceData, String> {
    let record = find_workspace(state, workspace_id)?
        .ok_or_else(|| format!("Workspace not found: {workspace_id}"))?;
    reset_baselines(&record.dir);
    let config = state.config();
    let tree = scan_tree(&record.dir)?;
    let environments = load_environments(&record.dir)?;
    let history = read_history(&record.dir, history_limit(&config))?;
    let active = active_environment_for(&config, &record.file);
    Ok(WorkspaceData {
        workspace: workspace_meta(&record.dir, &record.file, active),
        tree,
        environments,
        history,
        hooks: record.file.hooks.clone(),
        data_dir: record.dir.display().to_string(),
    })
}

#[derive(Clone)]
pub(crate) struct WorkspaceRecord {
    pub(crate) dir: PathBuf,
    pub(crate) file: WorkspaceFile,
}

fn active_environment_for_ids(
    config: &AppConfig,
    workspace_id: &str,
    legacy: Option<&str>,
) -> Option<String> {
    config
        .ui
        .active_environment_ids
        .get(workspace_id)
        .cloned()
        .or_else(|| legacy.map(str::to_string))
}

fn active_environment_for(config: &AppConfig, file: &WorkspaceFile) -> Option<String> {
    active_environment_for_ids(config, &file.id, file.active_environment_id.as_deref())
}

fn meta_with_config(record: &WorkspaceRecord, config: &AppConfig) -> WorkspaceMeta {
    workspace_meta(
        &record.dir,
        &record.file,
        active_environment_for(config, &record.file),
    )
}

fn workspace_meta(
    dir: &Path,
    file: &WorkspaceFile,
    active_environment_id: Option<String>,
) -> WorkspaceMeta {
    WorkspaceMeta {
        id: file.id.clone(),
        name: file.name.clone(),
        slug: dir
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        created_at: file.created_at.clone(),
        active_environment_id,
        color: file.color.clone(),
        mark: file.mark.clone(),
    }
}

pub(crate) fn list_workspaces(root: &Path) -> Result<Vec<WorkspaceRecord>, String> {
    let workspaces_root = root.join("workspaces");
    let mut records = Vec::new();
    if !workspaces_root.exists() {
        return Ok(records);
    }
    let entries = fs::read_dir(&workspaces_root)
        .map_err(|e| format!("Failed to read {}: {e}", workspaces_root.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read workspaces: {e}"))?;
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let meta_path = dir.join("workspace.yaml");
        if !meta_path.is_file() {
            continue;
        }
        let mut file: WorkspaceFile = match read_yaml_opt(&meta_path)? {
            Some(file) => file,
            None => continue,
        };
        let slug = dir
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if file.id.trim().is_empty() {
            file.id = fallback_id("ws_", &slug);
        }
        if file.name.trim().is_empty() {
            file.name = slug.clone();
        }
        records.push(WorkspaceRecord { dir, file });
    }
    records.sort_by(|a, b| order_name_cmp(a.file.order, &a.file.name, b.file.order, &b.file.name));
    Ok(records)
}

fn find_workspace(state: &AppState, id: &str) -> Result<Option<WorkspaceRecord>, String> {
    Ok(list_workspaces(&state.root)?
        .into_iter()
        .find(|record| record.file.id == id))
}

/// `(workspace_id, directory)` for every workspace, used by startup tasks such
/// as the cookie session policy.
pub(crate) fn list_workspace_dirs(state: &AppState) -> Result<Vec<(String, PathBuf)>, String> {
    Ok(list_workspaces(&state.root)?
        .into_iter()
        .map(|record| (record.file.id.clone(), record.dir.clone()))
        .collect())
}

pub(crate) fn workspace_dir(state: &AppState, id: &str) -> Result<PathBuf, String> {
    find_workspace(state, id)?
        .map(|record| record.dir)
        .ok_or_else(|| format!("Workspace not found: {id}"))
}

fn write_workspace_file(dir: &Path, file: &WorkspaceFile) -> Result<(), String> {
    write_yaml(&dir.join("workspace.yaml"), file)
}

fn update_workspace_active(
    state: &AppState,
    workspace_id: &str,
    env_id: Option<&str>,
) -> Result<(), String> {
    let mut config = state.config();
    match env_id {
        Some(id) => {
            config
                .ui
                .active_environment_ids
                .insert(workspace_id.to_string(), id.to_string());
        }
        None => {
            config.ui.active_environment_ids.remove(workspace_id);
        }
    }
    write_config_file(&state.root, &config)?;
    state.set_config(config);
    Ok(())
}

/* ------------------------------------------------------------------ */
/* tree: read                                                          */
/* ------------------------------------------------------------------ */

/// Refuses a workspace that still has the pre-merge layout instead of reading
/// it as an empty tree: silently dropping the user's requests is worse than an
/// error that names the fix.
pub(crate) fn check_legacy_layout(ws_dir: &Path) -> Result<(), String> {
    let legacy_dir = ws_dir.join(LEGACY_COLLECTIONS_DIR);
    if legacy_dir.exists() {
        return Err(format!(
            "Workspace {} still uses the old layout ({}). Run scripts/migrate-tree-layout.mjs \
             once, then reopen the workspace.",
            workspace_label(ws_dir),
            legacy_dir.display()
        ));
    }
    let mut stack = vec![ws_dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() && path.file_name().is_some_and(|name| name == LEGACY_COLLECTION_META) {
                return Err(format!(
                    "Workspace {} still uses the old layout ({}). Run \
                     scripts/migrate-tree-layout.mjs once, then reopen the workspace.",
                    workspace_label(ws_dir),
                    path.display()
                ));
            }
            if path.is_dir() {
                stack.push(path);
            }
        }
    }
    Ok(())
}

fn workspace_label(ws_dir: &Path) -> String {
    ws_dir
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| ws_dir.display().to_string())
}

/// The root of a workspace is just another container: `tree/` is the directory
/// whose children are the root-level folders.
fn scan_tree(ws_dir: &Path) -> Result<Vec<TreeNode>, String> {
    check_legacy_layout(ws_dir)?;
    let mut nodes = Vec::new();
    let tree_dir = ws_dir.join(TREE_DIR);
    if tree_dir.exists() {
        for entry in scan_child_entries(ws_dir, &tree_dir)? {
            if let Some(node) = child_to_node(ws_dir, entry)? {
                nodes.push(node);
            }
        }
    }
    Ok(nodes)
}

fn scan_children(ws_dir: &Path, dir: &Path) -> Result<Vec<TreeNode>, String> {
    let mut nodes = Vec::new();
    for entry in scan_child_entries(ws_dir, dir)? {
        if let Some(node) = child_to_node(ws_dir, entry)? {
            nodes.push(node);
        }
    }
    Ok(nodes)
}

fn child_to_node(ws_dir: &Path, entry: ChildEntry) -> Result<Option<TreeNode>, String> {
    Ok(Some(match entry {
        ChildEntry::Folder { path, file } => {
            let children = scan_children(ws_dir, &path)?;
            TreeNode::Folder(FolderNode {
                id: file.id,
                name: file.name,
                description: file.description,
                order: file.order,
                rel_path: relative_path(ws_dir, &path),
                children,
            })
        }
        ChildEntry::Request { path, file } => TreeNode::Request(request_node(
            file,
            relative_path(ws_dir, &path),
        )),
        ChildEntry::Flow { path, file } => {
            TreeNode::Flow(flow_node(file, relative_path(ws_dir, &path)))
        }
    }))
}

#[allow(clippy::large_enum_variant)]
enum ChildEntry {
    Folder { path: PathBuf, file: ContainerFile },
    Request { path: PathBuf, file: RequestFile },
    Flow { path: PathBuf, file: FlowFile },
}

impl ChildEntry {
    fn path(&self) -> &Path {
        match self {
            ChildEntry::Folder { path, .. }
            | ChildEntry::Request { path, .. }
            | ChildEntry::Flow { path, .. } => path,
        }
    }

    fn order(&self) -> i64 {
        match self {
            ChildEntry::Folder { file, .. } => file.order,
            ChildEntry::Request { file, .. } => file.order,
            ChildEntry::Flow { file, .. } => file.order,
        }
    }

    fn name(&self) -> &str {
        match self {
            ChildEntry::Folder { file, .. } => &file.name,
            ChildEntry::Request { file, .. } => &file.name,
            ChildEntry::Flow { file, .. } => &file.name,
        }
    }
}

fn scan_child_entries(ws_dir: &Path, dir: &Path) -> Result<Vec<ChildEntry>, String> {
    let mut entries = Vec::new();
    if !dir.exists() {
        return Ok(entries);
    }
    let dir_entries = fs::read_dir(dir).map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
    for entry in dir_entries {
        let entry = entry.map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
        let path = entry.path();
        if path.is_dir() {
            if path.join(FOLDER_META).is_file() {
                let file = read_container(&path, ws_dir)?;
                entries.push(ChildEntry::Folder { path, file });
            }
        } else if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
            if name.ends_with(REQUEST_SUFFIX) {
                let file = read_request(&path, ws_dir)?;
                entries.push(ChildEntry::Request { path, file });
            } else if name.ends_with(FLOW_SUFFIX) {
                let file = read_flow(&path, ws_dir)?;
                entries.push(ChildEntry::Flow { path, file });
            }
        }
    }
    entries.sort_by(|a, b| order_name_cmp(a.order(), a.name(), b.order(), b.name()));
    Ok(entries)
}

fn read_container(dir: &Path, ws_dir: &Path) -> Result<ContainerFile, String> {
    let path = dir.join(FOLDER_META);
    let mut file: ContainerFile = read_yaml_or_default(&path)?;
    if file.id.trim().is_empty() {
        file.id = fallback_id("dir_", &relative_path(ws_dir, dir));
    }
    if file.name.trim().is_empty() {
        file.name = dir
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Untitled folder".into());
    }
    Ok(file)
}

fn read_request(path: &Path, ws_dir: &Path) -> Result<RequestFile, String> {
    let mut file: RequestFile = read_yaml_or_default(path)?;
    if file.id.trim().is_empty() {
        file.id = fallback_id("req_", &relative_path(ws_dir, path));
    }
    if file.name.trim().is_empty() {
        file.name = request_name_from_path(path);
    }
    Ok(normalize_request(file))
}

fn request_name_from_path(path: &Path) -> String {
    let stem = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.trim_end_matches(REQUEST_SUFFIX))
        .filter(|stem| !stem.is_empty())
        .unwrap_or("Untitled request");
    stem.replace('-', " ")
}

fn request_node(file: RequestFile, rel_path: String) -> RequestNode {
    RequestNode {
        id: file.id,
        name: file.name,
        method: file.method,
        url: file.url,
        params: file.params,
        headers: file.headers,
        body: file.body,
        auth: file.auth,
        docs: file.docs,
        hooks: file.hooks,
        assertions: file.assertions,
        disabled_global_hook_ids: file.disabled_global_hook_ids,
        use_cookie_jar: file.use_cookie_jar,
        timeout_ms: file.timeout_ms,
        order: file.order,
        created_at: file.created_at,
        rel_path,
    }
}

fn read_flow(path: &Path, ws_dir: &Path) -> Result<FlowFile, String> {
    let mut file: FlowFile = read_yaml_or_default(path)?;
    if file.id.trim().is_empty() {
        file.id = fallback_id("flow_", &relative_path(ws_dir, path));
    }
    if file.name.trim().is_empty() {
        let stem = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.trim_end_matches(FLOW_SUFFIX))
            .filter(|stem| !stem.is_empty())
            .unwrap_or("Untitled flow");
        file.name = stem.replace('-', " ");
    }
    Ok(file)
}

fn flow_node(file: FlowFile, rel_path: String) -> FlowNode {
    FlowNode {
        id: file.id,
        name: file.name,
        steps: file.steps,
        order: file.order,
        created_at: file.created_at,
        rel_path,
    }
}

fn order_name_cmp(a_order: i64, a_name: &str, b_order: i64, b_name: &str) -> std::cmp::Ordering {
    a_order
        .cmp(&b_order)
        .then_with(|| case_insensitive_cmp(a_name, b_name))
        .then_with(|| a_name.cmp(b_name))
}

/// Case-insensitive comparison without allocating lowercased copies; sorting
/// the tree runs this O(n log n) times on every scan.
fn case_insensitive_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.chars()
        .flat_map(char::to_lowercase)
        .cmp(b.chars().flat_map(char::to_lowercase))
}

fn node_order(node: &TreeNode) -> i64 {
    match node {
        TreeNode::Folder(node) => node.order,
        TreeNode::Request(node) => node.order,
        TreeNode::Flow(node) => node.order,
    }
}

fn node_name(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder(node) => &node.name,
        TreeNode::Request(node) => &node.name,
        TreeNode::Flow(node) => &node.name,
    }
}

fn node_rel_path(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder(node) => &node.rel_path,
        TreeNode::Request(node) => &node.rel_path,
        TreeNode::Flow(node) => &node.rel_path,
    }
}

fn find_in_tree<'a>(tree: &'a [TreeNode], id: &str) -> Option<&'a TreeNode> {
    for node in tree {
        let matches = match node {
            TreeNode::Folder(node) => node.id == id,
            TreeNode::Request(node) => node.id == id,
            TreeNode::Flow(node) => node.id == id,
        };
        if matches {
            return Some(node);
        }
        let children = match node {
            TreeNode::Folder(node) => &node.children,
            TreeNode::Request(_) | TreeNode::Flow(_) => continue,
        };
        if let Some(found) = find_in_tree(children, id) {
            return Some(found);
        }
    }
    None
}

/* ------------------------------------------------------------------ */
/* tree: mutation                                                      */
/* ------------------------------------------------------------------ */

pub fn create_node(state: &AppState, input: CreateNodeInput) -> Result<TreeNode, String> {
    let _guard = lock_fs(state)?;
    create_node_inner(state, input)
}

fn create_node_inner(state: &AppState, input: CreateNodeInput) -> Result<TreeNode, String> {
    let ws_dir = workspace_dir(state, &input.workspace_id)?;
    let tree = scan_tree(&ws_dir)?;
    let now = now_iso();

    match input.node_type.to_lowercase().as_str() {
        "folder" | "request" | "flow" => {
            // No parent means the workspace root, which is a container too.
            let (parent_dir, parent_order) = match input.parent_id.as_deref() {
                None => (
                    ws_dir.join(TREE_DIR),
                    tree.iter().map(node_order).max().unwrap_or(0),
                ),
                Some(parent_id) => {
                    let parent = find_in_tree(&tree, parent_id)
                        .ok_or_else(|| format!("Parent not found: {parent_id}"))?;
                    match parent {
                        TreeNode::Folder(node) => (
                            ws_dir.join(&node.rel_path),
                            node.children.iter().map(node_order).max().unwrap_or(0),
                        ),
                        TreeNode::Request(_) | TreeNode::Flow(_) => {
                            return Err("Requests and flows cannot contain other nodes".into())
                        }
                    }
                }
            };

            if input.node_type.eq_ignore_ascii_case("folder") {
                let name = normalize_name(&input.name, "New folder");
                fs::create_dir_all(&parent_dir)
                    .map_err(|e| format!("Failed to create {}: {e}", parent_dir.display()))?;
                let path = unique_path_except(&parent_dir, &slugify(&name), "", None);
                fs::create_dir_all(&path)
                    .map_err(|e| format!("Failed to create folder: {e}"))?;
                let file = ContainerFile {
                    id: new_id("dir_"),
                    name,
                    description: String::new(),
                    order: parent_order + 1,
                    created_at: now,
                };
                write_yaml(&path.join(FOLDER_META), &file)?;
                Ok(TreeNode::Folder(FolderNode {
                    id: file.id,
                    name: file.name,
                    description: file.description,
                    order: file.order,
                    rel_path: relative_path(&ws_dir, &path),
                    children: Vec::new(),
                }))
            } else if input.node_type.eq_ignore_ascii_case("flow") {
                let name = normalize_name(&input.name, "New flow");
                let path = unique_path_except(&parent_dir, &slugify(&name), FLOW_SUFFIX, None);
                let file = FlowFile {
                    id: new_id("flow_"),
                    name,
                    steps: Vec::new(),
                    order: parent_order + 1,
                    created_at: now.clone(),
                };
                write_yaml(&path, &file)?;
                Ok(TreeNode::Flow(flow_node(
                    file,
                    relative_path(&ws_dir, &path),
                )))
            } else {
                let name = normalize_name(&input.name, "New request");
                let path = unique_path_except(&parent_dir, &slugify(&name), REQUEST_SUFFIX, None);
                let file = RequestFile {
                    id: new_id("req_"),
                    name,
                    method: "GET".into(),
                    url: String::new(),
                    params: Vec::new(),
                    headers: Vec::new(),
                    body: default_body(),
                    auth: default_auth(),
                    docs: String::new(),
                    hooks: Vec::new(),
                    assertions: Vec::new(),
                    disabled_global_hook_ids: Vec::new(),
                    use_cookie_jar: true,
                    timeout_ms: None,
                    order: parent_order + 1,
                    created_at: now.clone(),
                };
                write_yaml(&path, &file)?;
                Ok(TreeNode::Request(request_node(
                    file,
                    relative_path(&ws_dir, &path),
                )))
            }
        }
        other => Err(format!("Unknown node type: {other}")),
    }
}

pub fn duplicate_request(
    state: &AppState,
    workspace_id: &str,
    request_id: &str,
    name: &str,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        duplicate_request_inner(&ws_dir, request_id, name)?
    };
    Ok(node)
}

fn duplicate_request_inner(
    ws_dir: &Path,
    request_id: &str,
    name: &str,
) -> Result<TreeNode, String> {
    let tree = scan_tree(ws_dir)?;
    let source = find_in_tree(&tree, request_id)
        .ok_or_else(|| format!("Request not found: {request_id}"))?;
    let TreeNode::Request(source) = source else {
        return Err("Only requests can be duplicated".into());
    };
    let source_path = ws_dir.join(&source.rel_path);
    let parent_dir = source_path
        .parent()
        .ok_or_else(|| "Invalid request path".to_string())?;
    let entries = scan_child_entries(ws_dir, parent_dir)?;
    let source_index = entries
        .iter()
        .position(|entry| entry.path() == source_path)
        .ok_or_else(|| format!("Request not found: {request_id}"))?;

    let mut file = read_request(&source_path, ws_dir)?;
    file.id = new_id("req_");
    file.name = normalize_name(name, &format!("{} copy", file.name));
    file.order = source.order;
    file.created_at = now_iso();
    let target = unique_path_except(parent_dir, &slugify(&file.name), REQUEST_SUFFIX, None);
    write_yaml(&target, &file)?;
    reorder_children(ws_dir, parent_dir, Some(&target), Some(source_index as i64 + 1))?;

    let file = read_request(&target, ws_dir)?;
    Ok(TreeNode::Request(request_node(
        file,
        relative_path(ws_dir, &target),
    )))
}

pub fn duplicate_flow(
    state: &AppState,
    workspace_id: &str,
    flow_id: &str,
    name: &str,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        duplicate_flow_inner(&ws_dir, flow_id, name)?
    };
    Ok(node)
}

fn duplicate_flow_inner(
    ws_dir: &Path,
    flow_id: &str,
    name: &str,
) -> Result<TreeNode, String> {
    let tree = scan_tree(ws_dir)?;
    let source = find_in_tree(&tree, flow_id)
        .ok_or_else(|| format!("Flow not found: {flow_id}"))?;
    let TreeNode::Flow(source) = source else {
        return Err("Only flows can be duplicated".into());
    };
    let source_path = ws_dir.join(&source.rel_path);
    let parent_dir = source_path
        .parent()
        .ok_or_else(|| "Invalid flow path".to_string())?;
    let entries = scan_child_entries(ws_dir, parent_dir)?;
    let source_index = entries
        .iter()
        .position(|entry| entry.path() == source_path)
        .ok_or_else(|| format!("Flow not found: {flow_id}"))?;

    let mut file = read_flow(&source_path, ws_dir)?;
    file.id = new_id("flow_");
    file.name = normalize_name(name, &format!("{} copy", file.name));
    file.order = source.order;
    file.created_at = now_iso();
    let target = unique_path_except(parent_dir, &slugify(&file.name), FLOW_SUFFIX, None);
    write_yaml(&target, &file)?;
    reorder_children(ws_dir, parent_dir, Some(&target), Some(source_index as i64 + 1))?;

    let file = read_flow(&target, ws_dir)?;
    Ok(TreeNode::Flow(flow_node(file, relative_path(ws_dir, &target))))
}

/// One node of an imported tree. Requests carry their content inline so the
/// whole import can be written with a single tree scan.
pub struct ImportBatchNode {
    pub name: String,
    pub request: Option<ImportBatchRequest>,
    pub children: Vec<ImportBatchNode>,
}

pub struct ImportBatchRequest {
    pub method: String,
    pub url: String,
    pub params: Vec<KeyValue>,
    pub headers: Vec<KeyValue>,
    pub body: RequestBody,
    pub auth: AuthConfig,
    pub docs: String,
}

/// An import always creates one new root-level folder; there is no merge mode,
/// so re-importing the same project twice leaves two folders.
pub fn import_batch(
    state: &AppState,
    workspace_id: &str,
    folder_name: &str,
    nodes: &[ImportBatchNode],
) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        import_batch_inner(&ws_dir, folder_name, nodes)?;
    }
    Ok(())
}

fn import_batch_inner(
    ws_dir: &Path,
    folder_name: &str,
    nodes: &[ImportBatchNode],
) -> Result<(), String> {
    let tree = scan_tree(ws_dir)?;
    let tree_dir = ws_dir.join(TREE_DIR);
    fs::create_dir_all(&tree_dir)
        .map_err(|e| format!("Failed to create {}: {e}", tree_dir.display()))?;
    let mut used_names: Vec<String> = tree.iter().map(|node| node_name(node).to_string()).collect();
    let name = unique_display_name(
        &normalize_name(folder_name, "Imported folder"),
        &mut used_names,
    );
    let path = unique_path_except(&tree_dir, &slugify(&name), "", None);
    fs::create_dir_all(&path).map_err(|e| format!("Failed to create folder: {e}"))?;
    let now = now_iso();
    let file = ContainerFile {
        id: new_id("dir_"),
        name,
        description: String::new(),
        order: tree.iter().map(node_order).max().unwrap_or(0) + 1,
        created_at: now.clone(),
    };
    write_yaml(&path.join(FOLDER_META), &file)?;
    write_import_nodes(&path, nodes, &now)
}

fn write_container(
    parent_dir: &Path,
    name: &str,
    order: i64,
    now: &str,
) -> Result<PathBuf, String> {
    let mut used_names: Vec<String> = std::fs::read_dir(parent_dir)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|entry| {
                    let path = entry.path();
                    if !path.is_dir() || !path.join(FOLDER_META).is_file() {
                        return None;
                    }
                    read_yaml_opt::<ContainerFile>(&path.join(FOLDER_META))
                        .ok()
                        .flatten()
                        .map(|file| file.name)
                })
                .collect()
        })
        .unwrap_or_default();
    let name = unique_display_name(&normalize_name(name, "Imported folder"), &mut used_names);
    let path = unique_path_except(parent_dir, &slugify(&name), "", None);
    fs::create_dir_all(&path).map_err(|e| format!("Failed to create folder: {e}"))?;
    write_yaml(
        &path.join(FOLDER_META),
        &ContainerFile {
            id: new_id("dir_"),
            name,
            description: String::new(),
            order,
            created_at: now.to_string(),
        },
    )?;
    Ok(path)
}

fn write_import_nodes(
    parent_dir: &Path,
    nodes: &[ImportBatchNode],
    now: &str,
) -> Result<(), String> {
    let mut used_names: Vec<String> = Vec::new();
    for (index, node) in nodes.iter().enumerate() {
        let order = index as i64 + 1;
        match &node.request {
            Some(request) => {
                let name = unique_display_name(
                    &normalize_name(&node.name, "Imported request"),
                    &mut used_names,
                );
                let path =
                    unique_path_except(parent_dir, &slugify(&name), REQUEST_SUFFIX, None);
                let file = normalize_request(RequestFile {
                    id: new_id("req_"),
                    name,
                    method: request.method.clone(),
                    url: request.url.clone(),
                    params: request.params.clone(),
                    headers: request.headers.clone(),
                    body: request.body.clone(),
                    auth: request.auth.clone(),
                    docs: request.docs.clone(),
                    hooks: Vec::new(),
                    assertions: Vec::new(),
                    disabled_global_hook_ids: Vec::new(),
                    use_cookie_jar: true,
                    timeout_ms: None,
                    order,
                    created_at: now.to_string(),
                });
                write_yaml(&path, &file)?;
            }
            None => {
                let path = write_container(parent_dir, &node.name, order, now)?;
                write_import_nodes(&path, &node.children, now)?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
pub fn update_request(
    state: &AppState,
    workspace_id: &str,
    request_id: &str,
    patch: RequestPatch,
) -> Result<TreeNode, String> {
    update_request_with_hint(state, workspace_id, request_id, None, patch)
}

/// Saves one request. `rel_path` is the caller's last-known location for the
/// request; when it still matches, the workspace does not need to be scanned.
pub fn update_request_with_hint(
    state: &AppState,
    workspace_id: &str,
    request_id: &str,
    rel_path: Option<&str>,
    patch: RequestPatch,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        update_request_inner(&ws_dir, request_id, rel_path, RequestEdit::Patch(patch))?
    };
    Ok(node)
}

/// Applies a [`RequestOps`] edit under the same lock and baseline check as a
/// full patch. Only the named lists change; an ops failure writes nothing.
pub fn update_request_ops_with_hint(
    state: &AppState,
    workspace_id: &str,
    request_id: &str,
    rel_path: Option<&str>,
    ops: RequestOps,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        update_request_inner(&ws_dir, request_id, rel_path, RequestEdit::Ops(ops))?
    };
    Ok(node)
}

enum RequestEdit {
    Patch(RequestPatch),
    Ops(RequestOps),
}

fn hinted_request_file(
    ws_dir: &Path,
    request_id: &str,
    rel_path: &str,
) -> Option<(PathBuf, RequestFile)> {
    let relative = Path::new(rel_path);
    if relative
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return None;
    }
    let path = ws_dir.join(relative);
    if !path.starts_with(ws_dir) || !path.is_file() {
        return None;
    }
    let file: RequestFile = read_yaml_opt(&path).ok().flatten()?;
    (file.id == request_id).then_some((path, file))
}

/// Old files still carry a committed `updatedAt` field. When an edit reverts a
/// request to its committed content, keep the committed text verbatim so Git
/// stays clean instead of reporting only that field's removal.
fn committed_request_text(ws_dir: &Path, rel_path: &str, file: &RequestFile) -> Option<String> {
    let head_text = crate::git::head_file(ws_dir, rel_path)?;
    let mut committed: serde_yaml::Value = serde_yaml::from_str(&head_text).ok()?;
    committed
        .as_mapping_mut()?
        .remove(serde_yaml::Value::String("updatedAt".into()));
    let serialized = serde_yaml::to_string(file).ok()?;
    let candidate: serde_yaml::Value = serde_yaml::from_str(&serialized).ok()?;
    (candidate == committed).then_some(head_text)
}

fn update_request_inner(
    ws_dir: &Path,
    request_id: &str,
    rel_path: Option<&str>,
    edit: RequestEdit,
) -> Result<TreeNode, String> {
    let (old_path, mut file) = match rel_path
        .and_then(|rel_path| hinted_request_file(ws_dir, request_id, rel_path))
    {
        Some(found) => found,
        None => {
            let tree = scan_tree(ws_dir)?;
            let node = find_in_tree(&tree, request_id)
                .ok_or_else(|| format!("Request not found: {request_id}"))?;
            let rel_path = match node {
                TreeNode::Request(node) => node.rel_path.clone(),
                _ => return Err("Node is not a request".into()),
            };
            let path = ws_dir.join(&rel_path);
            let file = read_yaml_or_default(&path)?;
            (path, file)
        }
    };
    if file.id.trim().is_empty() {
        file.id = request_id.to_string();
    }

    match edit {
        RequestEdit::Patch(patch) => apply_request_patch(&mut file, patch),
        RequestEdit::Ops(ops) => apply_request_ops(&mut file, &ops)?,
    }

    file = normalize_request(file);

    let parent = old_path
        .parent()
        .ok_or_else(|| "Invalid request path".to_string())?;
    let target = unique_path_except(parent, &slugify(&file.name), REQUEST_SUFFIX, Some(&old_path));
    let serialized = serde_yaml::to_string(&file)
        .map_err(|e| format!("Failed to serialize {}: {e}", target.display()))?;
    // Avoid rewriting identical content when a save is a no-op.
    let unchanged = target == old_path
        && fs::read_to_string(&old_path)
            .map(|current| current == serialized)
            .unwrap_or(false);
    if !unchanged {
        let rel = relative_path(ws_dir, &target);
        let next_text = committed_request_text(ws_dir, &rel, &file).unwrap_or(serialized);
        if target != old_path {
            // A rename writes a path this process has no baseline for. The file
            // being replaced is the one whose baseline we hold, so it is checked
            // here instead.
            check_baseline(&old_path)?;
        }
        write_file(&target, &next_text, !scope_is_forced())?;
        if target != old_path {
            remove_file(&old_path)?;
        }
    }

    Ok(TreeNode::Request(request_node(
        file,
        relative_path(ws_dir, &target),
    )))
}

fn apply_request_patch(file: &mut RequestFile, patch: RequestPatch) {
    if let Some(name) = patch.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            file.name = trimmed.to_string();
        }
    }
    if let Some(method) = patch.method {
        file.method = method;
    }
    if let Some(url) = patch.url {
        file.url = url;
    }
    if let Some(params) = patch.params {
        file.params = params;
    }
    if let Some(headers) = patch.headers {
        file.headers = headers;
    }
    if let Some(body) = patch.body {
        file.body = body;
    }
    if let Some(auth) = patch.auth {
        file.auth = auth;
    }
    if let Some(docs) = patch.docs {
        file.docs = docs;
    }
    if let Some(hooks) = patch.hooks {
        file.hooks = normalize_hooks(hooks);
    }
    if let Some(assertions) = patch.assertions {
        file.assertions = normalize_assertions(assertions);
    }
    if let Some(ids) = patch.disabled_global_hook_ids {
        file.disabled_global_hook_ids = ids;
    }
    if let Some(use_cookie_jar) = patch.use_cookie_jar {
        file.use_cookie_jar = use_cookie_jar;
    }
    if let Some(timeout_ms) = patch.timeout_ms {
        file.timeout_ms = timeout_ms;
    }
}

fn ops_invalid(message: impl std::fmt::Display) -> String {
    format!("{OPS_INVALID}{message}")
}

fn apply_request_ops(file: &mut RequestFile, ops: &RequestOps) -> Result<(), String> {
    if ops.params.is_none() && ops.headers.is_none() && ops.assertions.is_none() {
        return Err(ops_invalid("nothing to change: name params, headers or assertions"));
    }
    if let Some(params) = &ops.params {
        apply_key_value_ops(&mut file.params, params, "param", false)?;
    }
    if let Some(headers) = &ops.headers {
        apply_key_value_ops(&mut file.headers, headers, "header", true)?;
    }
    if let Some(assertions) = &ops.assertions {
        apply_assertion_ops(&mut file.assertions, assertions)?;
    }
    Ok(())
}

/// Header names are compared case-insensitively (HTTP), params exactly.
/// Removing a key that is not there is an error so a typo does not pass as a
/// no-op; removing a key that appears several times removes every copy.
fn apply_key_value_ops(
    list: &mut Vec<KeyValue>,
    ops: &KeyValueOps,
    noun: &str,
    case_insensitive: bool,
) -> Result<(), String> {
    let same = |left: &str, right: &str| {
        if case_insensitive {
            left.eq_ignore_ascii_case(right)
        } else {
            left == right
        }
    };
    for key in &ops.remove {
        if key.trim().is_empty() {
            return Err(ops_invalid(format!("{noun}s.remove: empty key")));
        }
        if !list.iter().any(|item| same(&item.key, key)) {
            return Err(ops_invalid(format!("{noun}s.remove: no {noun} named `{key}`")));
        }
    }
    for key in &ops.remove {
        list.retain(|item| !same(&item.key, key));
    }
    for entry in &ops.append {
        if entry.key.trim().is_empty() {
            return Err(ops_invalid(format!("{noun}s.append: empty key")));
        }
        if list.iter().any(|item| same(&item.key, &entry.key)) {
            return Err(ops_invalid(format!(
                "{noun}s.append: `{}` already exists; remove it first",
                entry.key
            )));
        }
        list.push(entry.clone());
    }
    Ok(())
}

fn apply_assertion_ops(assertions: &mut Vec<Assertion>, ops: &AssertionOps) -> Result<(), String> {
    if ops.replace.is_empty() {
        return Err(ops_invalid("assertions.replace is empty"));
    }
    for replace in &ops.replace {
        let predicate = &replace.matches;
        if predicate.id.is_none()
            && predicate.name.is_none()
            && predicate.expression.is_none()
            && predicate.operator.is_none()
        {
            return Err(ops_invalid(
                "assertions.replace: match needs at least one of id, name, expression, operator",
            ));
        }
        let hits: Vec<usize> = assertions
            .iter()
            .enumerate()
            .filter(|(_, assertion)| assertion_matches(assertion, predicate))
            .map(|(index, _)| index)
            .collect();
        let [index] = hits.as_slice() else {
            return Err(format!(
                "{OPS_NO_MATCH}assertions.replace: {} assertions match {}; expected exactly 1",
                hits.len(),
                describe_match(predicate)
            ));
        };
        apply_assertion_change(&mut assertions[*index], &replace.change);
    }
    Ok(())
}

fn assertion_matches(assertion: &Assertion, predicate: &AssertionMatch) -> bool {
    let field = |expected: &Option<String>, actual: &str| {
        expected.as_deref().map_or(true, |value| value == actual)
    };
    field(&predicate.id, &assertion.id)
        && field(&predicate.name, &assertion.name)
        && field(&predicate.expression, &assertion.expression)
        && field(&predicate.operator, &assertion.operator)
}

fn describe_match(predicate: &AssertionMatch) -> String {
    let mut parts = Vec::new();
    if let Some(value) = &predicate.id {
        parts.push(format!("id={value:?}"));
    }
    if let Some(value) = &predicate.name {
        parts.push(format!("name={value:?}"));
    }
    if let Some(value) = &predicate.expression {
        parts.push(format!("expression={value:?}"));
    }
    if let Some(value) = &predicate.operator {
        parts.push(format!("operator={value:?}"));
    }
    parts.join(", ")
}

/// Partial: only the fields the caller names change, so replacing one
/// `expected` value does not need the rest of the assertion echoed back.
/// Runs an ops edit over a JSON request body, for the golden fixtures in
/// `parity.rs`; no file is touched.
#[cfg(test)]
pub(crate) fn apply_ops_json(
    request: &serde_json::Value,
    ops: RequestOps,
) -> Result<serde_json::Value, String> {
    let mut file: RequestFile = serde_json::from_value(request.clone())
        .map_err(|e| format!("invalid request fixture: {e}"))?;
    apply_request_ops(&mut file, &ops)?;
    serde_json::to_value(&file).map_err(|e| e.to_string())
}

fn apply_assertion_change(assertion: &mut Assertion, change: &AssertionChange) {
    if let Some(name) = &change.name {
        assertion.name = name.clone();
    }
    if let Some(enabled) = change.enabled {
        assertion.enabled = enabled;
    }
    if let Some(expression) = &change.expression {
        assertion.expression = expression.clone();
    }
    if let Some(operator) = &change.operator {
        assertion.operator = operator.clone();
    }
    if let Some(expected) = &change.expected {
        assertion.expected = expected.clone();
    }
}

pub fn update_flow(
    state: &AppState,
    workspace_id: &str,
    flow_id: &str,
    patch: FlowPatch,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        update_flow_inner(&ws_dir, flow_id, patch)?
    };
    Ok(node)
}

fn update_flow_inner(ws_dir: &Path, flow_id: &str, patch: FlowPatch) -> Result<TreeNode, String> {
    let tree = scan_tree(ws_dir)?;
    let node = find_in_tree(&tree, flow_id)
        .ok_or_else(|| format!("Flow not found: {flow_id}"))?;
    let TreeNode::Flow(flow) = node else {
        return Err("Node is not a flow".into());
    };
    let old_path = ws_dir.join(&flow.rel_path);
    let mut file = read_flow(&old_path, ws_dir)?;
    if let Some(name) = patch.name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            file.name = trimmed.to_string();
        }
    }
    if let Some(steps) = patch.steps {
        file.steps = steps
            .into_iter()
            .filter(|step| !step.request_id.trim().is_empty())
            .collect();
    }
    let parent = old_path
        .parent()
        .ok_or_else(|| "Invalid flow path".to_string())?;
    let target = unique_path_except(parent, &slugify(&file.name), FLOW_SUFFIX, Some(&old_path));
    if target != old_path {
        // A rename writes a path this process has no baseline for.
        check_baseline(&old_path)?;
    }
    write_yaml(&target, &file)?;
    if target != old_path {
        remove_file(&old_path)?;
    }
    Ok(TreeNode::Flow(flow_node(
        file,
        relative_path(ws_dir, &target),
    )))
}

pub fn rename_node(
    state: &AppState,
    workspace_id: &str,
    node_id: &str,
    name: &str,
) -> Result<TreeNode, String> {
    let node = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        rename_node_inner(&ws_dir, node_id, name)?
    };
    Ok(node)
}

fn rename_node_inner(ws_dir: &Path, node_id: &str, name: &str) -> Result<TreeNode, String> {
    let tree = scan_tree(ws_dir)?;
    let existing = find_in_tree(&tree, node_id)
        .cloned()
        .ok_or_else(|| format!("Node not found: {node_id}"))?;

    match existing {
        TreeNode::Request(_) => {
            let patch = RequestPatch {
                name: Some(name.to_string()),
                ..Default::default()
            };
            update_request_inner(ws_dir, node_id, None, RequestEdit::Patch(patch))
        }
        TreeNode::Flow(_) => {
            let patch = FlowPatch {
                name: Some(name.to_string()),
                ..Default::default()
            };
            update_flow_inner(ws_dir, node_id, patch)
        }
        TreeNode::Folder(folder) => {
            let path = ws_dir.join(&folder.rel_path);
            let mut file = read_container(&path, ws_dir)?;
            let fallback = file.name.clone();
            file.name = normalize_name(name, &fallback);
            let parent = path
                .parent()
                .ok_or_else(|| "Invalid folder path".to_string())?;
            let target = unique_path_except(parent, &slugify(&file.name), "", Some(&path));
            if target != path {
                fs::rename(&path, &target)
                    .map_err(|e| format!("Failed to rename folder: {e}"))?;
            }
            write_yaml(&target.join(FOLDER_META), &file)?;
            let children = scan_children(ws_dir, &target)?;
            Ok(TreeNode::Folder(FolderNode {
                id: file.id,
                name: file.name,
                description: file.description,
                order: file.order,
                rel_path: relative_path(ws_dir, &target),
                children,
            }))
        }
    }
}

pub fn delete_node(state: &AppState, workspace_id: &str, node_id: &str) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        let tree = scan_tree(&ws_dir)?;
        let node = find_in_tree(&tree, node_id)
            .cloned()
            .ok_or_else(|| format!("Node not found: {node_id}"))?;
        let path = ws_dir.join(node_rel_path(&node));
        match node {
            TreeNode::Folder(_) => {
                fs::remove_dir_all(&path)
                    .map_err(|e| format!("Failed to delete node: {e}"))?;
            }
            TreeNode::Request(_) | TreeNode::Flow(_) => remove_file(&path)?,
        }
    }
    Ok(())
}

pub fn move_node(state: &AppState, input: MoveNodeInput) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        move_node_inner(state, input)?;
    }
    Ok(())
}

fn move_node_inner(state: &AppState, input: MoveNodeInput) -> Result<(), String> {
    let ws_dir = workspace_dir(state, &input.workspace_id)?;
    let tree = scan_tree(&ws_dir)?;
    let node = find_in_tree(&tree, &input.node_id)
        .cloned()
        .ok_or_else(|| format!("Node not found: {}", input.node_id))?;
    let node_path = ws_dir.join(node_rel_path(&node));

    // A missing parent means the workspace root, which is a container itself.
    let parent_dir = match input.parent_id.as_deref() {
        None => ws_dir.join(TREE_DIR),
        Some(parent_id) => {
            let parent = find_in_tree(&tree, parent_id)
                .ok_or_else(|| format!("Parent not found: {parent_id}"))?;
            match parent {
                TreeNode::Folder(node) => ws_dir.join(&node.rel_path),
                TreeNode::Request(_) | TreeNode::Flow(_) => {
                    return Err("Requests and flows cannot contain other nodes".into())
                }
            }
        }
    };

    if matches!(node, TreeNode::Folder(_)) && path_is_same_or_descendant(&parent_dir, &node_path) {
        return Err("Cannot move a folder into itself or one of its children".into());
    }

    let source_dir = node_path
        .parent()
        .ok_or_else(|| "Invalid node path".to_string())?;

    if source_dir == parent_dir {
        reorder_children(&ws_dir, source_dir, Some(&node_path), input.index)?;
    } else {
        let name = node_name(&node);
        fs::create_dir_all(&parent_dir)
            .map_err(|e| format!("Failed to create {}: {e}", parent_dir.display()))?;
        let target = match &node {
            TreeNode::Folder(_) => unique_path_except(&parent_dir, &slugify(name), "", None),
            TreeNode::Request(_) => {
                unique_path_except(&parent_dir, &slugify(name), REQUEST_SUFFIX, None)
            }
            TreeNode::Flow(_) => {
                unique_path_except(&parent_dir, &slugify(name), FLOW_SUFFIX, None)
            }
        };
        fs::rename(&node_path, &target).map_err(|e| format!("Failed to move node: {e}"))?;
        reorder_children(&ws_dir, source_dir, None, None)?;
        reorder_children(&ws_dir, &parent_dir, Some(&target), input.index)?;
    }
    Ok(())
}

fn reorder_children(
    ws_dir: &Path,
    dir: &Path,
    moved: Option<&Path>,
    index: Option<i64>,
) -> Result<(), String> {
    let mut entries = scan_child_entries(ws_dir, dir)?;
    place_moved(&mut entries, moved, index, ChildEntry::path);
    for (index, entry) in entries.iter_mut().enumerate() {
        let order = index as i64 + 1;
        match entry {
            ChildEntry::Folder { path, file } => {
                if file.order == order {
                    continue;
                }
                file.order = order;
                write_yaml(&path.join(FOLDER_META), file)?;
            }
            ChildEntry::Request { path, file } => {
                if file.order == order {
                    continue;
                }
                file.order = order;
                write_yaml(path, file)?;
            }
            ChildEntry::Flow { path, file } => {
                if file.order == order {
                    continue;
                }
                file.order = order;
                write_yaml(path, file)?;
            }
        }
    }
    Ok(())
}

/// Moves `moved` to `index` (clamped; end when absent) after removing it from
/// the scanned order. The frontend sends indices for the list without `moved`.
fn place_moved<T>(
    items: &mut Vec<T>,
    moved: Option<&Path>,
    index: Option<i64>,
    path_of: impl Fn(&T) -> &Path,
) {
    let Some(moved_path) = moved else { return };
    let Some(current) = items.iter().position(|item| path_of(item) == moved_path) else {
        return;
    };
    let item = items.remove(current);
    let at = match index {
        Some(index) if index >= 0 => (index as usize).min(items.len()),
        _ => items.len(),
    };
    items.insert(at, item);
}

fn path_is_same_or_descendant(candidate: &Path, ancestor: &Path) -> bool {
    candidate == ancestor || candidate.starts_with(ancestor)
}

/* ------------------------------------------------------------------ */
/* environments + secrets                                              */
/* ------------------------------------------------------------------ */

pub fn save_environment(
    state: &AppState,
    input: SaveEnvironmentInput,
) -> Result<Environment, String> {
    let environment = {
        let _guard = lock_fs(state)?;
        let workspace_id = input.workspace_id.clone();
        let ws_dir = workspace_dir(state, &workspace_id)?;
        save_environment_inner(state, &workspace_id, &ws_dir, input)?
    };
    Ok(environment)
}

fn save_environment_inner(
    state: &AppState,
    workspace_id: &str,
    ws_dir: &Path,
    input: SaveEnvironmentInput,
) -> Result<Environment, String> {
    let env_dir = ws_dir.join("environments");
    fs::create_dir_all(&env_dir)
        .map_err(|e| format!("Failed to create environments directory: {e}"))?;

    let mut scanned = scan_environment_files(ws_dir)?;
    let requested_id = input.env.id.as_deref().filter(|id| !id.is_empty());
    let (mut file, old_path, previous_keys): (EnvironmentFile, Option<PathBuf>, BTreeSet<String>) =
        match requested_id {
            Some(id) => {
                let index = scanned
                    .iter()
                    .position(|(_, file)| file.id == id)
                    .ok_or_else(|| format!("Environment not found: {id}"))?;
                let (path, existing) = &scanned[index];
                (
                    existing.clone(),
                    Some(path.clone()),
                    existing
                        .variables
                        .iter()
                        .map(|variable| variable.key.clone())
                        .collect(),
                )
            }
            None => (
                EnvironmentFile {
                    id: new_id("env_"),
                    name: String::new(),
                    order: scanned.iter().map(|(_, file)| file.order).max().unwrap_or(0) + 1,
                    variables: Vec::new(),
                },
                None,
                BTreeSet::new(),
            ),
        };

    let fallback = if file.name.trim().is_empty() {
        "New environment".to_string()
    } else {
        file.name.clone()
    };
    file.name = normalize_name(&input.env.name, &fallback);

    let mut variables = input.env.variables;
    let mut secrets = read_secrets(ws_dir)?;
    sync_secret_flags(&mut scanned, &mut secrets, &file.id, &mut variables, &previous_keys)?;

    let (stored_variables, secret_values) = split_variables(variables);
    file.variables = stored_variables;

    // Checked before anything is written: a rename writes a path this process
    // has no baseline for, and a half-applied save is worse than a conflict.
    if let Some(old) = old_path.as_deref() {
        check_baseline(old)?;
    }

    if secret_values.is_empty() {
        secrets.remove(&file.id);
    } else {
        secrets.insert(file.id.clone(), secret_values.clone());
    }
    write_secrets(ws_dir, &secrets)?;

    let target = unique_path_except(
        &env_dir,
        &slugify(&file.name),
        ".yaml",
        old_path.as_deref(),
    );
    write_yaml(&target, &file)?;
    if let Some(old) = old_path {
        if old != target {
            remove_file(&old)?;
        }
    }

    if input.env.make_active {
        update_workspace_active(state, workspace_id, Some(&file.id))?;
    }

    let variables = file
        .variables
        .iter()
        .map(|variable| {
            let mut variable = environment_variable_from_file(variable);
            if variable.secret {
                variable.value = secret_values
                    .get(&variable.key)
                    .cloned()
                    .unwrap_or_default();
            }
            variable
        })
        .collect();

    Ok(Environment {
        id: file.id,
        name: file.name,
        order: file.order,
        variables,
        rel_path: relative_path(ws_dir, &target),
    })
}

pub fn set_environment_variables(
    state: &AppState,
    input: SetEnvironmentVariablesInput,
) -> Result<Environment, String> {
    let environment = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, &input.workspace_id)?;
        set_environment_variables_inner(&ws_dir, &input.env_id, input.updates)?
    };
    Ok(environment)
}

fn set_environment_variables_inner(
    ws_dir: &Path,
    env_id: &str,
    updates: Vec<EnvironmentVariableUpdate>,
) -> Result<Environment, String> {
    let mut scanned = scan_environment_files(ws_dir)?;
    let index = scanned
        .iter()
        .position(|(_, file)| file.id == env_id)
        .ok_or_else(|| format!("Environment not found: {env_id}"))?;
    let (path, mut file) = scanned[index].clone();
    let previous_keys: BTreeSet<String> = file
        .variables
        .iter()
        .map(|variable| variable.key.clone())
        .collect();

    let mut secrets = read_secrets(ws_dir)?;
    let existing_secrets = secrets.get(env_id).cloned().unwrap_or_default();

    let mut order: Vec<String> = Vec::new();
    let mut values: BTreeMap<String, EnvironmentVariable> = BTreeMap::new();
    for variable in &file.variables {
        let value = if variable.secret {
            existing_secrets
                .get(&variable.key)
                .cloned()
                .unwrap_or_default()
        } else {
            variable.value.clone()
        };
        order.push(variable.key.clone());
        values.insert(
            variable.key.clone(),
            EnvironmentVariable {
                key: variable.key.clone(),
                value,
                enabled: variable.enabled,
                secret: variable.secret,
            },
        );
    }

    for update in updates {
        let key = update.key.trim();
        if key.is_empty() {
            continue;
        }
        if update.remove {
            values.remove(key);
            order.retain(|item| item != key);
            continue;
        }
        if !values.contains_key(key) {
            order.push(key.to_string());
        }
        values.insert(
            key.to_string(),
            EnvironmentVariable {
                key: key.to_string(),
                value: update.value,
                enabled: update.enabled,
                secret: update.secret,
            },
        );
    }

    let mut variables: Vec<EnvironmentVariable> = order
        .into_iter()
        .filter_map(|key| values.remove(&key))
        .collect();
    sync_secret_flags(&mut scanned, &mut secrets, env_id, &mut variables, &previous_keys)?;
    let (stored_variables, secret_values) = split_variables(variables);
    file.variables = stored_variables;

    if secret_values.is_empty() {
        secrets.remove(env_id);
    } else {
        secrets.insert(env_id.to_string(), secret_values.clone());
    }
    write_secrets(ws_dir, &secrets)?;
    write_yaml(&path, &file)?;

    let variables = file
        .variables
        .iter()
        .map(|variable| {
            let mut variable = environment_variable_from_file(variable);
            if variable.secret {
                variable.value = secret_values
                    .get(&variable.key)
                    .cloned()
                    .unwrap_or_default();
            }
            variable
        })
        .collect();

    Ok(Environment {
        id: file.id,
        name: file.name,
        order: file.order,
        variables,
        rel_path: relative_path(ws_dir, &path),
    })
}

pub fn delete_environment(
    state: &AppState,
    workspace_id: &str,
    env_id: &str,
) -> Result<Option<String>, String> {
    let active = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        let scanned = scan_environment_files(&ws_dir)?;
        let (path, deleted) = scanned
            .iter()
            .find(|(_, file)| file.id == env_id)
            .ok_or_else(|| format!("Environment not found: {env_id}"))?;
        let deleted_order = deleted.order;
        remove_file(path)?;

        let mut secrets = read_secrets(&ws_dir)?;
        secrets.remove(env_id);
        write_secrets(&ws_dir, &secrets)?;

        let remaining = scan_environment_files(&ws_dir)?;
        let workspace_path = ws_dir.join("workspace.yaml");
        let legacy = read_yaml_opt::<WorkspaceFile>(&workspace_path)?
            .and_then(|workspace| workspace.active_environment_id);
        let current = active_environment_for_ids(&state.config(), workspace_id, legacy.as_deref());
        if current.as_deref() == Some(env_id) {
            let next = remaining
                .iter()
                .find(|(_, file)| file.order > deleted_order)
                .or_else(|| remaining.first())
                .map(|(_, file)| file.id.clone());
            update_workspace_active(state, workspace_id, next.as_deref())?;
            next
        } else {
            current
        }
    };
    Ok(active)
}

pub fn set_active_environment(
    state: &AppState,
    workspace_id: &str,
    env_id: Option<String>,
) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        if let Some(id) = env_id.as_deref() {
            let exists = scan_environment_files(&ws_dir)?
                .iter()
                .any(|(_, file)| file.id == id);
            if !exists {
                return Err(format!("Environment not found: {id}"));
            }
        }
        update_workspace_active(state, workspace_id, env_id.as_deref())?;
    }
    Ok(())
}

fn load_environments(ws_dir: &Path) -> Result<Vec<Environment>, String> {
    let secrets = read_secrets(ws_dir)?;
    let files = scan_environment_files(ws_dir)?;
    Ok(files
        .into_iter()
        .map(|(path, file)| {
            let id = file.id.clone();
            let mut variables: Vec<EnvironmentVariable> = file
                .variables
                .iter()
                .map(environment_variable_from_file)
                .collect();
            let env_secrets = secrets.get(&id);
            for variable in &mut variables {
                if variable.secret {
                    // Secret values only ever come from .secrets.yaml.
                    variable.value = env_secrets
                        .and_then(|values| values.get(&variable.key))
                        .cloned()
                        .unwrap_or_default();
                }
            }
            Environment {
                id,
                name: file.name,
                order: file.order,
                variables,
                rel_path: relative_path(ws_dir, &path),
            }
        })
        .collect())
}

fn scan_environment_files(ws_dir: &Path) -> Result<Vec<(PathBuf, EnvironmentFile)>, String> {
    let env_dir = ws_dir.join("environments");
    let mut files = Vec::new();
    if !env_dir.exists() {
        return Ok(files);
    }
    let entries =
        fs::read_dir(&env_dir).map_err(|e| format!("Failed to read environments: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read environments: {e}"))?;
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("yaml") {
            continue;
        }
        let file = read_environment_file(&path, ws_dir)?;
        files.push((path, file));
    }
    files.sort_by(|a, b| order_name_cmp(a.1.order, &a.1.name, b.1.order, &b.1.name));
    Ok(files)
}

fn read_environment_file(path: &Path, ws_dir: &Path) -> Result<EnvironmentFile, String> {
    let mut file: EnvironmentFile = read_yaml_or_default(path)?;
    if file.id.trim().is_empty() {
        file.id = fallback_id("env_", &relative_path(ws_dir, path));
    }
    if file.name.trim().is_empty() {
        file.name = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Environment".into());
    }
    Ok(file)
}

type SecretStore = BTreeMap<String, BTreeMap<String, String>>;

fn read_secrets(ws_dir: &Path) -> Result<SecretStore, String> {
    Ok(read_yaml_opt::<SecretStore>(&ws_dir.join(".secrets.yaml"))?.unwrap_or_default())
}

fn write_secrets(ws_dir: &Path, secrets: &SecretStore) -> Result<(), String> {
    write_yaml(&ws_dir.join(".secrets.yaml"), secrets)
}

/// OAuth token cache lives in `.secrets.yaml` under reserved `oauth2:<hash>`
/// sections, next to environment secrets.
pub(crate) fn read_oauth_secret(
    ws_dir: &Path,
    key: &str,
) -> Result<Option<BTreeMap<String, String>>, String> {
    Ok(read_secrets(ws_dir)?.remove(key))
}

/// Runs `write` against the token section of `.secrets.yaml` while holding the
/// write lock. OAuth tokens refresh from the HTTP path, not from a command, so
/// the caller can only wrap a closure here.
pub(crate) fn with_oauth_secret(
    state: &AppState,
    workspace_id: &str,
    key: &str,
    write: impl FnOnce(&mut BTreeMap<String, String>) -> bool,
) -> Result<(), String> {
    let ws_dir = workspace_dir(state, workspace_id)?;
    with_write_lock(state, || {
        let mut secrets = read_secrets(&ws_dir)?;
        let mut values = secrets.remove(key).unwrap_or_default();
        let keep = write(&mut values);
        if keep && !values.is_empty() {
            secrets.insert(key.to_string(), values);
        }
        write_secrets(&ws_dir, &secrets)
    })
}

/// Secret is a property of the variable key rather than of one environment:
/// once a key is secret anywhere, every environment that defines it keeps its
/// value in `.secrets.yaml`. `variables` belongs to `env_id` and is
/// authoritative for keys that already existed there; a key added for the
/// first time inherits the flag when another environment marks it secret.
fn sync_secret_flags(
    files: &mut [(PathBuf, EnvironmentFile)],
    secrets: &mut SecretStore,
    env_id: &str,
    variables: &mut [EnvironmentVariable],
    previous_keys: &BTreeSet<String>,
) -> Result<(), String> {
    let mut desired: BTreeMap<String, bool> = BTreeMap::new();
    for variable in variables.iter() {
        let secret = variable.secret
            || (!previous_keys.contains(&variable.key)
                && files.iter().any(|(_, file)| {
                    file.id != env_id
                        && file
                            .variables
                            .iter()
                            .any(|other| other.key == variable.key && other.secret)
                }));
        desired.insert(variable.key.clone(), secret);
    }
    for variable in variables.iter_mut() {
        if let Some(secret) = desired.get(&variable.key) {
            variable.secret = *secret;
        }
    }

    for (path, file) in files.iter_mut() {
        if file.id == env_id {
            continue;
        }
        let mut changed = false;
        for variable in &mut file.variables {
            let Some(secret) = desired.get(&variable.key).copied() else {
                continue;
            };
            if variable.secret == secret {
                continue;
            }
            if secret {
                let value = std::mem::take(&mut variable.value);
                secrets
                    .entry(file.id.clone())
                    .or_default()
                    .insert(variable.key.clone(), value);
            } else {
                variable.value = secrets
                    .get_mut(&file.id)
                    .and_then(|values| values.remove(&variable.key))
                    .unwrap_or_default();
            }
            variable.secret = secret;
            changed = true;
        }
        if changed {
            write_yaml(path, file)?;
        }
    }
    secrets.retain(|_, values| !values.is_empty());
    Ok(())
}

/// Empty the inline value of every secret variable and collect the real
/// values for `.secrets.yaml`.
fn split_variables(
    variables: Vec<EnvironmentVariable>,
) -> (Vec<EnvVarFile>, BTreeMap<String, String>) {
    let mut stored = Vec::with_capacity(variables.len());
    let mut secret_values = BTreeMap::new();
    for variable in variables {
        if variable.secret {
            secret_values.insert(variable.key.clone(), variable.value.clone());
            stored.push(EnvVarFile {
                key: variable.key,
                value: String::new(),
                enabled: variable.enabled,
                secret: true,
            });
        } else {
            stored.push(EnvVarFile {
                key: variable.key,
                value: variable.value,
                enabled: variable.enabled,
                secret: false,
            });
        }
    }
    (stored, secret_values)
}

fn environment_variable_from_file(variable: &EnvVarFile) -> EnvironmentVariable {
    EnvironmentVariable {
        key: variable.key.clone(),
        value: variable.value.clone(),
        enabled: variable.enabled,
        secret: variable.secret,
    }
}

fn seed_default_environment(ws_dir: &Path) -> Result<String, String> {
    let env_dir = ws_dir.join("environments");
    fs::create_dir_all(&env_dir)
        .map_err(|e| format!("Failed to create environments directory: {e}"))?;
    let env_id = new_id("env_");
    let file = EnvironmentFile {
        id: env_id.clone(),
        name: "Default".into(),
        order: 1,
        variables: vec![EnvVarFile {
            key: "baseUrl".into(),
            value: DEFAULT_BASE_URL.into(),
            enabled: true,
            secret: false,
        }],
    };
    write_yaml(&env_dir.join("default.yaml"), &file)?;
    write_secrets(ws_dir, &SecretStore::new())?;
    Ok(env_id)
}

/* ------------------------------------------------------------------ */
/* seed data                                                           */
/* ------------------------------------------------------------------ */

fn seed_examples(ws_dir: &Path) -> Result<(), String> {
    let examples_dir = ws_dir.join(TREE_DIR).join("examples");
    fs::create_dir_all(&examples_dir)
        .map_err(|e| format!("Failed to create example folder: {e}"))?;
    let now = now_iso();

    write_yaml(
        &examples_dir.join(FOLDER_META),
        &ContainerFile {
            id: new_id("dir_"),
            name: "Examples".into(),
            description: "Sample requests to get started".into(),
            order: 1,
            created_at: now.clone(),
        },
    )?;

    let list_posts = RequestFile {
        id: new_id("req_"),
        name: "List posts".into(),
        method: "GET".into(),
        url: "{{baseUrl}}/posts?_limit=8".into(),
        params: Vec::new(),
        headers: vec![KeyValue {
            key: "Accept".into(),
            value: "application/json".into(),
            enabled: true,
            description: None,
        }],
        body: default_body(),
        auth: default_auth(),
        docs: "Fetches the first eight posts from JSONPlaceholder.".into(),
        hooks: Vec::new(),
        assertions: Vec::new(),
        disabled_global_hook_ids: Vec::new(),
        use_cookie_jar: true,
        timeout_ms: None,
        order: 1,
        created_at: now.clone(),
    };
    write_yaml(&examples_dir.join("list-posts.req.yaml"), &list_posts)?;

    let create_post = RequestFile {
        id: new_id("req_"),
        name: "Create post".into(),
        method: "POST".into(),
        url: "{{baseUrl}}/posts".into(),
        params: Vec::new(),
        headers: vec![
            KeyValue {
                key: "Accept".into(),
                value: "application/json".into(),
                enabled: true,
                description: None,
            },
            KeyValue {
                key: "Content-Type".into(),
                value: "application/json".into(),
                enabled: true,
                description: None,
            },
        ],
        body: RequestBody {
            body_type: "json".into(),
            raw: "{\n  \"title\": \"Yame\",\n  \"body\": \"Hello from Yame\",\n  \"userId\": 1\n}"
                .into(),
            ..Default::default()
        },
        auth: default_auth(),
        docs: "Creates a post on JSONPlaceholder.".into(),
        hooks: Vec::new(),
        assertions: Vec::new(),
        disabled_global_hook_ids: Vec::new(),
        use_cookie_jar: true,
        timeout_ms: None,
        order: 2,
        created_at: now.clone(),
    };
    write_yaml(&examples_dir.join("create-post.req.yaml"), &create_post)?;

    Ok(())
}

/* ------------------------------------------------------------------ */
/* history                                                             */
/* ------------------------------------------------------------------ */

pub fn add_history(
    state: &AppState,
    workspace_id: &str,
    input: HistoryInput,
) -> Result<HistoryEntry, String> {
    let entry = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        let method = input.method.trim();
        let entry = HistoryEntry {
            id: new_id("hist_"),
            at: now_iso(),
            method: if method.is_empty() {
                "GET".into()
            } else {
                method.to_uppercase()
            },
            url: input.url,
            status: input.status,
            time_ms: input.time_ms,
            size: input.size,
            request_id: input.request_id,
            request_name: input.request_name,
            error: input.error,
            environment_name: input.environment_name,
            has_snapshot: false,
        };
        let limit = history_limit(&state.config());
        let mut history = read_history(&ws_dir, limit)?;
        history.insert(0, entry.clone());
        history.truncate(limit);
        cleanup_orphan_snapshots(&ws_dir, &history)?;
        trim_snapshots_to_budget(&ws_dir, &mut history);
        write_history(&ws_dir, &history)?;
        entry
    };
    Ok(entry)
}

/// Persist the resolved request and its response, then prepend the matching
/// history entry. Honors the configured history limit and 500 MB of snapshots.
pub fn record_send(
    state: &AppState,
    workspace_id: &str,
    input: &SendRequestInput,
    response: &HttpResponse,
    request_name: Option<String>,
    environment_name: Option<Option<String>>,
) -> Result<HistoryEntry, String> {
    let entry = {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        let id = new_id("hist_");
        let snapshot = HistorySnapshot {
            request: input.clone(),
            response: response.clone(),
        };
        write_json(&snapshot_path(&ws_dir, &id)?, &snapshot)?;

        let method = input.method.trim();
        let entry = HistoryEntry {
            id,
            at: now_iso(),
            method: if method.is_empty() {
                "GET".into()
            } else {
                method.to_uppercase()
            },
            url: if response.final_url.trim().is_empty() {
                input.url.clone()
            } else {
                response.final_url.clone()
            },
            status: Some(response.status),
            time_ms: Some(response.time_ms),
            size: Some(response.size),
            request_id: Some(input.request_id.clone()),
            request_name,
            error: response.error.as_ref().map(|error| error.message.clone()),
            environment_name,
            has_snapshot: true,
        };

        let limit = history_limit(&state.config());
        let mut history = read_history(&ws_dir, limit)?;
        history.insert(0, entry.clone());
        history.truncate(limit);
        cleanup_orphan_snapshots(&ws_dir, &history)?;
        trim_snapshots_to_budget(&ws_dir, &mut history);
        write_history(&ws_dir, &history)?;
        entry
    };
    Ok(entry)
}

pub fn read_history_snapshot(
    state: &AppState,
    workspace_id: &str,
    id: &str,
) -> Result<Option<HistorySnapshot>, String> {
    let ws_dir = workspace_dir(state, workspace_id)?;
    let path = snapshot_path(&ws_dir, id)?;
    if !path.is_file() {
        return Ok(None);
    }
    read_json(&path)
}

pub fn clear_history(state: &AppState, workspace_id: &str) -> Result<(), String> {
    {
        let _guard = lock_fs(state)?;
        let ws_dir = workspace_dir(state, workspace_id)?;
        write_history(&ws_dir, &[])?;
        let _ = fs::remove_dir_all(snapshots_dir(&ws_dir));
    }
    Ok(())
}

fn history_limit(config: &AppConfig) -> usize {
    config.history.limit.clamp(1, MAX_HISTORY_LIMIT) as usize
}

fn read_history(ws_dir: &Path, limit: usize) -> Result<Vec<HistoryEntry>, String> {
    let file: HistoryFile = read_yaml_or_default(&ws_dir.join("history.yaml"))?;
    let mut history: Vec<HistoryEntry> = file
        .history
        .into_iter()
        .map(|file| {
            let mut entry = HistoryEntry::from(file);
            entry.has_snapshot = snapshot_path(ws_dir, &entry.id)
                .map(|path| path.is_file())
                .unwrap_or(false);
            entry
        })
        .collect();
    history.truncate(limit);
    Ok(history)
}

fn write_history(ws_dir: &Path, history: &[HistoryEntry]) -> Result<(), String> {
    let file = HistoryFile {
        history: history.iter().map(HistoryEntryFile::from).collect(),
    };
    write_yaml(&ws_dir.join("history.yaml"), &file)
}

fn snapshots_dir(ws_dir: &Path) -> PathBuf {
    ws_dir.join(SNAPSHOTS_DIR)
}

fn snapshot_path(ws_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(format!("Invalid snapshot id: {id}"));
    }
    Ok(snapshots_dir(ws_dir).join(format!("{id}.json")))
}

fn snapshot_size(ws_dir: &Path, id: &str) -> u64 {
    snapshot_path(ws_dir, id)
        .ok()
        .and_then(|path| fs::metadata(path).ok())
        .map(|meta| meta.len())
        .unwrap_or(0)
}

fn remove_snapshot(ws_dir: &Path, id: &str) {
    if let Ok(path) = snapshot_path(ws_dir, id) {
        let _ = fs::remove_file(path);
    }
}

/// Drop snapshot files whose history entry is gone (truncated or orphaned).
fn cleanup_orphan_snapshots(ws_dir: &Path, history: &[HistoryEntry]) -> Result<(), String> {
    let dir = snapshots_dir(ws_dir);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", dir.display())),
    };
    let keep: BTreeSet<&str> = history.iter().map(|entry| entry.id.as_str()).collect();
    for item in entries.flatten() {
        let path = item.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        if !keep.contains(stem) {
            let _ = fs::remove_file(&path);
        }
    }
    Ok(())
}

fn trim_snapshots_to_budget(ws_dir: &Path, history: &mut Vec<HistoryEntry>) {
    let mut total: u64 = history
        .iter()
        .map(|entry| snapshot_size(ws_dir, &entry.id))
        .sum();
    while total > MAX_SNAPSHOT_BYTES && history.len() > 1 {
        let Some(entry) = history.pop() else {
            break;
        };
        total = total.saturating_sub(snapshot_size(ws_dir, &entry.id));
        remove_snapshot(ws_dir, &entry.id);
    }
}

/* ------------------------------------------------------------------ */
/* on-disk DTOs                                                        */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct WorkspaceFile {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) created_at: String,
    pub(crate) order: i64,
    /// Legacy field from older workspace.yaml files; never written back.
    #[serde(skip_serializing)]
    pub(crate) active_environment_id: Option<String>,
    pub(crate) hooks: Vec<Hook>,
    pub(crate) color: String,
    /// Custom rail mark, at most 2 grapheme clusters. Omitted when empty so a
    /// workspace that never set one keeps its old file byte for byte.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub(crate) mark: String,
}

/// Identity hues for the workspace rail; mirrors `workspacePalette.ts`.
const WORKSPACE_COLORS: [&str; 5] = ["violet", "mint", "amber", "ocean", "rose"];

/// What `--color` and `update_workspace_style` accept, said once so the CLI,
/// the app and the error message cannot drift apart.
const COLOR_RULE: &str =
    "violet, mint, amber, ocean or rose, or a hex colour written #rrggbb (or #rgb)";

fn workspace_color(index: usize) -> String {
    WORKSPACE_COLORS[index % WORKSPACE_COLORS.len()].to_string()
}

/// Trims, drops control characters, then keeps the first `limit` grapheme
/// clusters so an emoji ZWJ sequence or a flag survives as one unit instead of
/// being cut into orphan code points.
fn normalize_mark(raw: &str) -> String {
    let cleaned: String = raw.chars().filter(|ch| !ch.is_control()).collect();
    let trimmed = cleaned.trim();
    UnicodeSegmentation::graphemes(trimmed, true)
        .take(2)
        .collect()
}

/// Two accepted forms: one of the five legacy names, kept verbatim so an old
/// workspace.yaml is never rewritten, or a hex colour stored lowercase as six
/// digits (`#rgb` is expanded on the way in).
fn normalize_color(raw: &str) -> Result<String, String> {
    let color = raw.trim();
    if WORKSPACE_COLORS.contains(&color) {
        return Ok(color.to_string());
    }
    let Some(hex) = color.strip_prefix('#') else {
        return Err(format!("Unknown workspace colour \"{raw}\"; use {COLOR_RULE}"));
    };
    if !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err(format!("Unknown workspace colour \"{raw}\"; use {COLOR_RULE}"));
    }
    let expanded = match hex.len() {
        3 => hex.chars().flat_map(|ch| [ch, ch]).collect::<String>(),
        6 => hex.to_string(),
        _ => {
            return Err(format!(
                "Unknown workspace colour \"{raw}\"; use {COLOR_RULE}"
            ))
        }
    };
    Ok(format!("#{}", expanded.to_ascii_lowercase()))
}

/// Changes only the rail appearance. The name is left alone on purpose: it
/// moves the directory, which is a different operation with its own entry
/// point (`rename_workspace`).
pub(crate) fn update_workspace_style(
    state: &AppState,
    id: &str,
    mark: Option<&str>,
    color: Option<&str>,
) -> Result<WorkspaceMeta, String> {
    let color = color.map(normalize_color).transpose()?;
    let mark = mark.map(normalize_mark);
    if mark.is_none() && color.is_none() {
        return Err("Nothing to update: pass a mark or a colour".into());
    }
    let meta = {
        let _guard = lock_fs(state)?;
        let record = find_workspace(state, id)?
            .ok_or_else(|| format!("Workspace not found: {id}"))?;
        let mut file = record.file;
        if let Some(mark) = mark {
            file.mark = mark;
        }
        if let Some(color) = color {
            file.color = color;
        }
        write_workspace_file(&record.dir, &file)?;
        let active = active_environment_for(&state.config(), &file);
        workspace_meta(&record.dir, &file, active)
    };
    Ok(meta)
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct ContainerFile {
    id: String,
    name: String,
    /// Omitted when empty so a plain folder file keeps its 3-line shape.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    description: String,
    order: i64,
    created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct RequestFile {
    id: String,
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
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    use_cookie_jar: bool,
    /// Absent, null or 0 inherit the global timeout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u64>,
    order: i64,
    created_at: String,
}

fn default_true() -> bool {
    true
}

fn is_true(value: &bool) -> bool {
    *value
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct FlowFile {
    id: String,
    name: String,
    steps: Vec<FlowStep>,
    order: i64,
    created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct EnvironmentFile {
    id: String,
    name: String,
    order: i64,
    variables: Vec<EnvVarFile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct EnvVarFile {
    key: String,
    value: String,
    enabled: bool,
    secret: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct HistoryFile {
    history: Vec<HistoryEntryFile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct HistoryEntryFile {
    id: String,
    at: String,
    method: String,
    url: String,
    status: Option<u16>,
    time_ms: Option<u64>,
    size: Option<u64>,
    request_id: Option<String>,
    request_name: Option<String>,
    error: Option<String>,
    #[serde(
        deserialize_with = "crate::models::deserialize_environment_name",
        skip_serializing_if = "Option::is_none"
    )]
    environment_name: Option<Option<String>>,
}

impl From<HistoryEntryFile> for HistoryEntry {
    fn from(file: HistoryEntryFile) -> Self {
        HistoryEntry {
            id: file.id,
            at: file.at,
            method: file.method,
            url: file.url,
            status: file.status,
            time_ms: file.time_ms,
            size: file.size,
            request_id: file.request_id,
            request_name: file.request_name,
            error: file.error,
            environment_name: file.environment_name,
            has_snapshot: false,
        }
    }
}

impl From<&HistoryEntry> for HistoryEntryFile {
    fn from(entry: &HistoryEntry) -> Self {
        HistoryEntryFile {
            id: entry.id.clone(),
            at: entry.at.clone(),
            method: entry.method.clone(),
            url: entry.url.clone(),
            status: entry.status,
            time_ms: entry.time_ms,
            size: entry.size,
            request_id: entry.request_id.clone(),
            request_name: entry.request_name.clone(),
            error: entry.error.clone(),
            environment_name: entry.environment_name.clone(),
        }
    }
}

/* ------------------------------------------------------------------ */
/* normalization                                                       */
/* ------------------------------------------------------------------ */

fn normalize_request(mut file: RequestFile) -> RequestFile {
    let method = file.method.trim();
    file.method = if method.is_empty() {
        "GET".into()
    } else {
        method.to_uppercase()
    };
    file.body.body_type = normalize_body_type(&file.body.body_type);
    for field in &mut file.body.form {
        field.field_type = if field.field_type == "file" {
            "file".into()
        } else {
            "text".into()
        };
    }
    file.auth.auth_type = normalize_auth_type(&file.auth.auth_type);
    file.auth.add_to = if file.auth.add_to == "query" {
        "query".into()
    } else {
        "header".into()
    };
    file.auth.oauth2 = file.auth.oauth2.normalized();
    file.hooks = normalize_hooks(file.hooks);
    file.assertions = normalize_assertions(file.assertions);
    file.disabled_global_hook_ids.retain(|id| !id.trim().is_empty());
    file.timeout_ms = file.timeout_ms.filter(|ms| *ms > 0);
    file
}

fn normalize_assertions(assertions: Vec<Assertion>) -> Vec<Assertion> {
    assertions
        .into_iter()
        .map(|mut assertion| {
            if assertion.id.trim().is_empty() {
                assertion.id = new_id("ast_");
            }
            assertion.name = assertion.name.trim().to_string();
            if assertion.name.is_empty() {
                assertion.name = "Untitled assertion".into();
            }
            assertion.expression = assertion.expression.trim().to_string();
            assertion.operator = canonical_operator(&assertion.operator);
            if assertion.operator.is_empty() {
                assertion.operator = "equals".into();
            }
            assertion
        })
        .collect()
}

/// Operators are camelCase (`notExists`); an all-lowercase copy would not
/// match the evaluator's comparisons.
fn canonical_operator(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "notexists" => "notExists",
        "notequals" => "notEquals",
        "notcontains" => "notContains",
        other => return other.to_string(),
    }
    .to_string()
}

fn normalize_hooks(hooks: Vec<Hook>) -> Vec<Hook> {
    hooks
        .into_iter()
        .map(|mut hook| {
            if hook.id.trim().is_empty() {
                hook.id = new_id("hook_");
            }
            hook.name = hook.name.trim().to_string();
            if hook.name.is_empty() {
                hook.name = "Untitled hook".into();
            }
            hook.timing = if hook.timing.trim().eq_ignore_ascii_case("post") {
                "post".into()
            } else {
                "pre".into()
            };
            hook.hook_type = match hook.hook_type.trim().to_lowercase().as_str() {
                "request" => "request",
                "extract" => "extract",
                "oauth" => "oauth",
                "delay" => "delay",
                "set" => "set",
                _ => "script",
            }
            .to_string();
            // Extraction of the main response only exists after the response.
            if hook.hook_type == "extract" {
                hook.timing = "post".into();
            }
            // OAuth hooks mint a token for the request that follows, so they
            // are normalized to `pre` instead of failing at run time.
            if hook.hook_type == "oauth" {
                hook.timing = "pre".into();
            }
            hook.variable = hook.variable.trim().to_string();
            hook.oauth2 = hook.oauth2.normalized();
            hook.delay_ms = hook.delay_ms.min(crate::models::HOOK_DELAY_MAX_MS);
            hook.script = hook.script.trim_end().to_string();
            hook.request_id = hook
                .request_id
                .map(|id| id.trim().to_string())
                .filter(|id| !id.is_empty());
            let mut extractions = Vec::with_capacity(hook.extractions.len());
            for mut extraction in hook.extractions {
                extraction.json_path = extraction.json_path.trim().to_string();
                extraction.header = extraction
                    .header
                    .map(|header| header.trim().to_string())
                    .filter(|header| !header.is_empty());
                extraction.variable = extraction.variable.trim().to_string();
                if extraction.variable.is_empty() {
                    continue;
                }
                extractions.push(extraction);
            }
            hook.extractions = extractions;
            let mut variables = Vec::with_capacity(hook.variables.len());
            for mut variable in hook.variables {
                variable.key = variable.key.trim().to_string();
                if variable.key.is_empty() {
                    continue;
                }
                variables.push(variable);
            }
            hook.variables = variables;
            hook
        })
        .collect()
}

fn normalize_body_type(body_type: &str) -> String {
    match body_type.trim().to_lowercase().as_str() {
        "none" | "" => "none",
        "json" => "json",
        "text" => "text",
        "xml" => "xml",
        "x-www-form-urlencoded" => "x-www-form-urlencoded",
        "form-data" => "form-data",
        "binary" => "binary",
        _ => "none",
    }
    .to_string()
}

fn normalize_auth_type(auth_type: &str) -> String {
    match auth_type.trim().to_lowercase().as_str() {
        "bearer" => "bearer",
        "basic" => "basic",
        "apikey" => "apiKey",
        "oauth2" => "oauth2",
        _ => "none",
    }
    .to_string()
}

fn default_body() -> RequestBody {
    RequestBody {
        body_type: "none".into(),
        ..Default::default()
    }
}

fn default_auth() -> AuthConfig {
    AuthConfig {
        auth_type: "none".into(),
        add_to: "header".into(),
        ..Default::default()
    }
}

fn normalize_name(raw: &str, fallback: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/* ------------------------------------------------------------------ */
/* paths, ids, IO                                                      */
/* ------------------------------------------------------------------ */

fn new_id(prefix: &str) -> String {
    let uuid = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}{}", &uuid[..12])
}

/// Deterministic id for hand-created files that are missing one.
fn fallback_id(prefix: &str, seed: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in seed.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{prefix}{:012x}", hash & 0x0000_ffff_ffff_ffff)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn slugify(name: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in name.trim().chars() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                slug.push(lower);
            }
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        return "untitled".into();
    }
    let truncated: String = slug.chars().take(64).collect();
    let truncated = truncated.trim_end_matches('-');
    if truncated.is_empty() {
        "untitled".into()
    } else {
        truncated.to_string()
    }
}

fn unique_display_name(base: &str, used: &mut Vec<String>) -> String {
    if !used.iter().any(|name| name == base) {
        used.push(base.to_string());
        return base.to_string();
    }
    let mut counter = 2;
    loop {
        let candidate = format!("{base}-{counter}");
        if !used.iter().any(|name| name == &candidate) {
            used.push(candidate.clone());
            return candidate;
        }
        counter += 1;
    }
}

fn unique_path_except(dir: &Path, stem: &str, suffix: &str, except: Option<&Path>) -> PathBuf {
    let mut counter = 1;
    loop {
        let name = if counter == 1 {
            format!("{stem}{suffix}")
        } else {
            format!("{stem}-{counter}{suffix}")
        };
        let candidate = dir.join(name);
        let allowed = match except {
            Some(path) => candidate == path || !candidate.exists(),
            None => !candidate.exists(),
        };
        if allowed {
            return candidate;
        }
        counter += 1;
    }
}

fn relative_path(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .filter_map(|component| match component {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn read_yaml_opt<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            note_read(path, None);
            return Ok(None);
        }
        Err(e) => return Err(format!("Failed to read {}: {e}", path.display())),
    };
    note_read(path, Some(&bytes));
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if text.trim().is_empty() {
        return Ok(None);
    }
    serde_yaml::from_str(&text)
        .map(Some)
        .map_err(|e| format!("Invalid YAML in {}: {e}", path.display()))
}

fn read_yaml_or_default<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    Ok(read_yaml_opt(path)?.unwrap_or_default())
}

fn write_yaml<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_yaml::to_string(value)
        .map_err(|e| format!("Failed to serialize {}: {e}", path.display()))?;
    write_file(path, &text, !scope_is_forced())
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            note_read(path, None);
            return Ok(None);
        }
        Err(error) => return Err(format!("Failed to read {}: {error}", path.display())),
    };
    note_read(path, Some(&bytes));
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if text.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_json::to_string(value)
        .map_err(|e| format!("Failed to serialize {}: {e}", path.display()))?;
    write_file(path, &text, !scope_is_forced())
}

/// Writes through a temp file and a rename. `strict` re-reads the file first
/// and fails with [`WRITE_CONFLICT`] when another process changed it after we
/// read it; the caller passes `false` only for the user's forced save.
fn write_file(path: &Path, contents: &str, strict: bool) -> Result<(), String> {
    if strict && stale(path) {
        return Err(conflict_error(path));
    }
    atomic_write(path, contents)
}

fn atomic_write(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let tmp = parent.join(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        sequence
    ));

    fs::write(&tmp, contents)
        .map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to save {}: {e}", path.display()));
    }
    mark_write(path, contents.as_bytes());
    remember_hash(path, Some(content_hash(contents.as_bytes())));
    Ok(())
}

/// Removes a file this process owned, so a later re-creation is not treated as
/// a conflict against the deleted content.
fn remove_file(path: &Path) -> Result<(), String> {
    forget_hash(path);
    fs::remove_file(path).map_err(|e| format!("Failed to delete {}: {e}", path.display()))
}

/// Brackets every write entry point: takes the data-root lock (this process and
/// every other one) and switches the write scope from `state`.
fn lock_fs(state: &AppState) -> Result<WriteGuard, String> {
    let guard = write_guard(&state.root)?;
    SCOPE.with(|scope| scope.set(state.write_scope() == WriteScope::Force));
    Ok(guard)
}

thread_local! {
    /// Set by `lock_fs` for the write currently running; `atomic_write` reads
    /// it so no signature had to grow a `force` flag.
    static SCOPE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn scope_is_forced() -> bool {
    SCOPE.with(|scope| scope.get())
}

/// For writes that start outside a storage entry point (an OAuth token refresh
/// during a request). Inside storage, callers use [`lock_fs`] directly.
pub(crate) fn with_write_lock<T>(
    state: &AppState,
    write: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = lock_fs(state)?;
    write()
}

/// For a file another module writes with its own temp-file code (the cookie
/// jar): records the bytes as the current baseline, so the next read through
/// `read_yaml_opt` does not look like somebody else's edit.
pub(crate) fn remember_written(path: &Path, contents: &str) {
    remember_hash(path, Some(content_hash(contents.as_bytes())));
}

/// Records `contents` as the baseline after such a write.
pub(crate) fn remember_replace(path: &Path, contents: &[u8]) {
    remember_hash(path, Some(content_hash(contents)));
}

/// Deletes a file whose content this process does not track (Git moves and
/// removes files that were just checked out).
pub(crate) fn forget(path: &Path) {
    forget_hash(path);
}

const README_CONTENT: &str = "\
# Yame data

Yame keeps all of its data locally as YAML.

- `config.yaml` — app and UI settings.
- `workspaces/` — one directory per workspace.
  - `workspace.yaml` — workspace metadata and active environment.
  - `tree/` — folders (any nesting depth), requests and flows.
  - `environments/` — environment variables.
  - `.secrets.yaml` — secret variable values (ignored by Git).
  - `.cookies.yaml` — saved cookies for this workspace (ignored by Git).
  - `history.yaml` — the most recent request history.

You can initialize this directory as a Git repository to version your
requests. Secret values are never written to regular YAML files.
";

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yame-storage-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_request_file_reads_zero_timeout_as_inherit() {
        let file: RequestFile = serde_yaml::from_str("id: req_x\nname: Test\ntimeoutMs: 0\n").unwrap();
        assert_eq!(normalize_request(file).timeout_ms, None);
    }

    #[test]
    fn a_request_file_keeps_an_explicit_timeout() {
        let file: RequestFile =
            serde_yaml::from_str("id: req_x\nname: Test\ntimeoutMs: 60000\n").unwrap();
        assert_eq!(normalize_request(file).timeout_ms, Some(60_000));
    }

    #[test]
    fn write_guard_is_reentrant_on_one_thread() {
        let dir = temp_dir("lock-reentrant");
        let outer = write_guard(&dir).unwrap();
        // Nested writes inside one command must not deadlock on the lock.
        let inner = write_guard(&dir).unwrap();
        drop(inner);
        drop(outer);
        // And the lock is free again afterwards.
        drop(write_guard(&dir).unwrap());
        assert!(dir.join(LOCK_FILE).is_file());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_guard_serialises_threads() {
        // Threads of one process contend on the mutex; the file lock covers
        // other processes (see `a_second_process_waits_for_the_lock`).
        let dir = temp_dir("lock-threads");
        let order = std::sync::Arc::new(Mutex::new(Vec::new()));
        let held = write_guard(&dir).unwrap();
        let worker = {
            let dir = dir.clone();
            let order = order.clone();
            std::thread::spawn(move || {
                let _guard = write_guard(&dir).unwrap();
                order.lock().unwrap().push("worker");
            })
        };
        order.lock().unwrap().push("holder");
        drop(held);
        worker.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["holder", "worker"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The real cross-process check: while a child process holds the lock, a
    /// thread in this process stays blocked; it proceeds once the child exits.
    #[test]
    fn a_second_process_waits_for_the_lock() {
        let dir = temp_dir("lock-process");
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "storage::tests::hold_lock_child"])
            .env("YAME_LOCK_CHILD_DIR", &dir)
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let marker = dir.join("child-holds");
        let start = std::time::Instant::now();
        while !marker.is_file() {
            assert!(start.elapsed().as_secs() < 15, "the child never took the lock");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }

        let locked = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let worker = {
            let dir = dir.clone();
            let locked = locked.clone();
            std::thread::spawn(move || {
                let guard = write_guard(&dir).unwrap();
                locked.store(true, Ordering::SeqCst);
                guard
            })
        };
        std::thread::sleep(std::time::Duration::from_millis(250));
        assert!(
            !locked.load(Ordering::SeqCst),
            "the write proceeded while another process held the lock"
        );
        child.wait().unwrap();
        let guard = worker.join().unwrap();
        assert!(locked.load(Ordering::SeqCst));
        drop(guard);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Child half of `a_second_process_waits_for_the_lock`; ignored by default
    /// so the ordinary test run does not take the lock of a shared home.
    #[test]
    #[ignore = "helper process for a_second_process_waits_for_the_lock"]
    fn hold_lock_child() {
        let dir = PathBuf::from(std::env::var("YAME_LOCK_CHILD_DIR").unwrap());
        let _guard = write_guard(&dir).unwrap();
        fs::write(dir.join("child-holds"), "1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1500));
    }

    #[test]
    fn unread_files_are_written_without_a_baseline() {
        let dir = temp_dir("baseline-first");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1" })).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("req_1"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_read_then_written_file_accepts_the_next_write() {
        let dir = temp_dir("baseline-same");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1" })).unwrap();
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        write_yaml(&path, &json!({ "id": "req_2" })).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("req_2"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_external_write_between_read_and_write_is_a_conflict() {
        let dir = temp_dir("baseline-conflict");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap();
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        // Another process (the CLI) rewrites the file in the meantime.
        fs::write(&path, "id: req_1\nurl: from-cli\n").unwrap();
        let error = write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap_err();
        assert!(is_write_conflict(&error), "{error}");
        assert_eq!(conflict_path(&error), Some(path.to_str().unwrap()));
        // The other process's content survives: nothing was overwritten.
        assert_eq!(fs::read_to_string(&path).unwrap(), "id: req_1\nurl: from-cli\n");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_forced_write_keeps_the_local_edit() {
        let dir = temp_dir("baseline-force");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap();
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        fs::write(&path, "id: req_1\nurl: from-cli\n").unwrap();
        SCOPE.with(|scope| scope.set(true));
        write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap();
        SCOPE.with(|scope| scope.set(false));
        assert!(fs::read_to_string(&path).unwrap().contains("mine"));
        fs::remove_dir_all(&dir).unwrap();
    }

        /// A failed write must not leave the looser scope behind for the next one.
    #[test]
    fn a_forced_write_restores_the_strict_scope_on_error() {
        let state = test_state("scope-reset");
        let error = state
            .with_write_scope(WriteScope::Force, || Err::<(), _>("boom".into()))
            .unwrap_err();
        assert_eq!(error, "boom");
        assert_eq!(state.write_scope(), WriteScope::Strict);
        fs::remove_dir_all(&state.root).ok();
    }

    #[test]
    fn rereading_does_not_clear_a_conflict() {
        let dir = temp_dir("baseline-reread");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap();
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        fs::write(&path, "id: req_1\nurl: from-cli\n").unwrap();
        assert!(write_yaml(&path, &json!({ "url": "mine" })).is_err());

        // A save re-reads its own file before writing. That read must not adopt
        // the other process's content as the baseline, or the write would land.
        let current: serde_json::Value = read_yaml_opt(&path).unwrap().unwrap();
        assert_eq!(current["url"], json!("from-cli"));
        let error = write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap_err();
        assert!(is_write_conflict(&error), "{error}");
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "id: req_1\nurl: from-cli\n"
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_reload_resets_the_baseline() {
        let dir = temp_dir("baseline-reset");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1", "url": "mine" })).unwrap();
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        fs::write(&path, "id: req_1\nurl: from-cli\n").unwrap();
        assert!(write_yaml(&path, &json!({ "url": "mine" })).is_err());

        // Reloading adopts what is on disk, so the next write goes through.
        reset_baselines(&dir);
        let _: Option<serde_json::Value> = read_yaml_opt(&path).unwrap();
        write_yaml(&path, &json!({ "id": "req_1", "url": "merged" })).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("merged"));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The app saves its whole snapshot of a request. When the CLI rewrote that
    /// file after the workspace was loaded, the save must be refused instead of
    /// writing the snapshot over the newer content.
    #[test]
    fn an_app_save_after_a_cli_write_is_a_conflict() {
        let state = test_state("app-vs-cli");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples_id = match find_node(&data.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };
        let created = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id),
                node_type: "request".into(),
                name: "Shared".into(),
            },
        )
        .unwrap();
        let req_id = request_id(&created);
        let rel_path = match &created {
            TreeNode::Request(node) => node.rel_path.clone(),
            _ => unreachable!(),
        };

        // The app loads the workspace; that read is its baseline.
        load_workspace(&state, &ws_id).unwrap();

        // The app's copy of the request, before the CLI touches the file.
        let path = Path::new(&data.data_dir).join(&rel_path);
        let mut value: serde_yaml::Value =
            serde_yaml::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let app_url = value["url"].as_str().unwrap().to_string();

        // The CLI rewrites the same request on disk, behind the app's back.
        value["url"] = serde_yaml::Value::String("{{baseUrl}}/from-cli".into());
        fs::write(&path, serde_yaml::to_string(&value).unwrap()).unwrap();

        // A save sends every field, so the stale URL would be written back.
        let patch = || RequestPatch {
            name: Some("Renamed by app".into()),
            url: Some(app_url.clone()),
            ..Default::default()
        };
        let error =
            update_request_with_hint(&state, &ws_id, &req_id, Some(&rel_path), patch()).unwrap_err();
        assert!(is_write_conflict(&error), "{error}");

        // The CLI's URL and the old name both survive: the app wrote nothing.
        let after = fs::read_to_string(&path).unwrap();
        assert!(after.contains("/from-cli"), "{after}");
        assert!(!after.contains("Renamed by app"), "{after}");

        // Keeping the local edit goes through and overwrites.
        state
            .with_write_scope(WriteScope::Force, || {
                update_request_with_hint(&state, &ws_id, &req_id, Some(&rel_path), patch())
            })
            .unwrap();
        let renamed = Path::new(&data.data_dir).join("tree/examples/renamed-by-app.req.yaml");
        let forced = fs::read_to_string(&renamed).unwrap();
        assert!(forced.contains("Renamed by app"), "{forced}");
        assert!(forced.contains(&app_url), "{forced}");

        fs::remove_dir_all(&state.root).unwrap();
    }

    /// Adding one header must touch only that header: the file an ops edit
/// leaves behind is byte-identical to the file the equivalent full patch
/// (same resulting list) leaves behind.
    #[test]
    fn an_ops_edit_writes_the_same_bytes_as_the_equivalent_patch() {
        let state = test_state("ops-bytes");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples_id = match find_node(&data.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };
        let created = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id),
                node_type: "request".into(),
                name: "Big".into(),
            },
        )
        .unwrap();
        let req_id = request_id(&created);
        let rel_path = match &created {
            TreeNode::Request(node) => node.rel_path.clone(),
            _ => unreachable!(),
        };
        let accept = KeyValue {
            key: "X-A".into(),
            value: "1".into(),
            enabled: true,
            description: None,
        };
        let trace = KeyValue {
            key: "X-Trace".into(),
            value: "cli".into(),
            enabled: true,
            description: None,
        };
        let raw: String = (0..250).map(|n| format!("\"field{n}\": {n},\n")).collect();
        update_request_with_hint(
            &state,
            &ws_id,
            &req_id,
            Some(&rel_path),
            RequestPatch {
                headers: Some(vec![accept.clone()]),
                body: Some(RequestBody {
                    body_type: "json".into(),
                    raw,
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .unwrap();
        let path = Path::new(&data.data_dir).join(&rel_path);

        update_request_ops_with_hint(
            &state,
            &ws_id,
            &req_id,
            Some(&rel_path),
            RequestOps {
                headers: Some(KeyValueOps {
                    append: vec![trace.clone()],
                    remove: Vec::new(),
                }),
                ..Default::default()
            },
        )
        .unwrap();
        let ops_bytes = fs::read_to_string(&path).unwrap();
        assert!(ops_bytes.lines().count() > 200, "fixture body is too small");

        // Undo the header, then apply it the way a full patch would.
        let patch_headers = |headers: Vec<KeyValue>| RequestPatch {
            headers: Some(headers),
            ..Default::default()
        };
        update_request_with_hint(
            &state,
            &ws_id,
            &req_id,
            Some(&rel_path),
            patch_headers(vec![accept.clone()]),
        )
        .unwrap();
        update_request_with_hint(
            &state,
            &ws_id,
            &req_id,
            Some(&rel_path),
            patch_headers(vec![accept, trace]),
        )
        .unwrap();

        assert_eq!(ops_bytes, fs::read_to_string(&path).unwrap());
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn an_ops_edit_refuses_a_file_changed_since_it_was_read() {
        let state = test_state("ops-conflict");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples_id = match find_node(&data.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };
        let created = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id),
                node_type: "request".into(),
                name: "Shared".into(),
            },
        )
        .unwrap();
        let req_id = request_id(&created);
        let rel_path = match &created {
            TreeNode::Request(node) => node.rel_path.clone(),
            _ => unreachable!(),
        };
        load_workspace(&state, &ws_id).unwrap();

        let path = Path::new(&data.data_dir).join(&rel_path);
        let outside = format!("{}# changed outside\n", fs::read_to_string(&path).unwrap());
        fs::write(&path, &outside).unwrap();

        let error = update_request_ops_with_hint(
            &state,
            &ws_id,
            &req_id,
            Some(&rel_path),
            RequestOps {
                headers: Some(KeyValueOps {
                    append: vec![KeyValue {
                        key: "X-Trace".into(),
                        value: "cli".into(),
                        enabled: true,
                        description: None,
                    }],
                    remove: Vec::new(),
                }),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(is_write_conflict(&error), "{error}");
        assert_eq!(fs::read_to_string(&path).unwrap(), outside);
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn a_file_removed_here_does_not_conflict_when_recreated() {
        let dir = temp_dir("baseline-remove");
        let path = dir.join("request.yaml");
        write_yaml(&path, &json!({ "id": "req_1" })).unwrap();
        remove_file(&path).unwrap();
        write_yaml(&path, &json!({ "id": "req_2" })).unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains("req_2"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn self_writes_are_tracked_by_path_and_content() {
        let dir = temp_dir("self-write");
        let written = dir.join("written.yaml");
        atomic_write(&written, "from app").unwrap();
        assert!(is_self_write(&written));

        let external = dir.join("external.yaml");
        fs::write(&external, "from cli").unwrap();
        assert!(!is_self_write(&external));

        // A CLI overwrite of the same path changes the content hash.
        fs::write(&written, "from cli").unwrap();
        assert!(!is_self_write(&written));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn slugify_makes_safe_names() {
        assert_eq!(slugify("Create customer"), "create-customer");
        assert_eq!(slugify("  Hello, World!  "), "hello-world");
        assert_eq!(slugify("a__b"), "a-b");
        assert_eq!(slugify(""), "untitled");
        assert_eq!(slugify("!!!"), "untitled");
        assert_eq!(slugify("Héllo Wörld"), "héllo-wörld");
        assert_eq!(slugify("中文 名称"), "中文-名称");
        assert_eq!(slugify("../../etc/passwd"), "etc-passwd");
    }

    #[test]
    fn unique_paths_get_numeric_suffixes() {
        let dir = temp_dir("unique");
        let first = unique_path_except(&dir, "request", REQUEST_SUFFIX, None);
        assert_eq!(first, dir.join("request.req.yaml"));
        fs::write(&first, "").unwrap();

        let second = unique_path_except(&dir, "request", REQUEST_SUFFIX, None);
        assert_eq!(second, dir.join("request-2.req.yaml"));
        fs::write(&second, "").unwrap();

        let third = unique_path_except(&dir, "request", REQUEST_SUFFIX, None);
        assert_eq!(third, dir.join("request-3.req.yaml"));

        // The current path may be reused (e.g. rename without a slug change).
        let same = unique_path_except(&dir, "request", REQUEST_SUFFIX, Some(&first));
        assert_eq!(same, first);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn deep_merge_keeps_unknown_fields_and_replaces_arrays() {
        let mut base = json!({
            "version": 1,
            "theme": { "mode": "dark", "glass": 72, "unknown": true },
            "ui": { "tabs": { "ws_1": { "open": [] } } },
            "future": { "keep": "me" }
        });
        deep_merge(
            &mut base,
            json!({
                "theme": { "mode": "light" },
                "ui": { "tabs": { "ws_1": { "open": ["req_1"], "active": "req_1" } } },
                "arr": [1, 2, 3]
            }),
        );
        assert_eq!(base["version"], json!(1));
        assert_eq!(base["theme"]["mode"], json!("light"));
        assert_eq!(base["theme"]["glass"], json!(72));
        assert_eq!(base["theme"]["unknown"], json!(true));
        assert_eq!(base["ui"]["tabs"]["ws_1"]["open"], json!(["req_1"]));
        assert_eq!(base["future"]["keep"], json!("me"));
        assert_eq!(base["arr"], json!([1, 2, 3]));
    }

    #[test]
    fn secret_values_are_split_out_of_environment_yaml() {
        let variables = vec![
            EnvironmentVariable {
                key: "baseUrl".into(),
                value: "https://example.com".into(),
                enabled: true,
                secret: false,
            },
            EnvironmentVariable {
                key: "token".into(),
                value: "super-secret".into(),
                enabled: true,
                secret: true,
            },
        ];
        let (stored, secrets) = split_variables(variables);

        assert_eq!(stored[0].value, "https://example.com");
        assert!(!stored[0].secret);
        assert_eq!(stored[1].value, "");
        assert!(stored[1].secret);
        assert_eq!(secrets.get("token").map(String::as_str), Some("super-secret"));
        assert!(!secrets.contains_key("baseUrl"));
    }

    #[test]
    fn order_then_name_sorting() {
        let mut items = vec![(2, "Alpha"), (1, "beta"), (1, "Alpha")];
        items.sort_by(|a, b| order_name_cmp(a.0, a.1, b.0, b.1));
        assert_eq!(items, vec![(1, "Alpha"), (1, "beta"), (2, "Alpha")]);
    }

    #[test]
    fn move_cycle_detection() {
        let folder = Path::new("/yame/tree/examples/folder");
        assert!(path_is_same_or_descendant(folder, folder));
        assert!(path_is_same_or_descendant(
            &folder.join("nested"),
            folder
        ));
        assert!(!path_is_same_or_descendant(
            Path::new("/yame/tree/examples/other"),
            folder
        ));
        assert!(!path_is_same_or_descendant(
            Path::new("/yame/tree/examples/folder-2"),
            folder
        ));
    }

    #[test]
    fn fallback_ids_are_stable() {
        let first = fallback_id("req_", "tree/examples/list-posts.req.yaml");
        let second = fallback_id("req_", "tree/examples/list-posts.req.yaml");
        let other = fallback_id("req_", "tree/examples/create-post.req.yaml");
        assert_eq!(first, second);
        assert_ne!(first, other);
        assert!(first.starts_with("req_"));
        assert_eq!(first.len(), 4 + 12);
    }

    /* -- integration style tests against a temporary YAME_HOME ---------- */

    fn test_state(tag: &str) -> AppState {
        AppState {
            root: temp_dir(tag),
            config: std::sync::Mutex::new(AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            git: crate::state::GitRuntime::default(),
            cookies: std::sync::Mutex::new(std::collections::HashMap::new()),
            scope: std::sync::Mutex::new(crate::state::WriteScope::Strict),
        }
    }

    fn find_node<'a>(nodes: &'a [TreeNode], name: &str) -> Option<&'a TreeNode> {
        for node in nodes {
            if node_name(node) == name {
                return Some(node);
            }
            let children = match node {
                TreeNode::Folder(node) => &node.children,
                TreeNode::Request(_) | TreeNode::Flow(_) => continue,
            };
            if let Some(found) = find_node(children, name) {
                return Some(found);
            }
        }
        None
    }

    fn request_id(node: &TreeNode) -> String {
        match node {
            TreeNode::Request(node) => node.id.clone(),
            _ => panic!("expected a request node"),
        }
    }

    fn folder_id(node: &TreeNode) -> String {
        match node {
            TreeNode::Folder(node) => node.id.clone(),
            _ => panic!("expected a folder node"),
        }
    }

    #[test]
    fn bootstrap_seeds_layout_and_data() {
        let state = test_state("bootstrap");
        let boot = bootstrap(&state).unwrap();

        assert!(state.root.join("config.yaml").is_file());
        assert!(state.root.join("README.md").is_file());
        assert_eq!(boot.workspaces.len(), 1);
        assert_eq!(boot.workspaces[0].name, "Playground");
        assert_eq!(boot.git_available, crate::git::available());

        let data = boot.active_workspace.unwrap();
        let examples = find_node(&data.tree, "Examples").expect("examples folder");
        assert_eq!(examples_node_children(examples), 2);
        assert_eq!(data.environments.len(), 1);
        let env = &data.environments[0];
        assert_eq!(env.name, "Default");
        let base_url = env.variables.iter().find(|v| v.key == "baseUrl").unwrap();
        assert_eq!(base_url.value, DEFAULT_BASE_URL);
        assert_eq!(env.variables.len(), 1);
        assert_eq!(
            data.workspace.active_environment_id.as_deref(),
            Some(env.id.as_str())
        );

        // A second bootstrap must not seed duplicates.
        let boot2 = bootstrap(&state).unwrap();
        assert_eq!(boot2.workspaces.len(), 1);
        assert_eq!(boot2.active_workspace.unwrap().tree.len(), 1);

        // The last workspace cannot be deleted.
        assert!(delete_workspace(&state, &data.workspace.id).is_err());

        fs::remove_dir_all(&state.root).unwrap();
    }

    fn examples_node_children(node: &TreeNode) -> usize {
        match node {
            TreeNode::Folder(node) => node.children.len(),
            _ => panic!("expected a folder"),
        }
    }

    #[test]
    fn tree_mutations_keep_disk_and_tree_in_sync() {
        let state = test_state("tree");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples = find_node(&data.tree, "Examples").unwrap();
        let examples_id = match examples {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };

        let created = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id.clone()),
                node_type: "request".into(),
                name: "Get todo".into(),
            },
        )
        .unwrap();
        assert_eq!(node_name(&created), "Get todo");
        let req_id = request_id(&created);
        let original_rel = match &created {
            TreeNode::Request(node) => node.rel_path.clone(),
            _ => unreachable!(),
        };
        assert_eq!(
            original_rel,
            "tree/examples/get-todo.req.yaml".to_string()
        );

        let renamed = update_request(
            &state,
            &ws_id,
            &req_id,
            RequestPatch {
                name: Some("Fetch todo".into()),
                url: Some("{{baseUrl}}/todos/1".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(node_name(&renamed), "Fetch todo");
        match &renamed {
            TreeNode::Request(node) => {
                assert_eq!(node.rel_path, "tree/examples/fetch-todo.req.yaml");
                assert_eq!(node.url, "{{baseUrl}}/todos/1");
            }
            _ => unreachable!(),
        }
        assert!(!state
            .root
            .join("workspaces/playground")
            .join(&original_rel)
            .exists());

        let folder = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id),
                node_type: "folder".into(),
                name: "Group".into(),
            },
        )
        .unwrap();
        let folder_id = match &folder {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };

        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: req_id.clone(),
                parent_id: Some(folder_id.clone()),
                index: Some(0),
            },
        )
        .unwrap();
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        let moved = find_node(&reloaded.tree, "Fetch todo").unwrap();
        assert_eq!(
            node_rel_path(moved),
            "tree/examples/group/fetch-todo.req.yaml"
        );

        // Moving a folder into itself (or a descendant) is rejected.
        let err = move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: folder_id.clone(),
                parent_id: Some(folder_id),
                index: None,
            },
        )
        .unwrap_err();
        assert!(err.contains("itself"), "unexpected error: {err}");

        // A request cannot be a parent.
        let err = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(req_id),
                node_type: "request".into(),
                name: "Child".into(),
            },
        )
        .unwrap_err();
        assert!(err.contains("cannot contain"));

        delete_node(&state, &ws_id, &request_id(moved)).unwrap();
        let after_delete = load_workspace(&state, &ws_id).unwrap();
        assert!(find_node(&after_delete.tree, "Fetch todo").is_none());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn move_node_reorders_siblings_at_index() {
        let state = test_state("reorder");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let create_id = request_id(find_node(&data.tree, "Create post").unwrap());
        let examples_id = match find_node(&data.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };

        // Index 0 puts the dragged request first among its siblings.
        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: create_id,
                parent_id: Some(examples_id),
                index: Some(0),
            },
        )
        .unwrap();
        let loaded = load_workspace(&state, &ws_id).unwrap();
        let names: Vec<String> = match find_node(&loaded.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => {
                node.children.iter().map(|node| node_name(node).to_string()).collect()
            }
            _ => unreachable!(),
        };
        assert_eq!(names, ["Create post", "List posts"]);

        // Root-level folders reorder like any other container.
        let second = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: None,
                node_type: "folder".into(),
                name: "Second".into(),
            },
        )
        .unwrap();
        let second_id = match second {
            TreeNode::Folder(node) => node.id,
            _ => unreachable!(),
        };
        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: second_id,
                parent_id: None,
                index: Some(0),
            },
        )
        .unwrap();
        let loaded = load_workspace(&state, &ws_id).unwrap();
        let roots: Vec<String> = loaded
            .tree
            .iter()
            .map(|node| node_name(node).to_string())
            .collect();
        assert_eq!(roots, ["Second", "Examples"]);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn root_is_a_container_like_any_other() {
        let state = test_state("root-container");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();

        // A bare parent (None) creates at the workspace root and writes into `tree/`.
        let root_folder = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: None,
                node_type: "folder".into(),
                name: "Billing".into(),
            },
        )
        .unwrap();
        assert_eq!(
            node_rel_path(&root_folder),
            format!("{TREE_DIR}/billing").to_string()
        );
        assert!(folder_id(&root_folder).starts_with("dir_"));
        let root_folder_id = folder_id(&root_folder);

        // The workspace root accepts a request directly too.
        let root_request = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: None,
                node_type: "request".into(),
                name: "Ping".into(),
            },
        )
        .unwrap();
        assert_eq!(
            node_rel_path(&root_request),
            format!("{TREE_DIR}/ping.req.yaml").to_string()
        );

        // A folder can be moved into another folder and back to the root.
        let nested = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(root_folder_id.clone()),
                node_type: "folder".into(),
                name: "Invoices".into(),
            },
        )
        .unwrap();
        let nested_id = folder_id(&nested);
        assert_eq!(
            node_rel_path(&nested),
            format!("{TREE_DIR}/billing/invoices").to_string()
        );

        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: nested_id.clone(),
                parent_id: Some(root_folder_id.clone()),
                index: None,
            },
        )
        .unwrap();
        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: root_folder_id.clone(),
                parent_id: None,
                index: Some(0),
            },
        )
        .unwrap();
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(node_rel_path(find_node(&reloaded.tree, "Billing").unwrap()),
            format!("{TREE_DIR}/billing"));

        // A parent cannot swallow its own descendant.
        let err = move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: root_folder_id,
                parent_id: Some(nested_id),
                index: None,
            },
        )
        .unwrap_err();
        assert!(err.contains("itself"), "unexpected error: {err}");

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn an_old_layout_is_refused_with_the_migration_script() {
        let state = test_state("legacy-layout");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_dir = state.root.join("workspaces/playground");

        // A leftover `collections/` directory.
        let legacy = ws_dir.join(LEGACY_COLLECTIONS_DIR).join("billing");
        fs::create_dir_all(&legacy).unwrap();
        write_yaml(
            &legacy.join(LEGACY_COLLECTION_META),
            &ContainerFile::default(),
        )
        .unwrap();
        let err = load_workspace(&state, &data.workspace.id).unwrap_err();
        assert!(err.contains("scripts/migrate-tree-layout.mjs"), "{err}");
        assert!(err.contains(LEGACY_COLLECTIONS_DIR), "{err}");

        // A stray meta file anywhere in the tree is caught too.
        fs::remove_dir_all(ws_dir.join(LEGACY_COLLECTIONS_DIR)).unwrap();
        let stray = ws_dir.join(TREE_DIR).join("examples").join(LEGACY_COLLECTION_META);
        write_yaml(&stray, &ContainerFile::default()).unwrap();
        let err = load_workspace(&state, &data.workspace.id).unwrap_err();
        assert!(err.contains("scripts/migrate-tree-layout.mjs"), "{err}");

        fs::remove_file(&stray).unwrap();
        assert!(load_workspace(&state, &data.workspace.id).is_ok());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn duplicate_request_clones_and_inserts_after_source() {
        let state = test_state("duplicate-request");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let source_id = request_id(find_node(&data.tree, "List posts").unwrap());
        update_request(
            &state,
            &ws_id,
            &source_id,
            RequestPatch {
                method: Some("POST".into()),
                url: Some("https://example.com/copied".into()),
                docs: Some("copy me".into()),
                ..Default::default()
            },
        )
        .unwrap();

        let copy = duplicate_request(&state, &ws_id, &source_id, "List posts 副本").unwrap();
        let TreeNode::Request(copy_node) = &copy else {
            panic!("expected a request node");
        };
        assert_ne!(copy_node.id, source_id);
        assert_eq!(copy_node.name, "List posts 副本");
        assert_eq!(copy_node.method, "POST");
        assert_eq!(copy_node.url, "https://example.com/copied");
        assert_eq!(copy_node.docs, "copy me");

        let loaded = load_workspace(&state, &ws_id).unwrap();
        let names: Vec<String> = match find_node(&loaded.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => {
                node.children.iter().map(|node| node_name(node).to_string()).collect()
            }
            _ => unreachable!(),
        };
        assert_eq!(names, ["List posts", "List posts 副本", "Create post"]);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn move_workspace_reorders_and_persists_order() {
        let state = test_state("workspace-reorder");
        let first = bootstrap(&state).unwrap().workspaces[0].id.clone();
        let second = create_workspace(&state, "Second").unwrap().id;
        let third = create_workspace(&state, "Third").unwrap().id;

        move_workspace(&state, &third, 0).unwrap();
        let records = list_workspaces(&state.root).unwrap();
        let ids: Vec<&str> = records.iter().map(|record| record.file.id.as_str()).collect();
        assert_eq!(ids, [&third, &first, &second]);
        let orders: Vec<i64> = records.iter().map(|record| record.file.order).collect();
        assert_eq!(orders, [1, 2, 3]);
        // Colours belong to the project and survive reordering.
        let colors: Vec<&str> = records.iter().map(|record| record.file.color.as_str()).collect();
        assert_eq!(colors, ["amber", "violet", "mint"]);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn duplicate_flow_copies_steps_and_inserts_after_source() {
        let state = test_state("duplicate-flow");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples_id = folder_id(find_node(&data.tree, "Examples").unwrap());
        let request = request_id(find_node(&data.tree, "List posts").unwrap());
        let flow = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id),
                node_type: "flow".into(),
                name: "Checkout".into(),
            },
        )
        .unwrap();
        let TreeNode::Flow(flow) = &flow else {
            panic!("expected a flow node");
        };
        let source_id = flow.id.clone();
        update_flow(
            &state,
            &ws_id,
            &source_id,
            FlowPatch {
                name: None,
                steps: Some(vec![
                    FlowStep { request_id: request.clone() },
                    FlowStep { request_id: request.clone() },
                ]),
            },
        )
        .unwrap();

        let copy = duplicate_flow(&state, &ws_id, &source_id, "Checkout copy").unwrap();
        let TreeNode::Flow(copy_node) = &copy else {
            panic!("expected a flow node");
        };
        assert_ne!(copy_node.id, source_id);
        assert_eq!(copy_node.name, "Checkout copy");
        let step_ids: Vec<&str> =
            copy_node.steps.iter().map(|step| step.request_id.as_str()).collect();
        assert_eq!(step_ids, [request.as_str(), request.as_str()]);

        let loaded = load_workspace(&state, &ws_id).unwrap();
        let names: Vec<String> = match find_node(&loaded.tree, "Examples").unwrap() {
            TreeNode::Folder(node) => node
                .children
                .iter()
                .map(|node| node_name(node).to_string())
                .collect(),
            _ => unreachable!(),
        };
        assert_eq!(names, ["List posts", "Create post", "Checkout", "Checkout copy"]);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn bootstrap_assigns_colors_to_legacy_workspaces() {
        let state = test_state("color-backfill");
        bootstrap(&state).unwrap();
        let record = list_workspaces(&state.root).unwrap().remove(0);
        let mut file = record.file.clone();
        file.color = String::new();
        write_workspace_file(&record.dir, &file).unwrap();

        let boot = bootstrap(&state).unwrap();
        assert_eq!(boot.workspaces[0].color, "violet");
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn request_updates_accept_a_rel_path_hint() {
        let state = test_state("hint");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let request = find_node(&data.tree, "List posts").expect("seeded request");
        let id = request_id(request);
        let rel_path = match request {
            TreeNode::Request(node) => node.rel_path.clone(),
            _ => unreachable!(),
        };

        let hinted = update_request_with_hint(
            &state,
            &ws_id,
            &id,
            Some(&rel_path),
            RequestPatch {
                url: Some("https://example.com/hinted".into()),
                ..Default::default()
            },
        )
        .unwrap();
        match hinted {
            TreeNode::Request(node) => assert_eq!(node.url, "https://example.com/hinted"),
            _ => panic!("expected a request node"),
        }

        // A stale hint falls back to scanning the workspace.
        let scanned = update_request_with_hint(
            &state,
            &ws_id,
            &id,
            Some("tree/missing.req.yaml"),
            RequestPatch {
                url: Some("https://example.com/fallback".into()),
                ..Default::default()
            },
        )
        .unwrap();
        match scanned {
            TreeNode::Request(node) => assert_eq!(node.url, "https://example.com/fallback"),
            _ => panic!("expected a request node"),
        }

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn unchanged_request_update_keeps_file() {
        let state = test_state("noop-request");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let request = find_node(&data.tree, "List posts").expect("seeded request");
        let (id, rel_path, url) = match request {
            TreeNode::Request(node) => (
                node.id.clone(),
                node.rel_path.clone(),
                node.url.clone(),
            ),
            _ => panic!("expected a request node"),
        };
        let url_original = url.clone();
        let path = workspace_dir(&state, &ws_id)
            .unwrap()
            .join(&rel_path);
        let before = fs::read_to_string(&path).unwrap();

        let saved = update_request(
            &state,
            &ws_id,
            &id,
            RequestPatch {
                url: Some(url),
                ..Default::default()
            },
        )
        .unwrap();
        match saved {
            TreeNode::Request(node) => assert_eq!(node.url, url_original),
            _ => panic!("expected a request node"),
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), before);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn reverting_request_to_committed_content_clears_git_diff() {
        if !crate::git::available() {
            return;
        }
        let state = test_state("revert-request");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let request = find_node(&data.tree, "List posts").expect("seeded request");
        let (id, rel_path, original_body) = match request {
            TreeNode::Request(node) => (node.id.clone(), node.rel_path.clone(), node.body.clone()),
            _ => panic!("expected a request node"),
        };
        let ws_dir = workspace_dir(&state, &ws_id).unwrap();
        let request_path = ws_dir.join(&rel_path);
        let legacy = format!(
            "{}updatedAt: 2026-01-01T00:00:00Z\n",
            fs::read_to_string(&request_path).unwrap()
        );
        fs::write(&request_path, &legacy).unwrap();
        // Committed outside the app: reload so the saves below start clean.
        reset_baselines(&ws_dir);
        let run_git = |args: &[&str]| {
            let status = std::process::Command::new("git")
                .args(args)
                .current_dir(&ws_dir)
                .output()
                .unwrap();
            assert!(
                status.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&status.stderr)
            );
        };
        run_git(&["init", "-b", "main"]);
        run_git(&["config", "user.email", "test@example.com"]);
        run_git(&["config", "user.name", "Test"]);
        run_git(&["add", "-A"]);
        run_git(&["commit", "-m", "init"]);

        let mut changed_body = original_body.clone();
        changed_body.body_type = "json".into();
        update_request(
            &state,
            &ws_id,
            &id,
            RequestPatch {
                body: Some(changed_body),
                ..Default::default()
            },
        )
        .unwrap();
        let diff = std::process::Command::new("git")
            .args(["diff", "--quiet"])
            .current_dir(&ws_dir)
            .status()
            .unwrap();
        assert!(!diff.success());

        update_request(
            &state,
            &ws_id,
            &id,
            RequestPatch {
                body: Some(original_body),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(fs::read_to_string(&request_path).unwrap(), legacy);
        let clean = std::process::Command::new("git")
            .args(["status", "--porcelain"])
            .current_dir(&ws_dir)
            .output()
            .unwrap();
        assert!(clean.status.success());
        assert!(String::from_utf8_lossy(&clean.stdout).trim().is_empty());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn legacy_default_skills_dir_is_migrated() {
        let state = test_state("skills-migrate");
        bootstrap(&state).unwrap();
        let config_path = state.root.join("config.yaml");
        let mut raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        raw["agent"]["skillsDir"] = json!("~/agents/skills");
        raw["futureFeature"] = json!({ "enabled": true });
        fs::write(&config_path, serde_yaml::to_string(&raw).unwrap()).unwrap();
        // Edited outside this process: loading it again is what moves the baseline.
        reset_baselines(&state.root);

        let config = load_config(&state.root).unwrap();
        assert_eq!(config.agent.skills_dir, "~/.agents/skills");
        let saved: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(saved["agent"]["skillsDir"], json!("~/.agents/skills"));
        assert_eq!(saved["futureFeature"]["enabled"], json!(true));

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn active_environment_is_stored_in_local_config() {
        let state = test_state("active-env-config");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let default_env = data.environments[0].id.clone();
        let workspace_yaml_path = state.root.join("workspaces/playground/workspace.yaml");
        let config_path = state.root.join("config.yaml");

        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            config_raw["ui"]["activeEnvironmentIds"][ws_id.as_str()],
            json!(default_env)
        );
        assert!(!fs::read_to_string(&workspace_yaml_path)
            .unwrap()
            .contains("activeEnvironmentId"));

        let second = save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: None,
                    name: "Staging".into(),
                    variables: vec![EnvironmentVariable {
                        key: "baseUrl".into(),
                        value: "https://staging.example.com".into(),
                        enabled: true,
                        secret: false,
                    }],
                    make_active: true,
                },
            },
        )
        .unwrap();
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(
            reloaded.workspace.active_environment_id.as_deref(),
            Some(second.id.as_str())
        );
        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            config_raw["ui"]["activeEnvironmentIds"][ws_id.as_str()],
            json!(second.id)
        );
        let workspace_yaml = fs::read_to_string(&workspace_yaml_path).unwrap();
        assert!(!workspace_yaml.contains("activeEnvironmentId"));
        assert!(!workspace_yaml.contains(&second.id));

        // A stale full-config patch from the frontend must not revert it.
        let mut stale = json!({ "ui": { "activeEnvironmentIds": {} } });
        stale["ui"]["activeEnvironmentIds"][ws_id.as_str()] = json!(default_env);
        patch_config(&state, stale).unwrap();
        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            config_raw["ui"]["activeEnvironmentIds"][ws_id.as_str()],
            json!(second.id)
        );

        let next = delete_environment(&state, &ws_id, &second.id).unwrap();
        assert_eq!(next.as_deref(), Some(default_env.as_str()));
        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            config_raw["ui"]["activeEnvironmentIds"][ws_id.as_str()],
            json!(default_env)
        );

        let other = create_workspace(&state, "Other").unwrap();
        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert!(config_raw["ui"]["activeEnvironmentIds"][other.id.as_str()].is_string());
        delete_workspace(&state, &other.id).unwrap();
        let config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert!(config_raw["ui"]["activeEnvironmentIds"]
            .get(other.id.as_str())
            .is_none());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn legacy_workspace_active_environment_migrates_to_config() {
        let state = test_state("active-env-legacy");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let env_id = data.environments[0].id.clone();
        let workspace_yaml_path = state.root.join("workspaces/playground/workspace.yaml");
        let config_path = state.root.join("config.yaml");

        let mut workspace_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&workspace_yaml_path).unwrap()).unwrap();
        workspace_raw["activeEnvironmentId"] = json!(env_id);
        fs::write(
            &workspace_yaml_path,
            serde_yaml::to_string(&workspace_raw).unwrap(),
        )
        .unwrap();
        // A hand edit outside the app: reload before the migration saves.
        reset_baselines(&state.root);
        let mut config_raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        config_raw["ui"]
            .as_object_mut()
            .unwrap()
            .remove("activeEnvironmentIds");
        fs::write(&config_path, serde_yaml::to_string(&config_raw).unwrap()).unwrap();

        let boot = bootstrap(&state).unwrap();
        assert_eq!(
            boot.active_workspace
                .unwrap()
                .workspace
                .active_environment_id
                .as_deref(),
            Some(env_id.as_str())
        );
        let saved_workspace = fs::read_to_string(&workspace_yaml_path).unwrap();
        assert!(!saved_workspace.contains("activeEnvironmentId"));
        let saved_config: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            saved_config["ui"]["activeEnvironmentIds"][ws_id.as_str()],
            json!(env_id)
        );

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn environment_secrets_never_hit_environment_yaml() {
        let state = test_state("env");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let default_env = data.environments[0].clone();

        let saved = save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: Some(default_env.id.clone()),
                    name: "Default".into(),
                    variables: vec![
                        EnvironmentVariable {
                            key: "baseUrl".into(),
                            value: DEFAULT_BASE_URL.into(),
                            enabled: true,
                            secret: false,
                        },
                        EnvironmentVariable {
                            key: "token".into(),
                            value: "top-secret-value".into(),
                            enabled: true,
                            secret: true,
                        },
                    ],
                    make_active: true,
                },
            },
        )
        .unwrap();
        let token = saved.variables.iter().find(|v| v.key == "token").unwrap();
        assert_eq!(token.value, "top-secret-value");

        let env_yaml = fs::read_to_string(
            state
                .root
                .join("workspaces/playground/environments/default.yaml"),
        )
        .unwrap();
        assert!(!env_yaml.contains("top-secret-value"));
        let secrets_yaml =
            fs::read_to_string(state.root.join("workspaces/playground/.secrets.yaml")).unwrap();
        assert!(secrets_yaml.contains("top-secret-value"));

        let reloaded = load_workspace(&state, &ws_id).unwrap();
        let token = reloaded.environments[0]
            .variables
            .iter()
            .find(|v| v.key == "token")
            .unwrap();
        assert_eq!(token.value, "top-secret-value");

        // A second environment can become active and deletion falls back.
        let second = save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: None,
                    name: "Staging".into(),
                    variables: vec![EnvironmentVariable {
                        key: "baseUrl".into(),
                        value: "https://staging.example.com".into(),
                        enabled: true,
                        secret: false,
                    }],
                    make_active: true,
                },
            },
        )
        .unwrap();
        let new_active = delete_environment(&state, &ws_id, &second.id).unwrap();
        assert_eq!(new_active.as_deref(), Some(default_env.id.as_str()));
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(reloaded.workspace.active_environment_id, new_active);

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn workspaces_create_rename_switch_and_delete() {
        let state = test_state("workspaces");
        let boot = bootstrap(&state).unwrap();
        let first_id = boot.workspaces[0].id.clone();

        let second = create_workspace(&state, "Second Space").unwrap();
        assert_eq!(second.name, "Second Space");
        assert_eq!(second.slug, "second-space");
        let second_data = load_workspace(&state, &second.id).unwrap();
        assert_eq!(second_data.environments.len(), 1);
        assert_eq!(second_data.environments[0].name, "Default");

        // Creating a workspace does not steal the active workspace.
        let boot2 = bootstrap(&state).unwrap();
        assert_eq!(boot2.workspaces.len(), 2);
        assert_eq!(
            boot2.config.active_workspace_id.as_deref(),
            Some(first_id.as_str())
        );

        set_active_workspace(&state, &second.id).unwrap();
        let boot3 = bootstrap(&state).unwrap();
        assert_eq!(
            boot3.active_workspace.unwrap().workspace.id,
            second.id
        );

        let renamed = rename_workspace(&state, &second.id, "Renamed Space").unwrap();
        assert_eq!(renamed.name, "Renamed Space");
        assert_eq!(renamed.slug, "renamed-space");
        assert!(state
            .root
            .join("workspaces/renamed-space/workspace.yaml")
            .is_file());
        assert!(!state.root.join("workspaces/second-space").exists());

        delete_workspace(&state, &second.id).unwrap();
        let boot4 = bootstrap(&state).unwrap();
        assert_eq!(boot4.workspaces.len(), 1);
        assert_eq!(
            boot4.config.active_workspace_id.as_deref(),
            Some(first_id.as_str())
        );

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn patch_config_preserves_unknown_fields() {
        let state = test_state("config");
        bootstrap(&state).unwrap();

        let config_path = state.root.join("config.yaml");
        let mut raw: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        raw["futureFeature"] = json!({ "enabled": true });
        fs::write(&config_path, serde_yaml::to_string(&raw).unwrap()).unwrap();
        // Written by someone else: pick the file up before saving over it.
        reset_baselines(&state.root);

        let updated = patch_config(&state, json!({ "theme": { "mode": "light" } })).unwrap();
        assert_eq!(updated.theme.mode, "light");
        assert_eq!(updated.ui.sidebar_width, 286);
        assert_eq!(state.config().theme.mode, "light");

        let saved: serde_json::Value =
            serde_yaml::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(saved["futureFeature"]["enabled"], json!(true));
        assert_eq!(saved["theme"]["mode"], json!("light"));

        // Per-workspace hidden folder ids are local UI state and patch cleanly.
        let hidden = patch_config(
            &state,
            json!({ "ui": { "hiddenCaseFolderIds": { "ws_demo": ["dir_a", "dir_b"] } } }),
        )
        .unwrap();
        assert_eq!(
            hidden
                .ui
                .hidden_case_folder_ids
                .get("ws_demo")
                .map(Vec::as_slice),
            Some(["dir_a".to_string(), "dir_b".to_string()].as_slice())
        );
        let cleared = patch_config(
            &state,
            json!({ "ui": { "hiddenCaseFolderIds": { "ws_demo": ["dir_b"] } } }),
        )
        .unwrap();
        assert_eq!(
            cleared
                .ui
                .hidden_case_folder_ids
                .get("ws_demo")
                .map(Vec::as_slice),
            Some(["dir_b".to_string()].as_slice())
        );

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn history_is_prepended_and_capped_by_config() {
        let state = test_state("history");
        let boot = bootstrap(&state).unwrap();
        let ws_id = boot.active_workspace.as_ref().unwrap().workspace.id.clone();
        let mut config = state.config();
        config.history.limit = 5;
        state.set_config(config);

        for index in 0..160u16 {
            add_history(
                &state,
                &ws_id,
                HistoryInput {
                    method: "GET".into(),
                    url: format!("https://example.com/{index}"),
                    status: Some(200),
                    time_ms: Some(10),
                    size: Some(2),
                    request_id: None,
                    request_name: None,
                    error: None,
                    environment_name: Some(None),
                },
            )
            .unwrap();
        }
        let data = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(data.history.len(), 5);
        assert_eq!(data.history[0].url, "https://example.com/159");
        assert!(data.history[0].id.starts_with("hist_"));

        clear_history(&state, &ws_id).unwrap();
        let data = load_workspace(&state, &ws_id).unwrap();
        assert!(data.history.is_empty());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn record_send_persists_and_clears_snapshots() {
        let state = test_state("snapshots");
        let boot = bootstrap(&state).unwrap();
        let ws_id = boot.active_workspace.as_ref().unwrap().workspace.id.clone();
        let input = SendRequestInput {
            request_id: "req_1".into(),
            method: "GET".into(),
            url: "https://example.com/posts".into(),
            headers: vec![KeyValue {
                key: "Accept".into(),
                value: "application/json".into(),
                enabled: true,
                description: None,
            }],
            body: WireBody::default(),
            timeout_ms: 30_000,
            follow_redirects: true,
            max_redirects: 10,
            verify_tls: true,
            use_cookie_jar: true,
        };
        let response = HttpResponse {
            request_id: "req_1".into(),
            ok: true,
            status: 200,
            status_text: "OK".into(),
            http_version: "HTTP/1.1".into(),
            headers: vec![("content-type".into(), "application/json".into())],
            body_text: Some("{\"ok\":true}".into()),
            body_base64: None,
            content_type: Some("application/json".into()),
            size: 11,
            time_ms: 8,
            header_time_ms: 3,
            final_url: "https://example.com/posts".into(),
            truncated: false,
            cookies: Vec::new(),
            cookie_jar: None,
            error: None,
        };

        let entry = record_send(
            &state,
            &ws_id,
            &input,
            &response,
            Some("Posts".into()),
            Some(Some("Staging".into())),
        )
        .unwrap();
        assert!(entry.has_snapshot);
        assert_eq!(entry.environment_name, Some(Some("Staging".into())));
        let data = load_workspace(&state, &ws_id).unwrap();
        assert!(data.history[0].has_snapshot);
        assert_eq!(
            data.history[0].environment_name,
            Some(Some("Staging".into()))
        );
        // An entry from before the field existed stays absent; an explicit
        // "no environment" stays null instead of collapsing into it.
        for environment_name in [None, Some(None)] {
            add_history(
                &state,
                &ws_id,
                HistoryInput {
                    method: "GET".into(),
                    url: "https://example.com/legacy".into(),
                    status: Some(200),
                    time_ms: Some(1),
                    size: Some(2),
                    request_id: None,
                    request_name: None,
                    error: None,
                    environment_name,
                },
            )
            .unwrap();
        }
        let data = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(data.history[0].environment_name, Some(None));
        assert_eq!(data.history[1].environment_name, None);
        assert_eq!(
            data.history[2].environment_name,
            Some(Some("Staging".into()))
        );
        let snapshot = read_history_snapshot(&state, &ws_id, &entry.id)
            .unwrap()
            .expect("snapshot");
        assert_eq!(snapshot.request.url, input.url);
        assert_eq!(snapshot.response.body_text.as_deref(), Some("{\"ok\":true}"));

        clear_history(&state, &ws_id).unwrap();
        assert!(read_history_snapshot(&state, &ws_id, &entry.id)
            .unwrap()
            .is_none());

        assert!(read_history_snapshot(&state, &ws_id, "../config").is_err());
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn hooks_roundtrip_through_workspace_and_request_yaml() {
        let state = test_state("hooks");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let request = find_node(&data.tree, "List posts").expect("seeded request");
        let request_id = request_id(request);

        let global = Hook {
            id: "hook_global".into(),
            name: "Global trace".into(),
            enabled: true,
            timing: "pre".into(),
            hook_type: "script".into(),
            script: "ym.console.log('trace')".into(),
            request_id: None,
            extractions: Vec::new(),
            continue_on_error: false,
            ..Default::default()
        };
        let saved = save_workspace_hooks(
            &state,
            SaveWorkspaceHooksInput {
                workspace_id: ws_id.clone(),
                hooks: vec![global],
            },
        )
        .unwrap();
        assert_eq!(saved.len(), 1);

        let loaded = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(loaded.hooks.len(), 1);
        assert_eq!(loaded.hooks[0].name, "Global trace");
        assert!(state
            .root
            .join("workspaces/playground/workspace.yaml")
            .is_file());

        let hook = Hook {
            id: "hook_extract".into(),
            name: "Save id".into(),
            enabled: true,
            timing: "post".into(),
            hook_type: "extract".into(),
            script: String::new(),
            request_id: None,
            extractions: vec![HookExtraction {
                json_path: "$.id".into(),
                header: None,
                variable: "customerId".into(),
                secret: true,
            }],
            continue_on_error: true,
            ..Default::default()
        };
        update_request(
            &state,
            &ws_id,
            &request_id,
            RequestPatch {
                hooks: Some(vec![hook]),
                disabled_global_hook_ids: Some(vec!["hook_global".into()]),
                ..Default::default()
            },
        )
        .unwrap();

        let loaded = load_workspace(&state, &ws_id).unwrap();
        let node = find_node(&loaded.tree, "List posts").expect("request still present");
        match node {
            TreeNode::Request(request) => {
                assert_eq!(request.disabled_global_hook_ids, vec!["hook_global"]);
                assert_eq!(request.hooks.len(), 1);
                assert_eq!(request.hooks[0].hook_type, "extract");
                assert_eq!(request.hooks[0].timing, "post");
                assert_eq!(request.hooks[0].extractions[0].variable, "customerId");
                let yaml = fs::read_to_string(
                    state
                        .root
                        .join("workspaces/playground")
                        .join(&request.rel_path),
                )
                .unwrap();
                assert!(yaml.contains("hook_extract"));
                assert!(yaml.contains("disabledGlobalHookIds"));
            }
            _ => panic!("expected a request node"),
        }

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn normalize_hooks_keeps_delay_and_set_in_shape() {
        let hooks = normalize_hooks(vec![
            Hook {
                id: "hook_delay".into(),
                name: " Throttle ".into(),
                hook_type: "DELAY".into(),
                timing: "post".into(),
                delay_ms: 999_999,
                ..Default::default()
            },
            Hook {
                id: "hook_set".into(),
                name: "Vars".into(),
                hook_type: "set".into(),
                timing: "pre".into(),
                variables: vec![
                    HookVariable {
                        key: "  ".into(),
                        value: "dropped".into(),
                        secret: false,
                    },
                    HookVariable {
                        key: " debug ".into(),
                        value: "true".into(),
                        secret: true,
                    },
                ],
                ..Default::default()
            },
        ]);
        assert_eq!(hooks[0].hook_type, "delay");
        assert_eq!(hooks[0].name, "Throttle");
        assert_eq!(hooks[0].timing, "post");
        assert_eq!(hooks[0].delay_ms, HOOK_DELAY_MAX_MS);
        assert_eq!(hooks[1].hook_type, "set");
        assert_eq!(hooks[1].timing, "pre");
        assert_eq!(hooks[1].variables.len(), 1);
        assert_eq!(hooks[1].variables[0].key, "debug");
        assert_eq!(hooks[1].variables[0].value, "true");
        assert!(hooks[1].variables[0].secret);
    }

    #[test]
    fn environment_variable_updates_upsert_and_split_secrets() {
        let state = test_state("env-updates");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let env_id = data.environments[0].id.clone();

        let env = set_environment_variables(
            &state,
            SetEnvironmentVariablesInput {
                workspace_id: ws_id.clone(),
                env_id: env_id.clone(),
                updates: vec![
                    EnvironmentVariableUpdate {
                        key: "newToken".into(),
                        value: "s3cret-value".into(),
                        enabled: true,
                        secret: true,
                        remove: false,
                    },
                    EnvironmentVariableUpdate {
                        key: "plain".into(),
                        value: "visible".into(),
                        enabled: true,
                        secret: false,
                        remove: false,
                    },
                    EnvironmentVariableUpdate {
                        key: "baseUrl".into(),
                        value: String::new(),
                        enabled: true,
                        secret: false,
                        remove: true,
                    },
                ],
            },
        )
        .unwrap();

        let token = env.variables.iter().find(|v| v.key == "newToken").unwrap();
        assert_eq!(token.value, "s3cret-value");
        assert!(token.secret);
        let plain = env.variables.iter().find(|v| v.key == "plain").unwrap();
        assert_eq!(plain.value, "visible");
        assert!(!plain.secret);
        assert!(!env.variables.iter().any(|v| v.key == "baseUrl"));

        let env_yaml = fs::read_to_string(
            state
                .root
                .join("workspaces/playground")
                .join(&env.rel_path),
        )
        .unwrap();
        let secrets_yaml =
            fs::read_to_string(state.root.join("workspaces/playground/.secrets.yaml")).unwrap();
        assert!(!env_yaml.contains("s3cret-value"));
        assert!(secrets_yaml.contains("s3cret-value"));
        assert!(env_yaml.contains("visible"));

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn secret_keys_are_shared_across_environments() {
        let state = test_state("env-secret-sync");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let default_env = data.environments[0].clone();

        let staging = save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: None,
                    name: "Staging".into(),
                    variables: vec![
                        EnvironmentVariable {
                            key: "baseUrl".into(),
                            value: "https://staging.example.com".into(),
                            enabled: true,
                            secret: false,
                        },
                        EnvironmentVariable {
                            key: "token".into(),
                            value: "staging-token".into(),
                            enabled: true,
                            secret: false,
                        },
                    ],
                    make_active: false,
                },
            },
        )
        .unwrap();

        let save_default = |secret: bool| {
            save_environment(
                &state,
                SaveEnvironmentInput {
                    workspace_id: ws_id.clone(),
                    env: EnvironmentInput {
                        id: Some(default_env.id.clone()),
                        name: "Default".into(),
                        variables: vec![
                            EnvironmentVariable {
                                key: "baseUrl".into(),
                                value: DEFAULT_BASE_URL.into(),
                                enabled: true,
                                secret: false,
                            },
                            EnvironmentVariable {
                                key: "token".into(),
                                value: "prod-token".into(),
                                enabled: true,
                                secret,
                            },
                        ],
                        make_active: false,
                    },
                },
            )
            .unwrap()
        };

        save_default(true);

        let loaded = load_workspace(&state, &ws_id).unwrap();
        for environment in &loaded.environments {
            let token = environment
                .variables
                .iter()
                .find(|variable| variable.key == "token")
                .unwrap();
            assert!(token.secret, "{} should mark token secret", environment.name);
        }
        let default = loaded
            .environments
            .iter()
            .find(|environment| environment.id == default_env.id)
            .unwrap();
        let staging = loaded
            .environments
            .iter()
            .find(|environment| environment.id == staging.id)
            .unwrap();
        assert_eq!(
            default
                .variables
                .iter()
                .find(|variable| variable.key == "token")
                .unwrap()
                .value,
            "prod-token"
        );
        assert_eq!(
            staging
                .variables
                .iter()
                .find(|variable| variable.key == "token")
                .unwrap()
                .value,
            "staging-token"
        );
        let staging_yaml = fs::read_to_string(
            state
                .root
                .join("workspaces/playground")
                .join(&staging.rel_path),
        )
        .unwrap();
        let secrets_yaml =
            fs::read_to_string(state.root.join("workspaces/playground/.secrets.yaml")).unwrap();
        assert!(!staging_yaml.contains("staging-token"));
        assert!(secrets_yaml.contains("staging-token"));
        assert!(secrets_yaml.contains("prod-token"));

        save_default(false);

        let loaded = load_workspace(&state, &ws_id).unwrap();
        let staging = loaded
            .environments
            .iter()
            .find(|environment| environment.id == staging.id)
            .unwrap();
        let token = staging
            .variables
            .iter()
            .find(|variable| variable.key == "token")
            .unwrap();
        assert!(!token.secret);
        assert_eq!(token.value, "staging-token");
        let staging_yaml = fs::read_to_string(
            state
                .root
                .join("workspaces/playground")
                .join(&staging.rel_path),
        )
        .unwrap();
        assert!(staging_yaml.contains("staging-token"));

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn new_environment_inherits_secret_flag_for_known_key() {
        let state = test_state("env-secret-inherit");
        let data = bootstrap(&state).unwrap().active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let default_env = data.environments[0].clone();

        save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: Some(default_env.id.clone()),
                    name: "Default".into(),
                    variables: vec![
                        EnvironmentVariable {
                            key: "baseUrl".into(),
                            value: DEFAULT_BASE_URL.into(),
                            enabled: true,
                            secret: false,
                        },
                        EnvironmentVariable {
                            key: "token".into(),
                            value: "prod-token".into(),
                            enabled: true,
                            secret: true,
                        },
                    ],
                    make_active: false,
                },
            },
        )
        .unwrap();

        let staging = save_environment(
            &state,
            SaveEnvironmentInput {
                workspace_id: ws_id.clone(),
                env: EnvironmentInput {
                    id: None,
                    name: "Staging".into(),
                    variables: vec![EnvironmentVariable {
                        key: "token".into(),
                        value: "staging-token".into(),
                        enabled: true,
                        secret: false,
                    }],
                    make_active: false,
                },
            },
        )
        .unwrap();

        let token = staging
            .variables
            .iter()
            .find(|variable| variable.key == "token")
            .unwrap();
        assert!(token.secret);
        assert_eq!(token.value, "staging-token");
        let staging_yaml = fs::read_to_string(
            state
                .root
                .join("workspaces/playground")
                .join(&staging.rel_path),
        )
        .unwrap();
        assert!(!staging_yaml.contains("staging-token"));

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn an_environment_save_after_a_cli_write_is_a_conflict_unless_forced() {
        let state = test_state("env-conflict");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let default_env = data.environments[0].clone();
        let env_path = Path::new(&data.data_dir).join(&default_env.rel_path);

        // The app loads the workspace; that read is its baseline.
        load_workspace(&state, &ws_id).unwrap();

        // The CLI runs `env set Default FOO=1`, rewriting the file behind the app.
        let mut disk: serde_yaml::Value =
            serde_yaml::from_str(&fs::read_to_string(&env_path).unwrap()).unwrap();
        let foo: serde_yaml::Value =
            serde_yaml::from_str("key: FOO\nvalue: '1'\nenabled: true\nsecret: false").unwrap();
        disk["variables"].as_sequence_mut().unwrap().push(foo);
        fs::write(&env_path, serde_yaml::to_string(&disk).unwrap()).unwrap();

        let mut local = default_env.variables.clone();
        local.push(EnvironmentVariable {
            key: "LOCAL".into(),
            value: "mine".into(),
            enabled: true,
            secret: false,
        });
        let save = || {
            save_environment(
                &state,
                SaveEnvironmentInput {
                    workspace_id: ws_id.clone(),
                    env: EnvironmentInput {
                        id: Some(default_env.id.clone()),
                        name: default_env.name.clone(),
                        variables: local.clone(),
                        make_active: false,
                    },
                },
            )
        };

        let error = save().unwrap_err();
        assert!(is_write_conflict(&error), "{error}");
        let after_strict = fs::read_to_string(&env_path).unwrap();
        assert!(after_strict.contains("FOO"));
        assert!(!after_strict.contains("LOCAL"));

        // "Keep my edit" forces the whole draft over the CLI's write.
        state.with_write_scope(WriteScope::Force, save).unwrap();
        let after_force = fs::read_to_string(&env_path).unwrap();
        assert!(after_force.contains("LOCAL"));
        assert!(!after_force.contains("FOO"));

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn flows_roundtrip_create_update_rename_move_and_delete() {
        let state = test_state("flows");
        let boot = bootstrap(&state).unwrap();
        let data = boot.active_workspace.unwrap();
        let ws_id = data.workspace.id.clone();
        let examples = find_node(&data.tree, "Examples").unwrap();
        let examples_id = match examples {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };
        let request = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id.clone()),
                node_type: "request".into(),
                name: "Login".into(),
            },
        )
        .unwrap();
        let request_id = request_id(&request);
        let flow = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id.clone()),
                node_type: "flow".into(),
                name: "Checkout".into(),
            },
        )
        .unwrap();
        let TreeNode::Flow(flow_node) = &flow else {
            panic!("expected a flow node");
        };
        assert_eq!(flow_node.rel_path, "tree/examples/checkout.flow.yaml");

        let updated = update_flow(
            &state,
            &ws_id,
            &flow_node.id,
            FlowPatch {
                name: None,
                steps: Some(vec![
                    FlowStep { request_id: request_id.clone() },
                    FlowStep { request_id: String::new() },
                ]),
            },
        )
        .unwrap();
        let TreeNode::Flow(updated_node) = &updated else {
            panic!("expected a flow node");
        };
        assert_eq!(updated_node.steps.len(), 1);
        assert_eq!(updated_node.steps[0].request_id, request_id);

        let reloaded = load_workspace(&state, &ws_id).unwrap();
        let stored = find_node(&reloaded.tree, "Checkout").unwrap();
        assert!(matches!(stored, TreeNode::Flow(node) if node.steps.len() == 1));

        let renamed = rename_node(&state, &ws_id, &flow_node.id, "Purchase").unwrap();
        assert_eq!(node_name(&renamed), "Purchase");
        assert_eq!(node_rel_path(&renamed), "tree/examples/purchase.flow.yaml");

        let folder = create_node(
            &state,
            CreateNodeInput {
                workspace_id: ws_id.clone(),
                parent_id: Some(examples_id.clone()),
                node_type: "folder".into(),
                name: "Flows".into(),
            },
        )
        .unwrap();
        let folder_id = match &folder {
            TreeNode::Folder(node) => node.id.clone(),
            _ => unreachable!(),
        };
        move_node(
            &state,
            MoveNodeInput {
                workspace_id: ws_id.clone(),
                node_id: flow_node.id.clone(),
                parent_id: Some(folder_id.clone()),
                index: None,
            },
        )
        .unwrap();
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        assert_eq!(
            node_rel_path(find_node(&reloaded.tree, "Purchase").unwrap()),
            "tree/examples/flows/purchase.flow.yaml"
        );

        delete_node(&state, &ws_id, &flow_node.id).unwrap();
        let reloaded = load_workspace(&state, &ws_id).unwrap();
        assert!(find_node(&reloaded.tree, "Purchase").is_none());

        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn legacy_request_without_oauth2_fields_gets_defaults() {
        let legacy = RequestFile {
            id: "req_legacy".into(),
            name: "Legacy OAuth".into(),
            method: "GET".into(),
            url: "https://api.test/oauth".into(),
            auth: serde_yaml::from_str("type: oauth2\n").unwrap(),
            ..Default::default()
        };
        let normalized = normalize_request(legacy);
        assert_eq!(normalized.auth.auth_type, "oauth2");
        assert_eq!(normalized.auth.oauth2.grant_type, "authorization_code");
        assert_eq!(normalized.auth.oauth2.redirect_port, 53682);
        assert_eq!(
            normalized.auth.oauth2.redirect_uri,
            "http://127.0.0.1:53682/callback"
        );
        assert_eq!(normalized.auth.oauth2.client_auth, "client_secret_post");

        let default_file = RequestFile {
            id: "req_plain".into(),
            name: "Plain".into(),
            method: "GET".into(),
            url: "https://api.test".into(),
            auth: default_auth(),
            ..Default::default()
        };
        let yaml = serde_yaml::to_string(&default_file).unwrap();
        assert!(!yaml.contains("oauth2:"), "default oauth2 block should not dirty legacy YAML");
    }

    #[test]
    fn assertion_operator_case_is_canonicalized() {
        let request = RequestFile {
            assertions: vec![
                Assertion { operator: "notExists".into(), ..Default::default() },
                Assertion { operator: " NOTEXISTS ".into(), ..Default::default() },
                Assertion { operator: "notequals".into(), ..Default::default() },
                Assertion { operator: "notContains".into(), ..Default::default() },
                Assertion { operator: "equals".into(), ..Default::default() },
                Assertion { operator: "bogus".into(), ..Default::default() },
            ],
            ..Default::default()
        };
        let operators: Vec<_> = normalize_request(request)
            .assertions
            .into_iter()
            .map(|assertion| assertion.operator)
            .collect();
        assert_eq!(
            operators,
            ["notExists", "notExists", "notEquals", "notContains", "equals", "bogus"]
        );
    }

    /* -- workspace mark + colour ---------------------------------------- */

    fn workspace_yaml(state: &AppState, slug: &str) -> String {
        fs::read_to_string(
            state
                .root
                .join("workspaces")
                .join(slug)
                .join("workspace.yaml"),
        )
        .unwrap()
    }

    #[test]
    fn workspace_mark_keeps_two_graphemes() {
        // The family emoji and the flag are each one grapheme cluster made of
        // several code points; truncating by scalar would leave half of one.
        assert_eq!(normalize_mark("👨‍👩‍👧x"), "👨‍👩‍👧x");
        assert_eq!(normalize_mark("🇯🇵🇫🇷"), "🇯🇵🇫🇷");
        assert_eq!(normalize_mark("👨‍👩‍👧🇯🇵🇫🇷"), "👨‍👩‍👧🇯🇵");
        assert_eq!(normalize_mark("ABCD"), "AB");
        assert_eq!(normalize_mark("  账单服务 "), "账单");
    }

    #[test]
    fn workspace_mark_drops_control_characters() {
        assert_eq!(normalize_mark("\u{7}\u{0}A\tB\n"), "AB");
        // Control characters alone collapse to "nothing", not to an empty
        // string that still counts as a mark.
        assert_eq!(normalize_mark("\u{1}\u{2}"), "");
    }

    #[test]
    fn clearing_the_mark_removes_the_yaml_key() {
        let state = test_state("mark-clear");
        bootstrap(&state).unwrap();
        let created = create_workspace(&state, "Marked").unwrap();
        assert!(!workspace_yaml(&state, &created.slug).contains("mark:"));

        let marked = update_workspace_style(&state, &created.id, Some("🧪"), None).unwrap();
        assert_eq!(marked.mark, "🧪");
        let yaml = workspace_yaml(&state, &created.slug);
        assert!(yaml.contains("mark: 🧪"), "{yaml}");

        let cleared = update_workspace_style(&state, &created.id, Some(""), None).unwrap();
        assert_eq!(cleared.mark, "");
        assert!(!workspace_yaml(&state, &created.slug).contains("mark:"));
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn a_workspace_file_without_a_mark_loads_and_is_not_rewritten() {
        let state = test_state("mark-legacy");
        bootstrap(&state).unwrap();
        let created = create_workspace(&state, "Legacy").unwrap();
        let path = state
            .root
            .join("workspaces")
            .join(&created.slug)
            .join("workspace.yaml");
        let original = "id: ws_legacy\nname: Legacy\ncreatedAt: 2024-01-01T00:00:00Z\norder: 1\ncolor: mint\nhooks: []\n";
        fs::write(&path, original).unwrap();

        let boot = bootstrap(&state).unwrap();
        let legacy = boot
            .workspaces
            .iter()
            .find(|item| item.name == "Legacy")
            .unwrap();
        assert_eq!(legacy.slug, created.slug);
        assert_eq!(legacy.mark, "");
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn an_unknown_workspace_colour_is_refused() {
        let state = test_state("mark-colour");
        bootstrap(&state).unwrap();
        let created = create_workspace(&state, "Coloured").unwrap();
        let error = update_workspace_style(&state, &created.id, None, Some("Purple")).unwrap_err();
        assert!(error.contains("Purple"), "{error}");
        let updated = update_workspace_style(&state, &created.id, None, Some("rose")).unwrap();
        assert_eq!(updated.color, "rose");
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn a_hex_colour_normalises_to_lowercase_six_digits() {
        assert_eq!(normalize_color("#3AA0FF").unwrap(), "#3aa0ff");
        assert_eq!(normalize_color("  #3aa0ff  ").unwrap(), "#3aa0ff");
        // The short form is expanded so the stored value has one shape.
        assert_eq!(normalize_color("#abc").unwrap(), "#aabbcc");
        assert_eq!(normalize_color("#ABC").unwrap(), "#aabbcc");
    }

    #[test]
    fn the_five_names_still_pass_through_untouched() {
        for name in WORKSPACE_COLORS {
            assert_eq!(normalize_color(name).unwrap(), name);
        }
    }

    #[test]
    fn a_colour_that_is_neither_a_name_nor_hex_is_refused() {
        for bad in ["purple", "#12", "#12345", "#1234567", "3aa0ff", "", "#ggg"] {
            let error = normalize_color(bad).unwrap_err();
            // The message has to say what *is* accepted, not only what was not.
            assert!(error.contains("violet"), "{bad}: {error}");
            assert!(error.contains("#rrggbb"), "{bad}: {error}");
        }
    }

    #[test]
    fn a_legacy_named_colour_file_loads_and_is_not_rewritten() {
        let state = test_state("colour-legacy");
        bootstrap(&state).unwrap();
        let created = create_workspace(&state, "Legacy").unwrap();
        let path = state
            .root
            .join("workspaces")
            .join(&created.slug)
            .join("workspace.yaml");
        let original = "id: ws_legacy\nname: Legacy\ncreatedAt: 2024-01-01T00:00:00Z\norder: 1\ncolor: ocean\nhooks: []\n";
        fs::write(&path, original).unwrap();

        let boot = bootstrap(&state).unwrap();
        let legacy = boot
            .workspaces
            .iter()
            .find(|item| item.name == "Legacy")
            .unwrap();
        assert_eq!(legacy.color, "ocean");
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        fs::remove_dir_all(&state.root).unwrap();
    }

    #[test]
    fn a_hex_colour_round_trips_through_workspace_yaml() {
        let state = test_state("colour-hex");
        bootstrap(&state).unwrap();
        let created = create_workspace(&state, "Hexed").unwrap();
        let updated =
            update_workspace_style(&state, &created.id, None, Some("#3AA0FF")).unwrap();
        assert_eq!(updated.color, "#3aa0ff");
        assert!(workspace_yaml(&state, &created.slug).contains("color: '#3aa0ff'")
            || workspace_yaml(&state, &created.slug).contains("color: #3aa0ff"));

        let boot = bootstrap(&state).unwrap();
        let reloaded = boot
            .workspaces
            .iter()
            .find(|item| item.id == created.id)
            .unwrap();
        assert_eq!(reloaded.color, "#3aa0ff");
        fs::remove_dir_all(&state.root).unwrap();
    }
}
