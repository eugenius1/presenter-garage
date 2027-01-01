import path from "node:path";
import { applyFixes, FixError } from "@presenter-garage/core/lib/fixes";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import type { Edit } from "@presenter-garage/core/lib/edit";
import type { AppliedFile } from "./apply";
import { astrayAfter } from "./entry-rule";
import { lockFile } from "./file-lock";
import { sha256 } from "./hash";
import { closeJournal, followsOf, journalState, surelyWritten, writtenAsPlanned, type FoundJournal, type JournalSong } from "./journal";
import { hashed } from "./playlist-write";
import { propresenterRunning } from "./propresenter-running";
import { quoted } from "./renames";
import { UserError, readFoundFile } from "./workspace";
import { backUpReplacements, backupFailed, errorDetail, openBackupDir, replaceBackedUp, type Replacement } from "./write";

/**
 * Recovering a run stopped between its songs and its playlists (#189), as
 * the person chose song by song: `finish` writes the playlist entries
 * following the song, `putBack` moves the song back to its old path. Called
 * only through `applyRecovery()` in `apply.ts`, in the same queue as every
 * apply, and under AGENTS.md's four guards:
 *
 * 1. The playlists, as read now, through `applyPlaylistChanges()` (the
 *    fidelity gate on them and on what they would become, every change
 *    planned again, the tree read back), and each follow of a song's own
 *    file read back first (`astrayAfter()`); a song put back through
 *    `applyFixes()` on the file as read now, with its rename or move the
 *    other way round, which changes nothing in it.
 * 2. A backup of exactly the files about to change, in a new run folder,
 *    read back before any is written.
 * 3. The person's choice for each song, which the caller asked them for, or
 *    took from a page they were shown: never the model's.
 * 4. The writer's own read-back (`replaceBackedUp()`): the playlists byte for
 *    byte, a song put back by `relocateOne()`, made at its old path, read
 *    back, and only then taken from its new one. The songs put back are
 *    written first, and the playlists only once every one of them is.
 *
 * Every check is made again under the playlists' lock and the journal's: the
 * disk must still say what it said when the person was asked, the same
 * songs moved, or nothing is written.
 */

export type RecoveryChoice = "finish" | "putBack";

/** The client gave up on the call, waiting in a queue perhaps: nothing may be written behind its back. */
function stopIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new UserError("The call was cancelled before anything was written, so nothing was.");
}

export interface Recovered {
  backupFolder?: string;
  files: AppliedFile[];
  /** Whether every file was written as planned and read back so (`writtenAsPlanned()`): the run recovered as chosen. */
  recovered: boolean;
  /** Whether the journal was closed too: every file also surely on the disk (`surelyWritten()`). Otherwise the next look closes it. */
  closed: boolean;
  /** How many of the run's playlist changes follow none of its songs, never written: to be planned again. */
  unwritten: number;
}

/** The rename or move the other way round, with nothing a person was told beside it: no set, exceptions or copy kept. */
function inverse(song: JournalSong): Edit {
  const { kind, before, after } = song.edit;
  if (kind === "renamePresentation") return { kind, before: after, after: before };
  return { kind, name: path.basename(song.from, path.extname(song.from)), before: after, after: before };
}

/** A file's outcome as `applyPlan()` says one, before it is written. */
const outcome = (file: string, structural: number): AppliedFile => ({ path: file, name: path.basename(file, path.extname(file)), lines: 0, structural, written: false });

export async function recoverNow(
  roots: readonly string[],
  found: FoundJournal,
  choices: ReadonlyMap<string, RecoveryChoice>,
  backupDir: string,
  journalsDir: string,
  signal?: AbortSignal
): Promise<Recovered> {
  const { journal } = found;
  stopIfCancelled(signal);
  const playlistsLock = await lockFile(journal.playlists.path);
  if (!("release" in playlistsLock)) throw new UserError(`ProPresenter's playlists are being written by another Presenter Garage (${playlistsLock.detail}), so nothing was. Try again in a moment.`);
  try {
    const journalLock = await lockFile(found.file);
    if (!("release" in journalLock)) throw new UserError(`Another Presenter Garage is recovering this run (${journalLock.detail}), so nothing was written.`);
    try {
      return await recoverHeld(roots, found, choices, backupDir, journalsDir, signal);
    } finally {
      await journalLock.release().catch(() => undefined);
    }
  } finally {
    await playlistsLock.release().catch(() => undefined);
  }
}

