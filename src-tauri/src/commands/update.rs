//! Tauri wrappers over [`crate::update`].

use crate::state::AppState;
use crate::update::{self, InstallResult, UpdateInfo};
use serde::Serialize;
use tauri::menu::MenuItemKind;
use tauri::{AppHandle, Emitter, State};

/// Payload of the `yame://update-progress` event.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInfo, String> {
    update::check(&state.root, &app.package_info().version.to_string()).await
}

#[tauri::command]
pub async fn update_download(
    app: AppHandle,
    state: State<'_, AppState>,
    version: String,
    asset_name: String,
    asset_url: String,
    notes: Option<String>,
) -> Result<String, String> {
    update::download(
        &state.root,
        &version,
        &asset_name,
        &asset_url,
        notes.as_deref(),
        |downloaded, total| {
            let _ = app.emit(
                "yame://update-progress",
                UpdateProgress { downloaded, total },
            );
        },
    )
    .await
}

#[tauri::command]
pub fn update_cancel() {
    update::cancel();
}

#[tauri::command]
pub async fn update_notes(state: State<'_, AppState>, version: String) -> Result<String, String> {
    update::notes(&state.root, &version).await
}

/// Keeps the "check for updates" app menu item in step with the updater UI.
#[tauri::command]
pub fn update_menu_state(
    app: AppHandle,
    phase: String,
    version: Option<String>,
    percent: Option<u32>,
) {
    let Some(menu) = app.menu() else {
        return;
    };
    let Some(MenuItemKind::MenuItem(item)) = menu.get("check-update") else {
        return;
    };
    let (text, enabled) = match phase.as_str() {
        "checking" => ("检查中…".to_string(), false),
        "downloading" => (
            match percent {
                Some(percent) => format!("正在下载 {percent}%…"),
                None => "正在下载…".to_string(),
            },
            false,
        ),
        "downloaded" => (
            match version.as_deref() {
                Some(version) => format!("重启更新到 {version}…"),
                None => "重启更新…".to_string(),
            },
            true,
        ),
        "installing" => ("正在安装…".to_string(), false),
        _ => ("检查更新…".to_string(), true),
    };
    let _ = item.set_text(text);
    let _ = item.set_enabled(enabled);
}

#[tauri::command(async)]
pub fn update_install(state: State<'_, AppState>, path: String) -> Result<InstallResult, String> {
    update::install(&state.root, &path)
}

#[tauri::command]
pub fn update_restart(app: AppHandle) {
    #[cfg(target_os = "macos")]
    if update::spawn_relaunch() {
        std::process::exit(0);
    }
    app.restart();
}