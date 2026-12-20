//! Tauri wrappers over [`crate::update`].

use crate::state::AppState;
use crate::update::{self, InstallResult, UpdateInfo};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInfo, String> {
    update::check(&state.root, &app.package_info().version.to_string()).await
}

#[tauri::command]
pub async fn update_download(
    state: State<'_, AppState>,
    version: String,
    asset_name: String,
    asset_url: String,
) -> Result<String, String> {
    update::download(&state.root, &version, &asset_name, &asset_url).await
}

#[tauri::command(async)]
pub fn update_install(state: State<'_, AppState>, path: String) -> Result<InstallResult, String> {
    update::install(&state.root, &path)
}

#[tauri::command]
pub fn update_restart(app: AppHandle) {
    app.restart();
}