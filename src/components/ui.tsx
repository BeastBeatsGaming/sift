import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, SAFETY_LABEL, type Safety } from "../api";
import { bytes } from "../format";
import { describeError } from "../errors";
import { useFeedback } from "./feedback";
import { EmptyGraphic } from "./graphics";

const SAFETY_HINT: Record<Safety, string> = {
  Safe: "Rebuilt or downloaded again automatically",
  Review: "Check what's in it before moving it",
  TradeOff: "Frees space but costs something, like a feature or a long re-download",
  Leave: "Managed by Windows",
};

export function SafetyBadge({ safety }: { safety: Safety }) {
  return (
    <span className={`badge badge-${safety}`} title={SAFETY_HINT[safety]}>
      {SAFETY_LABEL[safety]}
    </span>
  );
}

/** Loud, filled flag for actions Sift can't undo. Filled (not outlined like
 *  the safety badges) so it reads as a different kind of warning. */
export function NoUndo({ title = "This can't be undone. It doesn't go through Sift's trash." }: { title?: string }) {
  return (
    <span className="no-undo" title={title}>
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="square" aria-hidden>
        <path d="M12 3L2 21h20zM12 10v5M12 18v.5" />
      </svg>
      No undo
    </span>
  );
}

export function Bar({ value, tone = "accent" }: { value: number; tone?: string }) {
  return (
    <div className="bar">
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: `var(--${tone})` }} />
    </div>
  );
}

export function RevealButton({ path }: { path: string }) {
  const fb = useFeedback();
  return (
    <button
      className="icon-btn"
      title="Show in Explorer"
      aria-label="Show in Explorer"
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        api.reveal(path).catch((x) => fb.error("Couldn't open Explorer", x));
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden>
        <path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" />
      </svg>
    </button>
  );
}

/** Text from the rules, where `backticks` mark commands. */
export function Rich({ text }: { text: string }) {
  return <>{text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</>;
}

/** Fetch on mount and whenever `version` changes, with a retry. Data already
 *  on screen stays there while it reloads. */
export function useLoad<T>(load: () => Promise<T>, version: unknown = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const fn = useRef(load);
  fn.current = load;
  useEffect(() => {
    let live = true;
    fn.current().then(
      (d) => live && (setData(d), setError(null)),
      (e) => live && setError(e ?? "Unknown error"),
    );
    return () => {
      live = false;
    };
  }, [version, tries]);
  const retry = useCallback(() => (setError(null), setTries((n) => n + 1)), []);
  return { data, setData, error, retry };
}

/** A failed load: what happened, and a way to try again. */
export function LoadError({ what, error, retry }: { what: string; error: unknown; retry: () => void }) {
  const { text, detail } = describeError(what, error);
  return (
    <div className="notice notice-alert notice-row" role="alert">
      <span className="grow">
        {text}
        {detail && <span className="mono small notice-detail">{detail.join(" ")}</span>}
      </span>
      <button className="btn btn-ghost btn-sm" onClick={retry}>
        Retry
      </button>
    </div>
  );
}

/** Placeholder rows shaped like the list that's coming, so nothing jumps. */
export function Loading({ rows = 6, tall = false }: { rows?: number; tall?: boolean }) {
  return (
    <div className="card list loading" role="status">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div className={`row ${tall ? "tall" : ""}`} key={i} aria-hidden>
          <i className="sk" style={{ width: `${68 - ((i * 17) % 40)}%` }} />
          <i className="sk" />
        </div>
      ))}
    </div>
  );
}

export function Empty({ children, graphic = <EmptyGraphic /> }: { children: ReactNode; graphic?: ReactNode }) {
  return (
    <div className="empty">
      {graphic}
      <span>{children}</span>
    </div>
  );
}

/** Stagger index for `.stagger` children. */
export const si = (i: number) => ({ "--i": i }) as CSSProperties;

/** Animates a number from its previous value (odometer-style count-up). */
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useCountUp(target: number, ms = 650): number {
  const [v, setV] = useState(target);
  const from = useRef(0);
  useEffect(() => {
    if (calm()) {
      from.current = target;
      return setV(target);
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      setV(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick);
      else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      from.current = target;
    };
  }, [target, ms]);
  return v;
}

/** Byte count that counts up, with the unit set smaller. */
export function Bytes({ n, unitClass = "unit" }: { n: number; unitClass?: string }) {
  const v = useCountUp(n);
  const s = bytes(Math.max(0, Math.round(v)));
  const i = s.lastIndexOf(" ");
  return (
    <>
      {s.slice(0, i)}
      <span className={unitClass}>{s.slice(i + 1)}</span>
    </>
  );
}

/** Segmented HUD meter. `parts` are [value, css colour]; the rest is empty. */
export function Meter({ parts, total, segments = 60, delay = 10 }: { parts: [number, string][]; total: number; segments?: number; delay?: number }) {
  const cells: string[] = [];
  let acc = 0;
  for (const [v, c] of parts) {
    const end = Math.round(((acc + v) / Math.max(1, total)) * segments);
    while (cells.length < Math.min(segments, end)) cells.push(c);
    acc += v;
  }
  while (cells.length < segments) cells.push("var(--line-soft)");
  return (
    <div className="meter" aria-hidden>
      {cells.map((c, i) => (
        <i key={i} style={{ background: c, animationDelay: `${i * delay}ms` }} />
      ))}
    </div>
  );
}
