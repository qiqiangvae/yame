//! Git integration backed by the system `git` CLI.
//!
//! The data directory (`~/.yame`, or `YAME_HOME`) is treated as a Git
//! repository. Every invocation fixes the working directory to that root and
//! passes arguments through [`Command::arg`]; no shell is involved, so paths
//! and messages containing spaces or non-ASCII characters are safe.
//!
//! Failures degrade gracefully: [`status`] reports `available` / `initialized`
//! flags instead of panicking, and background auto-commit errors are recorded
//! in [`GitRuntime::last_error`] rather than being propagated.

use crate::models::{GitCommit, GitCommitResult, GitFileChange, GitStatus};
use crate::state::{AppState, GitRuntime};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::Duration;

/// Entries that must always be present in the repository `.gitignore`.
const GITIGNORE_ENTRIES: [&str; 6] = [
    "**/.secrets.yaml",
    "**/history.yaml",
    "**/snapshots/",
    "/config.yaml",
    "*.tmp",
    ".DS_Store",
];

const INITIAL_COMMIT_MESSAGE: &str = "chore: initialize Yame workspace";
const DEFAULT_COMMIT_MESSAGE: &str = "chore: update workspace";
const FALLBACK_USER_NAME: &str = "Yame";
const FALLBACK_USER_EMAIL: &str = "yame@localhost";

const AUTO_COMMIT_PREFIX: &str = "yame: ";
const AUTO_COMMIT_MAX_CHARS: usize = 72;
const AUTO_COMMIT_DEBOUNCE: Duration = Duration::from_millis(2000);

/// `%x1f` (unit separator) separates fields, `%x1e` (record separator) ends a
/// commit. Order: hash, author, relative date, subject.
const LOG_FORMAT: &str = "%h%x1f%an%x1f%ar%x1f%s%x1e";


/* ------------------------------------------------------------------ */
/* repository setup                                                    */
/* ------------------------------------------------------------------ */

/// Make sure every workspace directory is its own Git repository.
///
/// Best-effort and safe to call on every startup: missing `git`, a missing
/// repository or multiple initialization problems are reported as errors (the
/// caller logs them) but never panic. The old data-root repository is removed
/// once every workspace has its own repository.
pub fn ensure_repo(state: &AppState) -> Result<(), String> {
    fs::create_dir_all(&state.root).map_err(|err| format!("Could not create data folder: {err}"))?;

    if !git_available() {
        return Err("Git command not found; version control is unavailable".into());
    }

    for record in crate::storage::list_workspaces(&state.root)? {
        ensure_workspace_repo(&record.dir)?;
    }
    remove_legacy_repo(&state.root);
    Ok(())
}

pub fn ensure_workspace_repo(root: &Path) -> Result<(), String> {
    if !is_repo(root) {
        let output = run_git(root, &["init", "-b", "main"])?;
        if !output.status.success() {
            return Err(command_failure("Initialize Git repository", &output));
        }
    }

    ensure_gitignore(root)?;
    ensure_identity(root)?;
    maybe_initial_commit(root);

    Ok(())
}

fn remove_legacy_repo(root: &Path) {
    let legacy = root.join(".git");
    if !legacy.exists() {
        return;
    }
    match fs::remove_dir_all(&legacy) {
        Ok(()) => eprintln!("[yame] removed the legacy data-root repository"),
        Err(err) => eprintln!("[yame] could not remove the legacy repository: {err}"),
    }
}

fn is_repo(root: &Path) -> bool {
    root.join(".git").exists()
}

/// Git availability never changes while the app runs, and this used to spawn
/// `git --version` on every status/log call.
pub(crate) fn git_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("git")
            .arg("--version")
            .output()
            .map(|output| output.status.success())
            .unwrap_or(false)
    })
}

fn run_git(root: &Path, args: &[&str]) -> Result<Output, String> {
    Command::new("git")
        .args(["-c", "core.quotepath=false"])
        .args(args)
        .current_dir(root)
        .output()
        .map_err(|err| format!("Could not run git: {err}"))
}

fn command_failure(context: &str, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stderr = stderr.trim();
    if stderr.is_empty() {
        format!(
            "{context} failed (exit code {})",
            output
                .status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "unknown".into())
        )
    } else {
        format!("{context} failed: {stderr}")
    }
}

