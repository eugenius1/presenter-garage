import { useMemo, useRef, useState } from "react";
import type { NativeFile, NativeRevision, NativeRevisionComparison } from "@presenter-garage/core/lib/desktop";
import type { Group } from "@presenter-garage/core/lib/song-view";
import { useI18n } from "../../i18n";
import { ComparisonView, SlidesView } from "./HistoryViews";
import type { HistoryReads } from "./source";

/**
 * A ProPresenter 22 presentation's past, in the desktop app: its revisions,
 * what it said at any of them, and what changed between two.
 *
 * Read only from end to end. The shell reads the snapshot as every read
 * does and checks a copy out in memory (`database-revisions.ts`); there is
 * nothing here to save, and no call it makes writes.
 *
 * Keyed by the folder open where it is drawn, so another folder opened
 * starts it afresh rather than show what belonged to the one before.
 */

type View =
  | { kind: "slides"; id: string; groups: Group[] }
  | { kind: "compare"; from: string; to: string; comparison: NativeRevisionComparison };

export function HistoryCard({ bridge, files }: { bridge: HistoryReads; files: NativeFile[] }) {
  const { t, f, plural } = useI18n();
  const h = t.tools.presentations.history;
  const [query, setQuery] = useState("");
  const [file, setFile] = useState<NativeFile | null>(null);
  const [revisions, setRevisions] = useState<NativeRevision[] | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showOpened, setShowOpened] = useState(false);
  /** Bumped by every request, so an answer that comes back after a later one was asked for is dropped. */
  const asked = useRef(0);

  const byRelative = useMemo(() => new Map(files.map((file) => [file.relative, file])), [files]);

  async function ask<T>(work: () => Promise<T>, then: (value: T) => void) {
    const mine = ++asked.current;
    setLoading(true);
    setError(null);
    try {
      const value = await work();
      if (mine === asked.current) then(value);
    } catch (e) {
      if (mine === asked.current) setError((e as Error).message);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }

  function choose(relative: string) {
    setQuery(relative);
    const found = byRelative.get(relative);
    // The same one again is asked again only where its history did not come back.
    if (!found || (found.path === file?.path && revisions)) return;
    setFile(found);
    setRevisions(null);
    setView(null);
    void ask(
      () => bridge.history(found.path),
      ({ revisions }) => setRevisions(revisions)
    );
  }

  /**
   * Read the history again: ProPresenter saving while it is on screen adds to
   * the last revision, which then goes by another id, so asking for the one
   * shown is refused until the list is read again.
   */
  function refresh() {
    if (!file) return;
    setView(null);
    void ask(
      () => bridge.history(file.path),
      ({ revisions }) => setRevisions(revisions)
    );
  }

  const show = (id: string) => file && void ask(() => bridge.revision(file.path, id), ({ groups }) => setView({ kind: "slides", id, groups }));

  /** Always earlier against later, whichever was picked first. */
  function compare(a: string, b: string) {
    if (!file || !revisions) return;
    const order = (id: string) => revisions.findIndex((r) => r.id === id);
    const [from, to] = order(a) <= order(b) ? [a, b] : [b, a];
    void ask(() => bridge.compareRevisions(file.path, from, to), (comparison) => setView({ kind: "compare", from, to, comparison }));
  }

  const dateTime = (iso: string) =>
    new Date(iso).toLocaleString(t.meta.localeTag, { dateStyle: "medium", timeStyle: "short" });
  /** When a revision was made: a time, a span of times on one sitting, or none for the upgrade. */
  function when(revision: NativeRevision): string {
    if (!revision.from || !revision.to) return h.atUpgrade;
    const [from, to] = [dateTime(revision.from), dateTime(revision.to)];
    return from === to ? from : `${from} – ${to}`;
  }
  const who = (revision: NativeRevision) => f(h.by[revision.by], { peer: `…${revision.peer.slice(-4)}` });
  const named = (id: string) => {
    const revision = revisions?.find((r) => r.id === id);
    return revision ? when(revision) : id;
  };

  // Newest first: the question is nearly always what changed lately.
  const listed = (revisions ?? []).map((revision, i) => ({ revision, before: revisions![i - 1] })).reverse();
  const shown = listed.filter(({ revision }) => showOpened || !revision.openedOnly);

  return (
    <div className="card history">
      <h2>{h.title}</h2>
      <p className="sub">{h.intro}</p>
      <div className="editor-bar">
        <input
          className="history-pick"
          list="history-files"
          placeholder={h.pick}
          aria-label={h.pick}
          value={query}
          onChange={(e) => choose(e.target.value)}
        />
        <datalist id="history-files">
          {files.map((file) => (
            <option key={file.path} value={file.relative} />
          ))}
        </datalist>
        {loading && <span className="editor-count">{h.loading}</span>}
      </div>
      {error && <p className="why warn-inline">{f(h.error, { message: error })}</p>}

      {revisions && (
        <>
          <div className="editor-bar">
            <span className="editor-count">{plural(h.revisions, revisions.length)}</span>
            <button className="btn" onClick={refresh} disabled={loading}>
              {h.refresh}
            </button>
            <span className="spacer" />
            <label className="option">
              <input type="checkbox" checked={showOpened} onChange={(e) => setShowOpened(e.target.checked)} />
              <span>{h.showOpened}</span>
            </label>
          </div>
          <ul className="rows">
            {shown.map(({ revision, before }) => (
              <li key={revision.id} className={revision.openedOnly ? "history-opened" : undefined}>
                <div className="fix-head">
                  <button className="btn" onClick={() => show(revision.id)} disabled={loading}>
                    {h.show}
                  </button>
                  {before && (
                    <button className="btn" onClick={() => compare(before.id, revision.id)} disabled={loading}>
                      {h.changes}
                    </button>
                  )}
                  <span>
                    {when(revision)} · {who(revision)}
                    {revision.by === "propresenter" && revision.message && <span className="path"> · {revision.message}</span>}
                    <span className="node-count">
                      {" · "}
                      {plural(h.saves, revision.changes)}
                      {revision.openedOnly && ` · ${h.opened}`}
                    </span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="why">{h.clocks}</p>
        </>
      )}

      {view?.kind === "slides" && revisions && (
        <>
          <div className="editor-bar">
            <h3>{f(h.slidesAt, { when: named(view.id) })}</h3>
            <span className="spacer" />
            <label className="option">
              <span>{h.compareWith}</span>
              <select value="" onChange={(e) => e.target.value && compare(view.id, e.target.value)} disabled={loading}>
                <option value="">{h.compareNone}</option>
                {listed
                  .filter(({ revision }) => revision.id !== view.id)
                  .map(({ revision }) => (
                    <option key={revision.id} value={revision.id}>
                      {when(revision)} · {who(revision)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <SlidesView groups={view.groups} />
        </>
      )}

      {view?.kind === "compare" && (
        <>
          <h3>{f(h.comparing, { from: named(view.from), to: named(view.to) })}</h3>
          <ComparisonView comparison={view.comparison} />
        </>
      )}
    </div>
  );
}
