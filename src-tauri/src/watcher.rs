//! Watches the data directory for edits made outside the app (the CLI) and
//! tells the UI to reload. Writes made by this process are ignored so the
//! autosave loop cannot reload the workspace while the user is typing.

use crate::storage;
use notify::{RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const EVENT: &str = "yame://data-changed";

const DEBOUNCE: Duration = Duration::from_millis(600);
const SELF_WRITE_WINDOW_MS: u64 = 1_500;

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
            if !is_relevant(&event) {
                continue;
            }
            // Collapse a burst of events (an import writes many files).
            while rx.recv_timeout(DEBOUNCE).is_ok() {}
            if now_ms().saturating_sub(storage::last_write_ms()) < SELF_WRITE_WINDOW_MS {
                continue;
            }
            let _ = app.emit(EVENT, ());
        }
    });
}

fn is_relevant(event: &notify::Result<notify::Event>) -> bool {
    let Ok(event) = event else {
        return false;
    };
    event.paths.iter().any(|path| relevant_path(path))
}

fn relevant_path(path: &Path) -> bool {
    let text = path.to_string_lossy();
    if text.contains("/.git/") || text.contains("/updates/") || text.ends_with(".tmp") {
        return false;
    }
    text.contains("/workspaces/") || text.ends_with("/config.yaml")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::relevant_path;
    use std::path::Path;

    #[test]
    fn only_workspace_and_config_changes_are_relevant() {
        assert!(relevant_path(Path::new(
            "/home/u/.yame/workspaces/demo/collections/a.req.yaml"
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