//! The Quartermaster desktop app: a window over `qm serve` (ADR-0009).
//!
//! All this does is start the bundled `qm.exe serve` as a sidecar, read the
//! address line it prints first on stdout, open the window on that address
//! (the token is in its fragment) and let the window go nowhere else, and on
//! exit close the sidecar's stdin and wait for it, so the core ends its
//! running sessions as `app_closed` and stops. Everything else lives in the core.
//!
//! One more line may follow the address on the core's stdout: `{"exit":"update"}`, when
//! the developer chose Restart to update (an npm install; see src/serve/update-api.ts).
//! The app then quits the normal way above, and the update helper reopens it.
//! The core is told this app's pid (QM_APP_PID), so the helper can wait for it to exit.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod desktop_shortcut;
#[cfg(windows)]
mod graphics;
#[cfg(windows)]
mod shell_helper;
mod tools;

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

/// Whether a later line from `qm serve` asks the app to quit for an update.
fn asks_to_quit(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line.trim())
        .ok()
        .and_then(|value| value.get("exit")?.as_str().map(|exit| exit == "update"))
        .unwrap_or(false)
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
    // Started as the core's shell helper: that alone, before anything of the app.
    #[cfg(windows)]
    {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if let [flag, pipe, rest @ ..] = &args[..] {
            if flag == shell_helper::FLAG {
                return shell_helper::serve(pipe, rest.first().is_some_and(|arg| arg == "sandboxed"));
            }
        }
    }
    #[cfg(windows)]
    let graphics = graphics::Startup::prepare();
    tauri::Builder::default()
        .manage(tools::Shells::default())
        .invoke_handler(tauri::generate_handler![tools::terminal, tools::browser])
        .plugin(tauri_plugin_shell::init())
        // The folder dialog. The page (the core's origin) may call only its `open`:
        // capabilities/folder-picker.json grants `dialog:allow-open` and nothing else.
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let refresh_handle = app.handle().clone();
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Quartermaster")
                .inner_size(1200.0, 800.0)
                .on_navigation(move |url| {
                    if !allowed(url) {
                        return false;
                    }
                    // A WebView reload drops the fragment and with it the only
                    // copy of the bearer token. Refresh the list in place.
                    if CORE_ORIGIN.get().is_some() && url.path() == "/" && url.fragment().is_none() {
                        if let Some(window) = refresh_handle.get_webview_window("main") {
                            let _ = window.eval("window.dispatchEvent(new Event('qm-refresh'))");
                        }
                        return false;
                    }
                    true
                })
                .build()?;

            // A global npm install has no installer to make one; off the start's path, as it loads the shell's COM server.
            #[cfg(windows)]
            if std::env::var("QM_INSTALL").is_ok_and(|kind| kind == "npm") {
                if let (Ok(desktop), Ok(user), Ok(exe)) = (app.path().desktop_dir(), app.path().home_dir(), std::env::current_exe()) {
                    std::thread::spawn(move || {
                        let marker = desktop_shortcut::data_folder(&user).join("desktop-shortcut");
                        if let Err(error) = desktop_shortcut::create_once(&marker, &desktop, &exe, &user) {
                            eprintln!("could not create the desktop shortcut: {error}");
                        }
                    });
                }
            }

            #[cfg(windows)]
            let selected = graphics.selected;
            #[cfg(windows)]
            drop(graphics);
            #[cfg(not(windows))]
            let selected = "system";

            // Raw output: stdout arrives in whatever pieces the pipe gives, and is
            // buffered here until the address line is whole.
            let core = app.shell().sidecar("qm")?;
            // Started from here, not by the core: the core is a large program, and would hold up every first shell.
            #[cfg(windows)]
            let core = match shell_helper::offer() {
                Some(pipe) => core.env("QM_SHELL_PIPE", pipe),
                None => core,
            };
            let (mut events, child) = core
                .args(["serve"])
                .env("QM_WINDOW_GRAPHICS", selected)
                .env("QM_APP_PID", std::process::id().to_string())
                .set_raw_out(true)
                .spawn()?;
            // WebView2 requires identical process flags for all controllers sharing
            // the profile. The core has already inherited its original environment.
            #[cfg(windows)]
            app.manage(graphics::Startup::prepare());
            let (exited_tx, exited_rx) = mpsc::channel();
            app.manage(Core { child: Mutex::new(Some(child)), exited: Mutex::new(exited_rx) });
            let handle = app.handle().clone();

            std::thread::spawn(move || {
                let mut stderr = String::new();
                // stdout up to the first newline: the address line, however it was split.
                let mut first_line: Vec<u8> = Vec::new();
                let mut first_line_read = false;
                // stdout after the address line, until each later line is whole.
                let mut later: Vec<u8> = Vec::new();
                while let Some(event) = events.blocking_recv() {
                    match event {
                        CommandEvent::Stdout(bytes) if !first_line_read => {
                            first_line.extend_from_slice(&bytes);
                            let Some(end) = first_line.iter().position(|&b| b == b'\n') else { continue };
                            first_line_read = true;
                            let line = String::from_utf8_lossy(&first_line[..end]);
                            // What came after the address line, for the later lines below.
                            later = first_line[end + 1..].to_vec();
                            match open_address(&line) {
                                Some(url) => {
                                    if let Some(token) = url.fragment().and_then(|f| f.strip_prefix("token=")) { let _ = tools::SECRET.set(token.to_string()); }
                                    let _ = CORE_ORIGIN.set(url.origin().ascii_serialization());
                                    let _ = window.navigate(url);
                                }
                                None => stderr.push_str("unexpected first line from qm serve\n"),
                            }
                        }
                        CommandEvent::Stdout(bytes) => later.extend_from_slice(&bytes),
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
                    while let Some(end) = later.iter().position(|&b| b == b'\n') {
                        let line: Vec<u8> = later.drain(..=end).collect();
                        if asks_to_quit(&String::from_utf8_lossy(&line)) {
                            handle.exit(0);
                        }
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
                app.state::<tools::Shells>().stop();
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
