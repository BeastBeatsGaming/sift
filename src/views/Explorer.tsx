import { useEffect, useMemo, useRef, useState } from "react";
import { api, type DirView, type SearchHit } from "../api";
import { MoreButton } from "../components/menu";
import { usePathMenu } from "../components/pathMenu";
import { TrashButton } from "../components/TrashButton";
import { Treemap, type TreemapItem } from "../components/Treemap";
import { Bar, LoadError, Loading, RevealButton, si } from "../components/ui";
import { basename, bytes, count, dirname, pct, plural } from "../format";

const SEARCH_LIMIT = 200;

function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") || /^[A-Za-z]:/.test(dir) ? "\\" : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

/** Child indices of the folder reached by `names`, as deep as it still exists. */
async function locate(names: string[]): Promise<{ path: number[]; names: string[] }> {
  const path: number[] = [];
  for (const [i, name] of names.entries()) {
    const child = (await api.dir(path)).children.find((c) => c.name === name);
    if (!child) return { path, names: names.slice(0, i) };
    path.push(child.index);
  }
  return { path, names };
}

export function Explorer({ version }: { version: number }) {
  const [path, setPath] = useState<number[]>([]);
  const [dir, setDir] = useState<DirView | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchErr, setSearchErr] = useState<unknown>(null);
  const pathMenu = usePathMenu();

  // search the whole scan, debounced
  useEffect(() => {
    setSearchErr(null);
    if (!q.trim()) return setHits(null);
    let live = true;
    const t = setTimeout(() => {
      api.search(q, SEARCH_LIMIT).then(
        (h) => live && setHits(h),
        (e) => live && (setHits(null), setSearchErr(e)),
      );
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, version, tries]);

  // A cleanup re-sorts folders by size, so the same indices can point at another
  // folder afterwards. After one, find the open folder again by its names.
  const names = useRef<string[]>([]);
  const seen = useRef(version);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const d = await api.dir(path);
        if (!live) return;
        const got = d.crumbs.slice(1);
        if (seen.current !== version && got.join("\\") !== names.current.join("\\")) {
          const found = await locate(names.current);
          if (!live) return;
          names.current = found.names;
          return setPath(found.path);
        }
        seen.current = version;
        names.current = got;
        setErr(null);
        setDir(d);
      } catch (e) {
        if (!live) return;
        // the folder may be gone after a cleanup: fall back to the root
        if (path.length) {
          names.current = [];
          setPath([]);
        } else setErr(e);
      }
    })();
    return () => {
      live = false;
    };
  }, [path, version, tries]);

  // Backspace or Alt+Up: up one level
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const up = (e.key === "Backspace" && !e.ctrlKey && !e.altKey) || (e.key === "ArrowUp" && e.altKey);
      if (!up || q || (e.target as HTMLElement).closest?.("input, select") || document.querySelector(".modal-back, .ctx-menu")) return;
      e.preventDefault();
      setPath((p) => (p.length ? p.slice(0, -1) : p));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [q]);

  const items: TreemapItem[] = useMemo(() => {
    if (!dir) return [];
    const kids: TreemapItem[] = dir.children.map((c) => ({
      key: `d${c.index}`,
      label: c.name,
      size: c.size,
      tone: c.denied ? "denied" : c.regen_rule ? "regen" : "dir",
      onClick: c.has_children ? () => setPath([...path, c.index]) : undefined,
    }));
    if (dir.own_bytes > 0) kids.push({ key: "files", label: "Files in this folder", size: dir.own_bytes, tone: "files" });
    return kids;
  }, [dir, path]);

  const retry = () => (setErr(null), setTries((n) => n + 1));
  if (err) return <LoadError what="Couldn't open the scanned folders" error={err} retry={retry} />;
  if (!dir) return <Loading rows={8} />;

  const search = (
    <input
      className="search"
      data-search
      aria-label="Search this scan"
      placeholder="Search folders and large files (Ctrl+F)"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      onKeyDown={(e) => e.key === "Escape" && q && (e.stopPropagation(), setQ(""))}
    />
  );

  if (searchErr) {
    return (
      <div className="page explorer">
        {search}
        <LoadError what="Couldn't search this scan" error={searchErr} retry={retry} />
      </div>
    );
  }

  if (hits) {
    return (
      <div className="page explorer">
        {search}
        <div className="section-head">
          <span className="mono small muted" role="status">
            {plural(hits.length, "match", "matches")}
            {hits.length >= SEARCH_LIMIT ? `, showing the largest ${SEARCH_LIMIT}` : ""}
          </span>
          <button className="link" onClick={() => setQ("")}>
            Clear search
          </button>
        </div>
        {hits.length === 0 ? (
          <div className="muted small">No folders or large files match. Small files aren't listed one by one, so they can't be searched.</div>
        ) : (
          <div className="card list explorer-list stagger">
            {hits.map((h, i) => {
              const name = basename(h.path);
              const menu = (e: React.MouseEvent) => pathMenu(e, { path: h.path, size: h.size, label: name, guard: h });
              const label = (
                <>
                  {name}
                  <span className="tag tag-move">{h.is_dir ? "folder" : "file"}</span>
                </>
              );
              return (
                <div
                  key={h.path}
                  style={si(i)}
                  className={`row ${h.index_path ? "clickable" : ""}`}
                  onClick={() => {
                    if (!h.index_path) return;
                    setPath(h.index_path);
                    setQ("");
                  }}
                  onContextMenu={menu}
                >
                  <span className="row-main">
                    {h.index_path ? (
                      <button className="row-btn" title="Open this folder">
                        {label}
                      </button>
                    ) : (
                      <span>{label}</span>
                    )}
                    <span className="path muted small" title={h.path}>
                      {dirname(h.path)}
                    </span>
                  </span>
                  <span />
                  <span className="num">{bytes(h.size)}</span>
                  <RowActions path={h.path} size={h.size} name={name} guard={h} onMenu={menu} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page explorer">
      {search}
      <div className="crumbs">
        {path.length > 0 && (
          <button className="icon-btn" onClick={() => setPath(path.slice(0, -1))} aria-label="Up one level" title="Up one level (Backspace)">
            ←
          </button>
        )}
        <nav className="crumb-list" aria-label="Folder path">
          {dir.crumbs.map((c, i) => (
            <span key={i} className="crumb">
              {i > 0 && (
                <span className="sep" aria-hidden>
                  ›
                </span>
              )}
              <button className="link" disabled={i === dir.crumbs.length - 1} aria-current={i === dir.crumbs.length - 1 ? "page" : undefined} onClick={() => setPath(path.slice(0, i))}>
                {c}
              </button>
            </span>
          ))}
        </nav>
        <span className="muted small">
          {bytes(dir.size)} · {plural(dir.file_count, "file")}
        </span>
        <RevealButton path={dir.full_path} />
      </div>

      <div className="legend">
        <span>
          <i className="sw sw-dir" /> Folder
        </span>
        <span>
          <i className="sw sw-regen" /> Rebuildable (node_modules, Unity Library…)
        </span>
        <span>
          <i className="sw sw-files" /> Files in this folder
        </span>
        <span>
          <i className="sw sw-denied" /> No access
        </span>
      </div>

      <Treemap items={items} />

      <div className="card list explorer-list stagger" key={dir.full_path}>
        {dir.children.map((c, i) => {
          const full = joinPath(dir.full_path, c.name);
          const openDir = c.has_children ? () => setPath([...path, c.index]) : undefined;
          const menu = (e: React.MouseEvent) =>
            pathMenu(e, { path: full, size: c.size, label: c.name, guard: c, before: openDir ? [{ label: "Open", onClick: openDir }] : [] });
          return (
            <div key={c.index} style={si(i)} className={`row ${openDir ? "clickable" : ""}`} onClick={openDir} onContextMenu={menu}>
              <span className="row-main">
                <span className="row-name">
                  {openDir ? <button className={`row-btn ${c.regen_rule ? "tone-ok" : ""}`}>{c.name}</button> : <span className={c.regen_rule ? "tone-ok" : ""}>{c.name}</span>}
                  {c.denied && <span className="muted small">no access</span>}
                  {c.regen_rule && <span className="tag">rebuildable</span>}
                </span>
                <Bar value={pct(c.size, dir.size)} tone={c.regen_rule ? "ok" : "accent"} />
              </span>
              <span className="num muted small">{pct(c.size, dir.size).toFixed(1)}%</span>
              <span className="num">{bytes(c.size)}</span>
              <RowActions path={full} size={c.size} name={c.name} guard={c} onMenu={menu} />
            </div>
          );
        })}
        {dir.child_count > dir.children.length && <div className="row muted small">+ {count(dir.child_count - dir.children.length)} smaller folders</div>}
        {dir.own_bytes > 0 && (
          <div className="row">
            <span className="row-main">
              <span className="muted">Files in this folder</span>
              <Bar value={pct(dir.own_bytes, dir.size)} tone="muted" />
            </span>
            <span className="num muted small">{pct(dir.own_bytes, dir.size).toFixed(1)}%</span>
            <span className="num">{bytes(dir.own_bytes)}</span>
            <span />
          </div>
        )}
      </div>
    </div>
  );
}

function RowActions({ path, size, name, guard, onMenu }: { path: string; size: number; name: string; guard: React.ComponentProps<typeof TrashButton>["guard"]; onMenu: (e: React.MouseEvent) => void }) {
  return (
    <span className="row-actions" onClick={(e) => e.stopPropagation()}>
      <TrashButton path={path} size={size} label={name} guard={guard} />
      <MoreButton label={name} onOpen={onMenu} />
    </span>
  );
}
