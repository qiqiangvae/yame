mod agent;
mod assertions;
pub mod cli;
mod commands;
mod cookies;
mod curl;
#[cfg(test)]
mod e2e;
mod flow;
mod git;
mod http;
mod importer;
mod jsonpath;
mod models;
mod proxy;
mod oauth;
#[cfg(test)]
mod parity;
mod script_hook;
mod state;
mod storage;
mod suggestions;
mod text_diff;
mod update;
mod version;
mod watcher;
mod wire;

use state::AppState;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Emitter, Manager};

/// Development-only UI state hints used by the screenshot/QA pipeline.
/// Values come from environment variables and are absent in normal use.
#[tauri::command]
fn dev_flags() -> serde_json::Value {
    serde_json::json!({
        "state": std::env::var("YAME_UI_STATE").ok(),
        "autosend": std::env::var("YAME_AUTOSEND").ok(),
        "theme": std::env::var("YAME_THEME").ok(),
        "request": std::env::var("YAME_ACTIVE_REQUEST").ok(),
        "layout": std::env::var("YAME_LAYOUT").ok(),
        "export": std::env::var("YAME_EXPORT").ok(),
        "sidebar": std::env::var("YAME_SIDEBAR").ok(),
        "settingsSection": std::env::var("YAME_SETTINGS_SECTION").ok(),
        "workspaceSection": std::env::var("YAME_WORKSPACE_SECTION").ok(),
        "helpSection": std::env::var("YAME_HELP_SECTION").ok(),
    })
}

/// Capture the webview into a TIFF using WKWebView's own snapshot API. This
/// avoids macOS screen-recording permissions, which is useful for the QA
/// screenshot pipeline. Convert the result with `sips -s format png`.
#[cfg(target_os = "macos")]
fn capture_webview(window: &tauri::WebviewWindow, path: String) -> Result<(), String> {
    window
        .with_webview(move |platform| {
            use block2::RcBlock;
            use objc2_app_kit::NSImage;
            use objc2_foundation::NSString;
            use objc2_web_kit::{WKWebView, WKSnapshotConfiguration};

            let ptr = platform.inner();
            if ptr.is_null() {
                eprintln!("[yame] snapshot failed: null webview");
                return;
            }
            let mtm = objc2::MainThreadMarker::new();
            if let Some(mtm) = mtm {
                let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
                app.activate();
            }
            let ns_path = NSString::from_str(&path);
            let block = RcBlock::new(move |image: *mut NSImage, _error: *mut objc2_foundation::NSError| {
                if image.is_null() {
                    eprintln!("[yame] snapshot failed: no image");
                    return;
                }
                let image = unsafe { &*image };
                if let Some(data) = image.TIFFRepresentation() {
                    let ok = data.writeToFile_atomically(&ns_path, true);
                    eprintln!("[yame] snapshot written to {path}: {ok}");
                }
            });
            unsafe {
                let webview: &WKWebView = &*(ptr as *const WKWebView);
                let mtm = objc2::MainThreadMarker::new().expect("snapshot on main thread");
                let config = WKSnapshotConfiguration::new(mtm);
                webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn activate_app(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|_| {
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            app.activate();
        }
    });
}

#[cfg(target_os = "macos")]
fn app_icon_bytes(icon: &str) -> &'static [u8] {
    match icon {
        "celadon" => include_bytes!("../icons/app-icon-celadon.png"),
        _ => include_bytes!("../icons/app-icon-ivory.png"),
    }
}

#[cfg(target_os = "macos")]
fn apply_app_icon(icon: &str) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let mtm = objc2::MainThreadMarker::new()
        .ok_or_else(|| "app icon must be set on the main thread".to_string())?;
    let data = NSData::with_bytes(app_icon_bytes(icon));
    let image = NSImage::initWithData(NSImage::alloc(), &data)
        .ok_or_else(|| "could not decode app icon".to_string())?;
    let app = NSApplication::sharedApplication(mtm);
    unsafe { app.setApplicationIconImage(Some(&image)) };
    Ok(())
}

