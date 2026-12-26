use crate::oauth::{self, OAuthRequestInput, OAuthToken};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn oauth_authorize(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    input: OAuthRequestInput,
) -> Result<OAuthToken, String> {
    oauth::authorize(&app, &state, input).await
}

#[tauri::command]
pub async fn oauth_exchange(
    state: State<'_, AppState>,
    input: OAuthRequestInput,
) -> Result<OAuthToken, String> {
    oauth::exchange(&state, input).await
}

#[tauri::command]
pub async fn oauth_refresh(
    state: State<'_, AppState>,
    input: OAuthRequestInput,
) -> Result<OAuthToken, String> {
    oauth::refresh(&state, input).await
}

#[tauri::command]
pub async fn oauth_ensure_token(
    state: State<'_, AppState>,
    input: OAuthRequestInput,
) -> Result<OAuthToken, String> {
    oauth::ensure_token(&state, input).await
}

#[tauri::command(async)]
pub fn oauth_token_status(
    state: State<'_, AppState>,
    input: OAuthRequestInput,
) -> Result<Option<OAuthToken>, String> {
    oauth::token_status(&state, input)
}

#[tauri::command]
pub fn oauth_cancel(flow_id: String) {
    oauth::cancel(&flow_id);
}
