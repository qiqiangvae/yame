//! Install the CLI and the agent skill from inside the app.
//!
//! The CLI is symlinked from the app bundle into `~/.local/bin` so app updates
//! replace the target automatically. The skill is a small Markdown file copied
//! into the directory chosen in Settings → Agent.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const SKILL: &str = include_str!("../../skills/yame-cli/SKILL.md");
const SKILL_FOLDER: &str = "yame-cli";
const SKILL_FILE: &str = "SKILL.md";
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub installed: bool,
    /// Display path under the home directory, e.g. `~/.local/bin/yame-cli`.
    pub path: String,
    /// Symlink target when one exists.
    pub target: Option<String>,
    pub version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillStatus {
    pub installed: bool,
    pub up_to_date: bool,
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub cli: CliStatus,
    pub skill: SkillStatus,
}

pub fn status(skills_dir: &str) -> Result<AgentStatus, String> {
    let target = cli_target()?;
    let skill_root = expand_dir(skills_dir)?;
    Ok(AgentStatus {
        cli: cli_status_at(&target),
        skill: skill_status_at(&skill_root),
    })
}

pub fn install_cli(source: &Path) -> Result<CliStatus, String> {
    if running_from_install_media() {
        return Err("Move Yame to Applications before installing the CLI".into());
    }
    if !source.is_file() {
        return Err("The bundled yame-cli is missing; rebuild the app".into());
    }
    let source = fs::canonicalize(source).map_err(|e| format!("Could not read yame-cli: {e}"))?;
    let target = cli_target()?;
    install_cli_at(&source, &target)?;
    Ok(cli_status_at(&target))
}

pub fn uninstall_cli() -> Result<CliStatus, String> {
    let target = cli_target()?;
    uninstall_cli_at(&target)?;
    Ok(cli_status_at(&target))
}

pub fn install_skill(skills_dir: &str) -> Result<SkillStatus, String> {
    let root = expand_dir(skills_dir)?;
    install_skill_at(&root)?;
    Ok(skill_status_at(&root))
}

fn install_skill_at(root: &Path) -> Result<(), String> {
    let dir = root.join(SKILL_FOLDER);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let path = dir.join(SKILL_FILE);
    fs::write(&path, SKILL).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

pub fn uninstall_skill(skills_dir: &str) -> Result<SkillStatus, String> {
    let root = expand_dir(skills_dir)?;
    uninstall_skill_at(&root)?;
    Ok(skill_status_at(&root))
}

fn cli_target() -> Result<PathBuf, String> {
    Ok(home_dir()?.join(".local").join("bin").join("yame-cli"))
}

fn home_dir() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "Could not find the home directory".to_string())
}

fn expand_dir(input: &str) -> Result<PathBuf, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Choose a skill directory".into());
    }
    if trimmed == "~" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return Ok(home_dir()?.join(rest));
    }
    let path = PathBuf::from(trimmed);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err("Use an absolute path or a path starting with ~/".into())
    }
}

fn display_path(path: &Path) -> String {
    if let Ok(home) = home_dir() {
        if let Ok(rest) = path.strip_prefix(&home) {
            return format!("~/{}", rest.display());
        }
    }
    path.display().to_string()
}

fn cli_status_at(target: &Path) -> CliStatus {
    let link = fs::read_link(target).ok();
    let installed = link.is_some() && fs::metadata(target).is_ok();
    CliStatus {
        installed,
        path: display_path(target),
        target: link.map(|path| path.display().to_string()),
        version: VERSION.into(),
    }
}

fn install_cli_at(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    match fs::symlink_metadata(target) {
        Ok(meta) if meta.file_type().is_symlink() => {
            fs::remove_file(target)
                .map_err(|e| format!("Could not replace {}: {e}", target.display()))?;
        }
        Ok(_) => {
            return Err(format!(
                "{} already exists and is not a Yame link; remove or rename it, then retry",
                display_path(target)
            ))
        }
        Err(_) => {}
    }
    std::os::unix::fs::symlink(source, target)
        .map_err(|e| format!("Could not link {}: {e}", target.display()))
}

fn uninstall_cli_at(target: &Path) -> Result<(), String> {
    match fs::symlink_metadata(target) {
        Ok(meta) if meta.file_type().is_symlink() => fs::remove_file(target)
            .map_err(|e| format!("Could not remove {}: {e}", target.display())),
        Ok(_) => Err(format!(
            "{} is not a Yame link; remove it manually",
            display_path(target)
        )),
        Err(_) => Ok(()),
    }
}

fn skill_status_at(root: &Path) -> SkillStatus {
    let path = root.join(SKILL_FOLDER).join(SKILL_FILE);
    let installed = path.is_file();
    let up_to_date = installed && fs::read_to_string(&path).is_ok_and(|text| text == SKILL);
    SkillStatus {
        installed,
        up_to_date,
        path: path.to_string_lossy().to_string(),
    }
}

fn uninstall_skill_at(root: &Path) -> Result<(), String> {
    let dir = root.join(SKILL_FOLDER);
    let path = dir.join(SKILL_FILE);
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not remove {}: {error}", path.display())),
    }
    // Fails when the user keeps other files in the folder; that is fine.
    let _ = fs::remove_dir(dir);
    Ok(())
}

fn running_from_install_media() -> bool {
    std::env::current_exe().is_ok_and(|path| {
        let text = path.to_string_lossy();
        text.contains("/AppTranslocation/") || text.starts_with("/Volumes/")
    })
}

#[cfg(test)]
mod tests {
    use super::{
        cli_status_at, expand_dir, install_cli_at, install_skill_at, skill_status_at,
        uninstall_cli_at, uninstall_skill_at,
    };
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yame-agent-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn skill_install_update_and_remove() {
        let root = temp_dir("skill");
        assert!(!skill_status_at(&root).installed);
        install_skill_at(&root).unwrap();
        let status = skill_status_at(&root);
        assert!(status.installed);
        assert!(status.up_to_date);
        uninstall_skill_at(&root).unwrap();
        assert!(!skill_status_at(&root).installed);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn cli_link_installs_and_removes() {
        let root = temp_dir("cli");
        let source = root.join("yame-cli");
        fs::write(&source, "#!/bin/sh\n").unwrap();
        let target = root.join("bin").join("yame-cli");
        install_cli_at(&source, &target).unwrap();
        assert!(cli_status_at(&target).installed);
        uninstall_cli_at(&target).unwrap();
        assert!(!cli_status_at(&target).installed);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn relative_skill_directories_are_rejected() {
        assert!(expand_dir("agents/skills").is_err());
        assert!(expand_dir("").is_err());
        assert!(expand_dir("/tmp/yame-skills").is_ok());
    }
}