//! Test-mode run records, kept outside every workspace repository.
//!
//! ```text
//! <root>/test-runs/<workspace-id>/<run-id>.json
//! <root>/test-runs/<workspace-id>/known.json
//! ```
//!
//! A run record is a second *view* of a folder batch that already finished: ids,
//! names, statuses, durations and one short failure summary per case, plus the
//! case-level verdicts (one row per request, with its own assertions' expected
//! and actual values, both truncated). It is not a workspace entity — nothing
//! under `workspaces/` changes, no YAML is written and no Git repository ever
//! sees these files, so record churn can't show up as a workspace diff. It is
//! also deliberately narrow: request headers, bodies, variables, cookies and
//! URLs are never part of the payload, so they cannot leak into a file that
//! outlives the run.
//!
//! `known.json` holds the failures the user already knows about, so the triage
//! board can stop raising them. It lives beside the records and is never pruned
//! or cleared with them.
//!
//! Two rules keep the directory harmless:
//!
//! * Every save writes through [`write_record`], a temp file plus a rename, so a
//!   crash mid-save leaves the previous record intact instead of half a file.
//! * After a save the directory is pruned to the newest [`KEEP_PER_WORKSPACE`]
//!   records. Ordering is the record's own `startedAt`, not the file name or the
//!   mtime, because those two disagree as soon as a file is copied or touched.
//!
//! Reading is deliberately forgiving in one direction only: a file that is
//! missing, unparsable or shaped wrong is skipped and the rest still load, while
//! a directory that cannot be listed is a real error. Unknown fields are ignored
//! (`serde`'s default), so a record written by a newer build still loads here,
//! and every field added after v1 is `#[serde(default)]`, so a record written by
//! an older build still loads too.

use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::State;

/// Records kept per workspace; older ones are deleted on every save.
pub const KEEP_PER_WORKSPACE: usize = 20;

/// Upper bound on one record file. A suite of a hundred cases is a few tens of
/// KB, so anything bigger is a bug or a hand-written file, not a run.
const MAX_RECORD_BYTES: u64 = 4 * 1024 * 1024;

const RECORD_SUFFIX: &str = ".json";

/// The known-issue list; never a run record, so never pruned or cleared.
const KNOWN_FILE: &str = "known.json";

/* ------------------------------------------------------------------ */
/* schema                                                              */
/* ------------------------------------------------------------------ */

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunFailure {
    /// `transport` | `assertion` | `hook` | `missing` | `cancelled`; kept as a
    /// string so a new kind written by a newer build still loads.
    pub kind: String,
    /// The run's own failure summary, already truncated by the webview.
    #[serde(default)]
    pub message: String,
}

/// One assertion verdict of one case. Values arrive already truncated.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunAssertion {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub expression: String,
    /// `ok` | `failed` | `skipped`.
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// One case of a run: a request plus the verdicts of its own assertions.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunCase {
    /// Identity of a case across runs: the request id.
    #[serde(default)]
    pub case_id: String,
    #[serde(default)]
    pub name: String,
    /// `ok` | `failed` | `notRun`.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// `assertion` | `request` | `notRun`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_kind: Option<String>,
    /// The request's own error, already truncated by the webview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub assertions: Vec<TestRunAssertion>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunItem {
    /// Identity of a case across runs: a rename keeps this id.
    pub flow_id: String,
    pub name: String,
    #[serde(default)]
    pub path: String,
    /// `ok` | `failed` | `skipped`.
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<TestRunFailure>,
    /// Case-level results; absent on a record written before they existed.
    #[serde(default)]
    pub cases: Vec<TestRunCase>,
}

/// A failure the user already knows about. Identity is the four fields
/// together: scope, flow, case and root-cause signature.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KnownIssue {
    pub scope_id: String,
    pub flow_id: String,
    pub case_id: String,
    pub signature: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Milliseconds since the Unix epoch.
    #[serde(default)]
    pub created_at: u64,
}

