import { useCallback } from "react";
import { api } from "../api";
import { basename } from "../format";
import { useFeedback } from "./feedback";

/** Folders directly on a drive hold a lot: ignoring one silences everything in it. */
const isTopLevel = (path: string) => path.split(/[\\/]/).filter(Boolean).length <= 2;

/** "Never suggest this", with Undo. */
export function useIgnore() {
  const fb = useFeedback();
  return useCallback(
    async (path: string) => {
      const name = basename(path);
      if (isTopLevel(path)) {
        const ok = await fb.confirm({
          title: `Never suggest anything in ${name}?`,
          body: (
            <>
              <p className="path wrap">{path}</p>
              <p className="muted">This is a top-level folder. Sift will stop suggesting everything inside it, in every scan. You can change this in Settings, under Ignored paths.</p>
            </>
          ),
          confirm: "Never suggest",
        });
        if (!ok) return;
      }
      try {
        await api.ignorePath(path);
        fb.toast({
          text: `Won't suggest ${name} again`,
          detail: [path],
          undo: () => api.unignorePath(path).catch((e) => fb.error(`Couldn't undo ignoring ${name}`, e)),
        });
      } catch (e) {
        fb.error(`Couldn't ignore ${name}`, e);
      }
    },
    [fb],
  );
}
