import { useState } from "react";
import { api, type DuplicateGroup } from "../api";
import { useFeedback } from "../components/feedback";
import { TrashNote } from "../components/TrashButton";
import { Empty, LoadError, Loading, RevealButton, si, useLoad } from "../components/ui";
import { basename, bytes, formatDate, plural } from "../format";

type Pick = { keep: string; remove: string[] };

export function Duplicates({ version, minMb, enabled, openSettings }: { version: number; minMb: number; enabled: boolean; openSettings: () => void }) {
  const fb = useFeedback();
  const { data: groups, error, retry } = useLoad(api.duplicates, version);
  // keeper per group, keyed by the group's first (oldest) path; default = oldest
  const [keep, setKeep] = useState<Record<string, string>>({});
  // groups the user left out of "move all"
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  if (error) return <LoadError what="Couldn't load duplicates" error={error} retry={retry} />;
  if (!groups) return <Loading rows={6} />;
  if (groups.length === 0)
    return (
      <Empty>
        {enabled ? `No duplicates over ${minMb} MB found.` : "Sift isn't looking for duplicates."}
        <br />
        <button className="link" onClick={openSettings}>
          {enabled ? "Change the size limit" : "Turn it on in Settings"}
        </button>
      </Empty>
    );

  const keyOf = (g: DuplicateGroup) => g.paths[0];
  const keeperOf = (g: DuplicateGroup) => {
    const k = keep[keyOf(g)];
    return k && g.paths.includes(k) ? k : g.paths[0];
  };
  const pickOf = (g: DuplicateGroup): Pick => {
    const k = keeperOf(g);
    return { keep: k, remove: g.paths.filter((p) => p !== k) };
  };
  const extras = (gs: DuplicateGroup[]) => gs.reduce((a, g) => a + g.paths.length - 1, 0);
  const active = groups.filter((g) => !skip.has(keyOf(g)));
  const activeBytes = active.reduce((a, g) => a + g.wasted, 0);

  async function clean(gs: DuplicateGroup[], key: string) {
    const n = extras(gs);
    const size = gs.reduce((a, g) => a + g.wasted, 0);
    const ok = await fb.confirm({
      title: `Move ${plural(n, "duplicate")} to trash?`,
      body: (
        <>
          <p>
            <b>{bytes(size)}</b> from {plural(gs.length, "group")}. The copy you chose in each group stays.
          </p>
          <p className="muted">
            Every copy is first compared byte for byte with the one you keep, and anything that differs is left alone. <TrashNote />
          </p>
        </>
      ),
      confirm: "Move to trash",
    });
    if (!ok) return;
    setBusy(key);
    try {
      fb.report(await api.cleanDuplicates(gs.map(pickOf)));
    } catch (e) {
      fb.error(`Couldn't move ${plural(n, "duplicate")}`, e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page">
      <div className="dupe-head">
        <p className="muted">
          {plural(groups.length, "set")} of matching files, with <b className="fg">{bytes(groups.reduce((a, g) => a + g.wasted, 0))}</b> in extra copies. Choose the copy to keep in each. The oldest is chosen by
          default, and nothing moves until it's been fully compared.
        </p>
        <button className="btn" disabled={active.length === 0 || busy !== null} onClick={() => clean(active, "all")}>
          {busy === "all" ? "Comparing…" : active.length === 0 ? "No groups selected" : `Move ${plural(extras(active), "duplicate")} to trash · ${bytes(activeBytes)}`}
        </button>
      </div>
      <div className="dupe-list stagger">
        {groups.map((g, gi) => {
          const key = keyOf(g);
          const k = keeperOf(g);
          const included = !skip.has(key);
          const name = basename(k);
          return (
            <div className={`card dupe ${included ? "" : "dupe-off"}`} key={key} style={si(gi)}>
              <div className="section-head">
                <label className="dupe-include">
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={() => {
                      const next = new Set(skip);
                      next.has(key) ? next.delete(key) : next.add(key);
                      setSkip(next);
                    }}
                  />
                  <span className="dupe-name">
                    <b title={name}>{name}</b>
                    <span className="muted small">
                      {plural(g.paths.length, "copy", "copies")} · {bytes(g.size)} each
                    </span>
                  </span>
                </label>
                <span className="dupe-right">
                  <span className="num">{bytes(g.wasted)} extra</span>
                  <button className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => clean([g], key)}>
                    {busy === key ? "Comparing…" : `Move ${plural(g.paths.length - 1, "copy", "copies")}`}
                  </button>
                </span>
              </div>
              <div role="radiogroup" aria-label={`Copy of ${name} to keep`}>
                {g.paths.map((p, i) => {
                  const isKeep = p === k;
                  return (
                    <label className={`row dupe-row ${isKeep ? "keep" : ""}`} key={p}>
                      <input type="radio" name={key} checked={isKeep} onChange={() => setKeep({ ...keep, [key]: p })} />
                      <span className={`tag ${isKeep ? "" : "tag-move"}`} title={isKeep ? "Oldest copy is kept by default" : undefined}>
                        {isKeep ? "keep" : "move"}
                      </span>
                      <span className="path" title={p}>
                        {p}
                      </span>
                      <span className="muted small">{g.modified?.[i] ? `Modified ${formatDate(g.modified[i], "day")}` : ""}</span>
                      <RevealButton path={p} />
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
