import { useEffect } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { LoadError, Loading, Meter, si, useLoad } from "../components/ui";
import { Logo } from "../components/Logo";
import { bytes, pct } from "../format";

export function Home({ onScan, error, admin, onAdmin }: { onScan: (path: string) => void; error: string | null; admin: boolean; onAdmin: () => void }) {
  const drives = useLoad(api.listDrives);

  useEffect(() => {
    // dev/test hook: VITE_SIFT_AUTOSCAN=<folder> scans on launch
    const auto = import.meta.env.VITE_SIFT_AUTOSCAN as string | undefined;
    if (auto && !sessionStorage.getItem("sift-autoscanned")) {
      sessionStorage.setItem("sift-autoscanned", "1");
      onScan(auto);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function pickFolder() {
    const dir = await open({ directory: true, multiple: false, title: "Choose a folder to scan" });
    if (typeof dir === "string") onScan(dir);
  }

  return (
    <div className="home view">
      <header className="home-hero">
        <Logo size={72} />
        <div className="home-head">
          <h1>What's filling your drive?</h1>
          <p className="muted">Sift scans a drive, shows where the space went, and suggests what's safe to clear. Nothing is removed without your say-so.</p>
        </div>
      </header>

      {error && (
        <div className="notice notice-alert" role="alert">
          {error}
        </div>
      )}

      {drives.error ? (
        <LoadError what="Couldn't list your drives" error={drives.error} retry={drives.retry} />
      ) : !drives.data ? (
        <Loading rows={2} tall />
      ) : (
        <div className="drive-grid stagger">
          {drives.data.map((d, i) => {
            const used = d.total - d.free;
            const p = pct(used, d.total);
            return (
              <button key={d.path} className="drive-card" style={si(i)} onClick={() => onScan(d.path)}>
                <span className="drive-top">
                  <span className="drive-letter">{d.path}</span>
                  <span className="muted small">{d.name || "Local disk"}</span>
                </span>
                <Meter total={d.total} parts={[[used, "var(--meter)"]]} segments={30} delay={14} />
                <span className="drive-nums">
                  <span className={p > 90 ? "tone-alert" : ""}>
                    <b>{bytes(d.free)}</b> free
                  </span>
                  <span className="muted">
                    {p.toFixed(0)}% of {bytes(d.total)}
                  </span>
                </span>
                <span className="drive-cta">
                  Scan <span aria-hidden>▸</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="home-more">
        <button className="btn btn-ghost" onClick={pickFolder}>
          Scan a folder…
        </button>
        <span className="muted small">Faster than a whole drive, for example just your user folder.</span>
      </div>

      {!admin && (
        <p className="muted small hint">
          System folders are skipped without admin rights.{" "}
          <button className="link" onClick={onAdmin}>
            Restart as admin
          </button>
        </p>
      )}
    </div>
  );
}
