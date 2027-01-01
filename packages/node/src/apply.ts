// Kept whole: the one write path under Node, read top to bottom against the
// four guards; its two halves, and a recovery beside them, share one queue.
import path from "node:path";
import { groupBy } from "@presenter-garage/core/lib/collections";
import type { FileOutcome } from "@presenter-garage/core/lib/outcomes";
import { countEdits, type Edit } from "@presenter-garage/core/lib/edit";
import { FixError, fixFiles } from "@presenter-garage/core/lib/fixes";
import { UserError, isInside, readFoundFile } from "./workspace";
import { tickedEdits, type Plan } from "./plans";
import { databaseAt } from "./database";
import { stageDatabaseEdits, type DatabaseOutcome, type StagedDatabaseWrite } from "./database-write";
import { corePathOf } from "./database-path";
import { checkLockFolder, lockFile } from "./file-lock";
import { backUpReplacements, backupFailed, errorDetail, openBackupDir, replaceBackedUp, sha256, type Replacement } from "./write";
import { pathAfter } from "./path-change";
import { keptStill, playedNow, playlistLibraries, quoted, samePath } from "./renames";
import { astrayAfter } from "./entry-rule";
import { brokenEntries, followedBy, journalFor, notFollowed, playlistsAfter, withoutFollowed, type Followed, type PlaylistWrite } from "./playlist-follow";
import { defaultJournalsDir, JOURNAL, startJournal, surelyWritten, type ClosedAs, type FoundJournal, type OpenJournal } from "./journal";
import { openRunWritten } from "./open-run";
import { recoverNow, type Recovered, type RecoveryChoice } from "./recovery";
import { droppedDetail, playlistOutcome, playlistReplacement, songDocuments, tickedPlaylistChanges } from "./playlist-write";

/**
 * Applying a plan: the only step that writes, and only the changes the
 * person left ticked: lines of text, and structural changes. See AGENTS.md for the four guards and where each is kept.
 */

export interface AppliedFile extends FileOutcome {
  name: string;
  /** The system's own words, in English, when there are any. */
  detail?: string;
}

/** A file's chosen edits in counts, the structural ones only when there are any. */
export function counted(edits: readonly Edit[]): Pick<AppliedFile, "lines" | "structural"> {
  const { lines, structural } = countEdits(edits);
  return structural ? { lines, structural } : { lines };
}

/**
 * Each presentation of a database renamed, said with the library list it
 * took with it: given its new path once written, and the list's read-back
 * failure where the list was committed but did not read back as written,
 * so the page never shows the rename or its entries as plainly written
 * (`unreadIn()`); and where the list was refused, why, beside each rename
 * rolled back with it.
 */
export function renamesWithLibrary(files: AppliedFile[], renamed: ReadonlyMap<string, string>, library: Pick<DatabaseOutcome, "written" | "reason" | "detail"> | undefined): void {
  for (const file of files) {
    const to = renamed.get(file.path);
    if (to === undefined) continue;
    if (file.written) {
      file.renamedTo = to;
      if (library?.written && library.reason === "readBackFailed" && !file.reason) {
        Object.assign(file, { reason: "readBackFailed", ...(library.detail && { detail: library.detail }) });
        delete file.verified;
      }
    } else if (file.reason === "rolledBack" && library?.reason && library.reason !== "rolledBack") {
      Object.assign(file, { reason: "libraryUnwritten", detail: library.detail });
    }
  }
}

/** The apply in progress, if any; the next waits for it. */
let applying: Promise<unknown> = Promise.resolve();

/**
 * Apply what the person left ticked, one plan at a time.
 *
 * `fixFiles` -- the same run the web app makes -- puts every file through
 * `applyFixes` again from bytes read now: the plan was made from bytes read
 * then, and `applyFixes` is where the fidelity gate and the read-back of every
 * line live. Only files that pass are backed up and written, and every
 * file of every root is backed up before any is written.
 *
 * Two plans for the same song, confirmed at once, would otherwise both read
 * the same original and both pass the check before either renamed: the
 * second would land over the first, and both would report success. In
 * series, the second finds the file changed and is refused as stale.
 *
 * A refusal's `detail` is the system's own words, if any; each surface puts
 * its sentence for `reason` in front of them in its own language.
 */