fn ensure_gitignore(root: &Path) -> Result<(), String> {
    let path = root.join(".gitignore");
    let existing = match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(err) if err.kind() == ErrorKind::NotFound => String::new(),
        Err(err) => return Err(format!("Could not read .gitignore: {err}")),
    };

    let mut contents = existing.clone();
    let mut changed = false;

    if !contents.is_empty() && !contents.ends_with('\n') {
        contents.push('\n');
        changed = true;
    }

    for entry in GITIGNORE_ENTRIES {
        if !existing.lines().any(|line| line.trim() == entry) {
            contents.push_str(entry);
            contents.push('\n');
            changed = true;
        }
    }

    if changed {
        fs::write(&path, contents).map_err(|err| format!("Could not write .gitignore: {err}"))?;
    }

    Ok(())
}

/// Ensure a usable commit identity exists.
///
/// The *effective* config is checked so a user's global identity is respected;
/// the repo-local fallback is only written when no identity is configured at
/// any scope.
fn ensure_identity(root: &Path) -> Result<(), String> {
    for (key, fallback) in [
        ("user.name", FALLBACK_USER_NAME),
        ("user.email", FALLBACK_USER_EMAIL),
    ] {
        if effective_config(root, key)?.is_none() {
            let output = run_git(root, &["config", "--local", key, fallback])?;
            if !output.status.success() {
                return Err(command_failure(&format!("Configure git {key}"), &output));
            }
        }
    }
    Ok(())
}

