use crate::agent::{self, AgentStatus, CliStatus, SkillStatus};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[tauri::command(async)]
pub fn agent_status(skills_dir: String) -> Result<AgentStatus, String> {
    agent::status(&skills_dir)
}

#[tauri::command(async)]
pub fn install_cli(app: AppHandle) -> Result<CliStatus, String> {
    agent::install_cli(&cli_source(&app)?)
}

#[tauri::command(async)]
pub fn uninstall_cli() -> Result<CliStatus, String> {
    agent::uninstall_cli()
}

#[tauri::command(async)]
pub fn install_skill(skills_dir: String) -> Result<SkillStatus, String> {
    agent::install_skill(&skills_dir)
}

#[tauri::command(async)]
pub fn uninstall_skill(skills_dir: String) -> Result<SkillStatus, String> {
    agent::uninstall_skill(&skills_dir)
}

fn cli_source(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = app.path().resource_dir() {
        let candidate = dir.join("resources").join("yame-cli");
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    // Dev builds run from target/<profile>/; the CLI is a sibling binary.
    if let Some(candidate) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|parent| parent.join("yame-cli")))
    {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err("The bundled yame-cli is missing; rebuild the app".into())
}