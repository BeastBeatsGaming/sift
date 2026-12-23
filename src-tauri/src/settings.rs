//! Stage 4: settings, ignore list, admin relaunch and rice palette theming.

use crate::commands::AppState;
use serde::{Deserialize, Serialize};
use sift_core::SuggestOptions;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const MB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Days before a trash batch is emptied automatically; 0 = never.
    pub auto_purge_days: i64,
    pub min_suggestion_mb: u64,
    pub stale_days: i64,
    pub downloads_days: i64,
    pub find_duplicates: bool,
    pub duplicate_min_mb: u64,
    /// Paths never suggested (and everything inside them).
    pub ignored: Vec<String>,
    pub rice_theme: bool,
    pub custom_titlebar: bool,
    /// Stay in the tray, start with Windows and rescan on a schedule.
    pub background_scan: bool,
    pub scan_every_days: u32,
    /// Drive or folder for background scans; empty = the Windows drive.
    pub scan_path: String,
    /// Notify when safe-to-clear reaches this many GB.
    pub notify_gb: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_purge_days: 14,
            min_suggestion_mb: 50,
            stale_days: 365,
            downloads_days: 60,
            find_duplicates: true,
            duplicate_min_mb: 50,
            ignored: Vec::new(),
            rice_theme: true,
            custom_titlebar: true,
            background_scan: false,
            scan_every_days: 7,
            scan_path: String::new(),
            notify_gb: 10,
        }
    }
}

impl Settings {
    pub fn suggest_options(&self) -> SuggestOptions {
        SuggestOptions {
            min_bytes: self.min_suggestion_mb * MB,
            dup_min: self.duplicate_min_mb * MB,
            stale_days: self.stale_days,
            downloads_days: self.downloads_days,
            find_duplicates: self.find_duplicates,
            ignored: self.ignored.iter().map(PathBuf::from).collect(),
            ..SuggestOptions::default()
        }
    }
}

static PATH: OnceLock<PathBuf> = OnceLock::new();

pub fn load(app: &tauri::App) -> Settings {
    let path = app.path().app_data_dir().map(|d| d.join("settings.json")).unwrap_or_else(|_| PathBuf::from("settings.json"));
    let s = fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let _ = PATH.set(path);
    s
}

fn save(s: &Settings) -> Result<(), String> {
    let path = PATH.get().ok_or("Settings path unknown")?;
    if let Some(d) = path.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(path, serde_json::to_vec_pretty(s).unwrap_or_default()).map_err(|e| e.to_string())
}

pub fn current(app: &AppHandle) -> Settings {
    app.state::<AppState>().settings.lock().unwrap().clone()
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    current(&app)
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    save(&settings)?;
    let (newly_ignored, background_changed): (Vec<PathBuf>, bool) = {
        let state = app.state::<AppState>();
        let mut g = state.settings.lock().unwrap();
        let added = settings.ignored.iter().filter(|p| !g.ignored.contains(p)).map(PathBuf::from).collect();
        let bg = g.background_scan != settings.background_scan;
        *g = settings;
        (added, bg)
    };
    apply_ignored(&app, &newly_ignored);
    if background_changed {
        crate::background::apply(&app);
    }
    Ok(())
}

/// Add one path to the ignore list (from a suggestion row).
#[tauri::command]
pub fn ignore_path(app: AppHandle, path: String) -> Result<(), String> {
    let mut s = current(&app);
    if !s.ignored.contains(&path) {
        s.ignored.push(path.clone());
    }
    // keep the report as it is now, for Undo
    let before = {
        let state = app.state::<AppState>();
        let g = state.data.read().unwrap();
        g.as_ref().map(|l| l.report.clone())
    };
    save_settings(app.clone(), s)?;
    if let Some(l) = app.state::<AppState>().data.write().unwrap().as_mut() {
        l.undo_ignore = before.map(|r| (path, r));
    }
    Ok(())
}

/// Take a path off the ignore list again. Its suggestions come back at once
/// when nothing has changed since it was ignored, else with the next scan.
#[tauri::command]
pub fn unignore_path(app: AppHandle, path: String) -> Result<(), String> {
    let mut s = current(&app);
    s.ignored.retain(|p| *p != path);
    save_settings(app.clone(), s)?;
    let restored = {
        let state = app.state::<AppState>();
        let mut g = state.data.write().unwrap();
        match g.as_mut() {
            Some(l) if l.undo_ignore.as_ref().is_some_and(|(p, _)| *p == path) => {
                l.report = l.undo_ignore.take().expect("checked above").1;
                true
            }
            _ => false,
        }
    };
    if !restored {
        let _ = app.emit("data://stale", ());
    }
    let _ = app.emit("data://changed", ());
    crate::commands::persist(&app);
    Ok(())
}

