import { useEffect, useMemo, useState } from "react";
import type { Choice, ReviewData, ViewChange, ViewFile } from "@presenter-garage/core/lib/review-data";
import { changesPath, wordsFor, type ChangeWords } from "@presenter-garage/core/lib/change-words";
import { shownGroupName } from "@presenter-garage/core/lib/slide-context";
import { outcomeWhy } from "@presenter-garage/core/lib/outcomes";
import { useI18n } from "../i18n";
import { lineMarks } from "@presenter-garage/core/lib/word-diff";
import { visibleWhitespace } from "@presenter-garage/core/lib/whitespace";
import { ContextLine, LineChange, SlideBlock } from "../slides";
import { ChangeText, FoldableSong, FoldAllButtons } from "../collapse";
import { useFolded } from "../folded";
import { createSaver, type RecoveryChoice, type SaveStatus } from "./saving";
import { Row, type RowProps } from "./row";
import { PlaylistsView } from "./PlaylistsView";
import { RecoveryPanel } from "./RecoveryPanel";

/**
 * The review page: what it writes into and how many changes, in how many
 * presentations, then every change a plan holds, each among the slides around
 * it as the web app draws a finding, with a tick box and a one-line note,
 * for the person to choose which are made, every change said in the
 * page's language by core's `change-words.ts`, as the confirmation form
 * says it, any details it has behind a "?" beside it. Each presentation
 * can be folded away, and all of them at once; every one starts open. See
 * docs/design/guard3-review-file.md; the data is `ReviewData`, built by the
 * MCP server's `review-view.ts`.
 *
 * Served, it saves each choice as it is made (`saving.ts`). As the
 * read-only snapshot, `review.html`, the data is inside the page and
 * nothing can be changed. Every text is set as text: the data is lyrics,
 * and a note is whatever the person typed.
 */

/** What the page asks of the server that served it. */
export interface ReviewConnection {
  /** Save the choices that changed; rejects with the server's words when they were not saved. */
  saveChoices(body: string, keepalive: boolean): Promise<void>;
  /** Write the read-only snapshot beside the review; resolves with its path. */
  saveSnapshot(): Promise<string>;
}

type Status = SaveStatus | { kind: "copySaved"; file: string } | { kind: "copyFailed"; reason: string };

export type ReviewViewProps = { data: ReviewData } & ({ connection: ReviewConnection } | { snapshotAt: string });

/** The words a change is said in, in the page's language. */
function useChangeWords(): ChangeWords {
  const { lang } = useI18n();
  return useMemo(() => wordsFor(lang), [lang]);
}

