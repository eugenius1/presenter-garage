import { FixError } from "../fixes";
import { hasLineControl } from "../rtf-edit";
import type { RawDoc } from "../decode";
import { StructureError, type PresentationRename } from "../structure";
import type { Edit, StructureKind } from "../edit";

/**
 * A presentation renamed: what the file is called, and nothing it holds,
 * the name inside included, as ProPresenter leaves it when it renames one
 * itself. Rewritten, that name with the playlists' entries following the
 * file made ProPresenter 20 list the song twice in its library. The file's
 * path is the writer's (`pathAfter()` and `relocateOne()` in
 * `packages/node`), which makes the new file, reads it back and only then
 * takes the old one away. docs/adr/0005-path-changes.md says why.
 *
 * In a ProPresenter 22 workspace there is no file: the name is the last
 * segment of its row's path (`core_path`), which the writer sets with the
 * library list's item and every playlist entry playing it
 * (`stageDatabaseEdits()` in `packages/node`). The document is left as it
 * is, the name inside included, as ProPresenter 22 leaves it when it renames
 * a presentation itself (docs/propresenter-22-workspaces.md, "A
 * presentation's path").
 */

/** Names Windows keeps for devices, whatever follows them after a dot. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$|clock\$)$/i;

/** Characters one of macOS and Windows will not have in a file's name, a tab among them; every other control character is `hasLineControl()`'s. */
const FORBIDDEN = /[/\\:<>"|?*\t]/;

/** The most bytes a file's name may take, as both systems count them. */
const MAX_NAME_BYTES = 255;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * Whether `name`, followed by `extension`, could be a file's name on both
 * macOS and Windows, and listed as a presentation: not empty, no character
 * either refuses, no space at either end, no dot at its end (Windows drops
 * both), no device name, no dot at its start (a hidden file, which no
 * listing shows), not ending in the extension itself (which would be
 * doubled), no half of a surrogate pair on its own (which a disk writes as
 * another character), and at most 255 bytes however its accents are
 * composed (macOS keeps them decomposed). The name is otherwise kept as
 * given.
 */
export function isFileName(name: string, extension: string): boolean {
  return (
    name.trim() !== "" &&
    !FORBIDDEN.test(name) &&
    !hasLineControl(name) &&
    !/^\s|\s$/.test(name) &&
    !name.endsWith(".") &&
    !name.startsWith(".") &&
    !name.toLowerCase().endsWith(extension.toLowerCase()) &&
    !/\p{Cs}/u.test(name) &&
    !RESERVED.test(name.split(".")[0]) &&
    // As given (the file is made under that spelling), and as either disk composes it.
    Math.max(...[undefined, "NFC", "NFD"].map((form) => bytes(form ? `${name}${extension}`.normalize(form) : `${name}${extension}`))) <= MAX_NAME_BYTES
  );
}

/**
 * The Unicode form `text` shows: decomposed or composed, nothing where it
 * reads the same in both, and `mixed` where it is neither.
 */
export function formShown(text: string): "NFC" | "NFD" | "mixed" | undefined {
  const composed = text === text.normalize("NFC");
  const decomposed = text === text.normalize("NFD");
  return composed && decomposed ? undefined : composed ? "NFC" : decomposed ? "NFD" : "mixed";
}

/**
 * `wanted` as a ProPresenter 22 workspace's path is to hold it beside a
 * presentation named `old`: in the Unicode form `old` shows, decomposed or
 * composed, so the path, its library item and its playlist entries keep the
 * one form they share; where `old` says nothing, in the form the workspace
 * keeps its paths in (`store`), as ProPresenter 22 on a Mac decomposes
 * them. Undefined where `wanted` reads otherwise in the two forms and
 * neither says which.
 */
export function databaseName(old: string, wanted: string, store?: "NFC" | "NFD"): string | undefined {
  const form = formShown(old);
  if (form === "NFD" || form === "NFC") return wanted.normalize(form);
  if (wanted.normalize("NFC") === wanted.normalize("NFD")) return wanted;
  return form === undefined && store ? wanted.normalize(store) : undefined;
}

/** One spelling of a file's name, as a disk that ignores case and how accents are composed reads it. */
export const fileNameKey = (name: string) => name.normalize("NFC").toLowerCase();

/** Refuses a file whose edits rename it and do anything else besides (`renameAlone`). */
export function renamedAlone(edits: readonly Edit[]): void {
  if (edits.length > 1 && edits.some((edit) => edit.kind === "renamePresentation")) throw new FixError("renameAlone");
}

/** The name a decoded presentation holds, or undefined for none. */
const innerName = (raw: RawDoc): string | undefined => (raw as { name?: string }).name || undefined;

export const renamePresentation: StructureKind<PresentationRename> = {
  phase: 0,

  resolve(request, { file, once }) {
    if (!file) throw new StructureError("noFile", request);
    once("renamePresentation", request);
    const { name } = request;
    if (!isFileName(name, file.extension)) throw new StructureError("badFileName", request);
    if (name === file.name) throw new StructureError("unchanged", request);
    // The old file and the new would be one on most disks, so it would collide with itself; ProPresenter can do it.
    if (fileNameKey(name) === fileNameKey(file.name)) throw new StructureError("caseOnly", request);
    // Nothing it holds changes, the name inside included. A workspace's path keeps the form its old name shows; a file is
    // named in the form ProPresenter names one on a Mac, the form its entries are followed in.
    const after = file.database ? databaseName(file.name, name, file.pathForm) : file.fileNameForm ? name.normalize(file.fileNameForm) : name;
    if (after === undefined) throw new StructureError("nameForm", request);
    return {
      kind: "renamePresentation",
      before: file.name,
      after,
      ...(request.set !== undefined && { set: request.set }),
      ...(request.exceptions?.length && { exceptions: [...request.exceptions] }),
      ...(request.keep !== undefined && { keep: { ...request.keep } }),
      ...(file.database && { database: true as const }),
    };
  },

  // Nothing of the structure changes.
  stale: () => undefined,
  expect: () => undefined,

  // Nothing in the message, the name inside included: its footprint is none, so `sameOutside()` holds every field as read.
  toMessage: () => undefined,

  // Nothing in a ProPresenter 22 workspace's document, which ProPresenter leaves as it is: its name is its row's path, which
  // the writer sets itself, and only so (`pathChange` in `stageDatabaseEdits()`, which refuses a rename without one).
  toLoro: () => ({ values: [], ops: [] }),

  view: (n, { before, after, set, exceptions, database }) => ({
    n,
    kind: "renamePresentation",
    before,
    after,
    ...(set !== undefined && { set }),
    ...(exceptions && { exceptions }),
    ...(database && { database }),
  }),

  slides: () => [],

  footprint: () => [],

  // The name inside reads back as it was, whatever the file is called now.
  check: (before, after) => innerName(after) === innerName(before),
};