/// Swap the running app icon (Dock and app switcher) between the baked-in
/// glaze variants. The bundle icon on disk stays as configured in tauri.conf.
#[tauri::command]
fn set_app_icon(app: tauri::AppHandle, icon: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let icon = if icon == "celadon" { "celadon" } else { "ivory" }.to_string();
        app.run_on_main_thread(move || {
            if let Err(err) = apply_app_icon(&icon) {
                eprintln!("[yame] setting app icon failed: {err}");
            }
        })
        .map_err(|err| err.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, icon);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn capture_webview_pdf(window: &tauri::WebviewWindow, path: String) -> Result<(), String> {
    window
        .with_webview(move |platform| {
            use block2::RcBlock;
            use objc2_foundation::{NSData, NSString, NSError};
            use objc2_web_kit::WKWebView;

            let ptr = platform.inner();
            if ptr.is_null() {
                eprintln!("[yame] pdf capture failed: null webview");
                return;
            }
            let ns_path = NSString::from_str(&path);
            let block = RcBlock::new(move |data: *mut NSData, _error: *mut NSError| {
                if data.is_null() {
                    eprintln!("[yame] pdf capture failed: no data");
                    return;
                }
                let data = unsafe { &*data };
                let ok = data.writeToFile_atomically(&ns_path, true);
                eprintln!("[yame] pdf capture written to {path}: {ok}");
            });
            unsafe {
                let webview: &WKWebView = &*(ptr as *const WKWebView);
                webview.createPDFWithConfiguration_completionHandler(None, &block);
            }
        })
        .map_err(|error| error.to_string())
}

fn install_menu(app: &mut tauri::App) -> tauri::Result<()> {
    let settings_item = MenuItemBuilder::with_id("settings", "设置…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let check_update_item = MenuItemBuilder::with_id("check-update", "检查更新…").build(app)?;
    let view_changelog_item =
        MenuItemBuilder::with_id("view-changelog", "查看更新日志").build(app)?;
    let help_item = MenuItemBuilder::with_id("help", "使用文档").build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Yame")
        .about(None)
        .separator()
        .items(&[&settings_item, &check_update_item, &view_changelog_item, &help_item])
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view_menu = SubmenuBuilder::new(app, "显示").fullscreen().build()?;
    let window_menu = SubmenuBuilder::new(app, "窗口").minimize().build()?;
    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &edit_menu, &view_menu, &window_menu])
        .build()?;
    app.set_menu(menu)?;
    Ok(())
}