export function ReviewView(props: ReviewViewProps) {
  const { data } = props;
  const readOnly = !("connection" in props);
  const connection = "connection" in props ? props.connection : undefined;
  const { t, f, plural, lang } = useI18n();
  const r = t.review;
  const words = useChangeWords();
  const p = t.playlistChange;
  // Counted by their own tick boxes: an entry following a song renamed or moved is chosen with that change.
  const playlistNs = data.playlists?.changes.filter(({ follows }) => follows === undefined).map(({ n }) => n) ?? [];
  const title =
    data.files.length === 1
      ? f(r.pageTitle, { name: data.files[0].name })
      : data.files.length === 0 && data.playlists
        ? f(r.pageTitle, { name: p.atTop })
        : plural(r.pageTitleMany, data.files.length, { n: data.files.length });
  // Told from the changes themselves, as the form tells it from the plan's.
  const before = words.beforeWriting({
    ...data.writing,
    paths: data.files.some((file) => file.changes.some((change) => changesPath(change.kind))),
    presentations: data.files.length > 0,
  });
  /** The presentations' part of a count, and the playlists' after it, as the form says them. */
  const withPlaylists = (inFiles: string, playlists: number) =>
    playlists === 0 ? inFiles : data.files.length === 0 ? plural(p.playlistChanges, playlists) : f(p.withPlaylists, { changes: inFiles, playlists: plural(p.playlistChanges, playlists) });
  const warning = [before.cloud, before.closed].filter(Boolean).join(" ");

  const [choices, setChoices] = useState<Record<string, Choice>>(data.choices);
  const [status, setStatus] = useState<Status | undefined>(connection ? { kind: "saved" } : undefined);
  const [saver] = useState(() =>
    connection
      ? createSaver({ send: (body, keepalive) => connection.saveChoices(body, keepalive), onStatus: setStatus })
      : undefined
  );
  const stopped = status?.kind === "stopped";
  const closed = new Set([...data.written, ...data.needNewPlan]);
  const folded = useFolded();

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    const save = saver;
    if (!save) return;
    // Switching to the chat to say "done" takes the focus away: save then, not half a second later.
    const flush = () => void save.flush();
    const hidden = () => document.visibilityState === "hidden" && flush();
    const leaving = (event: BeforeUnloadEvent) => {
      if (save.busy()) event.preventDefault();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("beforeunload", leaving);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("beforeunload", leaving);
    };
  }, [saver]);

  const setTicked = (ns: readonly number[], ticked: boolean) => {
    const open = ns.filter((n) => !closed.has(n));
    if (open.length === 0) return;
    setChoices((before) => ({ ...before, ...Object.fromEntries(open.map((n) => [n, { ...before[n], ticked }])) }));
    saver?.changed(open, { ticked });
  };
  const [recoveryChosen, setRecoveryChosen] = useState<Record<string, RecoveryChoice>>(data.recovery?.kind === "open" ? data.recovery.chosen : {});
  const chooseRecovery = (n: number, choice: RecoveryChoice) => {
    if (data.recovery?.kind !== "open") return;
    setRecoveryChosen((before) => ({ ...before, [n]: choice }));
    saver?.chose(data.recovery.journal, n, choice);
  };
  const setNote = (n: number, note: string) => {
    setChoices((before) => ({ ...before, [n]: { ...before[n], note } }));
    saver?.changed([n], { note });
  };
  const saveCopy = async () => {
    if (!connection || !saver) return;
    await saver.flush();
    // A copy of choices that did not save would show the person what they never kept.
    if (saver.stopped()) return;
    let copied: Status;
    try {
      copied = { kind: "copySaved", file: await connection.saveSnapshot() };
    } catch (e) {
      copied = { kind: "copyFailed", reason: e instanceof Error ? e.message : "" };
    }
    // A save that failed while the copy was written stopped the page: that stays said, and editing stays off.
    setStatus((now) => (now?.kind === "stopped" ? now : copied));
  };

  const inFiles = data.files.flatMap((file) => file.changes.map(({ n }) => n));
  const all = [...inFiles, ...playlistNs];
  const open = inFiles.filter((n) => !closed.has(n));
  const chosen = open.filter((n) => choices[n]?.ticked).length;
  // Presentations counted as their changes are: those holding any still open, and of them, those with any chosen.
  const openNs = data.files.map((file) => file.changes.map(({ n }) => n).filter((n) => !closed.has(n)));
  // The playlists' part counted of all of theirs still open, even with none chosen: never left out as if there were none.
  const openPlaylists = playlistNs.filter((n) => !closed.has(n));
  const ofPlaylists = plural(p.chosenPlaylistChanges, openPlaylists.length, { chosen: openPlaylists.filter((n) => choices[n]?.ticked).length });
  const inPresentations = words.chosenIn({
    chosen,
    changes: open.length,
    chosenPresentations: openNs.filter((ns) => ns.some((n) => choices[n]?.ticked)).length,
    presentations: openNs.filter((ns) => ns.length > 0).length,
  });
  const chosenIn =
    playlistNs.length === 0 ? inPresentations : data.files.length === 0 ? ofPlaylists : f(p.withPlaylists, { changes: inPresentations, playlists: ofPlaylists });
  const when = (at: string) => new Date(at).toLocaleString(lang);
  const said =
    status === undefined
      ? "snapshotAt" in props && f(r.asOf, { at: when(props.snapshotAt) })
      : status.kind === "saving"
        ? r.saving
        : status.kind === "saved"
          ? r.saved
          : status.kind === "copySaved"
            ? f(r.copySaved, { file: status.file })
            : status.kind === "copyFailed"
              ? f(r.copyFailed, { reason: status.reason })
              : "";

  return (
    <div className="review">
      <header className="review-head">
        <h1>{readOnly ? r.titleSnapshot : r.title}</h1>
        <div className="review-target">
          {data.writing.to.map((to, i) => (
            <p key={i} className="review-to">
              {words.writingTo(to)}
            </p>
          ))}
          <p>{withPlaylists(words.changesIn(inFiles.length, data.files.length), playlistNs.length)}</p>
        </div>
        <p className="sub">{readOnly ? r.introSnapshot : r.intro}</p>
        <p className="review-warning">{warning}</p>
        <div className="review-actions">
          {!readOnly && (
            <>
              <button type="button" className="btn" disabled={stopped} onClick={() => setTicked(all, true)}>
                {r.selectAll}
              </button>
              <button type="button" className="btn" disabled={stopped} onClick={() => setTicked(all, false)}>
                {r.deselectAll}
              </button>
            </>
          )}
          {/* Folding changes nothing chosen, so it stays on in a snapshot and after a save fails. */}
          <FoldAllButtons onFold={() => folded.foldAll([...data.files.map((_, i) => String(i)), "playlists"])} onOpen={folded.openAll} />
          {!readOnly && (
            <button type="button" className="btn" disabled={stopped} onClick={() => void saveCopy()}>
              {r.saveCopy}
            </button>
          )}
        </div>
        <p className="review-status">
          <span>{f(r.chosenAll, { what: chosenIn })}</span>
          {said && " · "}
          <span role="status">{said}</span>
        </p>
        {stopped && (
          <p className="review-problem" role="alert">
            {f(r.notSaved, { reason: status.reason })}
          </p>
        )}
      </header>

      {data.runs.map((run, i) => (
        <div className="review-runs" key={i}>
          {run.pending ? (
            <p className="review-problem" role="alert">
              {run.pending === "elsewhere"
                ? f(r.runElsewhere, { at: when(run.at), lockAt: run.lock?.at ? when(run.lock.at) : r.unknownTime, pid: String(run.lock?.pid || r.unknownProcess) })
                : f(run.pending === "running" ? r.runRunning : run.writes === "playlists" ? r.runUnsavedPlaylists : run.writes === "both" ? r.runUnsavedBoth : r.runUnsaved, { at: when(run.at) })}
            </p>
          ) : (
            <p>{plural(r.run, run.files.length, { at: when(run.at), written: run.files.filter((file) => file.written).length })}</p>
          )}
          {/* A file can be written and still not read back as promised: that is said too, not hidden behind the count. */}
          {run.files
            .filter((file) => !file.written || file.reason || file.entriesBroken)
            .map((file, j) => (
              <p key={j}>
                {f(file.written ? r.writtenBut : r.notWritten, { name: file.name, why: outcomeWhy(t.tools.presentations, file) })}
              </p>
            ))}
        </div>
      ))}

      <main>
        {data.recovery && <RecoveryPanel recovery={data.recovery} chosen={recoveryChosen} disabled={readOnly || stopped} onChoose={chooseRecovery} />}
        {data.files.map((file, i) => (
          <FileView
            key={i}
            file={file}
            choices={choices}
            data={data}
            readOnly={readOnly}
            disabled={stopped}
            folded={folded.isFolded(String(i))}
            onFold={() => folded.toggle(String(i))}
            onTick={setTicked}
            onNote={setNote}
          />
        ))}
        {data.playlists && (
          <PlaylistsView
            changes={data.playlists.changes}
            choices={choices}
            data={data}
            readOnly={readOnly}
            disabled={stopped}
            folded={folded.isFolded("playlists")}
            onFold={() => folded.toggle("playlists")}
            onTick={setTicked}
            onNote={setNote}
          />
        )}
      </main>
    </div>
  );
}

