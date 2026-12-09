#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

const AUTH_CALLBACK_EVENT: &str = "centinel://auth-callback";
const SIDECAR_PORT: u16 = 37701;
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// The OAuth redirect is `centinel://auth/callback`; `AUTH_CALLBACK_EVENT`
/// (`centinel://auth-callback`) is only the internal event name. macOS used to
/// compare against the event name, so every real callback was dropped.
fn is_auth_callback(url: &str) -> bool {
    url.split(['?', '#']).next() == Some("centinel://auth/callback")
}

#[cfg(test)]
mod auth_callback_tests {
    use super::is_auth_callback;

    #[test]
    fn accepts_the_registered_callback_with_tokens_or_code() {
        assert!(is_auth_callback("centinel://auth/callback#access_token=a&refresh_token=b"));
        assert!(is_auth_callback("centinel://auth/callback?code=abc"));
        assert!(is_auth_callback("centinel://auth/callback"));
    }

    #[test]
    fn rejects_other_centinel_links() {
        assert!(!is_auth_callback("centinel://auth-callback#access_token=a"));
        assert!(!is_auth_callback("centinel://auth/callbackx"));
        assert!(!is_auth_callback("centinel://other"));
    }
}

struct PendingAuthCallback(Mutex<Option<String>>);

#[derive(Default)]
struct OpenedRequirementFiles(Mutex<Vec<tempfile::TempPath>>);

/// The local service (sidecar) started by this app, if any.
#[derive(Default)]
struct SidecarProcess {
    process: Mutex<SidecarState>,
}

#[derive(Default)]
struct SidecarState {
    child: Option<Child>,
    stopping: bool,
}

#[tauri::command]
fn app_data_dir(app_handle: tauri::AppHandle) -> Result<String, String> {
    let dir = app_handle
        .path_resolver()
        .app_data_dir()
        .ok_or("Could not resolve app data dir")?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn open_workspace_folder(folder: String) -> Result<(), String> {
    let path = PathBuf::from(folder);
    if !path.is_absolute() {
        return Err("Choose an absolute workspace folder.".into());
    }
    let resolved = std::fs::canonicalize(&path).map_err(|_| "The workspace folder could not be found.")?;
    if !resolved.is_dir() {
        return Err("The workspace location is not a folder.".into());
    }
    #[cfg(target_os = "windows")]
    let opener = "explorer.exe";
    #[cfg(target_os = "macos")]
    let opener = "/usr/bin/open";
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let opener = "xdg-open";
    Command::new(opener)
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|_| "The file manager could not open.".into())
}

#[tauri::command]
async fn open_requirement_file(
    app: tauri::AppHandle,
    extension: String,
    content: String,
) -> Result<(), String> {
    if !matches!(
        extension.as_str(),
        "md" | "markdown" | "txt" | "pdf" | "json" | "csv" | "yaml" | "yml" | "doc" | "docx"
    ) {
        return Err("This document type cannot be opened from Requirements.".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let suffix = format!(".{extension}");
        let mut file = tempfile::Builder::new()
            .prefix("centinel-requirement-")
            .suffix(&suffix)
            .tempfile()
            .map_err(|_| "Could not prepare the requirement document.")?;
        let bytes = STANDARD
            .decode(content)
            .map_err(|_| "The saved document could not be read.")?;
        file.write_all(&bytes)
            .map_err(|_| "Could not write the requirement document.")?;
        let path = file.into_temp_path();
        let state = app.state::<OpenedRequirementFiles>();
        open::that(path.as_os_str())
            .map_err(|_| "The default app could not open the requirement document.")?;
        state
            .0
            .lock()
            .map_err(|_| "Could not retain the requirement document.")?
            .push(path);
        Ok(())
    })
    .await
    .map_err(|_| "Could not open the requirement document.")?
}

#[tauri::command]
fn take_auth_callback(state: tauri::State<'_, PendingAuthCallback>) -> Result<Option<String>, String> {
    state
        .0
        .lock()
        .map_err(|_| "Could not read the pending authentication callback.".to_string())
        .map(|mut callback| callback.take())
}

