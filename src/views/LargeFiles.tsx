import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { MoreButton } from "../components/menu";
import { Empty, LoadError, Loading, RevealButton, si, useLoad } from "../components/ui";
import { TrashButton, useTrash } from "../components/TrashButton";
import { usePathMenu } from "../components/pathMenu";
import { ago, basename, bytes, category, count, dirname, plural } from "../format";

const AGES: { key: string; label: string; days: number }[] = [
  { key: "any", label: "Any age", days: 0 },
  { key: "90", label: "Untouched 3+ months", days: 90 },
  { key: "365", label: "Untouched 1+ year", days: 365 },
  { key: "730", label: "Untouched 2+ years", days: 730 },
];

export function LargeFiles({ version }: { version: number }) {
  const { data: files, error, retry } = useLoad(() => api.bigFiles(500), version);
  const [q, setQ] = useState("");
  const [type, setType] = useState("all");
  const [age, setAge] = useState("any");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const trash = useTrash();
  const pathMenu = usePathMenu();

  // drop picks that were moved meanwhile
  useEffect(() => {
    if (files) setPicked((p) => new Set([...p].filter((x) => files.some((y) => y.path === x))));
  }, [files]);

  const types = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of files ?? []) m.set(category(f.path), (m.get(category(f.path)) ?? 0) + f.size);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [files]);

  if (error) return <LoadError what="Couldn't load large files" error={error} retry={retry} />;
  if (!files) return <Loading rows={8} tall />;

  const needle = q.toLowerCase();
  const cutoff = Date.now() / 1000 - (AGES.find((a) => a.key === age)?.days ?? 0) * 86400;
  const shown = files.filter(
    (f) =>
      (!needle || f.path.toLowerCase().includes(needle)) &&
      (type === "all" || category(f.path) === type) &&
      (age === "any" || (f.modified > 0 && f.modified < cutoff)),
  );
  // only files on screen are acted on: picks hidden by a filter wait until they're shown again
  const pickedFiles = shown.filter((f) => picked.has(f.path));
  const pickedSize = pickedFiles.reduce((a, f) => a + f.size, 0);
  // "Select shown" leaves out Windows files, which can't be moved, and files that
  // carry a warning (programs, app data, games): those are ticked one by one
  const movable = shown.filter((f) => !f.protected && !f.caution);
  const allShownPicked = movable.length > 0 && movable.every((f) => picked.has(f.path));

  function toggle(path: string) {
    const next = new Set(picked);
    next.has(path) ? next.delete(path) : next.add(path);
    setPicked(next);
  }

  function toggleShown() {
    const next = new Set(picked);
    for (const f of movable) allShownPicked ? next.delete(f.path) : next.add(f.path);
    setPicked(next);
  }

  async function trashPicked() {
    const one = pickedFiles.length === 1;
    const label = one ? basename(pickedFiles[0].path) : plural(pickedFiles.length, "large file");
    const risky = pickedFiles.filter((f) => f.caution);
    const caution = risky.length === 0 ? null : one ? risky[0].caution : `${plural(risky.length, "file is", "files are")} in program, app data or game folders. Moving them can break the program they belong to, so uninstall it first if you no longer use it. Program files may need Sift to run as administrator.`;
    if (await trash(pickedFiles.map((f) => f.path), pickedSize, label, caution)) {
      const moved = new Set(pickedFiles.map((f) => f.path));
      setPicked(new Set([...picked].filter((p) => !moved.has(p))));
    }
  }

  return (
    <div className={`page ${pickedFiles.length > 0 ? "with-bulk" : ""}`}>
      <div className="toolbar">
        <input className="search grow" data-search aria-label="Filter large files" placeholder="Filter by name or folder (Ctrl+F)" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" value={type} onChange={(e) => setType(e.target.value)} aria-label="File type">
          <option value="all">All types</option>
          {types.map(([t, b]) => (
            <option key={t} value={t}>
              {t} · {bytes(b)}
            </option>
          ))}
        </select>
        <select className="select" value={age} onChange={(e) => setAge(e.target.value)} aria-label="Last modified">
          {AGES.map((a) => (
            <option key={a.key} value={a.key}>
              {a.label}
            </option>
          ))}
        </select>
      </div>

      <div className="section-head">
        <label className="select-all" title="Leaves out files in program, app data and game folders. Tick those one by one.">
          <input
            type="checkbox"
            checked={allShownPicked}
            ref={(el) => {
              if (el) el.indeterminate = !allShownPicked && movable.some((f) => picked.has(f.path));
            }}
            onChange={toggleShown}
            disabled={movable.length === 0}
          />
          Select {count(movable.length)} shown
        </label>
        <span className="mono small muted">{bytes(shown.reduce((a, f) => a + f.size, 0))} in view</span>
      </div>

      {shown.length === 0 ? (
        <Empty>{files.length === 0 ? "No large files in this scan." : "No files match these filters."}</Empty>
      ) : (
        <div className="card list files-list">
          <div className="row list-head">
            <span className="hud-label">Name</span>
            <span className="hud-label right">Modified</span>
            <span className="hud-label right">Size</span>
            <span />
          </div>
          <div className="stagger">
            {shown.map((f, i) => {
              const name = basename(f.path);
              const menu = (e: React.MouseEvent) => pathMenu(e, { path: f.path, size: f.size, label: name, guard: f });
              return (
                <div className={`row ${picked.has(f.path) ? "picked" : ""}`} key={f.path} style={si(i)} onContextMenu={menu}>
                  <label className="row-main item-pick">
                    <input type="checkbox" checked={picked.has(f.path)} disabled={!!f.protected} onChange={() => toggle(f.path)} />
                    <span className="row-main">
                      <span className="ellipsis" title={name}>
                        {name}
                      </span>
                      <span className="path muted small" title={f.path}>
                        {dirname(f.path)}
                      </span>
                    </span>
                  </label>
                  <span className="muted small num">{ago(f.modified)}</span>
                  <span className="num">{bytes(f.size)}</span>
                  <span className="row-actions">
                    <RevealButton path={f.path} />
                    <TrashButton path={f.path} size={f.size} label={name} guard={f} />
                    <MoreButton label={name} onOpen={menu} />
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {pickedFiles.length > 0 && (
        <div className="bulk-bar">
          <span>
            <b>{count(pickedFiles.length)}</b> selected · {bytes(pickedSize)}
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => setPicked(new Set())}>
            Clear
          </button>
          <button className="btn btn-sm" onClick={trashPicked}>
            Move to trash
          </button>
        </div>
      )}
    </div>
  );
}