async function recoverHeld(
  roots: readonly string[],
  found: FoundJournal,
  choices: ReadonlyMap<string, RecoveryChoice>,
  backupDir: string,
  journalsDir: string,
  signal?: AbortSignal
): Promise<Recovered> {
  const { journal } = found;
  // Again under both locks: what the person was asked about must still be what is on disk.
  const state = await journalState(journal, found.backupFolder);
  if (typeof state !== "string" && state.kind === "unreadable") {
    throw new UserError(`A file of the run stopped in ${found.backupFolder} cannot be read right now, so nothing was written. Try again once it can be.`);
  }
  if (typeof state === "string" || state.kind !== "open") {
    throw new UserError(`The files of the run stopped in ${found.backupFolder} no longer match its record, so nothing was written. Its backups are there.`);
  }
  const moved = state.moved;
  const asked = found.state.kind === "open" ? found.state.moved.map((s) => s.from) : [];
  if (moved.length !== asked.length || moved.some((s) => !asked.includes(s.from))) {
    throw new UserError("The songs the person was asked about have changed since, so nothing was written. Ask again.");
  }
  const unchosen = moved.filter((s) => !choices.has(s.from));
  if (unchosen.length > 0 || [...choices.keys()].some((from) => !moved.some((s) => s.from === from))) {
    throw new UserError(`Every song needs a choice, finish or put back, and ${quoted(unchosen.map((s) => path.basename(s.to)))} has none, so nothing was written.`);
  }
  const finish = moved.filter((s) => choices.get(s.from) === "finish");
  const putBack = moved.filter((s) => choices.get(s.from) === "putBack");
  const unwritten = journal.playlists.others;

  const songFiles = putBack.map((s) => outcome(s.to, 1));
  const playlistsFile = finish.length > 0 ? outcome(journal.playlists.path, followsOf(journal, finish).length) : undefined;
  const files = [...songFiles, ...(playlistsFile ? [playlistsFile] : [])];
  const refuseAll = (reason: AppliedFile["reason"], detail?: string): Recovered => {
    for (const file of files) Object.assign(file, { reason, ...(detail && { detail }) });
    return { files, recovered: false, closed: false, unwritten };
  };
  // ProPresenter keeps its playlists open and saves them when it quits, and could save a renamed song again under its old name.
  try {
    if (await propresenterRunning()) return refuseAll("propresenterRunning");
  } catch (e) {
    return refuseAll("propresenterRunning", `whether it runs could not be told: ${(e as Error).message}`);
  }

  const replacements: Replacement[] = [];
  const waiting: AppliedFile[] = [];
  for (const [i, song] of putBack.entries()) {
    try {
      const { bytes } = await readFoundFile(song.to);
      if (sha256(bytes) !== song.written) throw new FixError("stale");
      // The gate and the whole message read back, as for any rename; the bytes go as they were read, since it changes nothing in them.
      applyFixes(bytes, [inverse(song)]);
      replacements.push({ path: song.to, original: bytes, updated: bytes, to: song.from });
      waiting.push(songFiles[i]);
    } catch (e) {
      Object.assign(songFiles[i], e instanceof FixError ? { reason: e.reason } : { reason: "unreadable", detail: errorDetail(e) });
    }
  }
  if (playlistsFile) {
    const astray = await astrayAfter(new Map(journal.lands.filter((l) => finish.some((s) => s.from === l.song)).map((l) => [l.song, { to: l.to, entries: l.entries }])), new Set(finish.map((s) => s.from)));
    if (astray.length > 0) Object.assign(playlistsFile, { reason: "followsAstray", detail: quoted(astray) });
    else {
      try {
        const { bytes } = await readFoundFile(journal.playlists.path);
        if (sha256(bytes) !== journal.playlists.sha256) throw new FixError("stale");
        replacements.push({
          path: journal.playlists.path,
          original: bytes,
          updated: applyPlaylistChanges(bytes, followsOf(journal, finish), journal.playlists.seen, hashed),
          // Inside the playlists' lock, just before the rename: each song finished still at its new path, as written.
          check: async () => {
            for (const s of finish) {
              const now = await readFoundFile(s.to).then(({ bytes: b }) => sha256(b), () => undefined);
              if (now !== s.written) return { reason: "stale", detail: path.basename(s.to) };
            }
            return undefined;
          },
          flushSaid: true,
          lockHeld: true,
        });
        waiting.push(playlistsFile);
      } catch (e) {
        Object.assign(playlistsFile, e instanceof FixError ? { reason: e.reason } : { reason: "unreadable", detail: errorDetail(e) });
      }
    }
  }
  if (replacements.length === 0) return { files, recovered: false, closed: false, unwritten };
  // The last moment before anything in the workspace is backed up or written: a client that gave up is not written behind.
  stopIfCancelled(signal);

  const backedUp = await backUpReplacements(roots, await openBackupDir(backupDir, roots), replacements);
  if (!backedUp.backups) {
    const refused = backupFailed(replacements, backedUp.detail);
    waiting.forEach((file, i) => Object.assign(file, refused[i]));
    return { backupFolder: backedUp.backupFolder, files, recovered: false, closed: false, unwritten };
  }
  // Cancelled while the backups were made: still nothing written, the journal left open for the next look to offer again.
  if (signal?.aborted) throw new UserError(`The call was cancelled before anything was written, so nothing was; the files were backed up in ${backedUp.backupFolder}.`);
  // The songs put back first, and the playlists only once every one is: written beside a song left moved, they would
  // hold neither what the run read nor what finishing all of it makes, and that song could never be recovered again.
  const songsWaiting = waiting.length - (waiting.at(-1) === playlistsFile ? 1 : 0);
  const outcomes = await replaceBackedUp(roots, replacements.slice(0, songsWaiting), backedUp.backups.slice(0, songsWaiting));
  waiting.slice(0, songsWaiting).forEach((file, i) => Object.assign(file, outcomes[i]));
  if (songsWaiting < waiting.length) {
    const notBack = putBack.filter((_, i) => !songFiles[i].written);
    if (notBack.length > 0) Object.assign(playlistsFile!, { reason: "stale", detail: `${quoted(notBack.map((s) => path.basename(s.to)))} was not put back` });
    else Object.assign(playlistsFile!, (await replaceBackedUp(roots, replacements.slice(songsWaiting), backedUp.backups.slice(songsWaiting)))[0]);
  }
  // Written whether or not the journal can be closed now: one left open is closed by the next look that finds the disk finished.
  const closed = files.every(surelyWritten) && (await closeJournal(found.file, found.hash, journalsDir, "recovered").then(() => true, () => false));
  return { backupFolder: backedUp.backupFolder, files, recovered: files.every(writtenAsPlanned), closed, unwritten };
}
