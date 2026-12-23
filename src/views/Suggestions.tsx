import { useEffect, useRef, useState } from "react";
import type { CleanResult, Safety, Suggestion } from "../api";
import { api } from "../api";
import { useFeedback } from "../components/feedback";
import { DoneGraphic } from "../components/graphics";
import { useIgnore } from "../components/ignore";
import { TrashNote } from "../components/TrashButton";
import { Empty, NoUndo, RevealButton, Rich, SafetyBadge, si } from "../components/ui";
import { basename, bytes, count, plural, shortTitle } from "../format";

const FILTERS: { key: "all" | Safety; label: string }[] = [
  { key: "all", label: "All" },
  { key: "Safe", label: "Safe" },
  { key: "Review", label: "Review" },
  { key: "TradeOff", label: "Trade-off" },
];

/** What happens when the suggestion is carried out. */
function ActionNote({ s, needsPick }: { s: Suggestion; needsPick: boolean }) {
  const a = s.action;
  switch (a.kind) {
    case "quarantine":
      return (
        <>
          {needsPick && <b>Tick the items to move. </b>}
          {a.contents ? "Moves what's inside to trash and keeps the folders. " : "Moves to trash. "}You can restore it from History.
        </>
      );
    case "command":
      return (
        <>
          Runs <code>{[a.program, ...a.args].join(" ")}</code>. This can't be undone.
        </>
      );
    case "open_settings":
      return <>Opens Windows Settings, where Windows deletes these for good.</>;
    case "manual":
      return <>Sift can't do this one for you. Follow the steps above.</>;
  }
}

/** Selection per suggestion: "all" covers items the UI wasn't sent too. */
type Sel = "all" | Set<string>;