fn effective_config(root: &Path, key: &str) -> Result<Option<String>, String> {
    let output = run_git(root, &["config", "--get", key])?;
    if !output.status.success() {
        return Ok(None);
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok(if value.is_empty() { None } else { Some(value) })
}

/// Create the initial commit when the repository has no history yet.
/// Failures are logged but never block startup.
fn maybe_initial_commit(root: &Path) {
    match repo_has_commits(root) {
        Ok(true) => return,
        Ok(false) => {}
        Err(err) => {
            eprintln!("[yame] {err}");
            return;
        }
    }

    let result = (|| -> Result<(), String> {
        let output = run_git(root, &["add", "-A"])?;
        if !output.status.success() {
            return Err(command_failure("Stage initial files", &output));
        }
        if !has_staged_changes(root)? {
            return Ok(());
        }
        let output = run_git(root, &["commit", "-m", INITIAL_COMMIT_MESSAGE])?;
        if !output.status.success() {
            return Err(command_failure("Create initial commit", &output));
        }
        Ok(())
    })();

    if let Err(err) = result {
        eprintln!("[yame] initial commit skipped: {err}");
    }
}

fn repo_has_commits(root: &Path) -> Result<bool, String> {
    let output = run_git(root, &["rev-parse", "--verify", "--quiet", "HEAD"])?;
    Ok(output.status.success())
}

/// `git diff --cached --quiet` exits 0 when nothing is staged, 1 when there
/// are staged changes.
fn has_staged_changes(root: &Path) -> Result<bool, String> {
    let output = run_git(root, &["diff", "--cached", "--quiet"])?;
    match output.status.code() {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err(command_failure("Check staging area", &output)),
    }
}

/// Contents of `rel_path` at HEAD, or `None` when the repo/file has no committed version.
pub(crate) fn head_file(root: &Path, rel_path: &str) -> Option<String> {
    if !git_available() || !is_repo(root) {
        return None;
    }
    let spec = format!("HEAD:{rel_path}");
    let output = run_git(root, &["show", &spec]).ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

/* ------------------------------------------------------------------ */
/* status + log                                                        */
/* ------------------------------------------------------------------ */

pub fn available() -> bool {
    git_available()
}

pub fn status(root: &Path) -> GitStatus {
    if !git_available() {
        return status_only(
            false,
            false,
            Some("Git command not found; version control is unavailable".into()),
        );
    }
    if !is_repo(root) {
        return status_only(true, false, Some("Git repository is not initialized".into()));
    }

    match read_status(root) {
        Ok(status) => status,
        Err(err) => status_only(true, true, Some(err)),
    }
}

fn status_only(available: bool, initialized: bool, error: Option<String>) -> GitStatus {
    GitStatus {
        available,
        initialized,
        branch: None,
        changes: Vec::new(),
        clean: true,
        ahead: 0,
        behind: 0,
        last_commit: None,
        error,
    }
}

fn read_status(root: &Path) -> Result<GitStatus, String> {
    let output = run_git(
        root,
        &[
            "-c",
            "core.quotepath=false",
            "--no-pager",
            "status",
            "--porcelain=v2",
            "--branch",
        ],
    )?;
    if !output.status.success() {
        return Err(command_failure("Read Git status", &output));
    }

    let parsed = parse_porcelain_v2(&String::from_utf8_lossy(&output.stdout));
    Ok(GitStatus {
        available: true,
        initialized: true,
        clean: parsed.changes.is_empty(),
        branch: parsed.branch,
        changes: parsed.changes,
        ahead: parsed.ahead,
        behind: parsed.behind,
        last_commit: read_last_commit(root),
        error: None,
    })
}


fn read_last_commit(root: &Path) -> Option<GitCommit> {
    read_log(root, 1).into_iter().next()
}

fn read_log(root: &Path, limit: usize) -> Vec<GitCommit> {
    let limit = limit.max(1).to_string();
    let pretty = format!("--pretty=format:{LOG_FORMAT}");
    let output = match run_git(root, &["--no-pager", "log", "-n", &limit, &pretty]) {
        Ok(output) => output,
        Err(_) => return Vec::new(),
    };
    if !output.status.success() {
        // Empty repository ("does not have any commits yet") lands here.
        return Vec::new();
    }
    parse_log(&String::from_utf8_lossy(&output.stdout))
}

/* ------------------------------------------------------------------ */
/* commits                                                            */
/* ------------------------------------------------------------------ */

/// Stage everything in one workspace repository and commit.
pub async fn commit(
    state: &AppState,
    root: &Path,
    message: &str,
) -> Result<GitCommitResult, String> {
    let _guard = state.git.commit_lock.lock().await;

    if !git_available() {
        return Err("Git command not found; cannot commit".into());
    }
    if !is_repo(root) {
        return Err("Git repository is not initialized".into());
    }

    let output = run_git(root, &["add", "-A"])?;
    if !output.status.success() {
        return Err(command_failure("Stage changes", &output));
    }

    if !has_staged_changes(root)? {
        return Ok(GitCommitResult {
            committed: false,
            commit: None,
            message: "Nothing to commit".into(),
        });
    }

    let message = normalized_commit_message(message);
    let output = run_git(root, &["commit", "-m", &message])?;
    if !output.status.success() {
        return Err(command_failure("Commit changes", &output));
    }

    Ok(GitCommitResult {
        committed: true,
        commit: read_last_commit(root),
        message: "Committed".into(),
    })
}

fn normalized_commit_message(message: &str) -> String {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        DEFAULT_COMMIT_MESSAGE.into()
    } else {
        trimmed.to_string()
    }
}

/* ------------------------------------------------------------------ */
/* auto-commit                                                        */
/* ------------------------------------------------------------------ */

/// Debounced auto-commit, callable from synchronous storage commands.
///
/// Each call bumps `git.generation`; a task only commits if its generation is
/// still the newest after the 2s debounce (and after taking the commit lock).
/// Must run on Tauri's async runtime because callers are not async.
///
/// The storage command wrapper in the app shell wires this up; it lives here as
/// a public entry point so other modules never need to touch `git.rs`.
#[allow(dead_code)] // called once the storage command wrapper is wired
pub fn schedule_auto_commit(root: PathBuf, git: GitRuntime, enabled: bool, summary: String) {
    if !enabled {
        // No commit is scheduled. Bumping the generation also invalidates any
        // task queued before auto-commit was disabled, so it skips on wake-up.
        git.generation.fetch_add(1, Ordering::SeqCst);
        return;
    }

    let generation = git.generation.fetch_add(1, Ordering::SeqCst) + 1;

    let _handle = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(AUTO_COMMIT_DEBOUNCE).await;

        if git.generation.load(Ordering::SeqCst) != generation {
            return; // superseded by a newer mutation
        }

        let _guard = git.commit_lock.lock().await;

        // A manual commit or a newer mutation may have landed while waiting.
        if git.generation.load(Ordering::SeqCst) != generation {
            return;
        }

        match auto_commit(&root, &summary) {
            Ok(_) => record_last_error(&git, None),
            Err(err) => {
                eprintln!("[yame] auto-commit failed: {err}");
                record_last_error(&git, Some(err));
            }
        }
    });
}

