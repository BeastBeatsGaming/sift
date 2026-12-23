use crate::*;
use std::fs;
use std::path::Path;

fn write(p: &Path, bytes: usize, fill: u8) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, vec![fill; bytes]).unwrap();
}

/// A scratch folder inside the repo's target/, not the system temp folder: on
/// Windows that one is in AppData, which suggestions are kept out of.
fn tmp() -> tempfile::TempDir {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("target").join("test-tmp");
    fs::create_dir_all(&base).unwrap();
    // `canonicalize` would add \\?\ on Windows; dropping the `..` by hand keeps plain paths
    let base = base.components().fold(std::path::PathBuf::new(), |mut p, c| {
        if c == std::path::Component::ParentDir { p.pop(); } else { p.push(c); }
        p
    });
    tempfile::tempdir_in(base).unwrap()
}

fn small_opts() -> (ScanOptions, SuggestOptions) {
    (
        ScanOptions { big_file_min: 1000, threads: 2 },
        SuggestOptions { min_bytes: 1, regen_min: 1, dup_min: 1000, stale_min: 1000, stale_days: 365, downloads_days: 60, find_duplicates: true, ignored: vec![], guarded_dirs: vec![], synced_dirs: vec![] },
    )
}

fn fixture() -> tempfile::TempDir {
    let t = tmp();
    let r = t.path();
    write(&r.join("web/app/node_modules/react/index.js"), 5000, 1);
    write(&r.join("web/app/node_modules/react/node_modules/x/y.js"), 700, 1); // nested: not separately flagged
    write(&r.join("web/app/src/main.ts"), 100, 2);
    write(&r.join("game/Assets/a.cs"), 10, 3);
    write(&r.join("game/ProjectSettings/p.asset"), 10, 3);
    write(&r.join("game/Library/cache.bin"), 4000, 4);
    write(&r.join("notunity/Library/book.pdf"), 3000, 5); // Library outside a Unity project: keep
    write(&r.join("media/clip.mp4"), 2500, 6);
    write(&r.join("media/backup/clip copy.mp4"), 2500, 6); // duplicate
    write(&r.join("media/other.mp4"), 2500, 7); // same size, different content
    write(&r.join("art/scene.blend1"), 1200, 8);
    write(&r.join("ue/Shooter.uproject"), 10, 9);
    write(&r.join("ue/DerivedDataCache/ddc.bin"), 900, 9);
    write(&r.join("notue/Intermediate/x.bin"), 50, 9); // no .uproject: keep
    t
}

#[test]
fn sizes_add_up() {
    let t = fixture();
    let (so, _) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    let expected = 5000 + 700 + 100 + 10 + 10 + 4000 + 3000 + 2500 * 3 + 1200 + 10 + 900 + 50;
    assert_eq!(s.root.size, expected);
    assert_eq!(s.stats.files, 14);
    assert_eq!(s.root.file_count, 14);
    // children sorted largest first
    let sizes: Vec<u64> = s.root.children.iter().map(|c| c.size).collect();
    let mut sorted = sizes.clone();
    sorted.sort_unstable_by(|a, b| b.cmp(a));
    assert_eq!(sizes, sorted);
}

#[test]
fn regen_rules_respect_context() {
    let t = fixture();
    let (so, sg) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    let r = suggest(&s, &sg);
    let nm = r.suggestions.iter().find(|x| x.id == "regen:node_modules").expect("node_modules flagged");
    assert_eq!(nm.items.len(), 1, "nested node_modules must not be listed twice");
    assert_eq!(nm.bytes, 5700);
    let lib = r.suggestions.iter().find(|x| x.id == "regen:unity_library").expect("unity library flagged");
    assert_eq!(lib.items.len(), 1);
    assert!(lib.items[0].path.ends_with("game/Library"));
    let ddc = r.suggestions.iter().find(|x| x.id == "regen:unreal_ddc").expect("unreal ddc flagged");
    assert_eq!(ddc.bytes, 900);
    assert!(r.suggestions.iter().all(|x| x.id != "regen:unreal_intermediate"));
}

#[test]
fn finds_duplicates_and_specials() {
    let t = fixture();
    let (so, sg) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    let r = suggest(&s, &sg);
    assert_eq!(r.duplicates.len(), 1);
    assert_eq!(r.duplicates[0].paths.len(), 2);
    assert_eq!(r.duplicates[0].wasted, 2500);
    let b = r.suggestions.iter().find(|x| x.id == "ext:blend_backup").unwrap();
    assert_eq!(b.bytes, 1200);
}

#[test]
fn tree_lookup_matches_disk() {
    let t = fixture();
    let (so, _) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    let p = t.path().join("web/app");
    assert_eq!(suggest::tree_size(&s, &p), crate::scan::path_size(&p));
    assert_eq!(suggest::tree_size(&s, &p), Some(5800));
}

#[test]
fn expand_env_and_glob() {
    let t = fixture();
    std::env::set_var("SIFT_TEST_ROOT", t.path());
    let mut got = suggest::expand("%SIFT_TEST_ROOT%/*/Library");
    got.sort();
    assert_eq!(got, vec![t.path().join("game/Library"), t.path().join("notunity/Library")]);
    assert!(suggest::expand("%SIFT_DOES_NOT_EXIST%/x").is_empty());
}

