use crate::agent::{self, AgentStatus, CliStatus, SkillStatus};
use std::path::PathBuf;

#[tauri::command(async)]
pub fn agent_status(skills_dir: String) -> Result<AgentStatus, String> {
    agent::status(&skills_dir)
}

#[tauri::command(async)]
pub fn install_cli() -> Result<CliStatus, String> {
    agent::install_cli(&cli_source()?)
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

/// The app binary doubles as the CLI, so the symlink points at this process.
fn cli_source() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("Could not locate Yame: {e}"))?;
    if exe.is_file() {
        Ok(exe)
    } else {
        Err("Could not locate the Yame executable".into())
    }
}