impl KnownIssue {
    fn key(&self) -> (String, String, String, String) {
        (
            self.scope_id.clone(),
            self.flow_id.clone(),
            self.case_id.clone(),
            self.signature.clone(),
        )
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunSummary {
    #[serde(default)]
    pub total: u32,
    #[serde(default)]
    pub passed: u32,
    #[serde(default)]
    pub failed: u32,
    #[serde(default)]
    pub skipped: u32,
}

/// One finished run, exactly as the webview builds it (`TestRunRecord` in
/// `src/types.ts`). Every field is required on the way in so a malformed record
/// is rejected at the boundary rather than saved as an empty one.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestRunRecord {
    pub version: u32,
    pub id: String,
    /// `folder` (a suite) or `flow` (one case). Older files predate this field.
    #[serde(default = "default_scope_kind")]
    pub scope_kind: String,
    pub scope_id: String,
    #[serde(default)]
    pub scope_name: String,
    #[serde(default)]
    pub scope_path: String,
    #[serde(default)]
    pub env_id: Option<String>,
    #[serde(default)]
    pub env_name: Option<String>,
    pub mode: String,
    /// Milliseconds since the Unix epoch, like every other timestamp here.
    pub started_at: u64,
    pub finished_at: u64,
    pub items: Vec<TestRunItem>,
    #[serde(default)]
    pub summary: TestRunSummary,
}

fn default_scope_kind() -> String {
    "folder".to_string()
}

/* ------------------------------------------------------------------ */
/* paths                                                               */
/* ------------------------------------------------------------------ */

/// `<root>/test-runs`, next to `workspaces/` and outside all of them.
pub fn runs_root(root: &Path) -> PathBuf {
    root.join("test-runs")
}

/// One workspace's directory. The id is a slug-shaped `ws_…` value, but it
/// comes from a record, so anything path-like is refused instead of escaped.
fn runs_dir(root: &Path, workspace_id: &str) -> Result<PathBuf, String> {
    let id = workspace_id.trim();
    if id.is_empty() {
        return Err("Workspace id is required".into());
    }
    if id.starts_with('.') || id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err(format!("Invalid workspace id: {workspace_id}"));
    }
    Ok(runs_root(root).join(id))
}

/// A run id becomes a file name, so the same check applies; `..json` and
/// `a/b.json` must never resolve outside the workspace's directory.
fn record_path(dir: &Path, run_id: &str) -> Result<PathBuf, String> {
    let id = run_id.trim();
    if id.is_empty() {
        return Err("Run id is required".into());
    }
    if id.starts_with('.')
        || id.contains('/')
        || id.contains('\\')
        || id.contains("..")
        || id.len() > 128
    {
        return Err(format!("Invalid run id: {run_id}"));
    }
    Ok(dir.join(format!("{id}{RECORD_SUFFIX}")))
}

/// This workspace's known-issue list. Same directory as the records, fixed
/// name, so nothing a record id can express ever reaches it.
fn known_path(dir: &Path) -> PathBuf {
    dir.join(KNOWN_FILE)
}

/* ------------------------------------------------------------------ */
/* write                                                               */
/* ------------------------------------------------------------------ */

/// Temp file plus rename, matching how `storage::atomic_write` writes a file:
/// the record either lands whole or not at all, and a reader never sees a
/// half-written JSON document.
fn write_record(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;

    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("run.json");
    let tmp = parent.join(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        sequence
    ));

    fs::write(&tmp, contents).map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to save {}: {error}", path.display()));
    }
    Ok(())
}

/// Deletes all but the newest `keep` records in `dir`.
///
/// Ordering uses each file's own `startedAt` where it parses; a file that does
/// not parse sorts as the oldest (it is useless as a baseline, so it is the
/// first to go). A damaged file therefore only lingers while the directory is
/// under the cap — that is deliberate: pruning by count is not a repair pass,
/// and rewriting a user's directory on a successful save is not this command's
/// job. `list_test_runs` skips whatever survives.
///
/// Returns the paths that were removed.
fn prune(dir: &Path, keep: usize) -> Result<Vec<PathBuf>, String> {
    let mut entries: Vec<(u64, String, PathBuf)> = Vec::new();
    for (path, name) in record_files(dir)? {
        let started = read_record(&path)
            .map(|record| record.started_at)
            .unwrap_or(0);
        entries.push((started, name, path));
    }
    if entries.len() <= keep {
        return Ok(Vec::new());
    }
    // Oldest first, so the first `len - keep` are the ones to drop.
    entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let drop_count = entries.len().saturating_sub(keep);
    let mut removed = Vec::new();
    for (_, _, path) in entries.into_iter().take(drop_count) {
        match fs::remove_file(&path) {
            Ok(()) => removed.push(path),
            // Already gone (another process pruned first): the goal is met.
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("Failed to remove {}: {error}", path.display()))
            }
        }
    }
    Ok(removed)
}