export function applyPlan(
  roots: readonly string[],
  plan: Plan,
  ticked: ReadonlySet<number>,
  backupDir: string,
  signal?: AbortSignal,
  journalsDir: string = defaultJournalsDir()
): Promise<{ backupFolder?: string; files: AppliedFile[] }> {
  const run = applying.then(() => applyPlanNow(roots, plan, ticked, backupDir, signal, journalsDir));
  applying = run.catch(() => undefined);
  return run;
}

/**
 * Recover a run stopped between its songs and its playlists (#189), as the
 * person chose song by song, in the same queue as every apply: the one other
 * entry to the write path from Node, under the same four guards
 * (`recoverNow()` in `recovery.ts` says where each is kept).
 */
export function applyRecovery(
  roots: readonly string[],
  found: FoundJournal,
  choices: ReadonlyMap<string, RecoveryChoice>,
  backupDir: string,
  journalsDir: string = defaultJournalsDir(),
  signal?: AbortSignal
): Promise<Recovered> {
  const run = applying.then(() => recoverNow(roots, found, choices, backupDir, journalsDir, signal));
  applying = run.catch(() => undefined);
  return run;
}

/** The client gave up on the call; nothing may be written behind its back. */
function stopIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new UserError("The call was cancelled before anything was written, so nothing was.");
}

/**
 * The replacements still to be written once every rename or move of a song
 * a playlist plays now is taken out, refused with the playlists named, as the planner refuses
 * it: ProPresenter 7 saves its playlists when it quits, so one can come to
 * play a song between the plan and its writing. Read again just before the
 * backups, as the files are; where the playlists cannot be read, every
 * rename is refused and the other changes go ahead. An entry of `follow`'s
 * document playing a song is no refusal where it is among those following
 * it, so written with it (`notFollowed()`); any other is.
 */
async function notPlayed(
  roots: readonly string[],
  replacements: Replacement[],
  files: AppliedFile[],
  shows: Map<string, Promise<boolean>>,
  follow?: Followed
): Promise<Replacement[]> {
  const renamed = replacements.filter((r) => r.to !== undefined).map((r) => r.path);
  if (renamed.length === 0) return replacements;
  const refuse = (p: string, reason: "inPlaylist" | "playlistsUnread" | "stale", detail: string) =>
    Object.assign(files.find((file) => file.path === p)!, { reason, detail });
  const played = new Map<string, string[]>();
  let gone = new Map<string, string[]>();
  try {
    const to = new Map(replacements.flatMap((r) => (r.to === undefined ? [] : [[r.path, r.to] as const])));
    for (const [p, names] of await playedNow(roots, renamed, shows, follow?.document, to)) played.set(p, names);
    if (follow) {
      const now = await notFollowed(
        roots,
        follow,
        replacements.flatMap((r) => (r.to === undefined ? [] : [{ path: r.path, to: r.to }]))
      );
      for (const [p, names] of now.unfollowed) played.set(p, [...new Set([...(played.get(p) ?? []), ...names])]);
      gone = now.gone;
    }
  } catch (e) {
    // Its paths inside the workspace, as every answer gives them.
    const message = roots.reduce((text, root) => text.split(root + path.sep).join(""), (e as Error).message);
    for (const p of renamed) refuse(p, "playlistsUnread", message);
    return replacements.filter((r) => r.to === undefined);
  }
  for (const [p, names] of played) refuse(p, "inPlaylist", quoted(names));
  // A rename whose entry no longer plays it is refused with its follows, never written with that entry silently left out.
  for (const [p, entries] of gone) if (!played.has(p)) refuse(p, "stale", quoted(entries));
  return replacements.filter((r) => !played.has(r.path) && !gone.has(r.path));
}

