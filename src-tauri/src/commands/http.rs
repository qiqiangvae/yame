use crate::http;
use crate::models::{HttpResponse, SendRequestInput};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn send_request(
    state: State<'_, AppState>,
    input: SendRequestInput,
) -> Result<HttpResponse, String> {
    Ok(http::execute(&state, input).await)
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