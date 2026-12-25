//! The desktop shortcut of a global npm install (docs/install.md). The setup exe
//! makes its own; npm makes none, and an install script that started PowerShell to
//! write one is what endpoint protection flags, so the app writes it itself, once.

use std::path::{Path, PathBuf};

use windows::core::{Interface, HSTRING};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

/// Creates `Quartermaster.lnk` in `desktop` unless `marker` says it was done before,
/// so a shortcut the user deletes stays deleted. One already there is left alone.
pub fn create_once(marker: &Path, desktop: &Path, target: &Path, start_in: &Path) -> Result<(), String> {
    if marker.exists() {
        return Ok(());
    }
    let link = desktop.join("Quartermaster.lnk");
    if !link.exists() {
        write_link(&link, target, start_in).map_err(|error| error.to_string())?;
    }
    if let Some(folder) = marker.parent() {
        std::fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    std::fs::write(marker, link.to_string_lossy().as_bytes()).map_err(|error| error.to_string())
}

fn write_link(link: &Path, target: &Path, start_in: &Path) -> windows::core::Result<()> {
    unsafe {
        let initialised = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let written = (|| {
            let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            shell.SetPath(&HSTRING::from(target))?;
            shell.SetWorkingDirectory(&HSTRING::from(start_in))?;
            shell.cast::<IPersistFile>()?.Save(&HSTRING::from(link), true)
        })();
        if initialised {
            CoUninitialize();
        }
        written
    }
}

/// Where Quartermaster keeps its files: `QM_HOME`, else `%USERPROFILE%\.quartermaster`.
pub fn data_folder(user: &Path) -> PathBuf {
    std::env::var_os("QM_HOME").map(PathBuf::from).unwrap_or_else(|| user.join(".quartermaster"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shortcut_is_made_once_and_stays_deleted() {
        let root = std::env::temp_dir().join(format!("qm-shortcut-{}", std::process::id()));
        let desktop = root.join("Desktop");
        std::fs::create_dir_all(&desktop).unwrap();
        let marker = root.join("home").join("desktop-shortcut");
        let target = std::env::current_exe().unwrap();

        create_once(&marker, &desktop, &target, &root).unwrap();
        let link = desktop.join("Quartermaster.lnk");
        assert!(std::fs::metadata(&link).unwrap().len() > 0);

        std::fs::remove_file(&link).unwrap();
        create_once(&marker, &desktop, &target, &root).unwrap();
        assert!(!link.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
