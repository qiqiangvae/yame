use crate::cookies::CookieJarFile;
use crate::models::AppConfig;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::SystemTime,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct GitRuntime {
    /// Serializes commit operations.
    pub commit_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Default for GitRuntime {
    fn default() -> Self {
        Self {
            commit_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

pub struct CachedJar {
    pub jar: CookieJarFile,
    /// Disk mtime the cached jar was read from; a different mtime (CLI wrote)
    /// forces a reload.
    pub mtime: Option<SystemTime>,
}

/// How a write treats the baseline check described in the storage module:
/// `Strict` (the default) refuses to overwrite a file another process changed
/// after we read it, `Force` is the user's explicit "keep my edit" answer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum WriteScope {
    #[default]
    Strict,
    Force,
}

pub struct AppState {
    pub root: PathBuf,
    pub config: Mutex<AppConfig>,
    pub cancels: Mutex<HashMap<String, CancellationToken>>,
    /// What the current write should do when the baseline check fails. The app
    /// sets it for one command ("keep my edit"), the CLI from `--force`.
    pub scope: Mutex<WriteScope>,
    pub git: GitRuntime,
    pub cookies: Mutex<HashMap<String, CachedJar>>,
}

impl AppState {
    pub fn new() -> Self {
        let root = std::env::var("YAME_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".yame")
            });
        Self {
            root,
            config: Mutex::new(AppConfig::default()),
            cancels: Mutex::new(HashMap::new()),
            scope: Mutex::new(WriteScope::Strict),
            git: GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
        }
    }

    pub fn write_scope(&self) -> WriteScope {
        self.scope
            .lock()
            .map(|scope| *scope)
            .unwrap_or_default()
    }

    pub fn set_write_scope(&self, scope: WriteScope) {
        if let Ok(mut current) = self.scope.lock() {
            *current = scope;
        }
    }

    /// Runs one write under `scope` and restores `Strict` afterwards, keeping
    /// the last write's answer on the error path: a forced write that still
    /// fails must not leave the next save loose.
    pub fn with_write_scope<T>(
        &self,
        scope: WriteScope,
        write: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        struct Reset<'a>(&'a AppState);
        impl Drop for Reset<'_> {
            fn drop(&mut self) {
                self.0.set_write_scope(WriteScope::Strict);
            }
        }

        self.set_write_scope(scope);
        let _reset = Reset(self);
        write()
    }

    pub fn config(&self) -> AppConfig {
        self.config
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default()
    }

    pub fn set_config(&self, config: AppConfig) {
        if let Ok(mut guard) = self.config.lock() {
            *guard = config;
        }
    }
}