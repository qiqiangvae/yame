use crate::http;
use crate::models::{SendRequestInput, SendResult};
use crate::state::AppState;
use crate::storage;
use tauri::State;

#[tauri::command]
pub async fn send_request(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
    request_name: Option<String>,
    environment_name: Option<String>,
    input: SendRequestInput,
) -> Result<SendResult, String> {
    let snapshot_input = input.clone();
    // Hook sub-requests omit the workspace: fall back to the active workspace
    // so "pre hook logs in, main request carries the session" works.
    let scope = match workspace_id
        .clone()
        .or_else(|| state.config().active_workspace_id.clone())
    {
        Some(id) => crate::cookies::CookieScope::Workspace(id),
        None => crate::cookies::CookieScope::Off,
    };
    let response = http::execute(&state, scope, input).await;
    let cancelled = response
        .error
        .as_ref()
        .map(|error| error.kind == "cancelled")
        .unwrap_or(false);
    // Hook sub-requests omit the workspace id: they are not user history.
    let history = match (workspace_id.as_deref(), cancelled) {
        (Some(workspace_id), false) => match storage::record_send(
            &state,
            workspace_id,
            &snapshot_input,
            &response,
            request_name,
            Some(environment_name),
        ) {
            Ok(entry) => Some(entry),
            Err(error) => {
                eprintln!("[yame] response snapshot failed: {error}");
                None
            }
        },
        _ => None,
    };
    Ok(SendResult { response, history })
}

#[tauri::command]
pub fn cancel_request(state: State<'_, AppState>, request_id: String) {
    http::cancel(&state, &request_id);
}

#[tauri::command]
pub async fn save_export_file(
    app: tauri::AppHandle,
    default_name: String,
    filter_name: String,
    extensions: Vec<String>,
    contents: String,
    is_base64: bool,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let chosen = app
        .dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter(&filter_name, &extensions)
        .blocking_save_file();
    let Some(chosen) = chosen else {
        return Ok(false);
    };
    let path = chosen.into_path().map_err(|e| format!("Invalid save path: {e}"))?;
    http::write_export_file(&path.to_string_lossy(), &contents, is_base64)?;
    Ok(true)
}

/// QA pipeline only: writes to the path fixed by `YAME_EXPORT` in the app's
/// environment, never to a path supplied by the webview.
#[tauri::command(async)]
pub fn write_dev_export(contents: String) -> Result<bool, String> {
    let Ok(path) = std::env::var("YAME_EXPORT") else {
        return Ok(false);
    };
    http::write_export_file(&path, &contents, false)?;
    Ok(true)
}