/// `(path, file name)` for every `*.json` in `dir`, sorted by name so the
/// result does not depend on directory order. A missing directory is empty.
fn record_files(dir: &Path) -> Result<Vec<(PathBuf, String)>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Failed to read {}: {error}", dir.display())),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
        let path = entry.path();
        let Some(name) = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        // Skips the in-flight temp files, the known-issue list and anything a
        // user dropped in.
        if !name.ends_with(RECORD_SUFFIX) || name.starts_with('.') || name == KNOWN_FILE {
            continue;
        }
        if !path.is_file() {
            continue;
        }
        files.push((path, name));
    }
    files.sort_by(|a, b| a.1.cmp(&b.1));
    Ok(files)
}

/// One record from disk, or `None` when the file is not a usable record. Size,
/// UTF-8 and JSON shape are all checked here; the caller only decides whether a
/// `None` is fatal.
fn read_record(path: &Path) -> Option<TestRunRecord> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_RECORD_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    serde_json::from_str::<TestRunRecord>(&text)
        .ok()
        .filter(|record| !record.id.trim().is_empty())
}

/* ------------------------------------------------------------------ */
/* entry points                                                        */
/* ------------------------------------------------------------------ */

/// Saves one record and prunes the workspace to the newest [`KEEP_PER_WORKSPACE`].
///
/// The record's `id` names the file, so saving the same run twice overwrites it
/// rather than duplicating it. Returns the list to show afterwards.
pub fn save_test_run(
    state: &AppState,
    workspace_id: &str,
    record: TestRunRecord,
) -> Result<Vec<TestRunRecord>, String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    let path = record_path(&dir, &record.id)?;
    let text = serde_json::to_string_pretty(&record)
        .map_err(|e| format!("Failed to serialize run {}: {e}", record.id))?;
    write_record(&path, &text)?;
    prune(&dir, KEEP_PER_WORKSPACE)?;
    // Read the list back instead of patching an in-memory copy: the file on
    // disk is the truth about what this workspace remembers.
    list_test_runs(state, workspace_id)
}

/// This workspace's records, newest first. Damaged files are skipped.
pub fn list_test_runs(
    state: &AppState,
    workspace_id: &str,
) -> Result<Vec<TestRunRecord>, String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    let mut records = Vec::new();
    for (path, _) in record_files(&dir)? {
        if let Some(record) = read_record(&path) {
            records.push(record);
        }
    }
    records.sort_by(|a, b| b.started_at.cmp(&a.started_at).then_with(|| b.id.cmp(&a.id)));
    Ok(records)
}

/// Drops this workspace's records. A workspace that never ran anything is a
/// no-op, and a missing directory is not an error.
///
/// Only the records go: the known-issue list is the user's own verdict about a
/// failure, not run history, so clearing history must not throw it away.
pub fn clear_test_runs(state: &AppState, workspace_id: &str) -> Result<(), String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    for (path, _) in record_files(&dir)? {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("Failed to remove {}: {error}", path.display()))
            }
        }
    }
    // An empty directory is tidier than a leftover one; a directory that still
    // holds `known.json` stays.
    match fs::read_dir(&dir) {
        Ok(mut entries) => {
            if entries.next().is_none() {
                let _ = fs::remove_dir(&dir);
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Failed to read {}: {error}", dir.display())),
    }
    Ok(())
}

/* ------------------------------------------------------------------ */
/* known issues                                                        */
/* ------------------------------------------------------------------ */

/// The known issues of one workspace. A missing or damaged file reads as an
/// empty list: forgetting what the user marked is not worth failing a run over.
pub fn list_known_issues(
    state: &AppState,
    workspace_id: &str,
) -> Result<Vec<KnownIssue>, String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    let path = known_path(&dir);
    let Ok(meta) = fs::metadata(&path) else {
        return Ok(Vec::new());
    };
    if !meta.is_file() || meta.len() > MAX_RECORD_BYTES {
        return Ok(Vec::new());
    }
    let Ok(bytes) = fs::read(&path) else {
        return Ok(Vec::new());
    };
    let Ok(text) = String::from_utf8(bytes) else {
        return Ok(Vec::new());
    };
    let issues: Vec<KnownIssue> = serde_json::from_str(&text).unwrap_or_default();
    Ok(issues
        .into_iter()
        .filter(|issue| {
            !issue.scope_id.trim().is_empty()
                && !issue.flow_id.trim().is_empty()
                && !issue.case_id.trim().is_empty()
                && !issue.signature.trim().is_empty()
        })
        .collect())
}