#[cfg(unix)]
#[test]
fn symlinks_are_not_followed() {
    let t = fixture();
    std::os::unix::fs::symlink(t.path().join("media"), t.path().join("loop")).unwrap();
    let (so, _) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    assert_eq!(s.stats.files, 14);
}

#[test]
fn cancel_stops_early() {
    let t = fixture();
    let p = Progress::default();
    p.cancel();
    let s = scan(t.path(), &ScanOptions::default(), &p);
    assert_eq!(s.root.size, 0);
}

#[test]
fn report_serializes() {
    let t = fixture();
    let (so, sg) = small_opts();
    let s = scan(t.path(), &so, &Progress::default());
    let json = serde_json::to_string(&suggest(&s, &sg)).unwrap();
    assert!(json.contains("\"kind\":\"quarantine\""));
}

// ------------------------------------------------------------------ trash

fn trash_in(t: &tempfile::TempDir) -> crate::Trash {
    crate::Trash::open_isolated(t.path().join("state/history.json"), t.path().join("trash"))
}

#[test]
fn quarantine_and_restore_folder() {
    let t = fixture();
    let nm = t.path().join("web/app/node_modules");
    let mut tr = trash_in(&t);
    let o = tr.quarantine("node_modules", &[(nm.clone(), 5700)], false);
    assert_eq!(o.done, 1);
    assert_eq!(o.bytes, 5700);
    assert!(!nm.exists());
    assert_eq!(tr.bytes_in_trash(), 5700);

    let id = o.batch_id.unwrap();
    let r = tr.restore(&id).unwrap();
    assert_eq!(r.done, 1);
    assert!(nm.join("react/index.js").exists());
    assert_eq!(tr.bytes_in_trash(), 0);
}

#[test]
fn contents_mode_keeps_the_folder() {
    let t = fixture();
    let media = t.path().join("media");
    let mut tr = trash_in(&t);
    let o = tr.quarantine("media", &[(media.clone(), 0)], true);
    assert_eq!(o.done, 3, "clip.mp4, other.mp4, backup/");
    assert!(media.is_dir());
    assert_eq!(fs::read_dir(&media).unwrap().count(), 0);
    assert_eq!(o.bytes, 7500);
}

#[test]
fn restore_refuses_to_overwrite() {
    let t = fixture();
    let nm = t.path().join("web/app/node_modules");
    let mut tr = trash_in(&t);
    let id = tr.quarantine("nm", &[(nm.clone(), 5700)], false).batch_id.unwrap();
    write(&nm.join("fresh.js"), 10, 1); // "npm install" ran again
    let r = tr.restore(&id).unwrap();
    assert_eq!(r.done, 0);
    assert_eq!(r.skipped.len(), 1);
    assert_eq!(tr.bytes_in_trash(), 5700, "stays in the trash");
}

