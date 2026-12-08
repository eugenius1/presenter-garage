import { LoroDoc, VersionVector, type PeerID } from "loro-crdt/base64";
import type { RevisionAuthor } from "@presenter-garage/core/lib/revision";
import type { Group, Row } from "@presenter-garage/core/lib/song-view";
import { readStructure } from "@presenter-garage/core/lib/structure";
import { structureChanges, type StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import { sideBySide } from "./commands/diff";
import { songPlaces } from "./commands/song";
import { LibraryError } from "./paths";
import { open } from "./presentations";
import { convertRoot, documentAt } from "./workspace";
import { historyOf, isEdit, type DocumentChange } from "./workspace-history";

export type { RevisionAuthor };

/**
 * A ProPresenter 22 presentation's revisions, and the presentation as it
 * stood at any of them.
 *
 * A snapshot holds the document's whole history (none seen is shallow), as
 * Loro changes: each with the peer that made it, a time in seconds and,
 * for ProPresenter's own migrations and ours, a message. A change is not
 * one edit. The import is several changes of about 1,300 ops each, and
 * ProPresenter commits as it saves, several times a second while a person
 * types, so one sitting at a song is dozens of changes. A revision is
 * therefore a run of them: one peer, one message or none, each made within
 * `SITTING_GAP_SECONDS` of the one before. docs/propresenter-22-workspaces.md
 * has what was measured.
 *
 * Strictly read only. The snapshot is read as every read reads it and
 * imported into a document in memory, and a revision is that copy checked
 * out at the revision's version. Nothing here writes, and nothing is
 * written from what it gives: reverting is a write, and goes through
 * `stageWorkspaceEdits()` like every other (AGENTS.md). What a write path
 * would need -- a revision's version, the state there -- is here to reuse.
 */

export interface Revision {
  /** The last op it holds, `peer@counter`: unique, and the same for as long as nothing is added to the revision. */
  id: string;
  /** Its first and last change's time, by the clock of the computer that made them; unset for the upgrade. */
  from?: Date;
  to?: Date;
  peer: string;
  by: RevisionAuthor;
  message?: string;
  /** Loro changes it is made of. */
  changes: number;
  /** ProPresenter only recorded the arrangement a song was opened on: nothing a person changed. */
  openedOnly: boolean;
  /**
   * The document's version once it was made: for each peer, how many of
   * its ops are in. Every change up to and including this revision, in
   * causal order, so a checkout here is the document as it stood then
   * (where two computers' changes were concurrent, as both merged).
   */
  version: Record<string, number>;
}

/** A pause longer than this, ten minutes, starts a new revision. A person editing a song pauses less between saves (measured on a real workspace). */
export const SITTING_GAP_SECONDS = 10 * 60;

/** The peer ProPresenter writes a document's first content as, on whichever computer, at the upgrade or since. */
const CREATOR = "1";

/** The start of the message our write path commits with (`stageWorkspaceEdits()`). */
const OURS = "Presenter Garage";

function authorOf(change: DocumentChange, thisPeer: string | undefined): RevisionAuthor {
  if (change.message?.startsWith(OURS)) return "presenterGarage";
  if (change.message) return "propresenter";
  if (!change.at) return "upgrade";
  if (change.peer === CREATOR) return "created";
  return change.peer === thisPeer ? "thisComputer" : "otherComputer";
}

/**
 * Group a document's changes into revisions, oldest first. Changes are put
 * in causal order (Lamport, then peer), not by time: each is stamped by its
 * own computer's clock. Every prefix of that order holds whatever each change
 * in it was made on top of, so each revision's version is a whole state to
 * check out, never half of one.
 */
export function groupRevisions(changes: readonly DocumentChange[], thisPeer?: string): Revision[] {
  const ordered = [...changes].sort((a, b) => a.lamport - b.lamport || a.peer.localeCompare(b.peer));
  const version: Record<string, number> = {};
  const revisions: (Revision & { last: DocumentChange; all: DocumentChange[] })[] = [];
  for (const change of ordered) {
    version[change.peer] = Math.max(version[change.peer] ?? 0, change.counter + change.length);
    const by = authorOf(change, thisPeer);
    const open = revisions.at(-1);
    const continues =
      open !== undefined &&
      open.peer === change.peer &&
      open.by === by &&
      open.message === change.message &&
      (open.last.at?.getTime() ?? 0) / 1000 + SITTING_GAP_SECONDS >= (change.at?.getTime() ?? 0) / 1000;
    const revision = continues
      ? open
      : (revisions[revisions.push({ id: "", peer: change.peer, by, message: change.message, changes: 0, openedOnly: false, version: {}, last: change, all: [] }) - 1]);
    revision.all.push(change);
    revision.last = change;
    revision.changes++;
    revision.id = `${change.peer}@${change.counter + change.length - 1}`;
    revision.version = { ...version };
    if (change.at) {
      revision.from ??= change.at;
      revision.to = change.at;
    }
  }
  return revisions.map(({ last: _last, all, ...revision }) => ({
    ...revision,
    openedOnly: (revision.by === "thisComputer" || revision.by === "otherComputer") && !all.some(isEdit),
  }));
}

/** A document's revisions, oldest first, from its snapshot. */
export function revisionsOf(snapshot: Uint8Array, file: string, thisPeer?: string): Revision[] {
  return groupRevisions(historyOf(snapshot, file), thisPeer);
}

/**
 * The document's `root` as it stood at `version`: the snapshot imported into
 * a copy in memory and checked out there, as Loro's JSON gives it.
 */
export function rootAt(snapshot: Uint8Array, version: Readonly<Record<string, number>>, file: string): unknown {
  const doc = new LoroDoc();
  let vv: VersionVector | undefined;
  try {
    doc.import(snapshot);
    vv = VersionVector.parseJSON(new Map(Object.entries(version) as [PeerID, number][]));
    doc.checkout(doc.vvToFrontiers(vv));
    return (doc.toJSON() as { root?: unknown }).root;
  } catch (e) {
    throw new LibraryError(`Could not read ${file}: ${(e as Error).message}`);
  } finally {
    vv?.free();
    doc.free();
  }
}

/** A presentation's stored snapshot, refused for anything that is not one in a workspace. */
async function presentationSnapshot(file: string): Promise<{ snapshot: Uint8Array; sha256: string }> {
  const found = await documentAt(file);
  if (!found) throw new LibraryError(`${file}: only a ProPresenter 22 workspace keeps a presentation's history.`);
  if (found.document.kind !== "Presentation") throw new LibraryError(`${file}: not a presentation.`);
  return found.workspace.snapshot(found.document);
}

export interface RevisionHistory {
  /** Of the snapshot the revisions were read from. */
  sha256: string;
  /** Oldest first. */
  revisions: Revision[];
}

/** A presentation's revisions, read from its snapshot as it is stored now. */
export async function revisionHistory(file: string, thisPeer?: string): Promise<RevisionHistory> {
  const { snapshot, sha256 } = await presentationSnapshot(file);
  return { sha256, revisions: revisionsOf(snapshot, file, thisPeer) };
}

/**
 * The revision `id` names, which a history read since must still hold: one
 * ProPresenter added to since names another op now. Its fields are not
 * traced, which only says whether it was an edit and costs a pass over the
 * whole history's ops; its id and version do not depend on them.
 */
function revisionIn(snapshot: Uint8Array, id: string, file: string): Revision {
  const found = groupRevisions(historyOf(snapshot, file, { fields: false })).find((r) => r.id === id);
  if (!found) throw new LibraryError(`${file}: no revision ${id}. The presentation may have changed since its history was read.`);
  return found;
}

/** The presentation at a revision, as the bytes its `.pro` file would have held, converted as the current state is. */
export function presentationBytesAt(snapshot: Uint8Array, revision: Revision, file: string): Uint8Array {
  return convertRoot("Presentation", rootAt(snapshot, revision.version, file), file);
}

/** What a presentation's slides said at a revision. */
export async function revisionSlides(file: string, id: string): Promise<{ revision: Revision; groups: Group[] }> {
  const { snapshot } = await presentationSnapshot(file);
  const revision = revisionIn(snapshot, id, file);
  const { raw, doc } = open(file, presentationBytesAt(snapshot, revision, file));
  return { revision, groups: songPlaces(raw, doc).groups };
}

export interface RevisionComparison {
  /** The two side by side, `a` the earlier-named revision and `b` the other, every differing word marked. */
  rows: Row[];
  /** What changed in the structure from `from` to `to`. */
  structure: StructureDifference[];
}

/** What changed between two revisions of a presentation, both checked out of one read of its snapshot. */
export async function compareRevisions(file: string, from: string, to: string): Promise<RevisionComparison> {
  const { snapshot } = await presentationSnapshot(file);
  const [a, b] = [from, to].map((id) => {
    const { raw, doc } = open(file, presentationBytesAt(snapshot, revisionIn(snapshot, id, file), file));
    return { groups: songPlaces(raw, doc).groups, structure: readStructure(raw) };
  });
  return { rows: sideBySide(a.groups, b.groups), structure: structureChanges(a.structure, b.structure) };
}
