//! GitHub Releases based update checks and DMG installation.
//!
//! The app is distributed as an unsigned DMG, so instead of Tauri's signed
//! updater this downloads the release asset next to the app data, verifies its
//! Ed25519 signature against the public key baked into the app, and installs
//! it by mounting the image and replacing the running bundle. The Tauri
//! commands and the CLI are both thin wrappers over these functions.

use serde::Serialize;
use std::{
    cmp::Ordering,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering as AtomicOrdering},
        OnceLock,
    },
    time::Duration,
};
use tokio::io::AsyncWriteExt;

const RELEASES_URL: &str =
    "https://api.github.com/repos/qiqiangvae/yame/releases?per_page=100";
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// A blocked or dead route should fail with a message instead of sitting in
/// the connect state until the whole transfer deadline expires.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Progress callbacks are throttled: at most one per interval or one per
/// threshold of downloaded bytes, whichever comes first.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);
const PROGRESS_BYTES: u64 = 256 * 1024;
/// Set by [`cancel`], checked once per downloaded chunk.
static CANCEL: AtomicBool = AtomicBool::new(false);
/// Release signing public key. The matching private key lives outside the
/// repository and is used by `scripts/sign-update.mjs`.
const UPDATE_PUBLIC_KEY: &str = "l2S93Ua+TzY8nUUcuze5ijr0hiyZjvwiNgnhiYNHscA=";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub available: bool,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    /// Set when the matching installer already exists on disk.
    pub downloaded_path: Option<String>,
    /// Release notes of the selected release (may be empty).
    pub notes: Option<String>,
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
    let built = crate::proxy::configure(reqwest::Client::builder())
        .timeout(DOWNLOAD_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|e| format!("Could not create HTTP client: {e}"))?;
    Ok(CLIENT.get_or_init(|| built))
}

fn parse_version(raw: &str) -> Option<semver::Version> {
    semver::Version::parse(raw.trim().trim_start_matches('v')).ok()
}

/// SemVer precedence, including prerelease ordering (`0.6.1-beta < 0.6.1`).
fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(latest), Some(current)) => latest.cmp_precedence(&current) == Ordering::Greater,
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

struct SelectedRelease {
    version: semver::Version,
    asset_name: String,
    asset_url: String,
    notes: Option<String>,
}

/// Picks the highest published release (stable or prerelease) that has a
/// matching DMG and its `.sig` asset. Unsigned releases are never candidates.
fn select_release(releases: &[serde_json::Value]) -> Option<SelectedRelease> {
    let mut best: Option<SelectedRelease> = None;
    for release in releases {
        if release
            .get("draft")
            .and_then(|value| value.as_bool())
            .unwrap_or(false)
        {
            continue;
        }
        let tag = release
            .get("tag_name")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let Some(version) = parse_version(tag) else {
            continue;
        };
        let assets = release
            .get("assets")
            .and_then(|value| value.as_array())
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let Some((name, url)) = pick_asset(assets) else {
            continue;
        };
        let signature_name = format!("{name}.sig");
        let has_signature = assets.iter().any(|candidate| {
            candidate.get("name").and_then(|value| value.as_str()) == Some(signature_name.as_str())
        });
        if !has_signature {
            continue;
        }
        let replace = best.as_ref().is_none_or(|current| {
            version.cmp_precedence(&current.version) == Ordering::Greater
        });
        if replace {
            let notes = release
                .get("body")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|body| !body.is_empty())
                .map(str::to_string);
            best = Some(SelectedRelease {
                version,
                asset_name: name,
                asset_url: url,
                notes,
            });
        }
    }
    best
}

pub async fn check(root: &Path, current_version: &str) -> Result<UpdateInfo, String> {
    let response = client()?
        .get(RELEASES_URL)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header(reqwest::header::USER_AGENT, "Yame-Update")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned {} for the release list",
            response.status()
        ));
    }
    let releases: Vec<serde_json::Value> = response
        .json()
        .await
        .map_err(|e| format!("Could not read release metadata: {e}"))?;

    let selected = select_release(&releases);
    let available = selected.as_ref().is_some_and(|release| {
        is_newer(&release.version.to_string(), current_version)
    });
    let downloaded_path = selected.as_ref().and_then(|release| {
        if !available {
            return None;
        }
        let path = root
            .join("updates")
            .join(release.version.to_string())
            .join(&release.asset_name);
        path.is_file().then(|| path.to_string_lossy().to_string())
    });

    Ok(UpdateInfo {
        current_version: current_version.to_string(),
        latest_version: selected.as_ref().map(|release| release.version.to_string()),
        available,
        asset_name: selected.as_ref().map(|release| release.asset_name.clone()),
        asset_url: selected.as_ref().map(|release| release.asset_url.clone()),
        downloaded_path,
        notes: selected.and_then(|release| release.notes),
    })
}