fn auto_commit(root: &Path, summary: &str) -> Result<bool, String> {
    if !git_available() {
        return Err("Git command not found".into());
    }
    if !is_repo(root) {
        return Err("Git repository is not initialized".into());
    }

    let output = run_git(root, &["add", "-A"])?;
    if !output.status.success() {
        return Err(command_failure("Stage changes", &output));
    }
    if !has_staged_changes(root)? {
        return Ok(false);
    }

    let message = auto_commit_message(summary);
    let output = run_git(root, &["commit", "-m", &message])?;
    if !output.status.success() {
        return Err(command_failure("Auto-commit", &output));
    }
    Ok(true)
}

fn auto_commit_message(summary: &str) -> String {
    let summary = summary.replace('\r', " ").replace('\n', " ");
    let summary = summary.trim();
    let full = if summary.is_empty() {
        format!("{AUTO_COMMIT_PREFIX}update workspace")
    } else {
        format!("{AUTO_COMMIT_PREFIX}{summary}")
    };
    truncate_chars(&full, AUTO_COMMIT_MAX_CHARS)
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    value.chars().take(max_chars).collect()
}

fn record_last_error(git: &GitRuntime, error: Option<String>) {
    if let Ok(mut slot) = git.last_error.lock() {
        *slot = error;
    }
}

/* ------------------------------------------------------------------ */
/* parsing                                                             */
/* ------------------------------------------------------------------ */

#[derive(Debug, Default)]
struct ParsedStatus {
    branch: Option<String>,
    ahead: u32,
    behind: u32,
    changes: Vec<GitFileChange>,
}

/// Parse `git status --porcelain=v2 --branch` output.
///
/// Tracked entries (`1` / `2`) carry a two-character `XY` code where `X` is
/// the index (staged) state and `Y` the worktree state; `.` means unmodified.
/// A non-`.` `X` marks the entry as staged. Untracked (`?`) and unmerged (`u`)
/// entries are never staged.
fn parse_porcelain_v2(output: &str) -> ParsedStatus {
    let mut parsed = ParsedStatus::default();

    for line in output.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            let name = rest.trim();
            if name != "(detached)" && name != "(unknown)" {
                parsed.branch = Some(name.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for token in rest.split_whitespace() {
                if let Some(value) = token.strip_prefix('+') {
                    parsed.ahead = value.parse().unwrap_or(0);
                } else if let Some(value) = token.strip_prefix('-') {
                    parsed.behind = value.parse().unwrap_or(0);
                }
            }
        } else if let Some(change) = parse_change_line(line) {
            parsed.changes.push(change);
        }
    }

    parsed
}

fn parse_change_line(line: &str) -> Option<GitFileChange> {
    if let Some(path) = line.strip_prefix("? ") {
        return Some(GitFileChange {
            path: path.to_string(),
            status: "??".into(),
            staged: false,
        });
    }
    // `!` entries are ignored files and are not interesting here.
    if line.starts_with("! ") || line.starts_with('#') {
        return None;
    }

    // Field counts include the leading type character. Everything from the
    // final field onwards is the path, which may contain spaces.
    let (field_count, is_rename) = match line.as_bytes().first()? {
        b'1' => (9, false),
        b'2' => (10, true),
        b'u' => (11, false),
        _ => return None,
    };

    let parts: Vec<&str> = line.splitn(field_count, ' ').collect();
    if parts.len() != field_count {
        return None;
    }

    let xy = parts[1];
    let path = if is_rename {
        // `2` entries append `<origPath>` after a tab.
        parts[field_count - 1].split('\t').next().unwrap_or("")
    } else {
        parts[field_count - 1]
    };
    if path.is_empty() {
        return None;
    }

    let mut codes = xy.chars();
    let index_code = codes.next().unwrap_or('.');
    let worktree_code = codes.next().unwrap_or('.');

    let (status, staged) = if line.starts_with('u') {
        ("U", false)
    } else if index_code != '.' && index_code != ' ' && index_code != '?' {
        (status_letter(index_code), true)
    } else if index_code == '.' && worktree_code == '.' {
        return None;
    } else {
        (status_letter(worktree_code), false)
    };

    Some(GitFileChange {
        path: path.to_string(),
        status: status.into(),
        staged,
    })
}