#[test]
fn purge_frees_and_history_survives_reopen() {
    let t = fixture();
    let f = t.path().join("art/scene.blend1");
    let mut tr = trash_in(&t);
    let id = tr.quarantine("blend", &[(f.clone(), 1200)], false).batch_id.unwrap();
    drop(tr);
    let mut tr = trash_in(&t);
    assert_eq!(tr.history().batches.len(), 1);
    let p = tr.purge(&id).unwrap();
    assert_eq!(p.bytes, 1200);
    assert_eq!(tr.bytes_in_trash(), 0);
    assert!(tr.restore(&id).unwrap().done == 0);
    // nothing left behind in the trash folder
    let leftovers: Vec<_> = fs::read_dir(t.path().join("trash")).unwrap().collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[test]
fn readonly_files_are_purged() {
    let t = fixture();
    let f = t.path().join("ro.bin");
    write(&f, 50, 1);
    let mut perm = fs::metadata(&f).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(&f, perm).unwrap();
    let mut tr = trash_in(&t);
    let id = tr.quarantine("ro", &[(f, 50)], false).batch_id.unwrap();
    assert_eq!(tr.purge(&id).unwrap().done, 1);
}

#[test]
fn protected_paths_are_refused() {
    use crate::protect::check_movable;
    assert!(check_movable(Path::new("/")).is_err());
    if let Ok(home) = std::env::var("HOME") {
        assert!(check_movable(Path::new(&home)).is_err());
        assert!(check_movable(Path::new(&home).parent().unwrap()).is_err(), "folder containing home");
    }
    let root = Path::new(if cfg!(windows) { "C:\\" } else { "/" });
    assert!(check_movable(&root.join("x/.sift-trash/1/a")).is_err());
    assert!(check_movable(&root.join("x/pagefile.sys")).is_err());
    assert!(check_movable(&root.join("work/project/node_modules")).is_ok());
    assert!(check_movable(Path::new("relative/path")).is_err());
}

#[test]
fn scan_and_report_forget_removed_paths() {
    let t = fixture();
    let (so, sg) = small_opts();
    let mut s = scan(t.path(), &so, &Progress::default());
    let mut r = suggest(&s, &sg);
    let before = s.root.size;
    let nm = t.path().join("web/app/node_modules");
    let dup = r.duplicates[0].paths[1].clone();

    s.forget(&nm, 5700);
    s.forget(&dup, 2500);
    r.forget(&[nm.clone(), dup.clone()], &[]);

    assert_eq!(s.root.size, before - 5700 - 2500);
    assert_eq!(suggest::tree_size(&s, &t.path().join("web")), Some(100));
    assert!(r.suggestions.iter().all(|x| x.id != "regen:node_modules"));
    assert!(r.duplicates.is_empty());
    assert!(r.suggestions.iter().all(|x| x.id != "duplicates"));
    assert!(s.big_files.iter().all(|f| f.path != dup));
}

#[cfg(unix)]
#[test]
fn commands_run_and_record() {
    let (code, out) = crate::actions::run_command("echo", &["hello".into()]);
    assert_eq!(code, Some(0));
    assert_eq!(out, "hello");
    let (code, out) = crate::actions::run_command("definitely-not-a-program-xyz", &[]);
    assert_eq!(code, None);
    assert!(out.starts_with("Couldn't start"));
}

#[test]
fn ignored_paths_are_never_suggested() {
    let t = fixture();
    let (so, mut sg) = small_opts();
    sg.ignored = vec![t.path().join("web"), t.path().join("media/backup")];
    let s = scan(t.path(), &so, &Progress::default());
    let r = suggest(&s, &sg);
    assert!(r.suggestions.iter().all(|x| x.id != "regen:node_modules"));
    assert!(r.duplicates.is_empty(), "the only duplicate pair loses its copy");
    assert!(r.suggestions.iter().any(|x| x.id == "regen:unity_library"));
}

#[test]
fn full_check_rejects_sample_lookalikes() {
    let t = tmp();
    let size = 4 * 1024 * 1024;
    let a = t.path().join("a.bin");
    let b = t.path().join("b.bin");
    let c = t.path().join("c.bin");
    write(&a, size, 7);
    write(&b, size, 7);
    // same size and same sampled regions (first/middle/last MiB), but one
    // byte differs in an unsampled stretch
    let mut bytes = vec![7u8; size];
    bytes[1024 * 1024 + 10] = 8;
    fs::write(&c, bytes).unwrap();
    assert_eq!(dupes::sampled_hash(&a, size as u64), dupes::sampled_hash(&c, size as u64));

    let (same, differ) = dupes::verify_copies(&a, &[a.clone(), b.clone(), c.clone()]).unwrap();
    assert_eq!(same, vec![b]);
    assert_eq!(differ.len(), 1);
    assert_eq!(differ[0].0, c);
    assert!(dupes::verify_copies(&t.path().join("missing"), &[a]).is_err());
}

#[test]
fn snapshot_round_trips() {
    let t = fixture();
    let (so, sg) = small_opts();
    let scan = scan(t.path(), &so, &Progress::default());
    let report = suggest(&scan, &sg);
    let file = t.path().join("state/last-scan.json");
    crate::snapshot::save(&file, &scan, &report).unwrap();
    let (s2, r2) = crate::snapshot::load(&file).expect("loads");
    assert_eq!(s2.root.size, scan.root.size);
    assert_eq!(s2.scanned_at, scan.scanned_at);
    assert_eq!(s2.big_files.len(), scan.big_files.len());
    assert_eq!(s2.special.len(), scan.special.len());
    assert_eq!(r2.suggestions.len(), report.suggestions.len());
    // rule ids survive the trip, so regenerable folders are still found
    let unity = s2.root.children.iter().find(|c| c.name == "game").unwrap();
    assert!(unity.children.iter().any(|c| c.regen_rule == Some("unity_library")));
    assert!(crate::snapshot::load(&t.path().join("missing.json")).is_none());
}

#[test]
fn cargo_target_needs_a_manifest() {
    let t = tmp();
    let r = t.path();
    write(&r.join("crate/Cargo.toml"), 10, 1);
    write(&r.join("crate/target/debug/big.rlib"), 5000, 2);
    write(&r.join("site/target/keep.txt"), 5000, 3); // no Cargo.toml: keep
    let (so, sg) = small_opts();
    let report = suggest(&scan(r, &so, &Progress::default()), &sg);
    let s = report.suggestions.iter().find(|s| s.id == "regen:cargo_target").expect("flagged");
    assert_eq!(s.items.len(), 1);
    assert!(s.items[0].path.ends_with("crate/target"));
}

#[test]
fn only_trash_moves_are_undoable() {
    use crate::suggest::is_permanent;
    assert!(!is_permanent("x", &Action::Quarantine { contents: true }));
    assert!(is_permanent("npm_cache", &Action::Command { program: "npm".into(), args: vec![] }));
    assert!(is_permanent("windows_old", &Action::OpenSettings { uri: "ms-settings:storagepolicies".into() }));
    assert!(is_permanent("recycle_bin", &Action::Manual));
    assert!(!is_permanent("hiberfil", &Action::Manual));
}

// ------------------------------------------- installed software & cloud sync

fn age(p: &Path, days: u64) {
    let t = std::time::SystemTime::now() - std::time::Duration::from_secs(days * 86_400);
    fs::File::options().write(true).open(p).unwrap().set_modified(t).unwrap();
}

#[test]
fn guarded_locations_are_recognised() {
    use crate::protect::{guarded_in, Guarded};
    let roots = vec![(Path::new("/c/Program Files").to_path_buf(), Guarded::ProgramFiles), (Path::new("/c/Users/a/AppData/Local").to_path_buf(), Guarded::AppData)];
    assert_eq!(guarded_in(Path::new("/c/Program Files/nodejs/node_modules"), &roots), Some(Guarded::ProgramFiles));
    assert_eq!(guarded_in(Path::new("/c/Users/a/AppData/Local/Packages/x/LocalState/ext4.vhdx"), &roots), Some(Guarded::AppData));
    assert_eq!(guarded_in(Path::new("/d/SteamLibrary/steamapps/common/Game/data.pak"), &roots), Some(Guarded::GameLibrary));
    assert_eq!(guarded_in(Path::new("/d/SteamLibrary/steamapps/workshop/content/1"), &roots), Some(Guarded::GameLibrary));
    assert_eq!(guarded_in(Path::new("/d/Epic Games/Fortnite/x.pak"), &roots), Some(Guarded::GameLibrary));
    // shader cache lives in steamapps but isn't game data; the folder named like a root isn't inside it
    assert_eq!(guarded_in(Path::new("/d/SteamLibrary/steamapps/shadercache/1"), &roots), None);
    assert_eq!(guarded_in(Path::new("/c/Program Files Backup/x"), &roots), None);
    assert_eq!(guarded_in(Path::new("/c/Users/a/Documents/big.iso"), &roots), None);
}

#[test]
fn scan_suggestions_stay_out_of_installed_software() {
    let t = fixture();
    let r = t.path();
    // an app that ships its own node_modules, a crash dump and a big old file in AppData,
    // and the same video as in `media/` hidden inside Program Files
    write(&r.join("pf/nodejs/node_modules/npm/index.js"), 5000, 1);
    write(&r.join("pf/app/crash.dmp"), 2000, 1);
    write(&r.join("pf/app/clip.mp4"), 2500, 6);
    write(&r.join("appdata/Packages/distro/ext4.vhdx"), 3000, 1);
    age(&r.join("appdata/Packages/distro/ext4.vhdx"), 800);
    write(&r.join("docs/old-render.bin"), 3000, 2);
    age(&r.join("docs/old-render.bin"), 800);

    let (so, mut sg) = small_opts();
    sg.guarded_dirs = vec![r.join("pf"), r.join("appdata")];
    let s = scan(r, &so, &Progress::default());
    let rep = suggest(&s, &sg);
    let in_guarded = |p: &Path| p.starts_with(r.join("pf")) || p.starts_with(r.join("appdata"));

    for sug in rep.suggestions.iter().filter(|x| crate::suggest::is_scan_derived(&x.id)) {
        assert!(sug.items.iter().all(|i| !in_guarded(&i.path)), "{} lists {:?}", sug.id, sug.items);
    }
    assert!(rep.duplicates.iter().all(|g| g.paths.iter().all(|p| !in_guarded(p))));
    // the real ones are still found
    assert!(rep.suggestions.iter().any(|x| x.id == "regen:node_modules" && x.items.iter().any(|i| i.path.ends_with("web/app/node_modules"))));
    let stale = rep.suggestions.iter().find(|x| x.id == "stale").expect("old render is stale");
    assert_eq!(stale.items.len(), 1);
    assert!(stale.items[0].path.ends_with("docs/old-render.bin"));
    assert!(rep.suggestions.iter().all(|x| x.id != "ext:dumps"), "the only .dmp is inside Program Files");
    assert_eq!(rep.duplicates.len(), 1);
    assert_eq!(rep.duplicates[0].paths.len(), 2, "media copies only");
}

#[test]
fn synced_files_are_never_archived_or_deduplicated() {
    use crate::protect::in_synced;
    let t = fixture();
    let r = t.path();
    write(&r.join("OneDrive/Videos/holiday.mp4"), 4000, 1);
    age(&r.join("OneDrive/Videos/holiday.mp4"), 800);
    write(&r.join("OneDrive/Videos/clip copy.mp4"), 2500, 6); // duplicate of media/clip.mp4
    write(&r.join("OneDrive/proj/node_modules/lib/index.js"), 4000, 1); // junk: fine to clear

    assert!(in_synced(&r.join("OneDrive/Videos/holiday.mp4"), &[r.join("OneDrive")]));
    assert!(!in_synced(&r.join("OneDrive2/x"), &[r.join("OneDrive")]));

    let (so, mut sg) = small_opts();
    sg.synced_dirs = vec![r.join("OneDrive")];
    let s = scan(r, &so, &Progress::default());
    let rep = suggest(&s, &sg);
    assert!(rep.suggestions.iter().all(|x| x.id != "stale"), "the only old file is in OneDrive");
    let synced = |p: &Path| p.starts_with(r.join("OneDrive"));
    assert!(rep.duplicates.iter().all(|g| g.paths.iter().all(|p| !synced(p))));
    // regenerable junk in OneDrive is still offered
    let nm = rep.suggestions.iter().find(|x| x.id == "regen:node_modules").unwrap();
    assert!(nm.items.iter().any(|i| synced(&i.path)));
    assert!(crate::suggest::is_archive_like("stale") && !crate::suggest::is_archive_like("regen:node_modules"));
}

// ---------------------------------------------------------- journal & history

fn history_file(t: &tempfile::TempDir) -> std::path::PathBuf {
    t.path().join("state/history.json")
}

#[test]
fn interrupted_cleanup_is_settled_on_reopen() {
    use crate::trash::{Batch, BatchKind, Entry, EntryState, History};
    let t = fixture();
    let moved_src = t.path().join("art/scene.blend1");
    let stayed = t.path().join("media/other.mp4");
    // what a crash leaves behind: both journaled as Pending, only the first one moved
    let slot_a = t.path().join("trash/b1/0");
    let slot_b = t.path().join("trash/b1/1");
    fs::create_dir_all(&slot_a).unwrap();
    fs::create_dir_all(&slot_b).unwrap();
    fs::rename(&moved_src, slot_a.join("scene.blend1")).unwrap();
    let entry = |o: &Path, s: std::path::PathBuf| Entry { original: o.to_path_buf(), stored: s, bytes: 10, state: EntryState::Pending, purged_at: None };
    let h = History {
        batches: vec![Batch {
            id: "b1".into(),
            created: 1,
            label: "x".into(),
            kind: BatchKind::Quarantine { entries: vec![entry(&moved_src, slot_a.join("scene.blend1")), entry(&stayed, slot_b.join("other.mp4"))] },
        }],
    };
    fs::create_dir_all(t.path().join("state")).unwrap();
    fs::write(history_file(&t), serde_json::to_vec(&h).unwrap()).unwrap();

    let mut tr = trash_in(&t);
    assert!(tr.notice().unwrap().contains("middle of a cleanup"));
    let BatchKind::Quarantine { entries } = &tr.history().batches[0].kind else { panic!() };
    assert_eq!(entries.len(), 1, "the item that never moved is dropped");
    assert_eq!(entries[0].state, EntryState::InTrash);
    assert!(stayed.exists(), "never touched");
    assert!(!slot_b.exists(), "empty slot removed");
    // and the moved one can be restored
    assert_eq!(tr.restore("b1").unwrap().done, 1);
    assert!(moved_src.exists());
    // settled state was saved: reopening shows no pending items and no new notice
    drop(tr);
    assert!(trash_in(&t).notice().is_none());
}

#[test]
fn nothing_moves_if_the_journal_cannot_be_written() {
    let t = fixture();
    let mut tr = trash_in(&t); // opens fine: no history yet
    fs::write(t.path().join("state"), b"a file where the history folder should be").unwrap();
    let f = t.path().join("art/scene.blend1");
    let o = tr.quarantine("blend", &[(f.clone(), 1200)], false);
    assert_eq!(o.done, 0);
    assert!(f.exists(), "file untouched");
    assert!(o.skipped[0].reason.contains("nothing was moved"), "{}", o.skipped[0].reason);
    assert!(tr.history().batches.is_empty());
    let left: Vec<_> = fs::read_dir(t.path().join("trash")).map(|r| r.collect()).unwrap_or_default();
    assert!(left.is_empty(), "no stray folders: {left:?}");
}

#[test]
fn history_in_an_unusable_place_blocks_cleanups() {
    let t = fixture();
    let blocker = t.path().join("blocker");
    fs::write(&blocker, b"x").unwrap();
    let mut tr = crate::Trash::open_isolated(blocker.join("history.json"), t.path().join("trash"));
    let f = t.path().join("art/scene.blend1");
    let o = tr.quarantine("blend", &[(f.clone(), 1200)], false);
    assert_eq!((o.done, f.exists()), (0, true));
}

#[test]
fn damaged_history_is_set_aside_and_rebuilt_from_manifests() {
    let t = fixture();
    let a = t.path().join("art/scene.blend1");
    let b = t.path().join("media/other.mp4");
    let mut tr = trash_in(&t);
    tr.quarantine("first", &[(a.clone(), 1200)], false);
    let after_first = fs::read(history_file(&t)).unwrap();
    tr.quarantine("second", &[(b.clone(), 2500)], false);
    let bak = history_file(&t).with_extension("json.bak");
    assert!(bak.exists(), "previous version kept");
    fs::write(&bak, after_first).unwrap(); // as if Sift died before the second save landed
    drop(tr);

    // garbage where the history was
    fs::write(history_file(&t), b"{ not json").unwrap();
    let mut tr = trash_in(&t);
    assert!(tr.notice().unwrap().contains("damaged"));
    assert!(tr.needs_recovery());
    let kept: Vec<_> = fs::read_dir(t.path().join("state")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("history.corrupt-")).collect();
    assert_eq!(kept.len(), 1, "damaged file kept, not overwritten");
    assert_eq!(fs::read(kept[0].path()).unwrap(), b"{ not json");

    // the .bak knew about the first cleanup; the manifests know about both
    assert_eq!(tr.history().batches.len(), 1);
    assert_eq!(tr.recover_from_manifests(&[]), 1);
    assert_eq!(tr.history().batches.len(), 2);
    assert_eq!(tr.bytes_in_trash(), 1200 + 2500);
    assert!(!tr.needs_recovery());
    let id = tr.history().batches[1].id.clone();
    assert_eq!(tr.restore(&id).unwrap().done, 1);
    assert!(b.exists());
    // the repaired file is valid again
    drop(tr);
    let tr = trash_in(&t);
    assert!(tr.notice().is_none());
    assert_eq!(tr.history().batches.len(), 2);
}

#[test]
fn damaged_history_with_no_backup_still_recovers() {
    let t = fixture();
    let a = t.path().join("art/scene.blend1");
    let mut tr = trash_in(&t);
    tr.quarantine("only", &[(a.clone(), 1200)], false);
    drop(tr);
    fs::remove_file(history_file(&t).with_extension("json.bak")).ok();
    fs::write(history_file(&t), b"\0\0\0").unwrap();

    let mut tr = trash_in(&t);
    assert!(tr.history().batches.is_empty());
    assert_eq!(tr.recover_from_manifests(&[]), 1);
    assert_eq!(tr.bytes_in_trash(), 1200);
    let id = tr.history().batches[0].id.clone();
    assert_eq!(tr.restore(&id).unwrap().done, 1);
    assert!(a.exists());
}

#[cfg(unix)]
#[test]
fn unreadable_history_blocks_cleanups_instead_of_being_overwritten() {
    use std::os::unix::fs::PermissionsExt;
    let t = fixture();
    let mut tr = trash_in(&t);
    tr.quarantine("one", &[(t.path().join("art/scene.blend1"), 1200)], false);
    drop(tr);
    let h = history_file(&t);
    fs::set_permissions(&h, fs::Permissions::from_mode(0o000)).unwrap();
    if fs::read(&h).is_ok() {
        return; // running as root: can't make a file unreadable
    }
    let mut tr = trash_in(&t);
    assert!(tr.notice().unwrap().contains("can't read"));
    let f = t.path().join("media/other.mp4");
    let o = tr.quarantine("two", &[(f.clone(), 2500)], false);
    assert_eq!(o.done, 0);
    assert!(f.exists());
    fs::set_permissions(&h, fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(trash_in(&t).history().batches.len(), 1, "history untouched");
}

#[test]
fn planted_manifests_are_not_trusted() {
    let t = fixture();
    let victim = t.path().join("media/other.mp4");
    let trash_root = t.path().join("trash");
    let make = |id: &str, stored: &Path, original: &Path| {
        let dir = trash_root.join(id);
        fs::create_dir_all(dir.join("0")).unwrap();
        let batch = serde_json::json!({
            "id": id, "created": 1, "label": "planted", "kind": "quarantine",
            "entries": [{ "original": original, "stored": stored, "bytes": 2500, "state": "in_trash" }]
        });
        fs::write(dir.join("manifest.json"), serde_json::to_vec(&batch).unwrap()).unwrap();
    };
    // stored points outside the batch folder
    make("evil1", &victim, &t.path().join("art/gone.bin"));
    // folder name doesn't match the batch id
    make("evil2", &trash_root.join("other/0/other.mp4"), &t.path().join("art/gone.bin"));
    // climbs out with ..
    make("evil3", &trash_root.join("evil3/0/../../../media/other.mp4"), &t.path().join("art/gone.bin"));

    let mut tr = trash_in(&t); // no history yet: recovery runs, as on a fresh install
    assert!(tr.needs_recovery() || tr.history().batches.is_empty());
    assert_eq!(tr.recover_from_manifests(&[]), 0);
    tr.purge_older_than(0);
    assert!(victim.exists(), "a planted manifest must never make purge delete files outside the trash");
}

#[test]
fn recovered_batches_wait_one_launch_before_auto_purge() {
    let t = fixture();
    let a = t.path().join("art/scene.blend1");
    let mut tr = trash_in(&t);
    tr.quarantine("only", &[(a.clone(), 1200)], false);
    drop(tr);
    fs::remove_file(history_file(&t)).unwrap();
    fs::remove_file(history_file(&t).with_extension("json.bak")).ok();

    let mut tr = trash_in(&t);
    assert_eq!(tr.recover_from_manifests(&[]), 1);
    tr.purge_older_than(-1); // everything counts as old
    assert_eq!(tr.bytes_in_trash(), 1200, "not purged on the launch that found it");
    drop(tr);

    let mut tr = trash_in(&t);
    tr.purge_older_than(-1);
    assert_eq!(tr.bytes_in_trash(), 0, "purged normally on a later launch");
}

#[test]
fn folders_containing_onedrive_count_as_synced() {
    use crate::protect::in_synced;
    let r = std::path::PathBuf::from(if cfg!(windows) { "D:\\Data" } else { "/data" });
    assert!(in_synced(&r, &[r.join("OneDrive")]));
    assert!(!in_synced(&r.join("Other"), &[r.join("OneDrive")]));
}

#[test]
fn commands_come_from_the_built_in_rules() {
    let (p, a) = crate::rules::known_command("npm_cache").expect("npm cache rule");
    assert_eq!((p, a), ("npm", &["cache", "clean", "--force"][..]));
    assert!(crate::rules::known_command("not_a_rule").is_none());
}

// ------------------------------------------------- Windows folder & Explorer

#[test]
fn windows_folder_is_guarded_from_scan_suggestions() {
    use crate::protect::{guarded_in, software_roots_from, Guarded};
    let win = std::path::PathBuf::from(if cfg!(windows) { "C:\\Windows" } else { "/c/Windows" });
    let roots = software_roots_from(|var| (var == "SystemRoot").then(|| win.clone()));
    for inside in ["servicing", "System32", "Installer", "SystemApps", "WinSxS"] {
        assert_eq!(guarded_in(&win.join(inside).join("x.dll"), &roots), Some(Guarded::Windows), "{inside}");
    }
    assert_eq!(guarded_in(&win.with_file_name("Windows Backup").join("x.iso"), &roots), None);
}

#[test]
fn windows_files_never_show_as_duplicates_or_stale() {
    let t = fixture();
    let r = t.path();
    let win = r.join("Windows");
    write(&win.join("System32/msedge.dll"), 6000, 9);
    write(&win.join("WinSxS/pkg/msedge.dll"), 6000, 9);
    write(&win.join("Installer/old.msi"), 4000, 3);
    age(&win.join("Installer/old.msi"), 800);
    let (so, mut sg) = small_opts();
    sg.guarded_dirs = crate::protect::software_roots_from(|var| (var == "SystemRoot").then(|| win.clone())).into_iter().map(|(p, _)| p).collect();
    let rep = suggest(&scan(r, &so, &Progress::default()), &sg);
    assert!(rep.duplicates.iter().all(|g| g.paths.iter().all(|p| !p.starts_with(&win))), "{:?}", rep.duplicates);
    assert!(rep.suggestions.iter().all(|x| x.id != "stale"));
    assert_eq!(rep.duplicates.len(), 1, "the real pair is still found");
}

#[test]
fn explorer_select_quotes_only_the_path() {
    use crate::actions::explorer_select_arg;
    // Explorer opens its default folder when the whole argument is quoted
    // ("/select,C:\Users\Sai M\x"), which is what `Command::arg` does with a space.
    assert_eq!(explorer_select_arg("C:\\Users\\Sai M\\old\\a, b.zip"), "/select,\"C:\\Users\\Sai M\\old\\a, b.zip\"");
    assert_eq!(explorer_select_arg("C:/Users/x/a.zip"), "/select,\"C:\\Users\\x\\a.zip\"");
}

#[test]
fn recovery_rewrites_history_and_matches_the_disk() {
    for damage in ["corrupt", "missing"] {
        let t = fixture();
        let purged = t.path().join("art/scene.blend1");
        let kept = t.path().join("media/other.mp4");
        let mut tr = trash_in(&t);
        tr.quarantine("kept", &[(kept.clone(), 2500)], false);
        let id = tr.quarantine("purged", &[(purged, 1200)], false).batch_id.unwrap();
        tr.purge(&id).unwrap(); // the .bak still says this one is in the trash
        drop(tr);
        match damage {
            "corrupt" => fs::write(history_file(&t), b"xx{").unwrap(),
            _ => fs::remove_file(history_file(&t)).unwrap(),
        }

        let mut tr = trash_in(&t);
        assert!(tr.needs_recovery());
        tr.recover_from_manifests(&[]);
        assert_eq!(tr.history().batches.len(), 2);
        assert_eq!(tr.bytes_in_trash(), 2500, "{damage}: only what is really in the trash counts");
        drop(tr);
        // written back straight away, not at the next cleanup
        let saved: crate::trash::History = serde_json::from_slice(&fs::read(history_file(&t)).expect("history.json written back")).unwrap();
        assert_eq!(saved.batches.len(), 2);
        let mut tr = trash_in(&t);
        assert!(!tr.needs_recovery() && tr.notice().is_none());
        assert_eq!(tr.bytes_in_trash(), 2500);
        let first = tr.history().batches[0].id.clone();
        assert_eq!(tr.restore(&first).unwrap().done, 1);
        assert!(kept.exists());
    }
}

#[cfg(windows)]
#[test]
fn recovery_leaves_items_on_an_unplugged_drive_alone() {
    let Some(drive) = ('D'..='Z').rev().map(|c| format!("{c}:\\")).find(|d| !Path::new(d).exists()) else { return };
    let t = tmp();
    let batch = serde_json::json!({ "batches": [{ "id": "1-a", "created": 1, "label": "x", "kind": "quarantine",
        "entries": [{ "original": format!("{drive}a.bin"), "stored": format!("{drive}.sift-trash\\1-a\\0\\a.bin"), "bytes": 10, "state": "in_trash" }] }] });
    fs::create_dir_all(t.path().join("state")).unwrap();
    fs::write(history_file(&t).with_extension("json.bak"), serde_json::to_vec(&batch).unwrap()).unwrap();
    let mut tr = trash_in(&t);
    tr.recover_from_manifests(&[]);
    assert_eq!(tr.bytes_in_trash(), 10, "can't be checked, so not written off");
}

// ------------------------------------------------------------- freed totals

#[test]
fn space_counts_as_freed_only_once_the_trash_is_emptied() {
    let t = fixture();
    let mut tr = trash_in(&t);
    let id = tr.quarantine("two", &[(t.path().join("art/scene.blend1"), 1200), (t.path().join("media/other.mp4"), 2500)], false).batch_id.unwrap();
    let b = &tr.history().batches[0];
    assert_eq!(b.bytes_freed(), 0, "a move to the trash frees nothing");
    assert!(b.freed_points().is_empty());

    let before = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    tr.purge(&id).unwrap();
    let b = &tr.history().batches[0];
    assert_eq!(b.bytes_freed(), 3700);
    let points = b.freed_points();
    assert_eq!(points.iter().map(|p| p.1).sum::<u64>(), 3700);
    assert!(points.iter().all(|p| p.0 >= before), "counted when it was emptied, not when it was moved");
    // and the date survives a restart
    drop(tr);
    assert_eq!(trash_in(&t).history().batches[0].freed_points(), points);
}

#[test]
fn restored_items_never_count_as_freed() {
    let t = fixture();
    let mut tr = trash_in(&t);
    let id = tr.quarantine("one", &[(t.path().join("art/scene.blend1"), 1200)], false).batch_id.unwrap();
    assert!(tr.history().batches[0].is_cleanup());
    tr.restore(&id).unwrap();
    assert_eq!(tr.history().batches[0].bytes_freed(), 0);
    assert!(!tr.history().batches[0].is_cleanup(), "a fully restored cleanup isn't counted");
}

#[test]
fn history_from_before_purge_dates_keeps_its_totals() {
    // 0.1.0 / early 0.2.0 files: no `purged_at`, so the cleanup's own date is all there is
    let json = serde_json::json!({ "batches": [
        { "id": "a", "created": 100, "label": "x", "kind": "quarantine", "entries": [
            { "original": "/x/1", "stored": "/t/a/0/1", "bytes": 10, "state": "purged" },
            { "original": "/x/2", "stored": "/t/a/1/2", "bytes": 20, "state": "in_trash" },
            { "original": "/x/3", "stored": "/t/a/2/3", "bytes": 40, "state": "restored" }] },
        { "id": "b", "created": 200, "label": "y", "kind": "command", "program": "npm", "args": [], "exit_code": 0, "output": "", "freed": 7 }
    ] });
    let h: crate::trash::History = serde_json::from_value(json).unwrap();
    assert_eq!(h.batches[0].freed_points(), vec![(100, 10)]);
    assert_eq!(h.batches[1].freed_points(), vec![(200, 7)]);
}

// ------------------------------------------------- what Explorer may offer

/// A made-up PC, so the lock rules can be tested anywhere.
fn fake_pc() -> (std::path::PathBuf, Vec<(std::path::PathBuf, crate::protect::Guarded)>) {
    let c = std::path::PathBuf::from(if cfg!(windows) { "Q:\\" } else { "/q" });
    let roots = crate::protect::software_roots_from(|var| match var {
        "SystemRoot" => Some(c.join("Windows")),
        "ProgramFiles" => Some(c.join("Program Files")),
        "ProgramData" => Some(c.join("ProgramData")),
        "LOCALAPPDATA" => Some(c.join("Users/me/AppData/Local")),
        _ => None,
    });
    (c, roots)
}

#[test]
fn the_main_software_folders_stay_locked() {
    use crate::protect::protected_reason_in;
    let (c, roots) = fake_pc();
    for p in [
        "Windows",
        "Program Files",
        "ProgramData",
        // shared by every program, or part of Windows itself
        "Program Files/Common Files",
        "Program Files/WindowsApps",
        "Program Files/WindowsApps/Microsoft.Paint_1.0",
        "Program Files/Windows Defender",
        "ProgramData/Microsoft",
        "ProgramData/Microsoft/Crypto/Keys",
        "ProgramData/Package Cache",
    ] {
        assert!(protected_reason_in(&c.join(p), &roots).is_some(), "{p}");
    }
    for p in ["Games", "Users/me/Videos/a.mp4", "Users/me/AppData/Local/SomeApp/Cache"] {
        assert_eq!(protected_reason_in(&c.join(p), &roots), None, "{p}");
    }
}

#[test]
fn leftovers_of_a_program_can_be_moved_by_hand_with_a_warning() {
    use crate::protect::{caution_in, guarded_in, protected_reason_in, Guarded};
    let (c, roots) = fake_pc();
    for p in ["Program Files/OldApp", "Program Files/OldApp/data/big.pak", "Program Files/Common Files/OldApp", "ProgramData/OldApp", "ProgramData/Package Cache/{1}", "Program Files/Microsoft Office"] {
        let p = c.join(p);
        assert_eq!(protected_reason_in(&p, &roots), None, "{}", p.display());
        assert!(caution_in(&p, &roots).unwrap().contains("uninstall"), "{}", p.display());
        // and suggestions still never include it
        assert_eq!(guarded_in(&p, &roots), Some(Guarded::ProgramFiles), "{}", p.display());
    }
}

#[test]
fn every_windows_account_folder_is_locked_but_not_its_contents() {
    use crate::protect::is_account_folder_in;
    let c = std::path::PathBuf::from(if cfg!(windows) { "Q:\\" } else { "/q" });
    let env = |var: &str| match var {
        "USERPROFILE" => Some(c.join("Users/me")),
        "PUBLIC" => Some(c.join("Users/Public")),
        _ => None,
    };
    for p in ["Users/me", "Users/someone else", "Users/Public", "Users/Default"] {
        assert!(is_account_folder_in(&c.join(p), env), "{p}");
    }
    for p in ["Users/me/Downloads", "Users/someone else/Downloads/a.iso", "Games", "Users backup/me"] {
        assert!(!is_account_folder_in(&c.join(p), env), "{p}");
    }
    // a profile kept directly on a drive must not lock everything beside it
    let root = std::path::PathBuf::from(if cfg!(windows) { "Q:\\" } else { "/" });
    let at_root = |var: &str| (var == "USERPROFILE").then(|| root.join("me"));
    assert!(!is_account_folder_in(&root.join("Games"), at_root));
}

#[test]
fn folders_holding_the_user_profile_are_protected() {
    use crate::protect::protected_reason_in;
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from).unwrap();
    assert!(protected_reason_in(&home, &[]).is_some());
}