/// Menu clicks are forwarded to the webview, which owns the panels.
fn forward_menu_event(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    let name = match event.id().as_ref() {
        "settings" => "yame://menu/settings",
        "check-update" => "yame://menu/check-update",
        "view-changelog" => "yame://menu/view-changelog",
        "help" => "yame://menu/help",
        _ => return,
    };
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit(name, ());
    } else {
        let _ = app.emit(name, ());
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all())
                .build(),
        )
        .setup(|app| {
            if let Err(err) = install_menu(app) {
                eprintln!("[yame] menu setup failed: {err}");
            }
            let state = AppState::new();
            if let Err(err) = storage::init(&state) {
                eprintln!("[yame] storage init failed: {err}");
            }
            if let Err(err) = git::ensure_repo(&state) {
                eprintln!("[yame] git init skipped: {err}");
            }
            app.manage(state);
            watcher::start(
                app.handle().clone(),
                app.state::<AppState>().root.clone(),
            );

            #[cfg(target_os = "macos")]
            {
                let icon = app.state::<AppState>().config().app_icon;
                if let Err(err) = apply_app_icon(&icon) {
                    eprintln!("[yame] app icon setup failed: {err}");
                }
            }

            #[cfg(target_os = "macos")]
            if let Ok(path) = std::env::var("YAME_CAPTURE") {
                let delay = std::env::var("YAME_CAPTURE_DELAY")
                    .ok()
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(4500);
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    for attempt in 0..3u32 {
                        let wait = if attempt == 0 { delay } else { 2500 };
                        tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                        if let Some(window) = handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                            activate_app(&window);
                            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
                            let _ = capture_webview(&window, path.clone());
                        }
                    }
                });
            #[cfg(target_os = "macos")]
            if let Ok(path) = std::env::var("YAME_CAPTURE_PDF") {
                let delay = std::env::var("YAME_CAPTURE_DELAY")
                    .ok()
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(4500);
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(delay + 1500)).await;
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                        activate_app(&window);
                        tokio::time::sleep(std::time::Duration::from_millis(450)).await;
                        let _ = capture_webview_pdf(&window, path);
                    }
                });
            }
            }

            Ok(())
        })
        .on_menu_event(forward_menu_event)
        .invoke_handler(tauri::generate_handler![
            commands::storage::bootstrap,
            commands::storage::patch_config,
            set_app_icon,
            commands::background::import_background,
            commands::background::read_background,
            commands::background::remove_background,
            commands::storage::load_workspace,
            commands::storage::create_workspace,
            commands::storage::rename_workspace,
            commands::storage::update_workspace_style,
            commands::storage::delete_workspace,
            commands::storage::move_workspace,
            commands::storage::set_active_workspace,
            commands::storage::save_workspace_hooks,
            commands::storage::create_node,
            commands::storage::update_request,
            commands::storage::update_flow,
            commands::storage::rename_node,
            commands::storage::delete_node,
            commands::storage::move_node,
            commands::storage::duplicate_request,
            commands::storage::duplicate_flow,
            commands::storage::save_environment,
            commands::storage::set_environment_variables,
            commands::storage::delete_environment,
            commands::storage::set_active_environment,
            commands::storage::add_history,
            commands::storage::read_history_snapshot,
            commands::storage::clear_history,
            commands::storage::import_project,
            commands::test_runs::save_test_run_cmd,
            commands::test_runs::list_test_runs_cmd,
            commands::test_runs::clear_test_runs_cmd,
            commands::test_runs::list_known_issues_cmd,
            commands::test_runs::save_known_issue_cmd,
            commands::test_runs::remove_known_issue_cmd,
            commands::cookies::list_cookies,
            commands::cookies::save_cookie,
            commands::cookies::delete_cookies,
            commands::cookies::clear_cookies,
            commands::cookies::preview_cookie_header,
            commands::hooks::run_script_hook,
            commands::http::send_request,
            commands::http::cancel_request,
            commands::http::save_export_file,
            commands::http::write_dev_export,
            commands::oauth::oauth_authorize,
            commands::oauth::oauth_exchange,
            commands::oauth::oauth_refresh,
            commands::oauth::oauth_ensure_token,
            commands::oauth::oauth_token_status,
            commands::oauth::oauth_cancel,
            commands::version::version_changes,
            commands::version::version_sensitive,
            commands::version::version_commit,
            commands::version::version_snapshots,
            commands::version::version_snapshot_detail,
            commands::version::version_entity_diff,
            commands::version::version_restore_preview,
            commands::version::version_restore_file,
            commands::version::version_restore,
            commands::version::version_remote_status,
            commands::version::version_set_remote,
            commands::version::version_update_preview,
            commands::version::version_apply_update,
            commands::version::version_push,
            commands::version::version_branches,
            commands::version::version_switch_branch,
            commands::update::update_check,
            commands::update::update_download,
            commands::update::update_cancel,
            commands::update::update_notes,
            commands::update::update_menu_state,
            commands::update::update_install,
            commands::update::update_restart,
            commands::agent::agent_status,
            commands::agent::install_cli,
            commands::agent::uninstall_cli,
            commands::agent::install_skill,
            commands::agent::uninstall_skill,
            dev_flags,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yame");
}
#[cfg(all(test, target_os = "macos"))]
mod app_icon_tests {
    use super::app_icon_bytes;
    use objc2::AnyThread;
    use objc2_app_kit::NSImage;
    use objc2_foundation::NSData;

    #[test]
    fn embedded_app_icons_decode() {
        for icon in ["ivory", "celadon"] {
            let data = NSData::with_bytes(app_icon_bytes(icon));
            let image = NSImage::initWithData(NSImage::alloc(), &data)
                .unwrap_or_else(|| panic!("{icon} icon failed to decode"));
            assert!(image.size().width > 0.0);
        }
    }
}