export function Suggestions({
  suggestions: all,
  focus,
  onOpenDuplicates,
  onOpenHistory,
}: {
  suggestions: Suggestion[];
  /** Opened and scrolled to on arrival. */
  focus: string | null;
  onOpenDuplicates: () => void;
  onOpenHistory: () => void;
}) {
  const fb = useFeedback();
  const ignore = useIgnore();
  // "Leave" items (page file etc.) aren't actionable: shown apart as info.
  const suggestions = all.filter((s) => s.safety !== "Leave");
  const info = all.filter((s) => s.safety === "Leave");
  const [filter, setFilter] = useState<"all" | Safety>("all");
  const [open, setOpen] = useState<string | null>(focus);
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState("");
  /** Moved to trash since this page was opened, for the all-clear message. */
  const [moved, setMoved] = useState(0);
  // Safe suggestions start fully selected; everything else starts empty so
  // nothing that needs a look goes by accident.
  const [sel, setSel] = useState<Record<string, Sel>>({});
  const selOf = (s: Suggestion): Sel => sel[s.id] ?? (s.safety === "Safe" ? "all" : new Set());
  const shown = suggestions.filter((s) => filter === "all" || s.safety === filter);

  const focused = useRef<HTMLDivElement>(null);
  useEffect(() => {
    focused.current?.scrollIntoView({ block: "center" });
    focused.current?.querySelector<HTMLElement>(".row-btn")?.focus({ preventScroll: true });
  }, []);

  function picked(s: Suggestion): { n: number; size: number } {
    const v = selOf(s);
    if (v === "all") return { n: s.item_count, size: s.bytes };
    const items = s.items.filter((i) => v.has(i.path));
    return { n: items.length, size: items.reduce((a, i) => a + i.bytes, 0) };
  }

  const pathsOf = (s: Suggestion) => {
    const v = selOf(s);
    // only what is still listed: an item ignored after being ticked must not move
    return v === "all" ? null : s.items.filter((i) => v.has(i.path)).map((i) => i.path);
  };

  function forgetSelection(id: string) {
    setSel(({ [id]: _, ...rest }) => rest);
  }

  function toggle(s: Suggestion, path: string) {
    const v = selOf(s);
    const next = new Set(v === "all" ? s.items.map((i) => i.path) : v);
    next.has(path) ? next.delete(path) : next.add(path);
    setSel({ ...sel, [s.id]: next.size === s.item_count ? "all" : next });
  }

  async function run(s: Suggestion) {
    const a = s.action;
    const name = shortTitle(s.title);
    if (a.kind === "open_settings") {
      const ok = await fb.confirm({
        title: `Clear “${name}” in Windows Settings?`,
        body: (
          <>
            <p>
              <NoUndo /> Windows deletes these itself, so they don't go to Sift's trash and can't be restored.
            </p>
            <p className="muted">
              <Rich text={s.how} />
            </p>
          </>
        ),
        confirm: "Open Windows Settings",
        danger: true,
      });
      if (!ok) return;
      try {
        fb.report(await api.cleanSuggestion(s.id, null));
      } catch (e) {
        fb.error("Couldn't open Windows Settings", e);
      }
      return;
    }
    const p = picked(s);
    const isCmd = a.kind === "command";
    const ok = await fb.confirm(
      isCmd
        ? {
            title: `Clear “${name}”?`,
            body: (
              <>
                <p>
                  <NoUndo /> Sift runs this command. It deletes directly, so nothing goes to the trash.
                </p>
                <code className="cmd">{[a.program, ...a.args].join(" ")}</code>
                <p className="muted">
                  Clears up to {bytes(s.bytes)}. It can't be restored{s.id === "docker" ? "." : ", but the tool downloads whatever it needs again."}
                </p>
              </>
            ),
            // "Run docker system prune": the command without its flags
            confirm: `Run ${[a.program, ...a.args.filter((x) => !x.startsWith("-"))].join(" ")}`,
            danger: true,
          }
        : {
            title: `Move ${plural(p.n, "item")} to trash?`,
            body: (
              <>
                <p>
                  <b>{bytes(p.size)}</b> from “{name}”.
                </p>
                <p className="muted">
                  {a.kind === "quarantine" && a.contents ? "The folders themselves stay, and files in use are skipped. " : ""}
                  <TrashNote />
                </p>
              </>
            ),
            confirm: "Move to trash",
          },
    );
    if (!ok) return;
    setBusy(s.id);
    try {
      const r = await api.cleanSuggestion(s.id, pathsOf(s));
      fb.report(r);
      if (r.kind === "quarantine") setMoved((m) => m + r.bytes);
      forgetSelection(s.id);
    } catch (e) {
      fb.error(isCmd ? `Couldn't clear “${name}”` : `Couldn't move “${name}”`, e);
    } finally {
      setBusy(null);
    }
  }

  // everything Safe that goes to the trash, minus whatever the user unticked;
  // commands and Windows Settings can't be undone, so they stay one by one
  const safe = suggestions.filter((s) => s.safety === "Safe" && s.action.kind === "quarantine" && picked(s).n > 0);
  const safeBytes = safe.reduce((a, s) => a + picked(s).size, 0);

  async function runSafe() {
    const jobs = safe.map((s) => ({ id: s.id, name: shortTitle(s.title), paths: pathsOf(s), size: picked(s).size }));
    const ok = await fb.confirm({
      title: `Move ${bytes(safeBytes)} of safe items to trash?`,
      body: (
        <>
          <ul className="job-list">
            {jobs.map((j) => (
              <li key={j.id}>
                <span>{j.name}</span>
                <span className="num">{bytes(j.size)}</span>
              </li>
            ))}
          </ul>
          <p className="muted">
            Files in use are skipped. <TrashNote />
          </p>
        </>
      ),
      confirm: "Move to trash",
    });
    if (!ok) return;
    setBusy("safe");
    const total: CleanResult = { kind: "quarantine", batch_id: null, done: 0, bytes: 0, skipped: [], skipped_count: 0, exit_code: null, output: null };
    const batches: string[] = [];
    for (const [i, j] of jobs.entries()) {
      setStep(`Moving ${i + 1} of ${jobs.length}…`);
      try {
        const r = await api.cleanSuggestion(j.id, j.paths);
        total.done += r.done;
        total.bytes += r.bytes;
        total.skipped.push(...r.skipped);
        total.skipped_count += r.skipped_count;
        if (r.batch_id) batches.push(r.batch_id);
        forgetSelection(j.id);
      } catch (e) {
        // one group failing doesn't stop the others
        total.skipped.push({ path: j.name, reason: String(e) });
        total.skipped_count++;
      }
    }
    setMoved((m) => m + total.bytes);
    setBusy(null);
    fb.report(total, batches);
  }

  return (
    <div className="page">
      <div className="section-head">
        <div className="filters" role="group" aria-label="Filter by safety">
          {FILTERS.map((f) => {
            const n = f.key === "all" ? suggestions.length : suggestions.filter((s) => s.safety === f.key).length;
            return (
              <button key={f.key} className={`filter ${filter === f.key ? "on" : ""}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label}
                <span>{n}</span>
              </button>
            );
          })}
        </div>
        <span className="mono small muted grow">{bytes(shown.reduce((a, s) => a + s.bytes, 0))} in view</span>
        {(safe.length > 0 || busy === "safe") && (
          <button className="btn btn-ok" disabled={busy !== null} onClick={runSafe} title="Moves every Safe group to the trash. Anything that can't be undone is left out.">
            {busy === "safe" ? step : `Clean all safe · ${bytes(safeBytes)}`}
          </button>
        )}
      </div>

      {suggestions.length === 0 && moved > 0 ? (
        <Empty graphic={<DoneGraphic />}>
          All clear. {bytes(moved)} moved to trash. Empty it from History to free the space.
          <br />
          <button className="link" onClick={onOpenHistory}>
            Open History
          </button>
        </Empty>
      ) : shown.length === 0 ? (
        <Empty>{filter === "all" ? "Nothing to clear right now. Smaller finds are hidden; you can change the limit in Settings." : `No ${FILTERS.find((f) => f.key === filter)!.label} suggestions in this scan.`}</Empty>
      ) : (
        <div className="card sugg-table">
          <div className="thead">
            <span />
            <span className="hud-label">Target</span>
            <span className="hud-label">Safety</span>
            <span className="hud-label right">Size</span>
            <span />
          </div>
          <div className="stagger">
            {shown.map((s, i) => {
              const isOpen = open === s.id;
              const v = selOf(s);
              const p = picked(s);
              // duplicates are handled in their own view, where you pick the keeper
              const isDupes = s.id === "duplicates";
              const selectable = s.action.kind === "quarantine" && !isDupes;
              // with nothing ticked the button opens the item list instead of running
              const needsPick = selectable && p.n === 0;
              const listId = `sugg-${s.id}`;
              return (
                <div key={s.id} ref={s.id === focus ? focused : undefined} className={`sugg ${isOpen ? "open" : ""} ${s.permanent ? "permanent" : ""}`} style={si(i)}>
                  <div className="sugg-head" onClick={() => setOpen(isOpen ? null : s.id)}>
                    <span className="chev" aria-hidden>
                      ▸
                    </span>
                    <span className="sugg-title">
                      <span className="sugg-title-line">
                        <button className="row-btn" aria-expanded={isOpen} aria-controls={isOpen ? listId : undefined}>
                          {s.title}
                        </button>
                        {s.permanent && <NoUndo />}
                      </span>
                      <span className="sugg-how">
                        <Rich text={s.how} />
                      </span>
                    </span>
                    <SafetyBadge safety={s.safety} />
                    <span className="num big">{bytes(s.bytes)}</span>
                    <span className="sugg-act" onClick={(e) => e.stopPropagation()}>
                      {isDupes ? (
                        <button className="btn btn-ghost" onClick={onOpenDuplicates}>
                          Choose copies ▸
                        </button>
                      ) : s.action.kind === "manual" ? null : (
                        <button
                          className={`btn ${needsPick ? "btn-ghost" : s.permanent ? "btn-permanent" : s.safety === "Safe" ? "btn-ok-outline" : ""}`}
                          disabled={busy !== null}
                          onClick={(e) => {
                            if (!needsPick) return void run(s);
                            // already open: go to the list it's asking about
                            if (isOpen) e.currentTarget.closest(".sugg")?.querySelector<HTMLElement>(".items input")?.focus();
                            setOpen(s.id);
                          }}
                        >
                          {busy === s.id
                            ? "Working…"
                            : s.action.kind === "open_settings"
                              ? "Open Settings"
                              : s.action.kind === "command"
                                ? "Run command"
                                : needsPick
                                  ? "Choose items"
                                  : `Clean ${bytes(p.size)}`}
                        </button>
                      )}
                    </span>
                  </div>
                  {isOpen && (
                    <div id={listId}>
                      <div className={`sugg-meta ${s.permanent ? "tone-alert" : ""}`}>{isDupes ? "Choose which copy to keep on the Duplicates page." : <ActionNote s={s} needsPick={needsPick} />}</div>
                      <div className="items">
                        {selectable && s.items.length > 0 && (
                          <label className="select-all">
                            <input
                              type="checkbox"
                              checked={v === "all"}
                              ref={(el) => {
                                if (el) el.indeterminate = v !== "all" && v.size > 0;
                              }}
                              onChange={() => setSel({ ...sel, [s.id]: v === "all" ? new Set() : "all" })}
                            />
                            Select all {count(s.item_count)}
                          </label>
                        )}
                        {s.items.map((it) => (
                          <div className="row" key={it.path}>
                            {selectable ? (
                              <label className="row-main item-pick">
                                <input type="checkbox" checked={v === "all" || v.has(it.path)} onChange={() => toggle(s, it.path)} />
                                <span className="path" title={it.path}>
                                  {it.path}
                                </span>
                              </label>
                            ) : (
                              <span className="row-main path" title={it.path}>
                                {it.path}
                              </span>
                            )}
                            <span className="num">{bytes(it.bytes)}</span>
                            <RevealButton path={it.path} />
                            <button className="icon-btn" title="Never suggest this" aria-label={`Never suggest ${basename(it.path)}`} onClick={() => void ignore(it.path)}>
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                                <path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-3 3.9M6.6 6.6C3.9 8.4 2.5 12 2.5 12s3.5 7 9.5 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" />
                              </svg>
                            </button>
                          </div>
                        ))}
                        {s.item_count > s.items.length && (
                          <div className="row muted small">
                            + {count(s.item_count - s.items.length)} more, smaller{selectable ? ". “Select all” includes them." : ""}
                          </div>
                        )}
                        {s.items.length === 0 && <div className="row muted small">No individual paths for this one.</div>}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {info.length > 0 && filter === "all" && (
        <div className="info-strip">
          <span className="hud-label">Managed by Windows</span>
          {info.map((s) => (
            <span key={s.id} className="info-item" title={s.how}>
              {shortTitle(s.title)}
              <b>{bytes(s.bytes)}</b>
            </span>
          ))}
          <span className="small muted">Listed so you know where the space went. There's nothing to do.</span>
        </div>
      )}
    </div>
  );
}
