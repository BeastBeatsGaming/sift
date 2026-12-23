import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

export interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
}

type Open = (e: ReactMouseEvent, items: (MenuItem | null | false)[]) => void;

const Ctx = createContext<Open>(() => {});
/** Row menu: `onContextMenu={(e) => menu(e, [...items])}`. Works for a right
 *  click, the Menu key / Shift+F10 on a focused row, and a "more" button. */
export const useContextMenu = () => useContext(Ctx);

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [m, setM] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const open: Open = useCallback((e, items) => {
    e.preventDefault();
    e.stopPropagation();
    const list = items.filter(Boolean) as MenuItem[];
    if (!list.length) return;
    const row = e.currentTarget as HTMLElement;
    const active = document.activeElement as HTMLElement | null;
    opener.current = active && row.contains(active) ? active : row.matches("button") ? row : row.querySelector<HTMLElement>("button, input");
    // opened from the keyboard or a button: sit under it, not at the pointer
    const atPointer = e.type === "contextmenu" && (e.clientX > 0 || e.clientY > 0);
    const box = row.getBoundingClientRect();
    setM(atPointer ? { x: e.clientX, y: e.clientY, items: list } : { x: box.left, y: box.bottom, items: list });
  }, []);

  const close = useCallback((refocus: boolean) => {
    setM(null);
    if (refocus && opener.current?.isConnected) opener.current.focus();
  }, []);

  // keep the menu on screen
  useLayoutEffect(() => {
    if (!m || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(m.x, window.innerWidth - r.width - 6)), top: Math.max(6, Math.min(m.y, window.innerHeight - r.height - 6)) });
  }, [m]);

  // hidden elements can't take focus, so wait for the position
  useEffect(() => {
    if (pos) ref.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [pos]);

  useEffect(() => {
    if (!m) return;
    const away = () => close(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    window.addEventListener("wheel", away, { passive: true });
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
      window.removeEventListener("wheel", away);
    };
  }, [m, close]);

  function onKey(e: ReactKeyboardEvent) {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) items[to]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // The webview's own menu (Back / Refresh / Inspect) means nothing here;
  // keep it only where text can be edited, for copy and paste.
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable]")) e.preventDefault();
    };
    window.addEventListener("contextmenu", onCtx);
    return () => window.removeEventListener("contextmenu", onCtx);
  }, []);

  return (
    <Ctx.Provider value={open}>
      {children}
      {m && (
        <div
          ref={ref}
          className="ctx-menu"
          role="menu"
          style={{ left: pos?.left ?? m.x, top: pos?.top ?? m.y, visibility: pos ? "visible" : "hidden" }}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={onKey}
        >
          {m.items.map((it, i) => (
            <button
              key={i}
              role="menuitem"
              className={`ctx-item ${it.danger ? "danger" : ""}`}
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                // focus goes back first, so a dialog opened here returns it to the row
                close(true);
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </Ctx.Provider>
  );
}

/** Visible way into a row's menu, for anyone who doesn't right-click. */
export function MoreButton({ label, onOpen }: { label: string; onOpen: (e: ReactMouseEvent) => void }) {
  return (
    <button className="icon-btn" aria-haspopup="menu" aria-label={`More actions for ${label}`} title="More actions" onClick={onOpen}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M3 10h4v4H3zM10 10h4v4h-4zM17 10h4v4h-4z" />
      </svg>
    </button>
  );
}
