//! The Quartermaster desktop app: a window over `qm serve` (ADR-0009).
//!
//! All this does is start the bundled `qm.exe serve` as a sidecar, read the
//! address line it prints first on stdout, open the window on that address
//! (the token is in its fragment) and let the window go nowhere else, and on
//! exit close the sidecar's stdin and wait for it, so the core ends its
//! running sessions as `app_closed` and stops. Everything else lives in the core.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

use tauri::{Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// How long to wait for the core to end its sessions and exit before killing it.
const STOP_TIMEOUT: Duration = Duration::from_secs(30);

/// The core's origin, `http://127.0.0.1:<port>`, once it has printed its address.
static CORE_ORIGIN: OnceLock<String> = OnceLock::new();

/// The running sidecar. Dropping its `CommandChild` closes the core's stdin.
struct Core {
    child: Mutex<Option<CommandChild>>,
    exited: Mutex<mpsc::Receiver<()>>,
}

/// Before the address is known the window may show only the app's own placeholder
/// page; after, only the core's origin.
fn allowed(url: &Url) -> bool {
    match CORE_ORIGIN.get() {
        Some(origin) => url.origin().ascii_serialization() == *origin,
        None => url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"),
    }
}

/// The `open` address from `qm serve`'s address line.
fn open_address(line: &str) -> Option<Url> {
    let value: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let url = Url::parse(value.get("open")?.as_str()?).ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")).then_some(url)
}

fn show_failure(window: &WebviewWindow, detail: &str) {
    let script = format!(
        "document.getElementById('status').textContent = 'The Quartermaster core did not start.';\
         document.getElementById('detail').textContent = {};",
        serde_json::to_string(detail).unwrap_or_default()
    );
    let _ = window.eval(&script);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        // The folder dialog. The page (the core's origin) may call only its `open`:
        // capabilities/folder-picker.json grants `dialog:allow-open` and nothing else.
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Quartermaster")
                .inner_size(1200.0, 800.0)
                .on_navigation(allowed)
                .build()?;

            // Raw output: stdout arrives in whatever pieces the pipe gives, and is
            // buffered here until the address line is whole.
            let (mut events, child) = app.shell().sidecar("qm")?.args(["serve"]).set_raw_out(true).spawn()?;
            let (exited_tx, exited_rx) = mpsc::channel();
            app.manage(Core { child: Mutex::new(Some(child)), exited: Mutex::new(exited_rx) });

            std::thread::spawn(move || {
                let mut stderr = String::new();
                // stdout up to the first newline: the address line, however it was split.
                let mut first_line: Vec<u8> = Vec::new();
                let mut first_line_read = false;
                while let Some(event) = events.blocking_recv() {
                    match event {
                        CommandEvent::Stdout(bytes) if !first_line_read => {
                            first_line.extend_from_slice(&bytes);
                            let Some(end) = first_line.iter().position(|&b| b == b'\n') else { continue };
                            first_line_read = true;
                            let line = String::from_utf8_lossy(&first_line[..end]);
                            match open_address(&line) {
                                Some(url) => {
                                    let _ = CORE_ORIGIN.set(url.origin().ascii_serialization());
                                    let _ = window.navigate(url);
                                }
                                None => stderr.push_str("unexpected first line from qm serve\n"),
                            }
                        }
                        CommandEvent::Stderr(bytes) => {
                            let text = String::from_utf8_lossy(&bytes);
                            eprintln!("{}", text.trim_end());
                            if CORE_ORIGIN.get().is_none() {
                                stderr.push_str(&text);
                                stderr.push('\n');
                            }
                        }
                        CommandEvent::Error(error) => eprintln!("qm serve: {error}"),
                        CommandEvent::Terminated(status) => {
                            if CORE_ORIGIN.get().is_none() {
                                stderr.push_str(&format!("qm serve exited ({:?})\n", status.code));
                            }
                            break;
                        }
                        _ => {}
                    }
                }
                if CORE_ORIGIN.get().is_none() {
                    show_failure(&window, &stderr);
                }
                let _ = exited_tx.send(());
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Quartermaster app")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let Some(core) = app.try_state::<Core>() else { return };
                let Some(child) = core.child.lock().unwrap().take() else { return };
                let pid = child.pid();
                // Closing stdin tells the core to end its sessions (`app_closed`) and exit.
                drop(child);
                if core.exited.lock().unwrap().recv_timeout(STOP_TIMEOUT).is_err() {
                    eprintln!("qm serve did not exit within {STOP_TIMEOUT:?}; killing it");
                    kill(pid);
                }
            }
        });
}

#[cfg(windows)]
fn kill(pid: u32) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
fn kill(pid: u32) {
    let _ = std::process::Command::new("kill").args(["-9", &pid.to_string()]).status();
}