/// Marks one failure as known, or updates the note of the one already marked.
/// Identity is scope + flow + case + signature, so marking twice is one entry.
pub fn save_known_issue(
    state: &AppState,
    workspace_id: &str,
    issue: KnownIssue,
) -> Result<Vec<KnownIssue>, String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    if issue.scope_id.trim().is_empty()
        || issue.flow_id.trim().is_empty()
        || issue.case_id.trim().is_empty()
        || issue.signature.trim().is_empty()
    {
        return Err("A known issue needs a scope, a flow, a case and a signature".into());
    }
    let mut issues = list_known_issues(state, workspace_id)?;
    match issues.iter_mut().find(|entry| entry.key() == issue.key()) {
        Some(existing) => {
            existing.note = issue.note;
            if issue.created_at > 0 {
                existing.created_at = issue.created_at;
            }
        }
        None => issues.push(issue),
    }
    write_known(&dir, &issues)?;
    list_known_issues(state, workspace_id)
}

/// Un-marks one failure. Removing something that was never marked is a no-op.
pub fn remove_known_issue(
    state: &AppState,
    workspace_id: &str,
    scope_id: &str,
    flow_id: &str,
    case_id: &str,
    signature: &str,
) -> Result<Vec<KnownIssue>, String> {
    let dir = runs_dir(&state.root, workspace_id)?;
    let key = (
        scope_id.to_string(),
        flow_id.to_string(),
        case_id.to_string(),
        signature.to_string(),
    );
    let issues: Vec<KnownIssue> = list_known_issues(state, workspace_id)?
        .into_iter()
        .filter(|entry| entry.key() != key)
        .collect();
    write_known(&dir, &issues)?;
    list_known_issues(state, workspace_id)
}

fn write_known(dir: &Path, issues: &[KnownIssue]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(issues)
        .map_err(|e| format!("Failed to serialize known issues: {e}"))?;
    write_record(&known_path(dir), &text)
}

/* ------------------------------------------------------------------ */
/* commands                                                            */
/* ------------------------------------------------------------------ */

#[tauri::command(async)]
pub fn save_test_run_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
    record: TestRunRecord,
) -> Result<Vec<TestRunRecord>, String> {
    save_test_run(&state, &workspace_id, record)
}

