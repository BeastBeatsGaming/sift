import { useState } from "react";
import { api, type BatchView, type CleanResult, type EntryState } from "../api";
import { useFeedback } from "../components/feedback";
import { Bytes, Empty, LoadError, Loading, NoUndo, si, useLoad } from "../components/ui";
import { bytes, count, formatDate, plural } from "../format";
import { summarizeFreed } from "../freed";

const ENTRY_LABEL: Record<EntryState, string> = { pending: "Moving", in_trash: "In trash", restored: "Restored", purged: "Deleted" };

const failed = (b: BatchView) => b.kind === "command" && b.exit_code !== 0;

function status(b: BatchView): { text: string; tone: string } {
  if (b.kind === "command") return failed(b) ? { text: "Failed", tone: "alert" } : { text: "Ran", tone: "ok" };
  if (b.in_trash > 0) return { text: "In trash", tone: "warn" };
  if (b.restored === b.entry_count) return { text: "Restored", tone: "accent2" };
  if (b.purged === b.entry_count) return { text: "Deleted", tone: "muted" };
  return { text: "Partly restored", tone: "accent2" };
}

export function History({ version }: { version: number }) {
  const fb = useFeedback();
  const { data: h, setData: setH, error, retry } = useLoad(api.history, version);
  // failed commands start open; anything the user toggled wins
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

  async function act(key: string, what: string, f: () => Promise<CleanResult>) {
    setBusy(key);
    try {
      fb.report(await f());
    } catch (e) {
      fb.error(what, e);
    } finally {
      setBusy(null);
    }
  }

  async function purge(b: BatchView) {
    const ok = await fb.confirm({
      title: `Delete “${b.label}” permanently?`,
      body: (
        <p>
          <NoUndo /> This frees {bytes(b.in_trash)}. The items can't be restored afterwards.
        </p>
      ),
      confirm: "Delete permanently",
      danger: true,
    });
    if (ok) act(b.id, `Couldn't delete “${b.label}”`, () => api.purgeBatch(b.id));
  }

  async function emptyAll() {
    const ok = await fb.confirm({
      title: "Empty the trash?",
      body: (
        <p>
          <NoUndo /> This deletes everything in Sift's trash and frees {bytes(h!.in_trash)}. Nothing in it can be restored afterwards.
        </p>
      ),
      confirm: "Delete permanently",
      danger: true,
    });
    if (ok) act("all", "Couldn't empty the trash", () => api.emptyTrash());
  }

  if (error) return <LoadError what="Couldn't load your history" error={error} retry={retry} />;
  if (!h) return <Loading rows={5} tall />;
  const f = summarizeFreed(h);
  const maxMonth = Math.max(1, ...f.months.map((m) => m.bytes));
  const hasMonths = f.months.some((m) => m.bytes > 0);

  return (
    <div className="page">
      {h.notice && (
        <div className="notice notice-alert notice-row">
          <span className="grow">{h.notice}</span>
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              api.dismissHistoryNotice().then(() => setH({ ...h, notice: null })).catch((e) => fb.error("Couldn't dismiss this", e));
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      <section className="card hist-summary">
        <div className="hist-readouts">
          <div className="readout">
            <span className="hud-label">Freed with Sift</span>
            <b className="lg tone-accent2">
              <Bytes n={f.total} />
            </b>
          </div>
          <div className="readout">
            <span className="hud-label">This month</span>
            <b className="lg">
              <Bytes n={f.thisMonth} />
            </b>
          </div>
          <div className="readout">
            <span className="hud-label">Cleanups</span>
            <b className="lg">{count(f.cleanups)}</b>
          </div>
          <div className="readout">
            <span className="hud-label">Waiting in trash</span>
            <b className={`lg ${h.in_trash > 0 ? "tone-warn" : ""}`}>
              <Bytes n={h.in_trash} />
            </b>
          </div>
          <div className="hist-empty">
            {h.in_trash > 0 && (
              <button className="btn btn-permanent" disabled={busy === "all"} onClick={emptyAll}>
                {busy === "all" ? "Emptying…" : "Empty trash"}
              </button>
            )}
            <span className="small muted">{h.auto_purge_days > 0 ? `Empties itself after ${plural(h.auto_purge_days, "day")}` : "Never emptied automatically"}</span>
          </div>
        </div>
        {hasMonths && (
          <div className="month-chart" role="img" aria-label={`Freed per month: ${f.months.map((m) => `${m.label} ${m.bytes ? bytes(m.bytes) : "nothing"}`).join(", ")}`}>
            {f.months.map((m, i) => (
              <div key={m.key} className={`month-col ${i === f.months.length - 1 ? "now" : ""}`}>
                <div className="month-track">
                  <i style={{ height: m.bytes ? `${Math.max(4, (m.bytes / maxMonth) * 100)}%` : 0, animationDelay: `${i * 50}ms` }} />
                </div>
                <span className="month-label">{m.label}</span>
                <span className={`month-value ${m.bytes ? "" : "muted"}`}>{m.bytes ? bytes(m.bytes) : "—"}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {h.batches.length === 0 ? (
        <Empty>Nothing cleaned yet. Anything you move or run from the other tabs is listed here, so you can restore it.</Empty>
      ) : (
        <section className="card history">
          <div className="hist-row hist-head">
            <span />
            <span className="hud-label">Cleanup</span>
            <span className="hud-label">When</span>
            <span className="hud-label">Status</span>
            <span className="hud-label right">Size</span>
            <span />
          </div>
          <div className="stagger">
            {h.batches.map((b, i) => {
              const st = status(b);
              const isOpen = toggled[b.id] ?? failed(b);
              return (
                <div key={b.id} className={`hist ${isOpen ? "open" : ""} ${failed(b) ? "failed" : ""}`} style={si(i)}>
                  <div className="hist-row" onClick={() => setToggled({ ...toggled, [b.id]: !isOpen })}>
                    <span className="chev" aria-hidden>
                      ▸
                    </span>
                    <span className="hist-main">
                      <button className="row-btn" aria-expanded={isOpen} aria-controls={isOpen ? `hist-${b.id}` : undefined}>
                        {b.label}
                      </button>
                      <span className={`muted small ${b.kind === "command" ? "mono" : ""}`}>{b.kind === "command" ? b.command : plural(b.entry_count, "item")}</span>
                    </span>
                    <span className="mono small muted">{formatDate(b.created, "dayTime")}</span>
                    <span className={`hist-status tone-${st.tone}`}>{st.text}</span>
                    <span className="num">{bytes(b.total)}</span>
                    <span className="hist-actions" onClick={(e) => e.stopPropagation()}>
                      {b.in_trash > 0 && (
                        <>
                          <button className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => act(b.id, `Couldn't restore “${b.label}”`, () => api.restoreBatch(b.id))}>
                            Restore
                          </button>
                          <button className="btn btn-permanent btn-sm" disabled={busy !== null} onClick={() => purge(b)} aria-label={`Delete “${b.label}” permanently`} title="Delete permanently">
                            Delete
                          </button>
                        </>
                      )}
                    </span>
                  </div>
                  {isOpen && (
                    <div className="hist-detail" id={`hist-${b.id}`}>
                      {b.kind === "command" ? (
                        <pre className="cmd-out">{b.output || "(no output)"}</pre>
                      ) : (
                        <>
                          {b.entries.map((e) => (
                            <div key={e.original} className="hist-entry">
                              <span className="path" title={e.original}>
                                {e.original}
                              </span>
                              <span className="hist-state muted">{ENTRY_LABEL[e.state]}</span>
                              <span className="num small">{bytes(e.bytes)}</span>
                            </div>
                          ))}
                          {b.entry_count > b.entries.length && <div className="muted small">+ {count(b.entry_count - b.entries.length)} more</div>}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
