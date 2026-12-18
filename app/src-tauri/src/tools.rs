//! Desktop tools are callable only by the authenticated main webview.
//! The remote browser has neither the main label nor the launch secret.
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{
    ipc::JavaScriptChannelId,
    webview::{NewWindowResponse, WebviewBuilder},
    Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl,
};

pub static SECRET: OnceLock<String> = OnceLock::new();

fn authorize(view: &Webview, token: &str) -> Result<(), String> {
    if view.label() != "main"
        || SECRET.get().map(String::as_str) != Some(token)
        || !super::allowed(&view.url().map_err(err)?)
    {
        return Err("Open this tool from the desktop app.".into());
    }
    Ok(())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

struct Shell {
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
}
impl Drop for Shell {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
#[derive(Default)]
pub struct Shells(Mutex<HashMap<String, Shell>>);
impl Shells {
    pub fn stop(&self) {
        self.0.lock().unwrap().clear();
    }
}

#[tauri::command]
pub async fn terminal(
    webview: Webview,
    token: String,
    shells: tauri::State<'_, Shells>,
    id: String,
    action: String,
    data: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    output: Option<JavaScriptChannelId>,
) -> Result<(), String> {
    authorize(&webview, &token)?;
    let size = PtySize {
        cols: cols.unwrap_or(80).clamp(2, 500),
        rows: rows.unwrap_or(24).clamp(1, 250),
        pixel_width: 0,
        pixel_height: 0,
    };
    if action == "stop" {
        // Keep the shell addressable until the OS confirms exit. Don't block
        // the registry (or another session's terminal) while waiting.
        let child = {
            let map = shells.0.lock().map_err(err)?;
            let Some(shell) = map.get(&id) else {
                return Ok(());
            };
            shell.child.clone()
        };
        let target = child.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            {
                let mut process = target.lock().map_err(err)?;
                if process.try_wait().map_err(err)?.is_none() {
                    process.kill().map_err(err)?;
                }
            }
            for _ in 0..100 {
                if target
                    .lock()
                    .map_err(err)?
                    .try_wait()
                    .map_err(err)?
                    .is_some()
                {
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err("Shell exit not confirmed".into())
        })
        .await
        .map_err(err)??;
        let mut map = shells.0.lock().map_err(err)?;
        if map
            .get(&id)
            .is_some_and(|shell| Arc::ptr_eq(&shell.child, &child))
        {
            map.remove(&id);
        }
        return Ok(());
    }
    let mut map = shells.0.lock().map_err(err)?;
    if action == "start" {
        let output = output.ok_or("Missing output")?.channel_on(webview);
        if map.contains_key(&id) {
            return Err("A terminal is already open here.".into());
        }
        if map.len() >= 8 {
            return Err("Close a terminal before starting another.".into());
        }
        // Keep ordinary drive paths. Windows PowerShell treats canonical \\?\ paths as wildcards.
        let cwd = std::path::PathBuf::from(data.ok_or("Missing working folder")?);
        if !cwd.is_absolute() || !cwd.is_dir() {
            return Err("The project folder is unavailable.".into());
        }
        let pair = native_pty_system().openpty(size).map_err(err)?;
        #[cfg(windows)]
        let mut command = {
            let root = std::env::var_os("SystemRoot").ok_or("Windows folder unavailable")?;
            let mut cmd = CommandBuilder::new(
                std::path::PathBuf::from(root)
                    .join("System32/WindowsPowerShell/v1.0/powershell.exe"),
            );
            cmd.args(["-NoLogo", "-NoProfile"]);
            cmd
        };
        #[cfg(not(windows))]
        let mut command =
            CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()));
        command.cwd(cwd);
        command.env("TERM", "xterm-256color");
        for key in [
            "QM_SERVE_TOKEN",
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_USER_DATA_FOLDER",
        ] {
            command.env_remove(key);
        }
        let writer = pair.master.take_writer().map_err(err)?;
        let mut reader = pair.master.try_clone_reader().map_err(err)?;
        let child = Arc::new(Mutex::new(pair.slave.spawn_command(command).map_err(err)?));
        // ConPTY can keep the output pipe open after PowerShell exits.
        // Watch the child independently without keeping a stopped shell alive.
        let watched = Arc::downgrade(&child);
        let notify = output.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            let Some(child) = watched.upgrade() else {
                break;
            };
            let Ok(mut process) = child.lock() else { break };
            if matches!(process.try_wait(), Ok(Some(_))) {
                drop(process);
                let _ = notify.send(vec![]);
                break;
            }
        });
        drop(pair.slave);
        map.insert(
            id,
            Shell {
                child,
                writer,
                master: pair.master,
            },
        );
        std::thread::spawn(move || {
            let mut buf = [0; 16384];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || output.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
            // Pipe closure alone does not prove that the process exited.
        });
        return Ok(());
    }
    let shell = map.get_mut(&id).ok_or("Terminal closed")?;
    match action.as_str() {
        "write" => shell
            .writer
            .write_all(data.unwrap_or_default().as_bytes())
            .map_err(err),
        "resize" => shell.master.resize(size).map_err(err),
        _ => Err("Unknown terminal action".into()),
    }
}

fn website(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && !super::allowed(url)
        && url.username().is_empty()
        && url.password().is_none()
}

#[tauri::command]
pub async fn browser(
    webview: Webview,
    token: String,
    action: String,
    address: Option<String>,
    bounds: Option<[i32; 4]>,
) -> Result<String, String> {
    authorize(&webview, &token)?;
    let label = "web-preview";
    let existing = webview.app_handle().get_webview(label);
    let [x, y, w, h] = bounds.unwrap_or_default();
    let position = PhysicalPosition::new(x.max(0), y.max(0));
    let size = PhysicalSize::new(w.max(1) as u32, h.max(1) as u32);
    if action == "open" || action == "external" {
        let url = Url::parse(&address.ok_or("Enter a web address.")?).map_err(err)?;
        if !website(&url) {
            return Err("Use an HTTP or HTTPS address outside the app.".into());
        }
        if action == "external" {
            use tauri_plugin_shell::ShellExt;
            // Only validated HTTP(S) destinations can reach the OS handler.
            #[allow(deprecated)]
            webview.shell().open(url.as_str(), None).map_err(err)?;
            return Ok(String::new());
        }
        if let Some(view) = existing {
            view.set_bounds(Rect {
                position: position.into(),
                size: size.into(),
            })
            .map_err(err)?;
            view.navigate(url).map_err(err)?;
            view.show().map_err(err)?;
        } else {
            let builder = WebviewBuilder::new(label, WebviewUrl::External(url))
                .incognito(true)
                .on_navigation(website)
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(|_, _| false);
            webview
                .window()
                .add_child(builder, position, size)
                .map_err(err)?;
        }
        return Ok(String::new());
    }
    let Some(view) = existing else {
        return Ok(String::new());
    };
    match action.as_str() {
        "bounds" => view
            .set_bounds(Rect {
                position: position.into(),
                size: size.into(),
            })
            .map_err(err)?,
        "close" => view.close().map_err(err)?,
        "hide" => view.hide().map_err(err)?,
        "show" => view.show().map_err(err)?,
        "back" => view.eval("history.back()").map_err(err)?,
        "forward" => view.eval("history.forward()").map_err(err)?,
        "refresh" => view.reload().map_err(err)?,
        "address" => return Ok(view.url().map_err(err)?.to_string()),
        _ => return Err("Unknown browser action".into()),
    }
    Ok(String::new())
}
