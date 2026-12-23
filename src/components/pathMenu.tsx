import type { MouseEvent } from "react";
import { api, type PathGuard } from "../api";
import { copyText } from "../meta";
import { useFeedback } from "./feedback";
import { useIgnore } from "./ignore";
import { useContextMenu, type MenuItem } from "./menu";
import { useTrash } from "./TrashButton";

/** Row menu for any file or folder. */
export function usePathMenu() {
  const menu = useContextMenu();
  const trash = useTrash();
  const ignore = useIgnore();
  const fb = useFeedback();
  return (e: MouseEvent, p: { path: string; size: number; label: string; guard: PathGuard; before?: MenuItem[] }) => {
    const why = p.guard.protected ? `${p.guard.protected}.` : undefined;
    menu(e, [
      ...(p.before ?? []),
      { label: "Show in Explorer", onClick: () => api.reveal(p.path).catch((x) => fb.error("Couldn't open Explorer", x)) },
      {
        label: "Copy path",
        onClick: () =>
          copyText(p.path)
            .then(() => fb.toast({ text: "Path copied" }))
            .catch((x) => fb.error("Couldn't copy the path", x)),
      },
      { label: "Never suggest this", disabled: !!why, title: why, onClick: () => void ignore(p.path) },
      why
        ? { label: "Can't be moved", disabled: true, title: why, onClick: () => {} }
        : { label: "Move to trash…", onClick: () => void trash([p.path], p.size, p.label, p.guard.caution) },
    ]);
  };
}
