use crate::cookies::{
    self, CookieInput, CookieKey, CookiePreview, CookieRecord,
};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub fn list_cookies(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<Vec<CookieRecord>, String> {
    cookies::list_records(&state, &workspace_id)
}

#[tauri::command]
pub fn save_cookie(
    state: State<'_, AppState>,
    workspace_id: String,
    input: CookieInput,
) -> Result<CookieRecord, String> {
    cookies::save_input(&state, &workspace_id, input)
}

#[tauri::command]
pub fn delete_cookies(
    state: State<'_, AppState>,
    workspace_id: String,
    keys: Vec<CookieKey>,
) -> Result<(), String> {
    cookies::delete_records(&state, &workspace_id, &keys)
}

#[tauri::command]
pub fn clear_cookies(
    state: State<'_, AppState>,
    workspace_id: String,
    domain: Option<String>,
) -> Result<u32, String> {
    cookies::clear_records(&state, &workspace_id, domain.as_deref())
}

#[tauri::command]
pub fn preview_cookie_header(
    state: State<'_, AppState>,
    workspace_id: String,
    url: String,
    manual_cookie_header: bool,
) -> Result<CookiePreview, String> {
    cookies::preview(&state, &workspace_id, &url, manual_cookie_header)
}