fn apply_ignored(app: &AppHandle, paths: &[PathBuf]) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if let Some(l) = state.data.write().unwrap().as_mut() {
        l.report.forget(paths, &[]);
    }
    let _ = app.emit("data://changed", ());
    crate::commands::persist(app);
}

// ------------------------------------------------------------------- admin

#[tauri::command]
pub fn is_admin() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // `net session` only succeeds in an elevated process.
        std::process::Command::new("net")
            .arg("session")
            .creation_flags(0x0800_0000)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        std::env::var("USER").map(|u| u == "root").unwrap_or(false)
    }
}

/// Start an elevated copy of Sift (UAC prompt), then quit this one.
#[tauri::command]
pub fn relaunch_as_admin(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = exe.to_string_lossy().replace('\'', "''");
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &format!("Start-Process -FilePath '{exe}' -ArgumentList '{}' -Verb RunAs", crate::ELEVATED_ARG)])
            .creation_flags(0x0800_0000)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("Elevation was cancelled".into());
        }
        app.exit(0);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Only available on Windows".into())
    }
}

// ------------------------------------------------------------------- theme

/// Where the rice palette lives. Checked in order, first file that exists wins:
/// 1. `SIFT_PALETTE` — an explicit palette.json path
/// 2. `RICE_HOME\palette.json` — the rice's own override
/// 3. `~/.config/rice/palette.json` — the documented default
/// 4. next to a running `rice.exe` — the rice writes palette.json beside itself,
///    wherever its repo was cloned
/// 5. `~/windows-rice/rice/palette.json` — the rice repo's usual clone spot,
///    for when rice.exe isn't running yet
fn find_palette() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    let fixed = [
        std::env::var_os("SIFT_PALETTE").map(PathBuf::from),
        std::env::var_os("RICE_HOME").map(|d| PathBuf::from(d).join("palette.json")),
        home.as_ref().map(|h| h.join(".config").join("rice").join("palette.json")),
    ];
    if let Some(p) = fixed.into_iter().flatten().find(|p| p.is_file()) {
        return Some(p);
    }
    if let Some(p) = running_rice_dir().map(|d| d.join("palette.json")).filter(|p| p.is_file()) {
        return Some(p);
    }
    home.map(|h| h.join("windows-rice").join("rice").join("palette.json")).filter(|p| p.is_file())
}

/// Folder of a running rice.exe, if there is one.
fn running_rice_dir() -> Option<PathBuf> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut sys = System::new().ok()?;
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    sys.processes()
        .values()
        .filter(|p| p.name().eq_ignore_ascii_case("rice.exe"))
        .find_map(|p| p.exe().and_then(|e| e.parent()).map(PathBuf::from))
}

/// The palette file in use; looked up again whenever it goes missing, so the
/// theme starts following the wallpaper as soon as the rice shows up.
fn palette_path() -> Option<PathBuf> {
    use std::sync::Mutex;
    use std::time::Instant;
    // (file in use, when we last searched) — no rice on this PC means at most
    // one search every 10 s, not a process scan on every 1.5 s poll
    static FOUND: Mutex<(Option<PathBuf>, Option<Instant>)> = Mutex::new((None, None));
    let mut found = FOUND.lock().unwrap_or_else(|e| e.into_inner());
    let (path, searched) = &mut *found;
    if !path.as_ref().is_some_and(|p| p.is_file()) && searched.is_none_or(|t| t.elapsed() >= Duration::from_secs(10)) {
        *path = find_palette();
        *searched = Some(Instant::now());
    }
    path.clone()
}

#[derive(Deserialize)]
struct PaletteFile {
    colors: BTreeMap<String, String>,
}

/// Colour roles from the rice palette (see `find_palette` for where it is looked for).
#[tauri::command]
pub fn get_palette() -> Option<BTreeMap<String, String>> {
    let bytes = fs::read(palette_path()?).ok()?;
    let p: PaletteFile = serde_json::from_slice(&bytes).ok()?;
    Some(p.colors.into_iter().filter(|(_, v)| v.starts_with('#') && (v.len() == 7 || v.len() == 9)).collect())
}

/// Poll the palette file and tell the UI when the wallpaper changes it.
///
/// Compares the parsed colours rather than the file's mtime, so it still works
/// when Sift starts (e.g. with Windows) before the rice script has written the
/// file, when the file is replaced by a copy that keeps an older timestamp, and
/// when a poll lands mid-write (an unreadable file is skipped, not sent as
/// "no palette"). The UI also re-reads the palette whenever the window is shown.
pub fn watch_palette(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last: Option<BTreeMap<String, String>> = None;
        loop {
            if let Some(p) = get_palette() {
                if last.as_ref() != Some(&p) {
                    let _ = app.emit("theme://changed", Some(&p));
                    last = Some(p);
                }
            }
            std::thread::sleep(Duration::from_millis(1500));
        }
    });
}