fn validate_asset_url(asset_url: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(asset_url).map_err(|e| format!("Invalid asset URL: {e}"))?;
    if url.scheme() != "https" || url.host_str() != Some("github.com") {
        return Err("Update assets must come from github.com".into());
    }
    Ok(url)
}

fn signature_path(dmg: &Path) -> PathBuf {
    let name = dmg
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    dmg.with_file_name(format!("{name}.sig"))
}

fn verify_signature_with_key(key_b64: &str, data: &[u8], signature: &str) -> Result<(), String> {
    use base64::Engine as _;
    let engine = base64::engine::general_purpose::STANDARD;
    let key = engine
        .decode(key_b64)
        .map_err(|_| "Invalid update public key".to_string())?;
    let signature = engine
        .decode(signature.trim())
        .map_err(|_| "Invalid update signature".to_string())?;
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key)
        .verify(data, &signature)
        .map_err(|_| "Update signature verification failed".to_string())
}

fn verify_signature(data: &[u8], signature: &str) -> Result<(), String> {
    verify_signature_with_key(UPDATE_PUBLIC_KEY, data, signature)
}

fn verify_file_signature(dmg: &Path, signature: &str) -> Result<(), String> {
    let data = fs::read(dmg).map_err(|e| format!("Could not read update package: {e}"))?;
    verify_signature(&data, signature)
}

fn notes_path(root: &Path, version: &str) -> PathBuf {
    root.join("updates").join(version).join("notes.md")
}

fn read_notes(root: &Path, version: &str) -> Option<String> {
    let text = fs::read_to_string(notes_path(root, version)).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// Release notes for `version`: the local cache written by [`download`] when
/// present, otherwise the GitHub release body, which is cached on the way out.
pub async fn notes(root: &Path, version: &str) -> Result<String, String> {
    if !safe_segment(version) {
        return Err("Invalid update version".into());
    }
    if let Some(cached) = read_notes(root, version) {
        return Ok(cached);
    }
    let url = format!("https://api.github.com/repos/qiqiangvae/yame/releases/tags/v{version}");
    let response = client()?
        .get(url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header(reqwest::header::USER_AGENT, "Yame-Update")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("No release notes found for version {version}"));
    }
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned {} for release notes",
            response.status()
        ));
    }
    let release: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Could not read release notes: {e}"))?;
    let body = release
        .get("body")
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|body| !body.is_empty())
        .ok_or_else(|| format!("Release {version} has no notes"))?
        .to_string();

    let path = notes_path(root, version);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create update folder: {e}"))?;
    }
    fs::write(&path, &body).map_err(|e| format!("Could not cache release notes: {e}"))?;
    Ok(body)
}

/// Asks a running [`download`] to stop. The partial `.part` file is kept so
/// the next download resumes with a `Range` request.
pub fn cancel() {
    CANCEL.store(true, AtomicOrdering::SeqCst);
}

fn cancelled(cancel_flag: &AtomicBool) -> bool {
    cancel_flag.load(AtomicOrdering::SeqCst)
}

pub async fn download(
    root: &Path,
    version: &str,
    asset_name: &str,
    asset_url: &str,
    notes: Option<&str>,
    on_progress: impl Fn(u64, Option<u64>),
) -> Result<String, String> {
    download_with_cancel(
        root,
        version,
        asset_name,
        asset_url,
        notes,
        &CANCEL,
        on_progress,
    )
    .await
}

