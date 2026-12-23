import { useEffect, useId, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type AppInfo, type BackgroundStatus, type Settings } from "../api";
import { bugReportUrl, copyText, REPO, type Release } from "../meta";
import { bytes, formatDate } from "../format";
import { useFeedback } from "../components/feedback";
import { Empty } from "../components/ui";

/** Free to type in; the value is clamped and saved when you leave the field. */
function NumberField({ label, hint, value, onChange, min = 0, suffix }: { label: string; hint?: string; value: number; onChange: (v: number) => void; min?: number; suffix: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = draft.trim() === "" ? value : Math.max(min, Math.round(Number(draft)) || 0);
    setDraft(String(n));
    if (n !== value) onChange(n);
  };
  // leaving Settings with a shortcut removes the field without a blur
  const last = useRef(commit);
  last.current = commit;
  useEffect(() => () => last.current(), []);

  return (
    <label className="field">
      <span className="field-text">
        <span>{label}</span>
        {hint && <span className="muted small">{hint}</span>}
      </span>
      <span className="field-input">
        <input type="number" min={min} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
        <span className="muted small">{suffix}</span>
      </span>
    </label>
  );
}

function Toggle({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <label className={`field ${disabled ? "field-off" : ""}`}>
      <span className="field-text">
        <span id={`${id}-l`}>{label}</span>
        {hint && (
          <span className="muted small" id={`${id}-h`}>
            {hint}
          </span>
        )}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-labelledby={`${id}-l`}
        aria-describedby={hint ? `${id}-h` : undefined}
        disabled={disabled}
        className={`switch ${value ? "on" : ""}`}
        onClick={() => onChange(!value)}
      >
        <i />
      </button>
    </label>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Ctrl+R", "Rescan"],
  ["Ctrl+F", "Search"],
  ["Ctrl+1…6", "Switch tab"],
  ["Ctrl+,", "Settings"],
  ["Backspace", "Up one folder in Explorer"],
  ["Esc", "Close settings or a dialog"],
  ["Shift+F10", "Actions for a file or folder"],
];

function About({
  info,
  update,
  updateCheck,
  onCheckUpdate,
}: {
  info: AppInfo | null;
  update: Release | null;
  updateCheck: "pending" | "ok" | "failed";
  onCheckUpdate: () => void;
}) {
  const fb = useFeedback();
  const open = (url: string) => api.openUrl(url).catch((e) => fb.error("Couldn't open your browser", e));
  return (
    <section>
      <h2 className="hud-label">About</h2>
      <div className="card about">
        <div className="about-block about-top">
          <div className="about-id">
            <span className="about-name">
              Sift <span className="mono">{info?.version ?? ""}</span>
            </span>
            {update ? (
              <span className="about-pill pill-update">v{update.version} available</span>
            ) : updateCheck === "ok" ? (
              <span className="about-pill">Up to date</span>
            ) : updateCheck === "failed" ? (
              <span className="about-pill pill-failed" title="Sift couldn't reach GitHub. Use Check for updates to try again.">
                Couldn't check
              </span>
            ) : null}
          </div>
          {update ? (
            <button className="btn btn-sm" onClick={() => open(update.url)}>
              Get v{update.version}
            </button>
          ) : (
            <button className="btn btn-ghost btn-sm" onClick={onCheckUpdate}>
              Check for updates
            </button>
          )}
          <div className="about-meta muted small">
            <span>{info?.os ?? "Windows"}</span>
            <span>MIT license</span>
            <button className="link" onClick={() => open(REPO)}>
              GitHub ↗
            </button>
            <button className="link" onClick={() => open(`${REPO}/releases`)}>
              Releases ↗
            </button>
          </div>
        </div>

        <div className="about-block">
          <h3 className="hud-label">Report a problem</h3>
          <p className="muted small">Opens a GitHub issue with your version filled in. Copy the diagnostics first and paste them in. They hold the end of Sift's log, never file contents.</p>
          <div className="about-actions">
            <button className="btn btn-sm" onClick={() => open(bugReportUrl(info))}>
              Report a bug
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={async () => {
                try {
                  await copyText(await api.diagnostics());
                  fb.toast({ text: "Diagnostics copied", detail: ["Paste them into the bug report"] });
                } catch (e) {
                  fb.error("Couldn't copy the diagnostics", e);
                }
              }}
            >
              Copy diagnostics
            </button>
            {info?.log_path && (
              <button className="btn btn-ghost btn-sm" onClick={() => api.reveal(info.log_path!).catch((e) => fb.error("Couldn't show the log file", e))}>
                Show log file
              </button>
            )}
          </div>
        </div>

        <div className="about-block">
          <h3 className="hud-label">Keyboard shortcuts</h3>
          <div className="shortcuts">
            {SHORTCUTS.map(([k, what]) => (
              <div key={k} className="shortcut">
                <span className="kbd">{k}</span>
                <span className="muted small">{what}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

export function SettingsView({
  settings,
  onSaved,
  hasPalette,
  info,
  update,
  updateCheck,
  onCheckUpdate,
}: {
  settings: Settings;
  onSaved: (s: Settings) => void;
  hasPalette: boolean;
  info: AppInfo | null;
  update: Release | null;
  updateCheck: "pending" | "ok" | "failed";
  onCheckUpdate: () => void;
}) {
  const fb = useFeedback();
  const [saved, setSaved] = useState(0);
  // Every change saves itself. Saves run one after another, each with all the
  // changes so far, so two quick ones can't overwrite each other.
  const latest = useRef(settings);
  latest.current = settings;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  function set<K extends keyof Settings>(k: K, v: Settings[K]) {
    const next = { ...latest.current, [k]: v };
    latest.current = next;
    onSaved(next);
    queue.current = queue.current.then(async () => {
      try {
        await api.saveSettings(next);
        setSaved((n) => n + 1);
      } catch (e) {
        fb.error("Couldn't save that setting", e);
        // show what is really in effect
        await api.settings().then(onSaved).catch(() => {});
      }
    });
  }
  const s = settings;
  const [bg, setBg] = useState<BackgroundStatus | null>(null);
  useEffect(() => {
    api.backgroundStatus().then(setBg).catch(() => {});
  }, [settings]);

  async function pickScanPath() {
    const dir = await open({ directory: true, multiple: false, title: "Folder or drive to scan in the background" });
    if (typeof dir === "string") set("scan_path", dir);
  }

  return (
    <div className="page settings">
      <p className="muted small">Changes are saved as you make them.</p>
      <span className="sr-only" role="status">
        {saved > 0 && <span key={saved}>Setting saved</span>}
      </span>
      <section>
        <h2 className="hud-label">Appearance</h2>
        <div className="card fields">
          <Toggle
            label="Match my rice palette"
            hint={
              hasPalette
                ? "Colours from your rice's palette.json, updated live when the wallpaper changes"
                : "No palette.json found, so Sift uses its own colours. It looks in RICE_HOME, .config\\rice in your user folder, next to a running rice.exe, and windows-rice\\rice in your user folder."
            }
            disabled={!hasPalette}
            value={s.rice_theme && hasPalette}
            onChange={(v) => set("rice_theme", v)}
          />
          <Toggle label="Custom title bar" hint="Off uses the standard Windows title bar" value={s.custom_titlebar} onChange={(v) => set("custom_titlebar", v)} />
        </div>
      </section>

      <section>
        <h2 className="hud-label">Background scan</h2>
        <p className="muted small">Sift starts with Windows, waits in the tray and rescans on a schedule. Closing the window keeps it in the tray; quit from the tray menu.</p>
        <div className="card fields">
          <Toggle
            label="Scan in the background"
            hint="Notifies you when there's enough that's safe to clear. Nothing is ever cleaned on its own."
            value={s.background_scan}
            onChange={(v) => set("background_scan", v)}
          />
          <NumberField label="Scan every" value={s.scan_every_days} min={1} onChange={(v) => set("scan_every_days", v)} suffix="days" />
          <NumberField label="Notify when safe-to-clear reaches" value={s.notify_gb} min={1} onChange={(v) => set("notify_gb", v)} suffix="GB" />
          <div className="field">
            <span className="field-text">
              <span>What to scan</span>
              <span className="muted small path">{s.scan_path || `${bg?.default_root ?? "C:\\"} (the Windows drive)`}</span>
            </span>
            <span className="field-input">
              {s.scan_path && (
                <button className="btn btn-ghost btn-sm" onClick={() => set("scan_path", "")}>
                  Reset
                </button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={pickScanPath}>
                Choose…
              </button>
            </span>
          </div>
          {bg && settings.background_scan && (
            <div className="field bg-status">
              <span className="field-text">
                <span>{bg.running ? "Scanning now…" : bg.last_run ? `Last: ${formatDate(bg.last_run, "weekdayTime")} · ${bytes(bg.last_safe)} safe on ${bg.last_root}` : "Not run yet"}</span>
                {bg.next_run && !bg.running && <span className="muted small">Next: {formatDate(bg.next_run, "weekdayTime")}</span>}
              </span>
              <button
                className="btn btn-ghost btn-sm"
                disabled={bg.running}
                onClick={async () => {
                  try {
                    await api.runBackgroundScan();
                    fb.toast({ text: "Background scan started", detail: ["You'll get a notification when it's done"] });
                    setBg({ ...bg, running: true });
                  } catch (e) {
                    fb.error("Couldn't start the background scan", e);
                  }
                }}
              >
                Scan now
              </button>
            </div>
          )}
        </div>
      </section>

      <section>
        <h2 className="hud-label">Trash</h2>
        <div className="card fields">
          <NumberField label="Empty the trash automatically after" hint="Checked when Sift starts. 0 means never." value={s.auto_purge_days} onChange={(v) => set("auto_purge_days", v)} suffix="days" />
        </div>
      </section>

      <section>
        <h2 className="hud-label">Suggestions</h2>
        <p className="muted small">These apply from the next scan.</p>
        <div className="card fields">
          <NumberField label="Hide suggestions smaller than" value={s.min_suggestion_mb} onChange={(v) => set("min_suggestion_mb", v)} suffix="MB" />
          <NumberField label="Flag large files untouched for" value={s.stale_days} min={1} onChange={(v) => set("stale_days", v)} suffix="days" />
          <NumberField label="Flag Downloads older than" value={s.downloads_days} min={1} onChange={(v) => set("downloads_days", v)} suffix="days" />
          <Toggle label="Find duplicate files" hint="Reads samples of every large file after the scan" value={s.find_duplicates} onChange={(v) => set("find_duplicates", v)} />
          <NumberField label="Only check duplicates of at least" value={s.duplicate_min_mb} min={1} onChange={(v) => set("duplicate_min_mb", v)} suffix="MB" />
        </div>
      </section>

      <section>
        <h2 className="hud-label">Ignored paths</h2>
        <p className="muted small">Never suggested, including everything inside. Add one with “Never suggest this” on any file or folder.</p>
        <div className="card list">
          {s.ignored.length === 0 && <Empty>Nothing ignored.</Empty>}
          {s.ignored.map((p) => (
            <div className="row ignored-row" key={p}>
              <span className="row-main path" title={p}>
                {p}
              </span>
              <button className="btn btn-ghost btn-sm" aria-label={`Remove ${p} from the ignored paths`} onClick={() => set("ignored", s.ignored.filter((x) => x !== p))}>
                Remove
              </button>
            </div>
          ))}
        </div>
      </section>

      <About info={info} update={update} updateCheck={updateCheck} onCheckUpdate={onCheckUpdate} />
    </div>
  );
}