/**
 * The replacements still to be written once every rename or move whose
 * playlists are locked by another Presenter Garage process is taken out,
 * refused as `locked`: the playlists `notPlayed()` reads for each, locked
 * (`lockFile()`) before it reads them and held, in `held`, until every path
 * change of the run has settled. A playlist write takes the same lock, so no
 * playlist comes to play a song between that check and its rename, nor a
 * song change its path between a playlist write's check of it and its
 * writing. Library before song, as file-lock.ts says; nothing waits.
 */
async function lockPlaylistsOf(
  roots: readonly string[],
  replacements: Replacement[],
  files: AppliedFile[],
  held: { path: string; release: () => Promise<void> }[],
  shows: Map<string, Promise<boolean>>
): Promise<Replacement[]> {
  const renamed = replacements.filter((r) => r.to !== undefined).map((r) => r.path);
  if (renamed.length === 0) return replacements;
  const libraries = await playlistLibraries(roots, renamed, shows);
  const refusals = new Map<string, Pick<AppliedFile, "reason" | "detail">>();
  for (const library of [...new Set([...libraries.values()].flat())].sort()) {
    try {
      const lock = await lockFile(library);
      if ("release" in lock) held.push({ path: library, release: lock.release });
      else refusals.set(library, { reason: "locked", detail: `the playlists that could play it are locked: ${lock.detail}` });
    } catch (e) {
      refusals.set(library, { reason: "writeFailed", detail: `the playlists that could play it could not be locked: ${errorDetail(e)}` });
    }
  }
  const refused = new Set<string>();
  for (const p of renamed) {
    const why = (libraries.get(p) ?? []).map((library) => refusals.get(library)).find((refusal) => refusal !== undefined);
    if (!why) continue;
    Object.assign(files.find((file) => file.path === p)!, why);
    refused.add(p);
  }
  return replacements.filter((r) => !refused.has(r.path));
}

/**
 * Refuse the whole plan if `writes` would write the files of a run stopped
 * half done (#189), or under way in another process (`openRunWritten()`),
 * naming them from the root holding each, or whole where none does.
 */
async function refuseOpenRun(journalsDir: string, roots: readonly string[], writes: readonly string[]): Promise<void> {
  const stopped = await openRunWritten(journalsDir, writes);
  if (!stopped) return;
  const said = stopped.files
    .map((file) => {
      const holding = roots.find((root) => isInside(root, file));
      return holding === undefined ? file : path.relative(holding, file).split(path.sep).join("/");
    })
    .join(", ");
  // Offered only where its whole workspace is open (`findJournal()`), and only by the MCP server: from a library alone, or the desktop app, applying again is only refused again.
  const thenAsked =
    "Open the whole workspace (its ProPresenter folder, or the folder above it, not one library of it) and apply again with apply_edits: the person is then asked, there or on a review's page, to finish or put back that run. The desktop app does not offer that.";
  if (stopped.kind === "unreadable") {
    throw new UserError(
      `A run stopped half done in this workspace recorded these files (${said}), but one of its files cannot be read right now, and this plan would write them, so nothing was written. ` +
        `Wait until it can be read (a file a sync tool keeps online only, say, downloaded again). ${thenAsked}`
    );
  }
  if (stopped.kind === "displaced") {
    const journal = path.join(stopped.backupFolder, JOURNAL);
    throw new UserError(
      `A run stopped half done in a workspace whose folder is no longer there holds these files as they are now (${said}), and this plan would write them, so nothing was written. ` +
        `Put the workspace's folder back where it was, under its old name. ${thenAsked} ` +
        `If that workspace is gone for good, or this is another copy of it, delete ${journal} (its backups stay beside it) and apply again.`
    );
  }
  if (stopped.kind === "unreachable") {
    throw new UserError(
      `A run stopped half done in this workspace recorded these files (${said}), but its backup folder, ${stopped.backupFolder}, cannot be reached right now, and this plan would write them, so nothing was written. ` +
        `Reconnect the disk holding it. ${thenAsked}`
    );
  }
  if (stopped.kind === "inProgress") {
    throw new UserError(
      `A rename or move under way in another Presenter Garage window or process is writing this workspace's files (${said}), and this plan would write them too, so nothing was written. Apply again once it has finished (${stopped.held}).`
    );
  }
  throw new UserError(
    `A run stopped half done in this workspace waits to be finished or put back, and this plan would write its files (${said}), so nothing was written. ` +
      `${thenAsked} Then the plan can be made again.`
  );
}