fn status_letter(code: char) -> &'static str {
    match code {
        'M' => "M", // modified
        'A' => "A", // added
        'D' => "D", // deleted
        'R' => "R", // renamed
        'C' => "C", // copied
        'T' => "T", // type changed
        'U' => "U", // unmerged
        _ => "?",
    }
}

fn parse_log(output: &str) -> Vec<GitCommit> {
    output.split('\x1e').filter_map(parse_log_record).collect()
}

fn parse_log_record(record: &str) -> Option<GitCommit> {
    let record = record.trim_matches(|c| c == '\n' || c == '\r');
    if record.is_empty() {
        return None;
    }
    // hash \x1f author \x1f relative-date \x1f subject
    let fields: Vec<&str> = record.split('\x1f').collect();
    if fields.len() < 4 {
        return None;
    }
    Some(GitCommit {
        hash: fields[0].to_string(),
        author: fields[1].to_string(),
        date: fields[2].to_string(),
        subject: fields[3].to_string(),
    })
}

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    fn change<'a>(parsed: &'a ParsedStatus, path: &str) -> &'a GitFileChange {
        parsed
            .changes
            .iter()
            .find(|change| change.path == path)
            .unwrap_or_else(|| panic!("missing change for path {path:?}"))
    }

    #[test]
    fn parses_porcelain_v2_changes_ahead_behind_and_renames() {
        let output = "\
# branch.oid 0123456789abcdef
# branch.head main
# branch.upstream origin/main
# branch.ab +3 -2
1 .M N... 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 src/request with space.yaml
1 M. N... 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 staged.yaml
2 R. N... 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 R100 renamed.yaml\told.yaml
? untracked.txt
! ignored.log
";

        let parsed = parse_porcelain_v2(output);

        assert_eq!(parsed.branch.as_deref(), Some("main"));
        assert_eq!(parsed.ahead, 3);
        assert_eq!(parsed.behind, 2);
        assert_eq!(parsed.changes.len(), 4);

        let modified = change(&parsed, "src/request with space.yaml");
        assert_eq!(modified.status, "M");
        assert!(!modified.staged);

        let staged = change(&parsed, "staged.yaml");
        assert_eq!(staged.status, "M");
        assert!(staged.staged);

        let renamed = change(&parsed, "renamed.yaml");
        assert_eq!(renamed.status, "R");
        assert!(renamed.staged);

        let untracked = change(&parsed, "untracked.txt");
        assert_eq!(untracked.status, "??");
        assert!(!untracked.staged);

        assert!(parsed.changes.iter().all(|entry| entry.path != "ignored.log"));
    }

    #[test]
    fn parses_unborn_branch_without_upstream() {
        let output = "\
# branch.oid (initial)
# branch.head main
1 A. N... 000000 100644 100644 0000000000000000000000000000000000000000 2222222222222222222222222222222222222222 new.yaml
";

        let parsed = parse_porcelain_v2(output);

        assert_eq!(parsed.branch.as_deref(), Some("main"));
        assert_eq!(parsed.ahead, 0);
        assert_eq!(parsed.behind, 0);
        assert_eq!(parsed.changes.len(), 1);
        assert_eq!(parsed.changes[0].status, "A");
        assert!(parsed.changes[0].staged);
    }

    #[test]
    fn detached_head_has_no_branch() {
        let parsed = parse_porcelain_v2(
            "# branch.oid 0123456789abcdef\n# branch.head (detached)\n",
        );
        assert_eq!(parsed.branch, None);
        assert_eq!(parsed.ahead, 0);
        assert_eq!(parsed.behind, 0);
    }

    #[test]
    fn parses_branch_ab_zero_and_unmerged_entries() {
        let output = "\
# branch.head work
# branch.ab +0 -10
u UU N... 100644 100644 100644 100644 1111 2222 3333 conflict.yaml
";

        let parsed = parse_porcelain_v2(output);

        assert_eq!(parsed.ahead, 0);
        assert_eq!(parsed.behind, 10);
        assert_eq!(parsed.changes.len(), 1);
        assert_eq!(parsed.changes[0].status, "U");
        assert!(!parsed.changes[0].staged);
    }

    #[test]
    fn auto_commit_message_truncates_to_72_chars() {
        let message = auto_commit_message(&"x".repeat(200));
        assert_eq!(message.chars().count(), 72);
        assert!(message.starts_with("yame: "));
        assert!(message
            .chars()
            .all(|c| matches!(c, 'x' | 'y' | 'a' | 'm' | 'e' | ':' | ' ')));
    }

    #[test]
    fn auto_commit_message_respects_utf8_boundaries() {
        let message = auto_commit_message(&"change".repeat(100));
        assert_eq!(message.chars().count(), 72);
        assert!(message.starts_with("yame: "));
        // Slicing must be valid UTF-8 (String guarantees it, but the original
        // byte-slice implementation would have panicked here).
        assert!(message.is_char_boundary(message.len()));
    }

    #[test]
    fn auto_commit_message_keeps_short_summaries_and_flattens_newlines() {
        assert_eq!(
            auto_commit_message("update request \"Get users\""),
            "yame: update request \"Get users\""
        );
        assert_eq!(auto_commit_message("  "), "yame: update workspace");
        assert!(!auto_commit_message("line one\nline two").contains('\n'));
    }

    #[test]
    fn parses_log_records_newest_first() {
        let output = "abc123\x1fAlice\x1f2 minutes ago\x1ffirst commit\x1e\ndef456\x1fBob\x1f1 day ago\x1fsecond commit\x1e\n";

        let commits = parse_log(output);

        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].hash, "abc123");
        assert_eq!(commits[0].author, "Alice");
        assert_eq!(commits[0].date, "2 minutes ago");
        assert_eq!(commits[0].subject, "first commit");
        assert_eq!(commits[1].hash, "def456");
        assert_eq!(commits[1].subject, "second commit");
    }

    #[test]
    fn empty_log_output_yields_no_commits() {
        assert!(parse_log("").is_empty());
        assert!(parse_log("\n").is_empty());
    }

    #[test]
    fn empty_commit_message_uses_default() {
        assert_eq!(normalized_commit_message(""), DEFAULT_COMMIT_MESSAGE);
        assert_eq!(normalized_commit_message("   "), DEFAULT_COMMIT_MESSAGE);
        assert_eq!(normalized_commit_message("  fix: thing  "), "fix: thing");
    }

    #[test]
    fn initializes_each_workspace_and_removes_the_legacy_root_repository() {
        if !git_available() {
            return;
        }
        let root = std::env::temp_dir().join(format!(
            "yame-git-init-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&root);
        for slug in ["one", "two"] {
            let dir = root.join("workspaces").join(slug);
            fs::create_dir_all(&dir).unwrap();
            fs::write(
                dir.join("workspace.yaml"),
                format!("id: ws_{slug}\nname: {slug}\norder: 1\n"),
            )
            .unwrap();
        }
        fs::create_dir_all(root.join(".git")).unwrap();

        let state = AppState {
            root: root.clone(),
            config: std::sync::Mutex::new(crate::models::AppConfig::default()),
            cancels: std::sync::Mutex::new(std::collections::HashMap::new()),
            fs_lock: std::sync::Mutex::new(()),
            git: GitRuntime::default(),
        };
        ensure_repo(&state).unwrap();

        for slug in ["one", "two"] {
            let repo = root.join("workspaces").join(slug);
            assert!(repo.join(".git").is_dir());
            let output = run_git(&repo, &["log", "-1", "--pretty=format:%s"]).unwrap();
            assert!(output.status.success());
            assert_eq!(
                String::from_utf8_lossy(&output.stdout),
                INITIAL_COMMIT_MESSAGE
            );
        }
        assert!(!root.join(".git").exists());
        let _ = fs::remove_dir_all(&root);
    }
}