/// Stops the local service this app started. The updater's restart skips
/// `RunEvent::Exit`, so without this the old version's service keeps running
/// and the updated app reuses it.
#[tauri::command]
fn stop_sidecar(state: tauri::State<'_, SidecarProcess>) -> Result<(), String> {
    let mut slot = state
        .process
        .lock()
        .map_err(|_| "Could not stop the local service.".to_string())?;
    slot.stopping = true;
    if let Some(mut child) = slot.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// True when something already listens on the sidecar port, e.g. `pnpm dev`.
fn sidecar_already_running() -> bool {
    ["127.0.0.1", "[::1]"].iter().any(|host| {
        format!("{host}:{SIDECAR_PORT}")
            .parse::<SocketAddr>()
            .map(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok())
            .unwrap_or(false)
    })
}

/// Apps opened from Finder get a minimal PATH. Add the usual install
/// locations so the sidecar can find the Codex CLI and other tools.
fn tool_path() -> String {
    let separator = if cfg!(windows) { ';' } else { ':' };
    let path = std::env::var("PATH").unwrap_or_default();
    if cfg!(windows) {
        // Windows apps inherit the full user PATH; the Unix locations below do not apply.
        return path;
    }
    let mut parts: Vec<String> = path
        .split(separator)
        .filter(|part| !part.is_empty())
        .map(String::from)
        .collect();
    let mut extra = vec!["/opt/homebrew/bin".to_string(), "/usr/local/bin".to_string()];
    if let Ok(home) = std::env::var("HOME") {
        extra.push(format!("{home}/.local/bin"));
        extra.push(format!("{home}/.npm-global/bin"));
    }
    for dir in extra.into_iter().rev() {
        if !parts.contains(&dir) {
            parts.insert(0, dir);
        }
    }
    parts.join(":")
}

/// Start the bundled sidecar in packaged builds. Development builds and
/// machines that already run a sidecar keep using the existing one.
fn start_sidecar(app: &tauri::AppHandle) -> Result<Option<Child>, String> {
    if cfg!(debug_assertions) || sidecar_already_running() {
        return Ok(None);
    }
    let resolver = app.path_resolver();
    let script = match resolver.resolve_resource("resources/sidecar/dist/index.mjs") {
        Some(path) if path.exists() => path,
        _ => return Ok(None),
    };
    // Node's Windows entry-point resolver cannot load a script with a verbatim
    // drive prefix. The working directory must use the same compatible form.
    let script = dunce::simplified(&script);
    let sidecar_dir: PathBuf = script
        .parent()
        .and_then(|dist| dist.parent())
        .ok_or("Could not resolve the sidecar directory.")?
        .to_path_buf();
    let exe_dir = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .parent()
        .ok_or("Could not resolve the app directory.")?
        .to_path_buf();
    let node = exe_dir.join(if cfg!(windows) { "centinel-node.exe" } else { "centinel-node" });
    // The official Codex CLI ships next to the app executable (externalBin).
    let codex = exe_dir.join(if cfg!(windows) { "codex.exe" } else { "codex" });
    let sample_shop = resolver
        .resolve_resource("resources/sample-shop")
        .filter(|path| path.join("server.js").exists());
    let home = resolver.app_data_dir().ok_or("Could not resolve the app data directory.")?;
    std::fs::create_dir_all(home.join("logs")).map_err(|error| error.to_string())?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("logs/sidecar.log"))
        .map_err(|error| error.to_string())?;
    let errors = log.try_clone().map_err(|error| error.to_string())?;

    let mut command = Command::new(node);
    #[cfg(target_os = "windows")]
    command.creation_flags(CREATE_NO_WINDOW);
    if codex.exists() {
        command.env("CENTINEL_BUNDLED_CODEX_BIN", &codex);
    }
    if let Some(sample_shop) = sample_shop {
        command.env("CENTINEL_SAMPLE_SHOP_DIR", sample_shop);
    }
    let child = command
        .arg(script)
        .current_dir(&sidecar_dir)
        .env("CENTINEL_PACKAGED", "1")
        .env("CENTINEL_HOME", &home)
        .env("CENTINEL_RUNTIME_ENV", sidecar_dir.join("runtime.env"))
        .env("PATH", tool_path())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(errors))
        .spawn()
        .map_err(|error| format!("Could not start the local service: {error}"))?;
    Ok(Some(child))
}

#[tauri::command]
async fn ensure_sidecar(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<SidecarProcess>();
    let mut slot = state.process.lock().map_err(|_| "Could not check the local service.".to_string())?;
    if slot.stopping {
        return Ok(());
    }
    if let Some(child) = slot.child.as_mut() {
        if child.try_wait().map_err(|error| error.to_string())?.is_none() {
            return Ok(());
        }
        slot.child = None;
    }
    slot.child = start_sidecar(&app)?;
    Ok(())
}

fn main() {
    // On Windows, a second process is launched for centinel:// URLs. Prepare
    // forwards that URL to this primary process before it exits.
    tauri_plugin_deep_link::prepare("com.centinel.app");
    let app = tauri::Builder::default()
        .manage(PendingAuthCallback(Mutex::new(None)))
        .manage(OpenedRequirementFiles::default())
        .manage(SidecarProcess::default())
        .setup(|app| {
            let startup_handle = app.handle();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = ensure_sidecar(startup_handle).await {
                    eprintln!("[centinel] {error}");
                }
            });
            let app_handle = app.handle();
            tauri_plugin_deep_link::register("centinel", move |url| {
                if is_auth_callback(&url) {
                    if let Ok(mut pending) = app_handle.state::<PendingAuthCallback>().0.lock() {
                        *pending = Some(url.clone());
                    }
                    let _ = app_handle.emit_all(AUTH_CALLBACK_EVENT, url);
                }
                if let Some(window) = app_handle.get_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            })?;
            Ok(())
        })
        .on_window_event(|event| {
            if matches!(event.event(), tauri::WindowEvent::Focused(true)) {
                let app = event.window().app_handle();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = ensure_sidecar(app).await {
                        eprintln!("[centinel] {error}");
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![app_data_dir, open_workspace_folder, open_requirement_file, take_auth_callback, stop_sidecar, ensure_sidecar])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            let _ = stop_sidecar(app_handle.state::<SidecarProcess>());
        }
    });
}
