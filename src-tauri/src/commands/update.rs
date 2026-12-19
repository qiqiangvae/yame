//! GitHub Releases based update checks and DMG installation.
//!
//! The app is distributed as an unsigned DMG, so instead of Tauri's signed
//! updater this downloads the release asset next to the app data and installs
//! it by mounting the image and replacing the running bundle.

use crate::state::AppState;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    time::Duration,
};
use tauri::{AppHandle, State};
use tokio::io::AsyncWriteExt;

const LATEST_URL: &str = "https://api.github.com/repos/qiqiangvae/yame/releases/latest";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current_version: String,
    latest_version: Option<String>,
    available: bool,
    asset_name: Option<String>,
    asset_url: Option<String>,
    /// Set when the matching installer already exists on disk.
    downloaded_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub installed: bool,
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let built = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))?;
    Ok(CLIENT.get_or_init(|| built))
}

/// Compares dotted numeric versions, ignoring a leading `v`.
fn is_newer(latest: &str, current: &str) -> bool {
    let parse = |value: &str| -> Option<Vec<u64>> {
        value
            .trim_start_matches('v')
            .split('.')
            .map(|part| part.parse::<u64>().ok())
            .collect()
    };
    match (parse(latest), parse(current)) {
        (Some(latest), Some(current)) => latest > current,
        _ => false,
    }
}

fn safe_segment(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && !value.contains('/')
        && !value.contains('\\')
}

fn pick_asset(assets: &[serde_json::Value]) -> Option<(String, String)> {
    let mut universal: Option<(String, String)> = None;
    for asset in assets {
        let (Some(name), Some(url)) = (
            asset.get("name").and_then(|value| value.as_str()),
            asset.get("browser_download_url").and_then(|value| value.as_str()),
        ) else {
            continue;
        };
        if !name.ends_with(".dmg") {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        let matches_arch = match std::env::consts::ARCH {
            "aarch64" => lower.contains("aarch64") || lower.contains("arm64"),
            "x86_64" => {
                lower.contains("x86_64") || lower.contains("x64") || lower.contains("amd64")
            }
            arch => lower.contains(arch),
        };
        if matches_arch {
            return Some((name.to_string(), url.to_string()));
        }
        if lower.contains("universal") {
            universal = universal.or_else(|| Some((name.to_string(), url.to_string())));
        }
    }
    universal
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    let response = client()?
        .get(LATEST_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header(reqwest::header::USER_AGENT, "Yame-Update")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned {} for the latest release",
            response.status()
        ));
    }
    let release: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Could not read release metadata: {e}"))?;

    let tag = release
        .get("tag_name")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string();
    let latest = tag.trim_start_matches('v').to_string();
    let assets = release
        .get("assets")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    let asset = pick_asset(&assets);
    let available = asset.is_some() && is_newer(&tag, &current);
    let downloaded_path = asset.as_ref().and_then(|(name, _)| {
        if !available {
            return None;
        }
        let path = state.root.join("updates").join(&latest).join(name);
        path.is_file().then(|| path.to_string_lossy().to_string())
    });

    Ok(UpdateInfo {
        current_version: current,
        latest_version: Some(latest),
        available,
        asset_name: asset.as_ref().map(|(name, _)| name.clone()),
        asset_url: asset.map(|(_, url)| url),
        downloaded_path,
    })
}

#[tauri::command]
pub async fn update_download(
    state: State<'_, AppState>,
    version: String,
    asset_name: String,
    asset_url: String,
) -> Result<String, String> {
    if !safe_segment(&version) || !safe_segment(&asset_name) {
        return Err("Invalid update target".into());
    }
    let url = url::Url::parse(&asset_url).map_err(|e| format!("Invalid asset URL: {e}"))?;
    if url.scheme() != "https" || url.host_str() != Some("github.com") {
        return Err("Update assets must come from github.com".into());
    }

    let dir = state.root.join("updates").join(&version);
    let path = dir.join(&asset_name);
    if path.is_file() {
        return Ok(path.to_string_lossy().to_string());
    }
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Could not create update folder: {e}"))?;

    let part = dir.join(format!("{asset_name}.part"));
    let response = client()?
        .get(url)
        .header(reqwest::header::USER_AGENT, "Yame-Update")
        .send()
        .await
        .map_err(|e| format!("Could not download the update: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Download failed with status {}", response.status()));
    }

    let mut response = response;
    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| format!("Could not write the update: {e}"))?;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Download interrupted: {e}"))?
    {
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Could not write the update: {e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("Could not write the update: {e}"))?;
    drop(file);
    fs::rename(&part, &path).map_err(|e| format!("Could not finish the download: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

fn open_path(path: &Path) -> Result<(), String> {
    let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    Command::new(opener)
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open {}: {e}", path.display()))
}

fn app_bundle(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|path| path.extension().is_some_and(|ext| ext.eq("app")))
        .map(Path::to_path_buf)
}

fn mounted_app(mount: &Path) -> Option<PathBuf> {
    fs::read_dir(mount)
        .ok()?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|ext| ext.eq("app")))
}

