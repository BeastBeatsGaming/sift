import { useEffect, useState } from "react";
import { api, type BackgroundStatus, type Suggestion, type Summary } from "../api";
import { Bar, Bytes, Meter, NoUndo, SafetyBadge, si } from "../components/ui";
import { bytes, count, formatDate, pct, plural, shortTitle, since } from "../format";
import type { FreedSummary } from "../freed";

export function Overview({
  summary,
  suggestions,
  freed,
  inTrash,
  background,
  openSettings,
  goSuggestions,
  admin,
  onAdmin,
}: {
  summary: Summary;
  suggestions: Suggestion[];
  freed: FreedSummary;
  inTrash: number;
  background: boolean;
  openSettings: () => void;
  /** With an id, that suggestion is opened and scrolled to. */
  goSuggestions: (id?: string) => void;
  admin: boolean;
  onAdmin: () => void;
}) {
  const actionable = suggestions.filter((s) => s.safety !== "Leave").sort((a, b) => b.bytes - a.bytes);
  const info = suggestions.filter((s) => s.safety === "Leave");
  const safe = actionable.filter((s) => s.safety === "Safe").reduce((a, s) => a + s.bytes, 0);
  const review = actionable.filter((s) => s.safety === "Review" || s.safety === "TradeOff").reduce((a, s) => a + s.bytes, 0);
  const st = summary.stats;
  const maxCat = summary.categories[0]?.[1] ?? 1;
  const hasDisk = summary.disk_total != null && summary.disk_free != null;
  const total = summary.disk_total ?? summary.total;
  const used = hasDisk ? total - summary.disk_free! : summary.total;
  const otherUsed = Math.max(0, used - safe);
  const maxMonth = Math.max(1, ...freed.months.map((m) => m.bytes));

  const [bg, setBg] = useState<BackgroundStatus | null>(null);
  useEffect(() => {
    if (background) api.backgroundStatus().then(setBg).catch(() => {});
  }, [background]);

  return (
    <div className="page">
      <div className="ov-title">
        <h1 className="page-title">
          {summary.root_path}
          {summary.scanned_at > 0 && <span className="muted"> scanned {since(summary.scanned_at)}</span>}
        </h1>
        <span className="muted small">
          {plural(st.files, "file")} in {(st.elapsed_ms / 1000).toFixed(1)} s
        </span>
      </div>

      <section className="card hero sweep">
        <div className="hero-top">
          <div className="readout">
            <span className="hud-label">Safe to clear</span>
            <b className="xl tone-ok">
              <Bytes n={safe} />
            </b>
          </div>
          <div className="hero-side">
            <div className="readout hero-stat">
              <span className="hud-label">Needs a look</span>
              <b className="lg tone-warn">
                <Bytes n={review} />
              </b>
              <span className="small muted">on top of the safe amount</span>
            </div>
            {hasDisk && (
              <div className="readout hero-stat">
                <span className="hud-label">Drive free</span>
                <b className="lg">
                  <Bytes n={summary.disk_free!} />
                </b>
                <span className="small muted">of {bytes(total)}</span>
              </div>
            )}
            <button className="btn btn-lg" onClick={() => goSuggestions()} disabled={actionable.length === 0}>
              Review &amp; clean ▸
            </button>
          </div>
        </div>
        <div className="meter-line" title={hasDisk ? `${bytes(used)} used of ${bytes(total)}` : `${bytes(used)} scanned`}>
          <span>0</span>
          <Meter
            total={total}
            parts={[
              [otherUsed, "var(--meter)"],
              [safe, "var(--ok)"],
            ]}
          />
          <span>{bytes(total)}</span>
        </div>
        <div className="legend">
          <span>
            <i className="sw sw-used" /> Other used {bytes(otherUsed)}
          </span>
          <span>
            <i className="sw sw-regen" /> Safe to clear {bytes(safe)}
          </span>
          {hasDisk && (
            <span>
              <i className="sw sw-free" /> Free {bytes(summary.disk_free!)}
            </span>
          )}
        </div>
      </section>

      {(st.errors > 0 || st.cloud_skipped > 0) && (
        <div className="notice notes">
          <span className="hud-label">Scan notes</span>
          {st.errors > 0 && (
            <span>
              {plural(st.errors, "item")} couldn't be read{admin ? ": in use, or protected by Windows." : ". Run Sift as administrator to include them. "}
              {!admin && (
                <button className="link" onClick={onAdmin}>
                  Restart as admin
                </button>
              )}
            </span>
          )}
          {st.cloud_skipped > 0 && <span>{plural(st.cloud_skipped, "OneDrive online-only file")} skipped. They don't use space on this PC.</span>}
        </div>
      )}

      <div className="ov-grid">
        <section className="card span-7 targets">
          <div className="panel-head">
            <h2 className="hud-label">Top targets</h2>
            {actionable.length > 0 && (
              <button className="link" onClick={() => goSuggestions()}>
                See all {count(actionable.length)}
              </button>
            )}
          </div>
          {actionable.length === 0 ? (
            <p className="targets-empty muted">Nothing to clear on {summary.root_path} right now.</p>
          ) : (
            <div className="list stagger">
              {actionable.slice(0, 7).map((s, i) => (
                <div className="row clickable" key={s.id} style={si(i)} onClick={() => goSuggestions(s.id)}>
                  <span className="target-title">
                    <button className="row-btn" title={s.title}>
                      {s.title}
                    </button>
                    {s.permanent && <NoUndo />}
                  </span>
                  <SafetyBadge safety={s.safety} />
                  <span className="num">{bytes(s.bytes)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <div className="span-5 col-stack">
          <section className="card side-card">
            <div className="panel-head">
              <h2 className="hud-label">Freed / month</h2>
              <span className="mono small tone-accent2">{bytes(freed.total)} total</span>
            </div>
            <div className="side-body">
              {freed.total === 0 ? (
                <span className="muted small">Nothing freed yet. Space counts here once the trash is emptied.</span>
              ) : (
                freed.months.map((m, i) => (
                  <div key={m.key} className={`month-row ${i === freed.months.length - 1 ? "now" : ""}`}>
                    <span className="muted">{m.label}</span>
                    <span className="bar">
                      <i style={{ width: `${(m.bytes / maxMonth) * 100}%`, animationDelay: `${i * 50}ms` }} />
                    </span>
                    <span className={`num ${m.bytes ? "" : "muted"}`}>{m.bytes ? bytes(m.bytes) : "—"}</span>
                  </div>
                ))
              )}
              {inTrash > 0 && <span className="small muted">{bytes(inTrash)} waiting in trash</span>}
            </div>
          </section>

          <section className="card watch">
            <div className="readout">
              <h2 className="hud-label">Background scan</h2>
              {background ? (
                <span>{bg?.running ? "Scanning now" : bg?.next_run ? `Next scan ${formatDate(bg.next_run, "weekdayTime")}` : "Waiting for the first scan"}</span>
              ) : (
                <span className="muted">Off</span>
              )}
            </div>
            {background ? (
              <span className="badge badge-Safe">On</span>
            ) : (
              <button className="btn btn-ghost btn-sm" onClick={openSettings}>
                Set up
              </button>
            )}
          </section>

          {info.length > 0 && (
            <section className="card side-card">
              <div className="panel-head">
                <h2 className="hud-label">Managed by Windows</h2>
              </div>
              <div className="list">
                {info.map((s) => (
                  <div key={s.id} className="row" title={s.how}>
                    <span>{shortTitle(s.title)}</span>
                    <span className="num">{bytes(s.bytes)}</span>
                  </div>
                ))}
              </div>
              <span className="small muted side-foot">Listed so you know where the space went. There's nothing to do.</span>
            </section>
          )}
        </div>

        <section className="card span-12">
          <div className="panel-head">
            <h2 className="hud-label">By file type</h2>
          </div>
          <div className="list cat-list stagger">
            {summary.categories.map(([cat, b], i) => (
              <div className="row" key={cat} style={si(i)}>
                <span>{cat}</span>
                <Bar value={pct(b, maxCat)} />
                <span className="num">{bytes(b)}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
