import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { NativeRecoveryChoices, NativeStoppedRun } from "@presenter-garage/core/lib/desktop";
import { RecoveryPanel } from "@presenter-garage/ui/review/recovery-panel";
import { useI18n } from "../../i18n";
import type { Recovered, Shell, StoppedRuns } from "./source";

/**
 * A run stopped between renaming or moving songs and updating the playlist
 * entries following them (#189), in the folder open, offered above the
 * presentations as the review page offers it (`RecoveryPanel`): song by
 * song, finish or put back, nothing chosen until the person chooses, and
 * written only once every song has a choice. The shell takes a choice only
 * for the run it last showed, in the folder still open, and checks the disk
 * again before writing; a choice made here is dropped the moment the shell
 * answers with another run, or the same run with other songs left, so a
 * tick never carries over to a song it was not made for.
 */
export function StoppedRunCard({
  stopped,
  shell,
  root,
  folder,
  saved,
  disabled,
  onRecovered,
  onWorking,
}: {
  stopped: StoppedRuns;
  shell: Pick<Shell, "showBackups"> | null;
  /** The folder open's path: what a recovery did is said only while it is the one open. */
  root: string;
  /** The folder open, as last listed: another, the same opened again, or listed again, asks the shell again. */
  folder: unknown;
  /** The last save: each asks the shell again, since one may have been refused for this run. */
  saved: unknown;
  disabled: boolean;
  /** Called once a recovery wrote something: the folder's songs may be where they were not. */
  onRecovered: (done: Recovered) => void;
  /** Told while a recovery or a dismissal runs, so the page opens no other folder meanwhile. */
  onWorking?: (working: boolean) => void;
}) {
  const { t, f, plural } = useI18n();
  const r = t.recovery;
  const p = t.tools.presentations;
  const [run, setRun] = useState<NativeStoppedRun | null>(null);
  const [chosen, setChosen] = useState<NativeRecoveryChoices>({});
  const [outcome, setOutcome] = useState<Recovered | null>(null);
  const [working, setWorking] = useState(false);
  /** Why a recovery or a dismissal failed, kept until the next one. */
  const [error, setError] = useState<string | null>(null);
  /** Why the last look failed: gone once a later one answers. */
  const [lookError, setLookError] = useState<string | null>(null);
  const [backupsUnshown, setBackupsUnshown] = useState(false);
  useEffect(() => onWorking?.(working), [working, onWorking]);
  // Gone mid-run, it leaves the page's folder controls as they were.
  useEffect(() => () => onWorking?.(false), [onWorking]);
  /** Which run the choices on screen were made for: another one starts with none. */
  const choicesFor = useRef<string | undefined>(undefined);
  /** Bumped by every ask, so an answer overtaken by a later one is not shown. */
  const asking = useRef(0);

  async function ask() {
    const mine = ++asking.current;
    let next: NativeStoppedRun | null;
    try {
      next = await stopped.stoppedRun();
    } catch (e) {
      if (mine === asking.current) setLookError((e as Error).message);
      return;
    }
    if (mine !== asking.current) return;
    setLookError(null);
    // The songs shown as well as the run: part of a run recovered leaves the rest under the same journal.
    const key =
      next &&
      (next.kind === "inProgress" ? "inProgress" : `${next.kind}:${next.journal}:${next.kind === "open" ? next.songs.map(({ n }) => n).join(",") : ""}`);
    if (key !== choicesFor.current) {
      choicesFor.current = key ?? undefined;
      setChosen({});
    }
    setRun(next);
  }

  // What a recovery did belongs to its folder: said no longer once another is open.
  const shownFor = useRef(root);
  useEffect(() => {
    if (root === shownFor.current) return;
    shownFor.current = root;
    setOutcome(null);
    setError(null);
    setBackupsUnshown(false);
  }, [root]);

  // Asked again only when the caller says something changed, always through this render's `ask`.
  const askNow = useEffectEvent(ask);
  useEffect(() => {
    void askNow();
  }, [stopped, folder, saved]);

  async function recover() {
    if (run?.kind !== "open") return;
    setWorking(true);
    setError(null);
    setOutcome(null);
    try {
      const done = await stopped.recover(run.journal, chosen);
      setOutcome(done);
      setBackupsUnshown(false);
      if (done.files.some((file) => file.written)) onRecovered(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
      // Shown once: the shell takes no other choice for it until it is shown again.
      await ask();
    }
  }

  async function dismiss() {
    if (run?.kind !== "mismatch") return;
    setWorking(true);
    setError(null);
    try {
      await stopped.closeStoppedRun(run.journal);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
      await ask();
    }
  }

  function showBackups(folder: string) {
    setBackupsUnshown(false);
    shell?.showBackups(folder).catch(() => setBackupsUnshown(true));
  }

  if (!run && !outcome && !error && !lookError) return null;
  const everyChosen = run?.kind === "open" && run.songs.every(({ n }) => chosen[n] !== undefined);
  const refused = outcome?.files.filter((file) => file.reason) ?? [];

  return (
    <div className="card stopped-run">
      {run?.kind === "inProgress" && (
        <>
          <h2>{r.title}</h2>
          <p className="why">{r.inProgress}</p>
        </>
      )}
      {(run?.kind === "open" || run?.kind === "mismatch") && (
        <RecoveryPanel
          recovery={run}
          chosen={chosen}
          disabled={disabled || working}
          onChoose={(n, choice) => setChosen((prev) => ({ ...prev, [n]: choice }))}
        />
      )}
      {run?.kind === "open" && (
        <div className="editor-bar">
          <span className="spacer" />
          <button className="btn primary" onClick={() => void recover()} disabled={!everyChosen || disabled || working}>
            {r.recover}
          </button>
        </div>
      )}
      {run?.kind === "mismatch" && (
        <>
          <div className="editor-bar">
            <span className="spacer" />
            <button className="btn" onClick={() => showBackups(run.backup)}>
              {p.native.showBackups}
            </button>
            <button className="btn" onClick={() => void dismiss()} disabled={disabled || working}>
              {r.dismiss}
            </button>
          </div>
          <p className="why">{r.dismissIs}</p>
        </>
      )}

      {outcome?.refused && <p className="why warn-inline">{f(p.runRefusals.failed, { detail: outcome.refused.detail })}</p>}
      {outcome && !outcome.refused && <p className="sub">{outcome.recovered ? r.recovered : r.notRecovered}</p>}
      {refused.length > 0 && (
        <ul className="rows">
          {refused.map((file) => (
            <li key={file.path}>
              <span className="path">{file.path}</span> <span className="node-count">{p.refusals[file.reason!]}</span>
            </li>
          ))}
        </ul>
      )}
      {outcome?.unwritten !== undefined && <p className="why">{plural(r.others, outcome.unwritten, { n: outcome.unwritten })}</p>}
      {outcome?.backupFolder && (
        <div className="editor-bar" style={{ paddingTop: 0 }}>
          <span className="editor-count">{f(p.native.backedUpTo, { folder: outcome.backupFolder })}</span>
          <span className="spacer" />
          <button className="btn" onClick={() => showBackups(outcome.backupFolder!)}>
            {p.native.showBackups}
          </button>
        </div>
      )}
      {backupsUnshown && <p className="why warn-inline">{p.native.backupsUnshown}</p>}
      {error && <p className="why warn-inline">{error}</p>}
      {lookError && <p className="why warn-inline">{lookError}</p>}
    </div>
  );
}