fn run(command: &mut Command) -> Result<(), String> {
    let output = command
        .output()
        .map_err(|e| format!("Could not run the installer: {e}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

/// Mounts the DMG and swaps the app bundle. Returns `installed: false` when
/// the running app cannot be replaced (dev build, translocated path, missing
/// permissions); in that case the DMG is opened for a manual drag instead.
fn install_dmg(dmg: &Path) -> InstallResult {
    let Some(target) = std::env::current_exe()
        .ok()
        .and_then(|exe| app_bundle(&exe))
    else {
        let _ = open_path(dmg);
        return InstallResult { installed: false };
    };

    let mount = std::env::temp_dir().join(format!("yame-update-{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&mount).is_err() {
        let _ = open_path(dmg);
        return InstallResult { installed: false };
    }
    let attached = run(Command::new("hdiutil").args([
        "attach",
        "-nobrowse",
        "-readonly",
        "-mountpoint",
    ]).arg(&mount).arg(dmg));
    if attached.is_err() {
        let _ = fs::remove_dir_all(&mount);
        let _ = open_path(dmg);
        return InstallResult { installed: false };
    }

    let result = (|| -> Result<(), String> {
        let source = mounted_app(&mount).ok_or("The update image does not contain an app")?;
        let name = target
            .file_name()
            .ok_or("Could not resolve the app bundle")?
            .to_string_lossy()
            .to_string();
        let parent = target.parent().ok_or("Could not resolve the app folder")?;
        let stage = parent.join(format!(".{name}.update"));
        let backup = parent.join(format!(".{name}.old"));
        let _ = fs::remove_dir_all(&stage);
        let _ = fs::remove_dir_all(&backup);

        run(Command::new("ditto").arg(&source).arg(&stage))?;
        fs::rename(&target, &backup).map_err(|e| format!("Could not replace the app: {e}"))?;
        if let Err(error) = fs::rename(&stage, &target) {
            let _ = fs::rename(&backup, &target);
            let _ = fs::remove_dir_all(&stage);
            return Err(format!("Could not replace the app: {error}"));
        }
        let _ = fs::remove_dir_all(&backup);
        Ok(())
    })();

    let _ = run(Command::new("hdiutil").args(["detach", "-quiet"]).arg(&mount));
    let _ = fs::remove_dir_all(&mount);

    match result {
        Ok(()) => InstallResult { installed: true },
        Err(error) => {
            eprintln!("[yame] update install failed: {error}");
            let _ = open_path(dmg);
            InstallResult { installed: false }
        }
    }
}

#[tauri::command(async)]
pub fn update_install(state: State<'_, AppState>, path: String) -> Result<InstallResult, String> {
    let updates = state.root.join("updates");
    let root = fs::canonicalize(&updates).map_err(|e| format!("No update folder: {e}"))?;
    let dmg = fs::canonicalize(&path).map_err(|e| format!("Update package missing: {e}"))?;
    if !dmg.starts_with(&root) {
        return Err("Update package is outside the update folder".into());
    }
    Ok(install_dmg(&dmg))
}

#[tauri::command]
pub fn update_restart(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::{app_bundle, is_newer};
    use std::path::Path;

    #[test]
    fn version_comparison_ignores_the_v_prefix() {
        assert!(is_newer("v0.2.0", "0.1.0"));
        assert!(is_newer("v0.1.1", "0.1.0"));
        assert!(!is_newer("v0.1.0", "0.1.0"));
        assert!(!is_newer("v0.1.0", "0.2.0"));
        assert!(!is_newer("nightly", "0.1.0"));
    }

    #[test]
    fn app_bundle_walks_up_from_the_executable() {
        let exe = Path::new("/Applications/Yame.app/Contents/MacOS/Yame");
        assert_eq!(
            app_bundle(exe).as_deref(),
            Some(Path::new("/Applications/Yame.app"))
        );
        assert!(app_bundle(Path::new("/tmp/yame/target/debug/yame")).is_none());
    }
}