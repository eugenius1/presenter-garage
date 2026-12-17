import { FixError } from "../fixes";
import { hasLineControl } from "../rtf-edit";
import type { RawDoc } from "../decode";
import { StaleChange, StructureError, type PresentationRename } from "../structure";
import type { Edit, StructureKind } from "../edit";

/**
 * A presentation renamed: what the file is called, and the name it holds
 * inside it, where it holds one. The message changes in that one field at
 * most; the file's path is the writer's (`pathAfter()` and `relocateOne()`
 * in `packages/node`), which makes the new file, reads it back and only
 * then takes the old one away. docs/adr/0005-path-changes.md says why.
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

  resolve(request, { raw, file, once }) {
    if (!file) throw new StructureError("noFile", request);
    once("renamePresentation", request);
    const { name } = request;
    if (!isFileName(name, file.extension)) throw new StructureError("badFileName", request);
    if (name === file.name) throw new StructureError("unchanged", request);
    // The old file and the new would be one on most disks, so it would collide with itself; ProPresenter can do it.
    if (fileNameKey(name) === fileNameKey(file.name)) throw new StructureError("caseOnly", request);
    const inner = innerName(raw);
    return {
      kind: "renamePresentation",
      before: file.name,
      after: name,
      ...(inner !== undefined && { inner }),
      ...(request.set !== undefined && { set: request.set }),
      ...(request.exceptions?.length && { exceptions: [...request.exceptions] }),
      ...(request.keep !== undefined && { keep: { ...request.keep } }),
    };
  },

  // Nothing of the structure changes.
  stale: () => undefined,
  expect: () => undefined,

  toMessage(raw, change) {
    if (innerName(raw) !== change.inner) throw new StaleChange("stale");
    if (change.inner !== undefined) (raw as { name?: string }).name = change.after;
  },

  // A ProPresenter 22 workspace keeps a presentation's name and library in its own columns, which nothing writes yet.
  toLoro() {
    throw new FixError("renameInDatabase");
  },

  view: (n, { before, after, inner, set, exceptions }) => ({
    n,
    kind: "renamePresentation",
    before,
    after,
    ...(inner !== undefined && { inner }),
    ...(set !== undefined && { set }),
    ...(exceptions && { exceptions }),
  }),

  slides: () => [],

  footprint: (change) => (change.inner !== undefined ? [["name"]] : []),

  // The name inside reads back as the new one; outside the footprint, `sameOutside()` holds it.
  check: (_before, after, change) => innerName(after) === (change.inner !== undefined ? change.after : undefined),
};