/**
 * One presentation: its changes among the slides around them, and its own
 * select and deselect all, under a heading that folds them away and still
 * says how many it holds and how many are chosen.
 */
function FileView({
  file,
  choices,
  data,
  readOnly,
  disabled,
  folded,
  onFold,
  onTick,
  onNote,
}: {
  file: ViewFile;
  choices: Record<string, Choice>;
  data: ReviewData;
  readOnly: boolean;
  disabled: boolean;
  folded: boolean;
  onFold: () => void;
  onTick: (ns: readonly number[], ticked: boolean) => void;
  onNote: (n: number, note: string) => void;
}) {
  const { t, plural } = useI18n();
  const r = t.review;
  const words = useChangeWords();
  const byN = new Map(file.changes.map((change) => [change.n, change]));
  const ns = file.changes.map(({ n }) => n);
  const row = (n: number) => (
    <ChangeRow
      key={n}
      change={byN.get(n)!}
      choice={choices[n] ?? { ticked: false }}
      written={data.written.includes(n)}
      unread={data.unread?.includes(n)}
      needNewPlan={data.needNewPlan.includes(n)}
      readOnly={readOnly}
      disabled={disabled}
      onTick={onTick}
      onNote={onNote}
    />
  );
  // Every change it holds, and every tick box ticked, as the boxes show them, written ones included.
  const chosen = ns.filter((n) => choices[n]?.ticked).length;
  return (
    <section className="card finding">
      <FoldableSong
        heading="h2"
        name={file.name}
        counts={<span className="song-counts">{plural(r.chosen, ns.length, { chosen })}</span>}
        folded={folded}
        onToggle={onFold}
      >
        {!readOnly && (
          <div className="review-actions">
            <button type="button" className="btn" disabled={disabled} onClick={() => onTick(ns, true)}>
              {r.selectFile}
            </button>
            <button type="button" className="btn" disabled={disabled} onClick={() => onTick(ns, false)}>
              {r.deselectFile}
            </button>
          </div>
        )}
        {file.runs.map((run) => (
          <div className="context-run" key={run[0].slideIndex}>
            {run.map((slide) => (
              <SlideBlock
                key={slide.slideIndex}
                slideIndex={slide.slideIndex}
                group={shownGroupName(slide.group ?? "")}
                macros={words.macroNames(slide.macros)}
                holds={slide.holds}
                empty={slide.entries.length === 0}
              >
                {slide.entries.map((entry, i) => ("n" in entry ? row(entry.n) : <ContextLine key={`line-${i}`} text={entry.text} />))}
              </SlideBlock>
            ))}
          </div>
        ))}
        {file.stray.length > 0 && <ul className="rows">{file.stray.map(row)}</ul>}
      </FoldableSong>
    </section>
  );
}

