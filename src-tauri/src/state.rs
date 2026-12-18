use crate::models::AppConfig;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::AtomicU64,
        Arc, Mutex,
    },
};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct GitRuntime {
    /// Serializes commit operations (manual + auto).
    pub commit_lock: Arc<tokio::sync::Mutex<()>>,
    /// Bumped on every mutation; auto-commit only fires for the newest generation.
    pub generation: Arc<AtomicU64>,
    /// Last background error, surfaced in settings.
    pub last_error: Arc<Mutex<Option<String>>>,
}

impl Default for GitRuntime {
    fn default() -> Self {
        Self {
            commit_lock: Arc::new(tokio::sync::Mutex::new(())),
            generation: Arc::new(AtomicU64::new(0)),
            last_error: Arc::new(Mutex::new(None)),
        }
    }
}

pub struct AppState {
    pub root: PathBuf,
    pub config: Mutex<AppConfig>,
    pub cancels: Mutex<HashMap<String, CancellationToken>>,
    pub fs_lock: Mutex<()>,
    pub git: GitRuntime,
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