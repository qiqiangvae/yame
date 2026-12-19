//! Custom background images.
//!
//! Selected files are copied into `~/.yame/backgrounds/` so the configured
//! path never depends on the original file staying put. The webview reads
//! bytes back through IPC and turns them into a Blob URL, which avoids
//! enabling the asset protocol or widening the CSP.

use crate::state::AppState;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};
use tauri::ipc::Response;
use tauri::State;

/// Refuse absurdly large photos before they reach the webview.
const MAX_BYTES: u64 = 60 * 1024 * 1024;

/// Validate a config-provided path. Only `backgrounds/<file>` is allowed;
/// absolute paths and `..` components are rejected.
fn safe_rel(rel: &str) -> Result<PathBuf, String> {
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err("Background path must be relative".into());
    }

    let mut components = path.components();
    match components.next() {
        Some(Component::Normal(part)) if part == "backgrounds" => {}
        _ => return Err("Background path must live under backgrounds/".into()),
    }

    let mut has_file = false;
    for component in components {
        match component {
            Component::Normal(_) => has_file = true,
            _ => return Err("Background path contains an invalid component".into()),
        }
    }
    if !has_file {
        return Err("Background path is missing a file name".into());
    }
    Ok(path.to_path_buf())
}

fn background_path(state: &AppState, rel: &str) -> Result<PathBuf, String> {
    Ok(state.root.join(safe_rel(rel)?))
}

/// Sniff the format instead of trusting the extension, so renamed HTML/SVG
/// files can't end up being served as images.
fn detect_image_ext(head: &[u8]) -> Option<&'static str> {
    if head.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return Some("png");
    }
    if head.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("jpg");
    }
    if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        return Some("gif");
    }
    if head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some("webp");
    }
    if head.starts_with(b"BM") {
        return Some("bmp");
    }
    if head.len() >= 12 && &head[4..8] == b"ftyp" {
        let brand = &head[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("avif");
        }
        if matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1"
        ) {
            return Some("heic");
        }
    }
    None
}

#[tauri::command(async)]
pub fn import_background(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let source = PathBuf::from(&path);
    let meta = fs::metadata(&source)
        .map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
    if !meta.is_file() {
        return Err("Selected path is not a file".into());
    }
    if meta.len() > MAX_BYTES {
        return Err(format!(
            "Image is too large (max {} MB)",
            MAX_BYTES / 1024 / 1024
        ));
    }

    let mut file = fs::File::open(&source)
        .map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
    let mut head = [0u8; 32];
    let read = file
        .read(&mut head)
        .map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
    let ext = detect_image_ext(&head[..read])
        .ok_or("Unsupported image format. Use PNG, JPEG, WebP, GIF, BMP or HEIC.")?;

    let dir = state.root.join("backgrounds");
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Cannot create {}: {error}", dir.display()))?;

    let id = format!("bg_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let rel = format!("backgrounds/{id}.{ext}");
    fs::copy(&source, state.root.join(&rel))
        .map_err(|error| format!("Cannot copy image: {error}"))?;
    Ok(rel)
}

#[tauri::command(async)]
pub fn read_background(state: State<'_, AppState>, rel: String) -> Result<Response, String> {
    let path = background_path(&state, &rel)?;
    let bytes = fs::read(&path)
        .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    Ok(Response::new(bytes))
}

#[tauri::command(async)]
pub fn remove_background(state: State<'_, AppState>, rel: String) -> Result<(), String> {
    let path = background_path(&state, &rel)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Cannot remove {}: {error}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::{detect_image_ext, safe_rel};

    #[test]
    fn detects_supported_formats() {
        assert_eq!(detect_image_ext(b"\x89PNG\r\n\x1a\n"), Some("png"));
        assert_eq!(detect_image_ext(&[0xff, 0xd8, 0xff, 0xe0]), Some("jpg"));
        assert_eq!(detect_image_ext(b"GIF89a"), Some("gif"));
        assert_eq!(detect_image_ext(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(detect_image_ext(b"BM\0\0"), Some("bmp"));
        assert_eq!(detect_image_ext(b"\0\0\0\x20ftypavif"), Some("avif"));
        assert_eq!(detect_image_ext(b"\0\0\0\x20ftypheic"), Some("heic"));
    }

    #[test]
    fn rejects_unknown_or_unsafe_input() {
        assert_eq!(detect_image_ext(b"<svg xmlns="), None);
        assert!(safe_rel("../config.yaml").is_err());
        assert!(safe_rel("/tmp/photo.png").is_err());
        assert!(safe_rel("backgrounds").is_err());
        assert!(safe_rel("backgrounds/../config.yaml").is_err());
        assert!(safe_rel("config.yaml").is_err());
        assert!(safe_rel("backgrounds/bg_abc.png").is_ok());
    }
}