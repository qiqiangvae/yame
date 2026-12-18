use crate::git;
use crate::models::{GitCommit, GitCommitResult, GitStatus};
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn git_status(state: State<'_, AppState>) -> Result<GitStatus, String> {
    Ok(git::status(&state))
}

#[tauri::command]
pub async fn git_log(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<GitCommit>, String> {
    Ok(git::log(&state, limit.unwrap_or(30) as usize))
}

#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    message: String,
) -> Result<GitCommitResult, String> {
    git::commit(&state, &message).await
}