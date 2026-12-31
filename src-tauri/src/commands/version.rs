use crate::models::{
    BranchInfo, BranchSwitchOutcome, ChangeEntity, CommitOutcome, EntityDiff, PushOutcome,
    RemoteStatus, RestoreOutcome, RestorePreview, SensitiveFinding, SnapshotInfo, UpdateOutcome,
    UpdatePreview, UpdateResolution,
};
use crate::state::{AppState, WriteScope};
use crate::version;
use tauri::State;

#[tauri::command(async)]
pub fn version_changes(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<ChangeEntity>, String> {
    version::changes(&state, &workspace_id, None)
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
    path: Option<String>,
) -> Result<Vec<SnapshotInfo>, String> {
    version::snapshots(
        &state,
        &workspace_id,
        limit.unwrap_or(30) as usize,
        path.as_deref(),
    )
}

#[tauri::command(async)]
pub fn version_snapshot_detail(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
) -> Result<Vec<ChangeEntity>, String> {
    version::snapshot_detail(&state, &workspace_id, &hash, None)
}

#[tauri::command(async)]
pub fn version_restore(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
    force: bool,
) -> Result<RestoreOutcome, String> {
    // A restore replaces the files this process knows about wholesale, so it
    // writes in force scope: the baseline check exists to protect edits the
    // user is still holding, and the restore dialog already asked about
    // discarding them.
    state.with_write_scope(WriteScope::Force, || {
        version::restore(&state, &workspace_id, &hash, force)
    })
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn version_restore_file(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
    source_path: String,
    target_path: String,
    force: bool,
) -> Result<RestoreOutcome, String> {
    state.with_write_scope(WriteScope::Force, || {
        version::restore_file(
            &state,
            &workspace_id,
            &hash,
            &source_path,
            &target_path,
            force,
        )
    })
}

#[tauri::command(async)]
pub fn version_restore_preview(
    state: State<'_, AppState>,
    workspace_id: String,
    hash: String,
) -> Result<RestorePreview, String> {
    version::restore_preview(&state, &workspace_id, &hash)
}

#[tauri::command(async)]
pub fn version_entity_diff(
    state: State<'_, AppState>,
    workspace_id: String,
    entity_id: String,
    hash: Option<String>,
) -> Result<EntityDiff, String> {
    version::entity_diff(&state, &workspace_id, &entity_id, hash.as_deref())
}

#[tauri::command(async)]
pub fn version_remote_status(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<RemoteStatus, String> {
    Ok(version::remote_status(&state, &workspace_id))
}

#[tauri::command(async)]
pub fn version_set_remote(
    state: State<'_, AppState>,
    workspace_id: String,
    url: String,
) -> Result<RemoteStatus, String> {
    version::set_remote(&state, &workspace_id, &url)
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
pub fn version_push(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<PushOutcome, String> {
    version::push(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn version_branches(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<BranchInfo>, String> {
    version::branches(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn version_switch_branch(
    state: State<'_, AppState>,
    workspace_id: String,
    branch: String,
    force: bool,
) -> Result<BranchSwitchOutcome, String> {
    version::switch_branch(&state, &workspace_id, &branch, force)
}