#[tauri::command(async)]
pub fn list_test_runs_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<TestRunRecord>, String> {
    list_test_runs(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn clear_test_runs_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<(), String> {
    clear_test_runs(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn list_known_issues_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<KnownIssue>, String> {
    list_known_issues(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn save_known_issue_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
    issue: KnownIssue,
) -> Result<Vec<KnownIssue>, String> {
    save_known_issue(&state, &workspace_id, issue)
}

#[tauri::command(async)]
pub fn remove_known_issue_cmd(
    state: State<'_, AppState>,
    workspace_id: String,
    scope_id: String,
    flow_id: String,
    case_id: String,
    signature: String,
) -> Result<Vec<KnownIssue>, String> {
    remove_known_issue(
        &state,
        &workspace_id,
        &scope_id,
        &flow_id,
        &case_id,
        &signature,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::AppConfig;
    use crate::state::{GitRuntime, WriteScope};
    use std::collections::HashMap;
    use std::sync::Mutex;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yame-test-runs-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn test_state(tag: &str) -> AppState {
        let root = temp_root(tag);
        AppState {
            root,
            config: Mutex::new(AppConfig::default()),
            cancels: Mutex::new(HashMap::new()),
            git: GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
            scope: Mutex::new(WriteScope::Strict),
        }
    }

    fn record(id: &str, started_at: u64, status: &str) -> TestRunRecord {
        let summary = TestRunSummary {
            total: 1,
            passed: u32::from(status == "ok"),
            failed: u32::from(status == "failed"),
            skipped: u32::from(status == "skipped"),
        };
        TestRunRecord {
            version: 1,
            id: id.into(),
            scope_kind: "folder".into(),
            scope_id: "folder_api".into(),
            scope_name: "API".into(),
            scope_path: "Suite / API".into(),
            env_id: Some("env_local".into()),
            env_name: Some("Local".into()),
            mode: "stop".into(),
            started_at,
            finished_at: started_at + 1200,
            items: vec![TestRunItem {
                flow_id: "flow_login".into(),
                name: "login".into(),
                path: "API / login".into(),
                status: status.into(),
                duration_ms: Some(37),
                failure: (status == "failed").then(|| TestRunFailure {
                    kind: "assertion".into(),
                    message: "status expected 200, got 500".into(),
                }),
                cases: vec![TestRunCase {
                    case_id: "req_login".into(),
                    name: "login".into(),
                    status: match status {
                        "ok" => "ok".into(),
                        "failed" => "failed".into(),
                        _ => "notRun".into(),
                    },
                    duration_ms: 31,
                    failure_kind: (status == "failed").then(|| "assertion".to_string()),
                    error: None,
                    assertions: vec![TestRunAssertion {
                        name: "status".into(),
                        expression: "status equals 200".into(),
                        status: if status == "ok" { "ok".into() } else { "failed".into() },
                        expected: Some("200".into()),
                        actual: Some(if status == "ok" { "200".into() } else { "500".into() }),
                        message: None,
                    }],
                }],
            }],
            summary,
        }
    }

    /// Every object key of a JSON value, at any depth.
    fn keys_of(value: &serde_json::Value, out: &mut Vec<String>) {
        match value {
            serde_json::Value::Object(map) => {
                for (key, child) in map {
                    out.push(key.clone());
                    keys_of(child, out);
                }
            }
            serde_json::Value::Array(items) => {
                for child in items {
                    keys_of(child, out);
                }
            }
            _ => {}
        }
    }

    #[test]
    fn save_then_list_round_trips_one_record() {
        let state = test_state("roundtrip");
        let saved = record("run_1", 1_700_000_000_000, "failed");
        let listed = save_test_run(&state, "ws_one", saved.clone()).unwrap();
        assert_eq!(listed, vec![saved.clone()], "save returns the list");

        // The file really is JSON at the agreed path, with camelCase keys and no
        // request/response payload carried along.
        let path = runs_root(&state.root)
            .join("ws_one")
            .join("run_1.json");
        assert!(path.is_file());
        let text = fs::read_to_string(&path).unwrap();
        let raw: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(raw["scopeId"], "folder_api");
        assert_eq!(raw["items"][0]["flowId"], "flow_login");
        assert_eq!(raw["items"][0]["failure"]["kind"], "assertion");
        // Case-level verdicts survive the trip, assertions included.
        assert_eq!(raw["items"][0]["cases"][0]["caseId"], "req_login");
        assert_eq!(raw["items"][0]["cases"][0]["failureKind"], "assertion");
        assert_eq!(
            raw["items"][0]["cases"][0]["assertions"][0]["actual"],
            "500"
        );

        // No key anywhere in the document may name a payload the record is not
        // allowed to keep. Checked on keys, not on the raw text: a failure kind
        // is legitimately the *value* `request`.
        let mut keys = Vec::new();
        keys_of(&raw, &mut keys);
        for forbidden in [
            "headers", "body", "request", "response", "variables", "cookies", "url",
        ] {
            assert!(
                !keys.iter().any(|key| key == forbidden),
                "the record must not carry a `{forbidden}` key, got {keys:?}"
            );
        }

        // Nothing was written under the workspace tree.
        assert!(!state.root.join("workspaces").exists());

        let loaded = list_test_runs(&state, "ws_one").unwrap();
        assert_eq!(loaded, vec![saved]);
    }

    #[test]
    fn a_record_without_cases_still_loads() {
        let state = test_state("old-record");
        let dir = runs_root(&state.root).join("ws_one");
        fs::create_dir_all(&dir).unwrap();
        // Exactly what an older build wrote: no `cases` key anywhere.
        let old = r#"{
            "version": 1,
            "id": "run_old",
            "scopeKind": "folder",
            "scopeId": "folder_api",
            "scopeName": "API",
            "mode": "stop",
            "startedAt": 1000,
            "finishedAt": 2000,
            "items": [
                { "flowId": "flow_login", "name": "login", "path": "API / login", "status": "failed" }
            ]
        }"#;
        fs::write(dir.join("run_old.json"), old).unwrap();

        let listed = list_test_runs(&state, "ws_one").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "run_old");
        assert!(
            listed[0].items[0].cases.is_empty(),
            "a record written before case-level results reads as no cases"
        );

        // And a case row that is missing its optional parts still parses.
        let partial = r#"{
            "version": 1,
            "id": "run_partial",
            "scopeId": "folder_api",
            "mode": "stop",
            "startedAt": 3000,
            "finishedAt": 4000,
            "items": [
                {
                    "flowId": "flow_login",
                    "name": "login",
                    "status": "failed",
                    "cases": [ { "caseId": "req_login", "status": "failed" } ]
                }
            ]
        }"#;
        fs::write(dir.join("run_partial.json"), partial).unwrap();
        let listed = list_test_runs(&state, "ws_one").unwrap();
        let partial = listed
            .iter()
            .find(|entry| entry.id == "run_partial")
            .unwrap();
        let case = &partial.items[0].cases[0];
        assert_eq!(case.case_id, "req_login");
        assert_eq!(case.status, "failed");
        assert_eq!(case.duration_ms, 0);
        assert!(case.failure_kind.is_none());
        assert!(case.assertions.is_empty());
    }

    #[test]
    fn listing_sorts_newest_first() {
        let state = test_state("order");
        for (id, started) in [("run_a", 100u64), ("run_c", 300), ("run_b", 200)] {
            save_test_run(&state, "ws_one", record(id, started, "ok")).unwrap();
        }
        let ids: Vec<String> = list_test_runs(&state, "ws_one")
            .unwrap()
            .into_iter()
            .map(|entry| entry.id)
            .collect();
        assert_eq!(ids, vec!["run_c", "run_b", "run_a"]);
    }

    #[test]
    fn saving_prunes_to_the_newest_twenty() {
        let state = test_state("prune");
        for index in 0..KEEP_PER_WORKSPACE + 5 {
            let id = format!("run_{index:03}");
            save_test_run(&state, "ws_one", record(&id, 1_000 + index as u64, "ok")).unwrap();
        }
        let listed = list_test_runs(&state, "ws_one").unwrap();
        assert_eq!(listed.len(), KEEP_PER_WORKSPACE);
        // The five oldest went; the newest is first.
        assert_eq!(listed.first().unwrap().id, "run_024");
        assert_eq!(listed.last().unwrap().id, "run_005");
        let dir = runs_root(&state.root).join("ws_one");
        assert_eq!(record_files(&dir).unwrap().len(), KEEP_PER_WORKSPACE);
        // No temp files were left behind by the atomic writes.
        for entry in fs::read_dir(&dir).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(!name.ends_with(".tmp"), "leftover temp file {name}");
        }
    }

    #[test]
    fn damaged_files_are_skipped_not_fatal() {
        let state = test_state("damaged");
        save_test_run(&state, "ws_one", record("run_ok", 2_000, "ok")).unwrap();
        let dir = runs_root(&state.root).join("ws_one");
        fs::write(dir.join("run_broken.json"), "{ not json").unwrap();
        fs::write(dir.join("run_empty.json"), "").unwrap();
        fs::write(dir.join("run_wrong.json"), r#"{"hello":"world"}"#).unwrap();
        fs::write(dir.join("run_bytes.json"), [0xff, 0xfe, 0x00]).unwrap();
        // A directory with a .json name and a temp file are both ignored.
        fs::create_dir_all(dir.join("run_dir.json")).unwrap();
        fs::write(dir.join(".run_ok.json.1.0.tmp"), "{}").unwrap();

        let listed = list_test_runs(&state, "ws_one").unwrap();
        assert_eq!(listed.len(), 1, "only the valid record survives");
        assert_eq!(listed[0].id, "run_ok");

        // A new save still works and prunes around the debris.
        save_test_run(&state, "ws_one", record("run_next", 3_000, "ok")).unwrap();
        assert_eq!(list_test_runs(&state, "ws_one").unwrap().len(), 2);

        // Damaged files count as the oldest, so they are the first evicted once
        // the directory is over the cap: real runs never lose their slot to junk.
        for index in 0..KEEP_PER_WORKSPACE {
            save_test_run(
                &state,
                "ws_one",
                record(&format!("run_fill_{index}"), 10_000 + index as u64, "ok"),
            )
            .unwrap();
        }
        let files: Vec<String> = record_files(&dir)
            .unwrap()
            .into_iter()
            .map(|(_, name)| name)
            .collect();
        assert_eq!(files.len(), KEEP_PER_WORKSPACE, "the cap holds");
        for junk in ["run_broken.json", "run_empty.json", "run_wrong.json", "run_bytes.json"] {
            assert!(!files.iter().any(|name| name == junk), "{junk} was evicted");
        }
        assert_eq!(list_test_runs(&state, "ws_one").unwrap().len(), KEEP_PER_WORKSPACE);
    }

    #[test]
    fn unknown_fields_are_ignored() {
        let state = test_state("unknown");
        let dir = runs_root(&state.root).join("ws_one");
        fs::create_dir_all(&dir).unwrap();
        let mut raw = serde_json::to_value(record("run_future", 5_000, "ok")).unwrap();
        raw["somethingNew"] = serde_json::json!({ "added": "by a newer build" });
        raw["items"][0]["alsoNew"] = serde_json::json!(true);
        fs::write(dir.join("run_future.json"), raw.to_string()).unwrap();

        let listed = list_test_runs(&state, "ws_one").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "run_future");
    }

    #[test]
    fn workspaces_do_not_see_each_others_runs() {
        let state = test_state("isolation");
        save_test_run(&state, "ws_one", record("run_one", 1_000, "ok")).unwrap();
        save_test_run(&state, "ws_two", record("run_two", 2_000, "failed")).unwrap();

        let one: Vec<String> = list_test_runs(&state, "ws_one")
            .unwrap()
            .into_iter()
            .map(|entry| entry.id)
            .collect();
        let two: Vec<String> = list_test_runs(&state, "ws_two")
            .unwrap()
            .into_iter()
            .map(|entry| entry.id)
            .collect();
        assert_eq!(one, vec!["run_one"]);
        assert_eq!(two, vec!["run_two"]);

        clear_test_runs(&state, "ws_one").unwrap();
        assert!(list_test_runs(&state, "ws_one").unwrap().is_empty());
        assert_eq!(
            list_test_runs(&state, "ws_two").unwrap().len(),
            1,
            "clearing one workspace leaves the other alone"
        );
        // Clearing twice is a no-op, and so is clearing a workspace that never ran.
        clear_test_runs(&state, "ws_one").unwrap();
        clear_test_runs(&state, "ws_never").unwrap();
    }

    #[test]
    fn run_records_leave_the_workspace_tree_untouched() {
        let state = test_state("untouched");
        let workspace = state.root.join("workspaces").join("playground");
        fs::create_dir_all(&workspace).unwrap();
        let tree = workspace.join("tree").join("api");
        fs::create_dir_all(&tree).unwrap();
        fs::write(workspace.join("workspace.yaml"), "id: ws_one\nname: Playground\n").unwrap();
        fs::write(workspace.join(".gitignore"), ".secrets.yaml\n.cookies.yaml\n").unwrap();
        fs::write(tree.join("folder.yaml"), "id: folder_api\nname: API\n").unwrap();
        fs::write(workspace.join("history.yaml"), "entries: []\n").unwrap();

        let before: Vec<(PathBuf, Vec<u8>)> = walk(&workspace);
        save_test_run(&state, "ws_one", record("run_1", 1_000, "ok")).unwrap();
        save_test_run(&state, "ws_one", record("run_2", 2_000, "failed")).unwrap();
        clear_test_runs(&state, "ws_one").unwrap();
        let after: Vec<(PathBuf, Vec<u8>)> = walk(&workspace);

        assert_eq!(before, after, "no file under the workspace changed");
        assert!(
            !workspace.join("runs").exists(),
            "records never land inside the workspace"
        );
    }

    #[test]
    fn path_like_workspace_and_run_ids_are_refused() {
        let state = test_state("paths");
        assert!(runs_dir(&state.root, "../escape").is_err());
        assert!(runs_dir(&state.root, "a/b").is_err());
        assert!(runs_dir(&state.root, "").is_err());
        assert!(save_test_run(&state, "ws_one", record("../escape", 1, "ok")).is_err());
        assert!(save_test_run(&state, "ws_one", record("", 1, "ok")).is_err());
        let saved = save_test_run(&state, "ws_one", record("run_safe", 1, "ok")).unwrap();
        assert_eq!(saved.len(), 1);
    }

    /// Every file under `dir`, sorted, with its bytes; used to prove a run of
    /// record commands changed nothing in the workspace.
    fn walk(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut files = Vec::new();
        let entries = fs::read_dir(dir).unwrap();
        for entry in entries {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(walk(&path));
            } else {
                files.push((path.clone(), fs::read(&path).unwrap()));
            }
        }
        files.sort();
        files
    }

    fn known(scope: &str, flow: &str, case: &str, signature: &str) -> KnownIssue {
        KnownIssue {
            scope_id: scope.into(),
            flow_id: flow.into(),
            case_id: case.into(),
            signature: signature.into(),
            note: None,
            created_at: 1_700_000_000_000,
        }
    }

    #[test]
    fn known_issues_round_trip_and_upsert() {
        let state = test_state("known");
        assert!(
            list_known_issues(&state, "ws_one").unwrap().is_empty(),
            "a workspace that never marked anything has no known issues"
        );

        let listed = save_known_issue(
            &state,
            "ws_one",
            known("folder_api", "flow_login", "req_login", "http:502"),
        )
        .unwrap();
        assert_eq!(listed.len(), 1);

        let path = runs_root(&state.root).join("ws_one").join(KNOWN_FILE);
        assert!(path.is_file(), "the list lands beside the records");
        let raw: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(raw[0]["scopeId"], "folder_api");
        assert_eq!(raw[0]["signature"], "http:502");

        // Marking the same failure twice is one entry, not two.
        let mut again = known("folder_api", "flow_login", "req_login", "http:502");
        again.note = Some("upstream ticket".into());
        let listed = save_known_issue(&state, "ws_one", again).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].note.as_deref(), Some("upstream ticket"));

        // A different signature on the same case is a different issue.
        let listed = save_known_issue(
            &state,
            "ws_one",
            known("folder_api", "flow_login", "req_login", "request:timeout"),
        )
        .unwrap();
        assert_eq!(listed.len(), 2);

        // Removing one leaves the other; removing it twice changes nothing.
        let listed = remove_known_issue(
            &state,
            "ws_one",
            "folder_api",
            "flow_login",
            "req_login",
            "http:502",
        )
        .unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].signature, "request:timeout");
        let listed = remove_known_issue(
            &state,
            "ws_one",
            "folder_api",
            "flow_login",
            "req_login",
            "http:502",
        )
        .unwrap();
        assert_eq!(listed.len(), 1, "removing it twice changes nothing");
    }

    #[test]
    fn known_issues_are_never_pruned_or_cleared() {
        let state = test_state("known-keep");
        save_known_issue(
            &state,
            "ws_one",
            known("folder_api", "flow_login", "req_login", "http:502"),
        )
        .unwrap();
        for index in 0..KEEP_PER_WORKSPACE + 5 {
            save_test_run(
                &state,
                "ws_one",
                record(&format!("run_{index:03}"), 1_000 + index as u64, "ok"),
            )
            .unwrap();
        }
        assert_eq!(
            list_test_runs(&state, "ws_one").unwrap().len(),
            KEEP_PER_WORKSPACE,
            "records are still capped"
        );
        assert_eq!(
            list_known_issues(&state, "ws_one").unwrap().len(),
            1,
            "the known list is not a record and is never pruned"
        );
        assert!(
            !record_files(&runs_root(&state.root).join("ws_one"))
                .unwrap()
                .iter()
                .any(|(_, name)| name == KNOWN_FILE),
            "the known list is not listed among the records"
        );

        clear_test_runs(&state, "ws_one").unwrap();
        assert!(list_test_runs(&state, "ws_one").unwrap().is_empty());
        assert_eq!(
            list_known_issues(&state, "ws_one").unwrap().len(),
            1,
            "clearing run history keeps what the user marked as known"
        );
    }

    #[test]
    fn a_damaged_known_file_reads_as_empty() {
        let state = test_state("known-damaged");
        let dir = runs_root(&state.root).join("ws_one");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(KNOWN_FILE), "{ not json").unwrap();
        assert!(list_known_issues(&state, "ws_one").unwrap().is_empty());

        // An entry without a signature can never match a case, so it is dropped
        // instead of shadowing every failure of that case.
        fs::write(
            dir.join(KNOWN_FILE),
            r#"[{ "scopeId": "folder_api", "flowId": "flow_login", "caseId": "req_login", "signature": "  " }]"#,
        )
        .unwrap();
        assert!(list_known_issues(&state, "ws_one").unwrap().is_empty());

        // A workspace id that tries to escape is still refused.
        assert!(list_known_issues(&state, "../escape").is_err());
        assert!(
            save_known_issue(
                &state,
                "ws_one",
                known("", "flow_login", "req_login", "http:502")
            )
            .is_err(),
            "an issue without a scope is refused"
        );
    }
}