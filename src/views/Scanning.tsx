import { useEffect, useRef, useState } from "react";
import type { ScanProgress } from "../api";
import { ScanGraphic } from "../components/graphics";
import { bytes, clock, count } from "../format";

/** `used`: bytes in use on the drive, when a whole drive is being scanned. */
export function Scanning({ root, used, progress, onCancel }: { root: string; used: number | null; progress: ScanProgress | null; onCancel: () => void }) {
  const started = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  const secs = Math.max(0.001, (now - started.current) / 1000);
  const files = progress?.files ?? 0;
  const analyzing = progress?.phase === "analyzing";
  // folders Sift can't read never get counted, so this is only ever an estimate
  const done = used ? Math.min(99, Math.round(((progress?.bytes ?? 0) / used) * 100)) : null;

  return (
    <div className="scanning view">
      <ScanGraphic />
      <span className="hud-label">
        {analyzing ? "Analyzing" : "Scanning"} <span className="blink">_</span>
      </span>
      <h1 className="scan-title">{analyzing ? "Working out suggestions…" : root}</h1>
      {done !== null && !analyzing && (
        <div className="scan-progress">
          <div className="bar" role="progressbar" aria-label="Scan progress, estimated" aria-valuenow={done} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${done}%` }} />
          </div>
          <span className="mono small muted">About {done}%</span>
        </div>
      )}
      <div className="scan-nums">
        <div>
          <span className="hud-label">Files</span>
          <b>{count(files)}</b>
        </div>
        <div>
          <span className="hud-label">Counted</span>
          <b>{bytes(progress?.bytes ?? 0)}</b>
        </div>
        <div>
          <span className="hud-label">Files / s</span>
          <b>{count(Math.round(files / secs))}</b>
        </div>
        <div>
          <span className="hud-label">Elapsed</span>
          <b>{clock(secs)}</b>
        </div>
      </div>
      <div className="scan-path" title={progress?.current}>
        {analyzing ? "Checking caches and comparing large files for duplicates" : progress?.current || "…"}
      </div>
      {!analyzing && (
        <button className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
