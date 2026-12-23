import { createContext, useCallback, useContext, useState } from "react";
import { api, type PathGuard } from "../api";
import { bytes, count, plural } from "../format";
import { useFeedback } from "./feedback";

/** Days until the trash empties itself (0 = never), for the confirm dialogs. */
export const AutoPurgeDays = createContext(14);

/** The line every move-to-trash dialog ends with. */
export function TrashNote() {
  const days = useContext(AutoPurgeDays);
  return (
    <>
      You can restore this from History. The space is freed when the trash is emptied{days > 0 ? `, which happens by itself after ${plural(days, "day")}` : ""}.
    </>
  );
}

/** Confirm, then move paths to the trash and report the result. */
export function useTrash() {
  const fb = useFeedback();
  return useCallback(
    async (paths: string[], size: number, label: string, caution?: string | null): Promise<boolean> => {
      if (paths.length === 0) return false;
      const one = paths.length === 1;
      // OneDrive removes a file from the cloud when it's moved out of its folder
      const synced = await api.syncedAmong(paths).catch(() => [] as string[]);
      const it = synced.length === 1 ? "it" : "them";
      const ok = await fb.confirm({
        title: one ? `Move ${label} to trash?` : `Move ${count(paths.length)} items to trash?`,
        body: (
          <>
            {one ? <p className="path wrap">{paths[0]}</p> : <p>{label}</p>}
            <p className="muted">
              {bytes(size)}. <TrashNote />
            </p>
            {caution && <p className="warn-text">{caution}</p>}
            {synced.length > 0 && (
              <p className="warn-text">
                {synced.length === paths.length ? (one ? "This is" : `All ${count(synced.length)} items are`) : synced.length === 1 ? "One of these is" : `${count(synced.length)} of these are`} in
                OneDrive. Moving {it} out also deletes {it} from OneDrive on the web and your other devices. Restoring puts {it} back and uploads {it} again.
              </p>
            )}
          </>
        ),
        confirm: synced.length > 0 ? "Move and delete from OneDrive" : "Move to trash",
        danger: synced.length > 0,
      });
      if (!ok) return false;
      try {
        fb.report(await api.quarantinePaths(paths, label, synced.length > 0));
        return true;
      } catch (e) {
        fb.error(`Couldn't move ${one ? label : plural(paths.length, "item")}`, e);
        return false;
      }
    },
    [fb],
  );
}

/** Small row button: move one path to the trash after confirming. Protected
 *  paths get a lock in its place, so the gap explains itself. */
export function TrashButton({ path, size, label, guard }: { path: string; size: number; label: string; guard: PathGuard }) {
  const trash = useTrash();
  const [busy, setBusy] = useState(false);
  if (guard.protected) {
    return (
      <span className="icon-slot" role="img" aria-label={`${label} is locked. ${guard.protected}.`} title={`${guard.protected}.`}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden>
          <path d="M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      </span>
    );
  }
  return (
    <button
      className="icon-btn trash-btn"
      title="Move to trash"
      aria-label={`Move ${label} to trash`}
      disabled={busy}
      onClick={async (e) => {
        e.stopPropagation();
        setBusy(true);
        await trash([path], size, label, guard.caution);
        setBusy(false);
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />
      </svg>
    </button>
  );
}
