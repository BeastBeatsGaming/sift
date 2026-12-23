import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { api, type CleanResult } from "../api";
import { describeError } from "../errors";
import { bytes, count, plural } from "../format";

// ---------------------------------------------------------------- confirm

export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirm: string;
  /** Can't be undone: focus starts on Cancel, so a stray Enter does nothing. */
  danger?: boolean;
}

// ------------------------------------------------------------------ toast

interface Toast {
  id: number;
  text: string;
  detail?: string[];
  undo?: () => void | Promise<void>;
  /** Trash batches `undo` restores; the toast goes once they're deleted. */
  batches?: string[];
  tone?: "ok" | "warn" | "alert";
}

interface Feedback {
  confirm: (o: ConfirmOptions) => Promise<boolean>;
  toast: (t: Omit<Toast, "id">) => void;
  /** Say what failed, why, and what to do next. */
  error: (what: string, e: unknown) => void;
  /** Turn a cleanup result into a toast (with Undo when possible). A cleanup
   *  made of several batches passes their ids. */
  report: (r: CleanResult, batches?: string[]) => void;
}

const Ctx = createContext<Feedback | null>(null);
export const useFeedback = () => useContext(Ctx)!;

const SHOW_MS = 7_000;
/** Undo is the safety net after a move, so it stays much longer. */
const SHOW_UNDO_MS = 30_000;
const MAX_TOASTS = 3;

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setDialog({ ...o, resolve })), []);
  const closeDialog = useCallback(
    (v: boolean) => {
      dialog?.resolve(v);
      setDialog(null);
    },
    [dialog],
  );

  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);

  const toast = useCallback((t: Omit<Toast, "id">) => {
    const id = nextId.current++;
    setToasts((ts) => {
      const next = [...ts, { ...t, id }];
      while (next.length > MAX_TOASTS) {
        // plain messages make room before anything that can still be undone
        const i = next.findIndex((x) => !x.undo && x.id !== id);
        next.splice(Math.max(0, i), 1);
      }
      return next;
    });
  }, []);

  const error = useCallback((what: string, e: unknown) => toast({ ...describeError(what, e), tone: "alert" }), [toast]);

  const report = useCallback(
    (r: CleanResult, batches?: string[]) => {
      const detail = r.skipped.slice(0, 4).map((s) => `${s.reason}: ${s.path}`);
      if (r.skipped_count > 4) detail.push(`+ ${count(r.skipped_count - 4)} more skipped`);
      const skippedNote = r.skipped_count ? ` · ${count(r.skipped_count)} skipped` : "";
      const tone = r.skipped_count ? "warn" : "ok";
      switch (r.kind) {
        case "quarantine": {
          if (r.done === 0) return toast({ text: `Nothing moved${skippedNote}`, detail, tone: "warn" });
          const ids = batches ?? (r.batch_id ? [r.batch_id] : []);
          return toast({
            text: `Moved ${plural(r.done, "item")} to trash · ${bytes(r.bytes)}${skippedNote}`,
            detail,
            batches: ids,
            undo: ids.length ? () => restore(ids) : undefined,
            tone,
          });
        }
        case "command":
          return toast({
            text: r.exit_code === 0 ? `Done. Freed ${bytes(r.bytes)}` : `The command failed (exit code ${r.exit_code ?? "unknown"}). Its output is in History.`,
            detail: r.output ? [r.output.split("\n").slice(-3).join("\n")] : undefined,
            tone: r.exit_code === 0 ? "ok" : "alert",
          });
        case "restore":
          return toast({ text: `Restored ${plural(r.done, "item")}${skippedNote}`, detail, tone });
        case "purge":
          // deleted batches can't be restored any more: drop their Undo
          setToasts((ts) => ts.filter((t) => !t.batches?.length || (r.batch_id !== null && !t.batches.includes(r.batch_id))));
          return toast({ text: `Deleted ${plural(r.done, "item")} permanently · freed ${bytes(r.bytes)}${skippedNote}`, detail, tone });
        case "settings":
          return toast({ text: "Opened Windows Settings" });
      }

      async function restore(ids: string[]) {
        const total: CleanResult = { ...r, kind: "restore", batch_id: null, done: 0, bytes: 0, skipped: [], skipped_count: 0 };
        for (const id of ids) {
          try {
            const o = await api.restoreBatch(id);
            total.done += o.done;
            total.bytes += o.bytes;
            total.skipped.push(...o.skipped);
            total.skipped_count += o.skipped_count;
          } catch (e) {
            error("Couldn't restore everything", e);
          }
        }
        if (total.done || total.skipped_count) report(total);
      }
    },
    [toast, error],
  );

  const value = useMemo(() => ({ confirm, toast, error, report }), [confirm, toast, error, report]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {dialog && <ConfirmDialog {...dialog} close={closeDialog} />}
      <div className="toasts" role="status" aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <ToastCard key={t.id} toast={t} dismiss={dismiss} />
        ))}
      </div>
    </Ctx.Provider>
  );
}

function ToastCard({ toast: t, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  // the clock stops while the pointer or the keyboard is on the toast
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const left = useRef(t.undo ? SHOW_UNDO_MS : SHOW_MS);
  const held = hover || focus;
  useEffect(() => {
    if (held) return;
    const start = performance.now();
    const timer = setTimeout(() => dismiss(t.id), left.current);
    return () => {
      clearTimeout(timer);
      // leave a moment to react after moving away
      left.current = Math.max(2_000, left.current - (performance.now() - start));
    };
  }, [held, t.id, dismiss]);

  return (
    <div
      className={`toast toast-${t.tone ?? "ok"}`}
      role={t.tone === "alert" ? "alert" : undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setFocus(false)}
    >
      <div className="toast-main">
        <span>{t.text}</span>
        {t.undo && (
          <button
            className="link"
            onClick={() => {
              dismiss(t.id);
              void t.undo!();
            }}
          >
            Undo
          </button>
        )}
        <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">
          ×
        </button>
      </div>
      {t.detail?.map((d, i) => (
        <div key={i} className="toast-detail">
          {d}
        </div>
      ))}
    </div>
  );
}

function ConfirmDialog({ title, body, confirm, danger, close }: ConfirmOptions & { close: (v: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    (danger ? cancel : go).current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  function trap(e: ReactKeyboardEvent) {
    if (e.key !== "Tab" || !box.current) return;
    const all = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled)")];
    const first = all[0];
    const last = all[all.length - 1];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === box.current : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }

  return (
    <div className="modal-back" onClick={() => close(false)}>
      <div
        ref={box}
        className={`modal ${danger ? "modal-danger" : ""}`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trap}
        role="dialog"
        aria-modal
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-b`}
        tabIndex={-1}
      >
        <h2 className="modal-title" id={`${id}-t`}>
          {title}
        </h2>
        <div className="modal-body" id={`${id}-b`}>
          {body}
        </div>
        <div className="modal-actions">
          <button ref={cancel} className="btn btn-ghost" onClick={() => close(false)}>
            Cancel
          </button>
          <button ref={go} className={`btn ${danger ? "btn-permanent" : ""}`} onClick={() => close(true)}>
            {confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
