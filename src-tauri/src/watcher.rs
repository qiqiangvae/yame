//! Watches the data directory for edits made outside the app (the CLI) and
//! tells the UI to reload. Writes made by this process are ignored so the
//! autosave loop cannot reload the workspace while the user is typing.

use crate::storage;
use notify::{RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "yame://data-changed";

/// One write produces several events (temp file, rename, directory); wait this
/// long for the burst to settle so the UI reloads once instead of per event.
const DEBOUNCE: Duration = Duration::from_millis(80);

pub fn start(app: AppHandle, root: PathBuf) {
    std::thread::spawn(move || {
        let (tx, rx) = mpsc::channel();
        let mut watcher = match notify::recommended_watcher(tx) {
            Ok(watcher) => watcher,
            Err(error) => {
                eprintln!("[yame] file watcher unavailable: {error}");
                return;
            }
        };
        if let Err(error) = watcher.watch(&root, RecursiveMode::Recursive) {
            eprintln!("[yame] could not watch {}: {error}", root.display());
            return;
        }

        while let Ok(event) = rx.recv() {
            let mut paths = relevant_paths(&event);
            if paths.is_empty() {
                continue;
            }
            // Collapse a burst of events (an import writes many files).
            while let Ok(next) = rx.recv_timeout(DEBOUNCE) {
                paths.extend(relevant_paths(&next));
            }
            if paths.iter().all(|path| storage::is_self_write(path)) {
                continue;
            }
            let _ = app.emit(EVENT, ());
        }
    });
}

fn relevant_paths(event: &notify::Result<notify::Event>) -> Vec<PathBuf> {
    let Ok(event) = event else {
        return Vec::new();
    };
    event
        .paths
        .iter()
        .filter(|path| relevant_path(path))
        .cloned()
        .collect()
}

fn relevant_path(path: &Path) -> bool {
    let text = path.to_string_lossy();
    if text.contains("/.git/") || text.contains("/updates/") || text.ends_with(".tmp") {
        return false;
    }
    // Runtime-only state: the jar is written after every send and the UI does
    // not need to reload for it.
    if text.contains("/.cookies.yaml") {
        return false;
    }
    text.contains("/workspaces/") || text.ends_with("/config.yaml")
}

#[cfg(test)]
mod tests {
    use super::relevant_path;
    use std::path::Path;

    #[test]
    fn only_workspace_and_config_changes_are_relevant() {
        assert!(relevant_path(Path::new(
            "/home/u/.yame/workspaces/demo/tree/a.req.yaml"
        )));
        assert!(relevant_path(Path::new("/home/u/.yame/config.yaml")));
        assert!(!relevant_path(Path::new(
            "/home/u/.yame/workspaces/demo/.git/index"
        )));
        assert!(!relevant_path(Path::new(
            "/home/u/.yame/updates/0.2.0/Yame.dmg"
        )));
        assert!(!relevant_path(Path::new("/home/u/.yame/README.md")));
    }
}