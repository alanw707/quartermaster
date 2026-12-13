//! Launch preference for the app's own WebView2 process. The browser tool
//! and any terminal children must keep the original process environment.
use std::env;
use std::ffi::OsString;
use std::path::PathBuf;

const ARGS: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
const SMOOTH: &str = "--disable-features=SkiaGraphite";

// Read only the user's file before the core exists. A project cannot change
// native browser arguments. The core handles malformed settings and notices.
fn system_requested() -> bool {
    let home = env::var_os("QM_HOME")
        .map(PathBuf::from)
        .or_else(|| env::home_dir().map(|path| path.join(".quartermaster")));
    let Some(home) = home else { return true };
    let Ok(text) = std::fs::read_to_string(home.join("config.json")) else {
        return false;
    };
    system_in(&text)
}

fn system_in(text: &str) -> bool {
    let Ok(settings) =
        serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}'))
    else {
        return true;
    };
    match settings.pointer("/desktop/graphics") {
        None => false,
        Some(value) => value.as_str() != Some("smooth"),
    }
}

fn mode(system: bool, existing: &str) -> &'static str {
    let lower = existing.to_ascii_lowercase();
    if lower.contains("--disable-features")
        || lower.contains("skiagraphite")
        || lower.contains("--disable-gpu")
    {
        "external"
    } else if system {
        "system"
    } else {
        "smooth"
    }
}

pub struct Startup {
    original: Option<OsString>,
    pub selected: &'static str,
}

impl Startup {
    pub fn prepare() -> Self {
        let original = env::var_os(ARGS);
        let system = env::args_os().any(|arg| arg == "--system-graphics") || system_requested();
        let selected = mode(
            system,
            &original.as_deref().unwrap_or_default().to_string_lossy(),
        );
        if selected == "smooth" {
            let mut args = original.clone().unwrap_or_default();
            if !args.is_empty() {
                args.push(" ");
            }
            args.push(SMOOTH);
            // Extend WebView2's environment instead of replacing Wry's
            // browser arguments. Leave GPU raster and compositing enabled.
            env::set_var(ARGS, args);
        }
        Self { original, selected }
    }
}

impl Drop for Startup {
    fn drop(&mut self) {
        if self.selected == "smooth" {
            match &self.original {
                Some(value) => env::set_var(ARGS, value),
                None => env::remove_var(ARGS),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_defaults_and_system_override() {
        assert!(!system_in("{}"));
        assert!(!system_in(r#"{"desktop":{"graphics":"smooth"}}"#));
        assert!(system_in("\u{feff}{\"desktop\":{\"graphics\":\"system\"}}"));
        assert!(system_in("bad json"));
        assert!(system_in(r#"{"desktop":{"graphics":"--anything"}}"#));
        assert_eq!(mode(true, ""), "system");
        assert_eq!(mode(false, ""), "smooth");
    }

    #[test]
    fn respects_existing_graphics_and_feature_flags() {
        for arg in [
            "--disable-features=A",
            "--enable-features=SkiaGraphite",
            "--disable-gpu",
            "--disable-gpu-rasterization",
        ] {
            assert_eq!(mode(false, arg), "external");
        }
        assert_eq!(mode(false, "--lang=en"), "smooth");
    }
}