/**
 * The run, in two halves, so AGENTS.md's second guard holds for the whole
 * call and not only for each root by itself: a plan can span several roots,
 * a database and a folder of `.pro` files, or two databases.
 *
 * 1. Every database is taken and stays held, its rows checked and backed
 *    up; every `.pro` file is read, checked and backed up. Nothing changes.
 * 2. Only once every backup is made and read back, and the call is still
 *    wanted, does each group write.
 *
 * A backup that fails anywhere writes nothing anywhere. A refusal in the
 * first half -- ProPresenter open, a database that cannot be written --
 * refuses the whole call, which is clearest while nothing has been written.
 */
async function applyPlanNow(
  roots: readonly string[],
  plan: Plan,
  ticked: ReadonlySet<number>,
  backupDir: string,
  signal: AbortSignal | undefined,
  journalsDir: string
): Promise<{ backupFolder?: string; files: AppliedFile[] }> {
  // Checked when this run's turn comes, not only when it joined the queue: a
  // client can give up while an earlier apply is still writing.
  stopIfCancelled(signal);
  let opened: string | undefined;
  const openBackups = async () => (opened ??= await openBackupDir(backupDir, roots));

  const inDatabases: AppliedFile[] = [];
  /** Each database's run, with its presentations renamed, by path, and the library list it changes with them. */
  const staged: { write: StagedDatabaseWrite; files: AppliedFile[]; renamed: Map<string, string>; library: string }[] = [];
  // The playlist changes left ticked, written with the database they are in or beside the `.pro` files.
  const playlists = plan.playlists;
  // A change into a playlist whose creation was left unticked is left out alone; the others are written.
  const playlistChanges = playlists && tickedPlaylistChanges(playlists, ticked);
  const playlistFile = playlists && playlistOutcome(playlists, playlistChanges!.changes.length);
  if (playlistFile && playlistChanges!.changes.length === 0) playlistFile.reason = playlistChanges!.dropped.length > 0 ? "needsChange" : "unchanged";
  const dropped = playlistChanges && playlistChanges.changes.length > 0 && playlistChanges.dropped.length > 0 ? droppedDetail(playlistChanges.why) : undefined;
  const playlistsIn = playlists?.database && !playlistFile!.reason ? playlists.database.root : undefined;
  // A run that replaces any file locks each one as it does (`lockFile()`): one that could not would back everything up and then
  // write nothing, so it is refused first, before any database is taken or backup made.
  const replacesFiles =
    plan.files.some((file) => !file.database && tickedEdits(file, ticked).length > 0) || (!!playlists && !playlists.database && !playlistFile!.reason);
  // A run stopped half done (#189) is left as its journal records it until the person finishes or undoes it: a plan confirmed
  // since, by another call or the desktop app, that would write its playlists or a song it moved is refused whole, here in the
  // queue, before any lock or backup, as is one that would write the files of a run another process has under way. Anything
  // else in the workspace is still written. Its files are named from the root that holds them, or whole where none does.
  const writes = [
    ...plan.files
      .filter((file) => !file.database && tickedEdits(file, ticked).length > 0)
      .flatMap((file) => [file.path, pathAfter(file.path, tickedEdits(file, ticked))].filter((p): p is string => p !== undefined)),
    ...(playlists && !playlists.database && !playlistFile!.reason ? [playlists.path] : []),
  ];
  await refuseOpenRun(journalsDir, roots, writes);
  if (replacesFiles) await checkLockFolder();
  /** The playlist document's outcome, wherever it is: said last, after the presentations'. */
  const playlistFiles = playlistFile ? [playlistFile] : [];
  // The playlists a rename or move reads, locked until every path change of the run has settled (`lockPlaylistsOf()`).
  const playlistLocks: { path: string; release: () => Promise<void> }[] = [];
  // The journal of songs whose entries follow them (#189), held for the whole run; closed, unless a song's path changed
  // and its entries' playlists were not written after it, when it is left for a person to finish or undo.
  let journal: OpenJournal | undefined;
  let closeAs: ClosedAs | undefined = "nothingHalfDone";
  try {
    const byDatabase = groupBy(
      plan.files.filter((file) => file.database),
      (file) => file.database!.root
    );
    if (playlistsIn !== undefined && !byDatabase.has(playlistsIn)) byDatabase.set(playlistsIn, []);
    for (const [root, group] of byDatabase) {
      const chosen = group.map((file) => tickedEdits(file, ticked));
      const files: AppliedFile[] = group.map((file, i) => ({ path: file.path, name: file.name, ...counted(chosen[i]), written: false }));
      const withPlaylists = root === playlistsIn;
      if (withPlaylists) files.push(playlistFile!);
      inDatabases.push(...files);
      // Nothing ticked here: nothing to back up, so no backup folder is needed to say so.
      if (chosen.every((edits) => edits.length === 0) && !withPlaylists) {
        for (const file of files) file.reason = "unchanged";
        continue;
      }
      const database = await databaseAt(root);
      if (!database) throw new UserError(`${root} is no longer a ProPresenter 22 workspace, so nothing in it was written.`);
      stopIfCancelled(signal);
      // Each presentation renamed or moved, by its path: the path it would have, and the number of its change, which its entries follow.
      const renamed = new Map<string, string>();
      const renameOf = new Map<string, number>();
      group.forEach((file, i) => {
        const to = pathAfter(file.path, chosen[i]);
        const n = file.edits.find(({ edit }) => edit.kind === "renamePresentation" || edit.kind === "movePresentation")?.n;
        if (to === undefined || n === undefined) return;
        renamed.set(file.path, to);
        renameOf.set(file.path, n);
      });
      const follow = withPlaylists && renamed.size > 0 ? followedBy(playlists!, playlistChanges!, renameOf) : undefined;
      // A rename or move, the library list's item and the playlist entries following it: written together or not at all (`bound`).
      const bound = renamed.size > 0 ? { bound: true as const } : {};
      const cloud = group.some((file) => file.database!.cloud === true);
      // The library list has no path of its own: its outcome and backup go by this name, beside the workspace's folders.
      const library = path.join(root, "LibraryData");
      const write = await stageDatabaseEdits(
        database,
        roots,
        await openBackups(),
        [
          ...group.map((file, i) => ({
            path: file.path,
            documentId: file.database!.documentId,
            sha256: file.sha256,
            cloud: file.database!.cloud === true,
            edits: chosen[i],
            ...(renamed.has(file.path) && {
              pathChange: { from: corePathOf(root, file.path), to: corePathOf(root, renamed.get(file.path)!), follows: [...(follow?.entries.get(file.path) ?? [])] },
              bound: true as const,
            }),
          })),
          ...(renamed.size > 0
            ? [
                {
                  path: library,
                  documentId: new Uint8Array(0),
                  sha256: "",
                  cloud,
                  edits: [],
                  library: [...renamed].map(([from, to]) => ({ from: corePathOf(root, from), to: corePathOf(root, to) })),
                  bound: true as const,
                },
              ]
            : []),
          ...(withPlaylists
            ? [
                {
                  path: playlists!.path,
                  documentId: playlists!.database!.documentId,
                  sha256: playlists!.sha256,
                  cloud: playlists!.database!.cloud === true,
                  edits: [],
                  playlists: {
                    changes: playlistChanges!.changes,
                    seen: playlists!.seen,
                    songs: await songDocuments(playlistChanges!.changes),
                    ...(playlists!.database!.media && { media: playlists!.database!.media }),
                  },
                  ...(playlistChanges!.follows.some((n) => n !== undefined) && bound),
                },
              ]
            : []),
        ]
      );
      staged.push({ write, files, renamed, library });
    }

    const onDisk = plan.files.filter((file) => !file.database);
    const planned = new Map(onDisk.map((file) => [file.path, file]));
    const originals = new Map<string, Uint8Array>();
    const fixed = await fixFiles(
      onDisk.map((file) => ({ path: file.path, edits: tickedEdits(file, ticked) })),
      {
        read: async (p) => {
          const { bytes } = await readFoundFile(p);
          if (sha256(bytes) !== planned.get(p)!.sha256) throw new FixError("stale");
          originals.set(p, bytes);
          return bytes;
        },
      }
    );
    const onDiskFiles: AppliedFile[] = fixed.map(({ path: p, lines, structural, reason }) => ({
      path: p,
      name: planned.get(p)!.name,
      lines,
      ...(structural ? { structural } : {}),
      written: false,
      reason,
    }));
    // A file whose ticked edits rename or move it is written at its new path, the old one taken away once it reads back.
    const written: Replacement[] = [];
    // Each rename or move by the number of its change, which the playlist entries following it are written with.
    const pathChangeOf = new Map<string, number>();
    for (const { path: p, bytes } of fixed.filter((outcome) => outcome.bytes)) {
      const edits = tickedEdits(planned.get(p)!, ticked);
      // A duplicate marked only while the copy kept is as its set was shown, so a set is never left with no unmarked copy.
      const gone = await keptStill(edits);
      if (gone !== undefined) {
        Object.assign(onDiskFiles.find((file) => file.path === p)!, { reason: "keptChanged", detail: gone });
        continue;
      }
      const to = pathAfter(p, edits);
      // Checked again by the writer, just before the old file goes.
      const kept = edits.flatMap((edit) => (edit.kind === "renamePresentation" && edit.keep ? [edit.keep] : []))[0];
      // A move alone changes nothing in the file: once every check has passed on the message re-encoded, the bytes go as they
      // were read, so one ProPresenter encoded its own way is not re-encoded by the move. The writer reads back these.
      const moveOnly = edits.length === 1 && edits[0].kind === "movePresentation";
      written.push({ path: p, original: originals.get(p)!, updated: moveOnly ? originals.get(p)! : bytes!, ...(to !== undefined && { to }), ...(kept && { keep: kept }) });
      const n = planned.get(p)!.edits.find(({ edit }) => edit.kind === "renamePresentation" || edit.kind === "movePresentation")?.n;
      if (to !== undefined && n !== undefined) pathChangeOf.set(p, n);
    }
    // A folder of `.pro` files' playlists: their entries following a song renamed or moved, by that song.
    const inFolder = !!playlists && !playlists.database && !playlistFile!.reason;
    const follow = inFolder ? followedBy(playlists!, playlistChanges!, pathChangeOf) : undefined;
    // One answer to which folders are ProPresenter's for the lock and the check made under it, so the playlists checked are
    // the ones locked even if a Playlists, Configuration or Themes folder appears or goes in between (`libraryPlace()`).
    const shows = new Map<string, Promise<boolean>>();
    const presentations = await notPlayed(roots, await lockPlaylistsOf(roots, written, onDiskFiles, playlistLocks, shows), onDiskFiles, shows, follow);
    // The playlists of a folder of `.pro` files, written by this run, locked now if a rename's lock does not hold them already,
    // and held until the run ends: a run of another process that journals them holds the same lock while it moves its songs,
    // so the look again below, under it, sees every such run that started since the first look.
    if (inFolder && !(await Promise.all(playlistLocks.map((lock) => samePath(lock.path, playlists!.path)))).some(Boolean)) {
      const lock = await lockFile(playlists!.path).catch(() => undefined);
      // Not taken: the writer tries again inside the file's own lock and says why it could not.
      if (lock && "release" in lock) playlistLocks.push({ path: playlists!.path, release: lock.release });
    }
    // Again inside the playlists' lock, before any backup or write: a run stopped, or under way, since the first look.
    await refuseOpenRun(journalsDir, roots, writes);
    // The playlists, one more file of the run, checked now and backed up with the rest: their changes, but an entry
    // following a song left unwritten, and every rename or move of a song whose entries follow it left out if they cannot be.
    let playlistWrite: PlaylistWrite | undefined;
    let replacements = presentations;
    if (inFolder) {
      onDiskFiles.push(playlistFile!);
      const going = new Set(presentations.flatMap((r) => (pathChangeOf.has(r.path) ? [pathChangeOf.get(r.path)!] : [])));
      const keep = playlistChanges!.changes.map((_, i) => playlistChanges!.follows[i] === undefined || going.has(playlistChanges!.follows[i]!));
      const changes = playlistChanges!.changes.filter((_, i) => keep[i]);
      const follows = playlistChanges!.follows.filter((_, i) => keep[i]);
      if (changes.length === 0) {
        delete playlistFile!.structural;
        playlistFile!.reason = "noneFollowed";
      } else {
        playlistFile!.structural = changes.length;
        const held = (await Promise.all(playlistLocks.map((lock) => samePath(lock.path, playlists!.path)))).some(Boolean);
        const replacement = await playlistReplacement(roots, playlists!, changes, playlistFile!, held);
        if (replacement) playlistWrite = { replacement, changes, follows };
        else replacements = withoutFollowed(presentations, pathChangeOf, follows, onDiskFiles, playlistFile!);
      }
    }
    if (playlistWrite) replacements = [...replacements, playlistWrite.replacement];
    const backedUp = replacements.length > 0 ? await backUpReplacements(roots, await openBackups(), replacements) : undefined;
    // Made after every backup and before any write, a database's included, and read back as a backup is: one that cannot be
    // made fails the run as a backup that cannot.
    let journalFailed: string | undefined;
    const journalled =
      playlistWrite && backedUp?.backups
        ? journalFor(roots, replacements, pathChangeOf, playlistWrite, playlists!, follow, (p) => tickedEdits(planned.get(p)!, ticked), backedUp.backups[replacements.length - 1])
        : undefined;
    if (journalled) {
      try {
        journal = await startJournal(backedUp!.backupFolder!, journalled, journalsDir, roots);
      } catch (e) {
        journalFailed = `the record of the songs' playlist entries, to finish or undo them should the run stop, could not be made (${errorDetail(e)})`;
      }
    }
    /** These files' outcomes from the writer's, matched by path. */
    const record = (files: AppliedFile[], outcomes: readonly { path: string }[]) => {
      const byPath = new Map(outcomes.map((outcome) => [outcome.path, outcome]));
      for (const file of files) Object.assign(file, byPath.get(file.path));
    };
    /** A database's outcomes, as `record()`, each rename said with its library list's (`renamesWithLibrary()`). */
    const recordDatabase = (files: AppliedFile[], outcomes: readonly DatabaseOutcome[], renamed: ReadonlyMap<string, string>, libraryAt: string) => {
      record(files, outcomes);
      renamesWithLibrary(files, renamed, outcomes.find((outcome) => outcome.path === libraryAt));
    };
    const waiting = new Set(replacements.map((r) => r.path));
    const onDiskWaiting = onDiskFiles.filter((file) => waiting.has(file.path));

    const folders = [...staged.map(({ write }) => write.backupFolder), backedUp?.backupFolder].filter((f): f is string => !!f);
    const backupFolder = folders[0];
    const everyFile = () => {
      // Said once the run is done, unless the writer said why the document was not written.
      if (dropped && playlistFile && !playlistFile.reason) playlistFile.detail = dropped;
      return [...new Set([...inDatabases, ...onDiskFiles, ...playlistFiles])];
    };
    for (const { write, files, renamed, library } of staged) recordDatabase(files, write.outcomes, renamed, library);

    // Why a backup could not be made, wherever one could not.
    const failed = [...staged.map(({ write }) => write.backupFailed), backedUp?.detail, journalFailed].find((detail) => detail !== undefined);
    if (failed !== undefined) {
      const elsewhere = `another file's backup could not be made (${failed}), so nothing at all was written`;
      for (const { write, files, renamed, library } of staged) {
        write.abandon("backupFailed", elsewhere);
        recordDatabase(files, write.outcomes, renamed, library);
      }
      if (backedUp) record(onDiskWaiting, backupFailed(replacements, journalFailed ?? (backedUp.backups ? elsewhere : backedUp.detail)));
      return { backupFolder, files: everyFile() };
    }

    // The last moment nothing has changed: every backup is made and flushed,
    // which takes time, and the client can give up during it.
    if (signal?.aborted) {
      throw new UserError(
        `The call was cancelled before anything changed, so nothing was written.` +
          (folders.length > 0 ? ` Its backups are in ${folders.join(" and ")}.` : "")
      );
    }

    /**
     * A writer that throws once something has been written -- a commit the
     * store would not take -- would otherwise tell the person nothing was
     * written and lose where its backup went, so the refusal becomes these
     * files' outcome instead and the rest go ahead, their backups made.
     */
    const refuseOrRecord = (e: unknown, files: AppliedFile[]) => {
      if (!inDatabases.some((file) => file.written)) throw e;
      for (const file of files) Object.assign(file, { written: false, reason: "writeFailed", detail: (e as Error).message });
    };
    for (const { write, files, renamed, library } of staged) {
      try {
        await write.commit();
        recordDatabase(files, write.outcomes, renamed, library);
      } catch (e) {
        refuseOrRecord(e, files.filter((file) => !file.reason));
      }
    }
    if (backedUp?.backups) {
      // The presentations first, then the playlists, their entries following only the songs whose path did change.
      const last = playlistWrite ? replacements.length - 1 : replacements.length;
      closeAs = undefined;
      const outcomes = await replaceBackedUp(roots, replacements.slice(0, last), backedUp.backups.slice(0, last));
      record(onDiskWaiting, outcomes);
      // No journalled song's path changed: nothing is half done, whatever the playlists do now.
      if (!outcomes.some((o) => o.written && o.renamedTo !== undefined && journalled?.songs.some((s) => s.from === o.path))) closeAs = "nothingHalfDone";
      if (playlistWrite) {
        // Each follow of a song's own file read back first: one whose new path does not open the song written leaves the playlists as they were.
        const moved = new Set(outcomes.filter((o) => o.written && o.renamedTo !== undefined).map((o) => o.path));
        const astray = follow?.lands ? await astrayAfter(follow.lands, moved) : [];
        if (astray.length > 0) Object.assign(playlistFile!, { reason: "followsAstray", detail: quoted(astray) });
        const written = astray.length > 0 ? undefined : playlistsAfter(playlistWrite, outcomes, pathChangeOf, playlists!, playlistFile!);
        if (written) record(onDiskWaiting, await replaceBackedUp(roots, [written], [backedUp.backups[last]]));
        // Each journalled song moved surely too: an old name whose removal was not flushed could come back beside the new.
        const songsMoved = outcomes.filter((o) => o.written && o.renamedTo !== undefined && journalled?.songs.some((s) => s.from === o.path));
        if (surelyWritten(playlistFile!) && songsMoved.every(surelyWritten)) closeAs = "written";
        brokenEntries(playlistWrite, outcomes, pathChangeOf, playlistFile!, onDiskFiles);
      }
    }
    return { backupFolder, files: everyFile() };
  } finally {
    // Closed where nothing is left half done, the run refused, cancelled or failing before its first write among them.
    if (journal) {
      if (closeAs) await journal.close(closeAs).catch(() => undefined);
      await journal.release().catch(() => undefined);
    }
    // However the run ended, no database is kept from ProPresenter, and no playlists from another Presenter Garage.
    for (const { write } of staged) write.abandon();
    // Best effort, as a file's own lock: one left behind is taken over once this process ends.
    for (const lock of playlistLocks) await lock.release().catch(() => undefined);
  }
}