/// The body of [`download`], with the cancellation flag passed in so tests can
/// interrupt a transfer without touching the process-wide state.
async fn download_with_cancel(
    root: &Path,
    version: &str,
    asset_name: &str,
    asset_url: &str,
    notes: Option<&str>,
    cancel_flag: &AtomicBool,
    on_progress: impl Fn(u64, Option<u64>),
) -> Result<String, String> {
    cancel_flag.store(false, AtomicOrdering::SeqCst);
    if !safe_segment(version) || !safe_segment(asset_name) {
        return Err("Invalid update target".into());
    }
    let url = validate_asset_url(asset_url)?;
    let signature_url = {
        let mut url = url.clone();
        url.set_path(&format!("{}.sig", url.path()));
        url
    };

    let dir = root.join("updates").join(version);
    let path = dir.join(asset_name);
    let sig_path = signature_path(&path);
    if path.is_file() {
        let signature = fs::read_to_string(&sig_path).unwrap_or_default();
        if verify_file_signature(&path, &signature).is_ok() {
            return Ok(path.to_string_lossy().to_string());
        }
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(&sig_path);
    }
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Could not create update folder: {e}"))?;

    let part = dir.join(format!("{asset_name}.part"));
    let mut resume_at = fs::metadata(&part).map(|meta| meta.len()).unwrap_or(0);
    let response = loop {
        let mut request = client()?
            .get(url.clone())
            .header(reqwest::header::USER_AGENT, "Yame-Update");
        if resume_at > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={resume_at}-"));
        }
        let response = request
            .send()
            .await
            .map_err(|e| format!("Could not download the update: {e}"))?;
        let status = response.status();
        // A stale .part that is not shorter than the asset (an earlier run
        // wrote every byte but never moved the file) makes the range
        // unsatisfiable. Drop it and fetch the whole file once more.
        if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && resume_at > 0 {
            let _ = fs::remove_file(&part);
            resume_at = 0;
            continue;
        }
        if !status.is_success() {
            return Err(format!("Download failed with status {status}"));
        }
        break response;
    };
    let status = response.status();
    // A server that ignores the range answers 200 with the whole body, so the
    // partial file has to start over. 206 means the bytes continue where the
    // previous download stopped.
    let resume = resume_at > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT;
    let already = if resume { resume_at } else { 0 };
    let total = response
        .content_length()
        .map(|length| length.saturating_add(already));
    let mut downloaded = already;
    on_progress(downloaded, total);

    let mut response = response;
    let mut file = if resume {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(&part)
            .await
            .map_err(|e| format!("Could not write the update: {e}"))?
    } else {
        tokio::fs::File::create(&part)
            .await
            .map_err(|e| format!("Could not write the update: {e}"))?
    };
    let mut last_bytes = downloaded;
    let mut last_sent = std::time::Instant::now();
    loop {
        if cancelled(cancel_flag) {
            drop(file);
            return Err("update cancelled".into());
        }
        let chunk = response
            .chunk()
            .await
            .map_err(|e| format!("Download interrupted: {e}"))?;
        let Some(chunk) = chunk else {
            break;
        };
        if cancelled(cancel_flag) {
            drop(file);
            return Err("update cancelled".into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Could not write the update: {e}"))?;
        downloaded += chunk.len() as u64;
        if downloaded - last_bytes >= PROGRESS_BYTES || last_sent.elapsed() >= PROGRESS_INTERVAL
        {
            on_progress(downloaded, total);
            last_bytes = downloaded;
            last_sent = std::time::Instant::now();
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("Could not write the update: {e}"))?;
    drop(file);
    on_progress(downloaded, total);

    let signature = client()?
        .get(signature_url)
        .header(reqwest::header::USER_AGENT, "Yame-Update")
        .send()
        .await
        .map_err(|e| format!("Could not download the update signature: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Could not download the update signature: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Could not read the update signature: {e}"))?;
    if let Err(error) = verify_file_signature(&part, &signature) {
        let _ = fs::remove_file(&part);
        return Err(error);
    }
    fs::write(&sig_path, signature)
        .map_err(|e| format!("Could not save the update signature: {e}"))?;
    fs::rename(&part, &path).map_err(|e| format!("Could not finish the download: {e}"))?;
    if let Some(notes) = notes.map(str::trim).filter(|body| !body.is_empty()) {
        let _ = fs::write(notes_path(root, version), notes);
    }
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
/// the running executable is not inside an app bundle (the CLI, a dev build)
/// or cannot replace it; in that case the DMG is opened for a manual drag.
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
        // The package is not notarized; its Ed25519 signature was verified
        // before mounting, so the quarantine flag only makes Gatekeeper refuse
        // the swapped-in bundle on the next launch ("the app disappeared").
        let cleared = run(
            Command::new("xattr")
                .args(["-dr", "com.apple.quarantine"])
                .arg(&stage),
        );
        if let Err(error) = cleared {
            eprintln!("[yame] could not clear the quarantine flag: {error}");
        }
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

/// Opens the replaced bundle once this process is gone.
///
/// `app.restart()` runs `open -n -g <bundle>` before exiting, and `-n` forces
/// a second instance while this one is still alive: two Dock icons and a second
/// window. Waiting for the pid to disappear in a detached shell lets
/// LaunchServices open the new bundle as the only instance.
#[cfg(target_os = "macos")]
pub fn spawn_relaunch() -> bool {
    const WAIT_THEN_OPEN: &str = "i=0; while [ $i -lt 60 ]; do kill -0 \"$1\" 2>/dev/null || break; sleep 0.1; i=$((i+1)); done; exec /usr/bin/open \"$2\"";
    let Some(bundle) = std::env::current_exe()
        .ok()
        .and_then(|exe| app_bundle(&exe))
    else {
        return false;
    };
    Command::new("/bin/sh")
        .arg("-c")
        .arg(WAIT_THEN_OPEN)
        .arg("sh")
        .arg(std::process::id().to_string())
        .arg(&bundle)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

pub fn install(root: &Path, path: &str) -> Result<InstallResult, String> {
    let updates = root.join("updates");
    let root = fs::canonicalize(&updates).map_err(|e| format!("No update folder: {e}"))?;
    let dmg = fs::canonicalize(path).map_err(|e| format!("Update package missing: {e}"))?;
    if !dmg.starts_with(&root) {
        return Err("Update package is outside the update folder".into());
    }
    let signature = fs::read_to_string(signature_path(&dmg))
        .map_err(|_| "Update signature is missing; download the update again".to_string())?;
    verify_file_signature(&dmg, &signature)?;
    Ok(install_dmg(&dmg))
}

#[cfg(test)]
mod tests {
    use super::{app_bundle, is_newer, select_release, verify_signature_with_key};
    use serde_json::json;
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
    fn version_comparison_handles_prereleases() {
        assert!(is_newer("v0.6.1", "0.6.1-beta"));
        assert!(is_newer("v0.6.1-beta", "0.6.0"));
        assert!(is_newer("v0.6.1-beta.2", "0.6.1-beta.1"));
        assert!(is_newer("v0.6.2-beta", "0.6.1"));
        assert!(!is_newer("v0.6.1-beta", "0.6.1"));
        assert!(!is_newer("v0.6.1-beta.1", "0.6.1-beta.2"));
    }

    #[test]
    fn release_selection_includes_signed_prereleases_and_skips_unsigned() {
        let dmg = |name: &str| json!({ "name": name, "browser_download_url": format!("https://github.com/qiqiangvae/yame/releases/download/v/{name}") });
        let signed = |tag: &str, draft: bool| {
            json!({
                "tag_name": tag,
                "draft": draft,
                "assets": [
                    dmg("Yame_universal.dmg"),
                    dmg("Yame_universal.dmg.sig")
                ]
            })
        };
        let unsigned = json!({
            "tag_name": "v0.6.1",
            "draft": false,
            "assets": [dmg("Yame_universal.dmg")]
        });
        let releases = vec![
            signed("v0.6.0", false),
            signed("v0.6.1-beta", false),
            unsigned,
            signed("v0.6.2-beta", true),
            signed("nightly", false),
        ];
        let selected = select_release(&releases).expect("selected release");
        assert_eq!(selected.version.to_string(), "0.6.1-beta");
        assert!(is_newer(&selected.version.to_string(), "0.6.0"));
        assert!(!is_newer(&selected.version.to_string(), "0.6.1-beta"));

        // A signed stable release wins over its prerelease with the same core version.
        let stable = select_release(&[signed("v0.6.1-beta", false), signed("v0.6.1", false)])
            .expect("stable release");
        assert_eq!(stable.version.to_string(), "0.6.1");
        assert!(is_newer(&stable.version.to_string(), "0.6.1-beta"));
    }

    #[test]
    fn verifies_valid_update_signature_and_rejects_tampering() {
        let key = "nDZ/XPBRfNndMda6TqMux7wmM+RO0Sc3NvLXD+9AEK4=";
        let signature = "q4W2xGTikK5LmBJ8US8Aw6ClQhbRy5bMywxrKgZ1sl06agmAW+zQkjekxLzsVSeRa22e0/aucI7PWfOqPg44Bg==";
        assert!(verify_signature_with_key(key, b"yame-update-test", signature).is_ok());
        assert!(verify_signature_with_key(key, b"tampered", signature).is_err());
        assert!(verify_signature_with_key(key, b"yame-update-test", "not-base64").is_err());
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