/** One change: its tick box and where it is, what it does, and its note. */
function ChangeRow({ change, ...row }: { change: ViewChange } & Omit<RowProps, "n" | "where" | "children">) {
  const { t, f } = useI18n();
  const r = t.review;
  const words = useChangeWords();
  const where = change.kind === "line" ? words.lineWhere(change) : words.changeWhere(change);
  return (
    <Row n={change.n} where={where} {...row}>
      {change.kind !== "line" ? (
        <ChangeText said={words.describeChange(change)}>
          {/* A name, or a library, as it is over what it would be, the part that changes marked, as a line's words are. */}
          {(change.kind === "renamePresentation" || change.kind === "movePresentation") && (
            // Given as a line is, its whitespace made visible as the marks show it: a doubled space taken out is never no change.
            <LineChange before={visibleWhitespace(change.before)} after={visibleWhitespace(change.after)} marks={lineMarks(change.before, change.after)} />
          )}
        </ChangeText>
      ) : (
        <>
          <LineChange
            before={change.before}
            after={change.after}
            label={change.insert === "before" ? r.addedBefore : change.insert === "after" ? r.addedAfter : undefined}
            marks={change.marks}
          />
          {change.styling && change.styling.length > 0 && <div className="why">{f(r.styling, { list: words.stylingList(change.styling) })}</div>}
        </>
      )}
    </Row>
  );
}
