use crate::models::*;
use crate::state::{AppState, WriteScope};
use crate::storage;
use tauri::State;

#[tauri::command(async)]
pub fn bootstrap(state: State<'_, AppState>) -> Result<Bootstrap, String> {
    storage::bootstrap(&state)
}

#[tauri::command(async)]
pub fn patch_config(
    state: State<'_, AppState>,
    patch: serde_json::Value,
) -> Result<AppConfig, String> {
    storage::patch_config(&state, patch)
}

#[tauri::command(async)]
pub fn load_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<WorkspaceData, String> {
    storage::load_workspace(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn create_workspace(
    state: State<'_, AppState>,
    name: String,
) -> Result<WorkspaceMeta, String> {
    storage::create_workspace(&state, &name)
}

#[tauri::command(async)]
pub fn rename_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    name: String,
) -> Result<WorkspaceMeta, String> {
    storage::rename_workspace(&state, &workspace_id, &name)
}

#[tauri::command(async)]
pub fn update_workspace_style(
    state: State<'_, AppState>,
    workspace_id: String,
    mark: Option<String>,
    color: Option<String>,
) -> Result<WorkspaceMeta, String> {
    storage::update_workspace_style(
        &state,
        &workspace_id,
        mark.as_deref(),
        color.as_deref(),
    )
}

#[tauri::command(async)]
pub fn delete_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<(), String> {
    storage::delete_workspace(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn save_workspace_hooks(
    state: State<'_, AppState>,
    input: SaveWorkspaceHooksInput,
) -> Result<Vec<Hook>, String> {
    storage::save_workspace_hooks(&state, input)
}

#[tauri::command(async)]
pub fn move_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
    index: i64,
) -> Result<(), String> {
    storage::move_workspace(&state, &workspace_id, index)
}

#[tauri::command(async)]
pub fn set_active_workspace(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<WorkspaceMeta, String> {
    storage::set_active_workspace(&state, &workspace_id)
}

#[tauri::command(async)]
pub fn create_node(
    state: State<'_, AppState>,
    input: CreateNodeInput,
) -> Result<TreeNode, String> {
    storage::create_node(&state, input)
}

/// Saves one request. `force` is the user's answer to the conflict prompt:
/// "keep my edit" writes over whatever another process put on disk.
#[tauri::command(async)]
pub fn update_request(
    state: State<'_, AppState>,
    workspace_id: String,
    request_id: String,
    rel_path: Option<String>,
    patch: RequestPatch,
    force: Option<bool>,
) -> Result<TreeNode, String> {
    let scope = if force.unwrap_or(false) {
        WriteScope::Force
    } else {
        WriteScope::Strict
    };
    state.with_write_scope(scope, || {
        storage::update_request_with_hint(
            &state,
            &workspace_id,
            &request_id,
            rel_path.as_deref(),
            patch,
        )
    })
}

#[tauri::command(async)]
pub fn update_flow(
    state: State<'_, AppState>,
    workspace_id: String,
    flow_id: String,
    patch: FlowPatch,
) -> Result<TreeNode, String> {
    storage::update_flow(&state, &workspace_id, &flow_id, patch)
}

#[tauri::command(async)]
pub fn rename_node(
    state: State<'_, AppState>,
    workspace_id: String,
    node_id: String,
    name: String,
) -> Result<TreeNode, String> {
    storage::rename_node(&state, &workspace_id, &node_id, &name)
}

#[tauri::command(async)]
pub fn delete_node(
    state: State<'_, AppState>,
    workspace_id: String,
    node_id: String,
) -> Result<(), String> {
    storage::delete_node(&state, &workspace_id, &node_id)
}

#[tauri::command(async)]
pub fn move_node(state: State<'_, AppState>, input: MoveNodeInput) -> Result<(), String> {
    storage::move_node(&state, input)
}

#[tauri::command(async)]
pub fn duplicate_request(
    state: State<'_, AppState>,
    workspace_id: String,
    request_id: String,
    name: String,
) -> Result<TreeNode, String> {
    storage::duplicate_request(&state, &workspace_id, &request_id, &name)
}

#[tauri::command(async)]
pub fn duplicate_flow(
    state: State<'_, AppState>,
    workspace_id: String,
    flow_id: String,
    name: String,
) -> Result<TreeNode, String> {
    storage::duplicate_flow(&state, &workspace_id, &flow_id, &name)
}

/// Saves one environment. `force` is the user's answer to the conflict prompt:
/// "keep my edit" overwrites the whole environment file and discards the other
/// process's write.
#[tauri::command(async)]
pub fn save_environment(
    state: State<'_, AppState>,
    input: SaveEnvironmentInput,
    force: Option<bool>,
) -> Result<Environment, String> {
    let scope = if force.unwrap_or(false) {
        WriteScope::Force
    } else {
        WriteScope::Strict
    };
    state.with_write_scope(scope, || storage::save_environment(&state, input))
}

#[tauri::command(async)]
pub fn set_environment_variables(
    state: State<'_, AppState>,
    input: SetEnvironmentVariablesInput,
) -> Result<Environment, String> {
    storage::set_environment_variables(&state, input)
}

#[tauri::command(async)]
pub fn delete_environment(
    state: State<'_, AppState>,
    workspace_id: String,
    env_id: String,
) -> Result<Option<String>, String> {
    storage::delete_environment(&state, &workspace_id, &env_id)
}

#[tauri::command(async)]
pub fn set_active_environment(
    state: State<'_, AppState>,
    workspace_id: String,
    env_id: Option<String>,
) -> Result<(), String> {
    storage::set_active_environment(&state, &workspace_id, env_id)
}

#[tauri::command(async)]
pub fn add_history(
    state: State<'_, AppState>,
    workspace_id: String,
    entry: HistoryInput,
) -> Result<HistoryEntry, String> {
    storage::add_history(&state, &workspace_id, entry)
}

#[tauri::command(async)]
pub fn read_history_snapshot(
    state: State<'_, AppState>,
    workspace_id: String,
    id: String,
) -> Result<Option<HistorySnapshot>, String> {
    storage::read_history_snapshot(&state, &workspace_id, &id)
}

#[tauri::command(async)]
pub fn clear_history(state: State<'_, AppState>, workspace_id: String) -> Result<(), String> {
    storage::clear_history(&state, &workspace_id)
}

#[tauri::command]
pub fn import_project(
    state: State<'_, AppState>,
    workspace_id: String,
    path: String,
) -> Result<ImportSummary, String> {
    crate::importer::import(&state, &workspace_id, &path)
}
