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

pub struct AppState {
    pub root: PathBuf,
    pub config: Mutex<AppConfig>,
    pub cancels: Mutex<HashMap<String, CancellationToken>>,
    pub fs_lock: Mutex<()>,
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
            fs_lock: Mutex::new(()),
            git: GitRuntime::default(),
            cookies: Mutex::new(HashMap::new()),
        }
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