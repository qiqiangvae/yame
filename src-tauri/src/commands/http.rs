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
    input: SendRequestInput,
) -> Result<SendResult, String> {
    let snapshot_input = input.clone();
    let response = http::execute(&state, input).await;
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

#[tauri::command(async)]
pub fn write_export_file(
    path: String,
    contents: String,
    is_base64: bool,
) -> Result<(), String> {
    http::write_export_file(&path, &contents, is_base64)
}