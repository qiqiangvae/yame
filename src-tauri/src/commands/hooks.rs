use crate::script_hook::{self, ScriptInput, ScriptOutput};

/// Runs one `script` hook in the embedded QuickJS sandbox. The app calls this
/// instead of spawning a Web Worker, so app and CLI share one implementation
/// and one set of limits (5s, 64 MiB).
#[tauri::command]
pub async fn run_script_hook(input: ScriptInput) -> Result<ScriptOutput, String> {
    // Scripts are CPU-bound; keep them off the async runtime's worker threads.
    tokio::task::spawn_blocking(move || script_hook::run_script(&input))
        .await
        .map_err(|error| error.to_string())
}
