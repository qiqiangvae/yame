use crate::models::{
    ChangeEntity, CommitOutcome, PushOutcome, RemoteStatus, RestoreOutcome, SensitiveFinding,
    SnapshotInfo, UpdateOutcome, UpdatePreview, UpdateResolution,
};
use crate::state::AppState;
use crate::version;
use tauri::State;

#[tauri::command(async)]
pub fn version_changes(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<ChangeEntity>, String> {
    version::changes(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn version_sensitive(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<SensitiveFinding>, String> {
    version::sensitive_findings(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn version_commit(
    state: State<'_, AppState>,
    workspace_id: String,
    message: String,
    force: bool,
) -> Result<CommitOutcome, String> {
    version::commit(&state, &workspace_id, &message, force)
}

#[tauri::command(async)]
pub fn version_snapshots(
    state: State<'_, AppState>,
    workspace_id: String,
    limit: Option<u32>,
) -> Result<Vec<SnapshotInfo>, String> {
    version::snapshots(&state, &workspace_id, limit.unwrap_or(30) as usize)
}

#[tauri::command(async)]
pub fn version_snapshot_detail(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
) -> Result<Vec<ChangeEntity>, String> {
    version::snapshot_detail(&state, &workspace_id, &hash)
}

#[tauri::command(async)]
pub fn version_restore(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
) -> Result<RestoreOutcome, String> {
    version::restore(&state, &workspace_id, &hash)
}

#[tauri::command(async)]
pub fn version_remote_status(state: State<'_, AppState>) -> Result<RemoteStatus, String> {
    Ok(version::remote_status(&state))
}

#[tauri::command(async)]
pub fn version_set_remote(
    state: State<'_, AppState>,
    url: String,
) -> Result<RemoteStatus, String> {
    version::set_remote(&state, &url)
}

#[tauri::command(async)]
pub fn version_update_preview(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<UpdatePreview, String> {
    version::update_preview(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn version_apply_update(
    state: State<'_, AppState>,
    workspace_id: String,
    resolutions: Vec<UpdateResolution>,
) -> Result<UpdateOutcome, String> {
    version::apply_update(&state, &workspace_id, resolutions)
}

#[tauri::command(async)]
pub fn version_push(state: State<'_, AppState>, force: bool) -> Result<PushOutcome, String> {
    version::push(&state, force)
}