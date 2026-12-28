import { FixError } from "../fixes";
import { StructureError, type PresentationMove } from "../structure";
import type { Edit, StructureKind } from "../edit";
import { fileNameKey } from "./rename-presentation";

/**
 * A presentation moved into another library: its file taken from one
 * library folder to another of the same ProPresenter folder, under the same
 * name, and nothing it holds changed. The message is not touched at all
 * (an empty footprint, so `sameOutside()` holds every field of it as read);
 * the file's path is the writer's (`pathAfter()` and `relocateOne()` in
 * `packages/node`), the same write as a rename's, which makes the new file,
 * reads it back and only then takes the old one away. That the library is
 * there, beside the one it is in, is the planner's to find
 * (`moving()` in `packages/node/src/renames.ts`).
 *
 * In a ProPresenter 22 workspace there is no file: the library is the first
 * segment of its row's path (`core_path`), which the writer sets with the
 * library list's item, taken out of the old library and put at the end of
 * the new one, and every playlist entry playing it (`stageDatabaseEdits()`
 * in `packages/node`), as ProPresenter 22 does when it moves a presentation
 * itself. The document is left as it is.
 * docs/adr/0005-path-changes.md says why.
 */

/** Refuses a file whose edits move it and do anything else besides (`moveAlone`). */
export function movedAlone(edits: readonly Edit[]): void {
  if (edits.length > 1 && edits.some((edit) => edit.kind === "movePresentation")) throw new FixError("moveAlone");
}

/** Whether `name` is one folder's name, and nothing that would lead out of the folder holding it. */
const oneFolder = (name: string) => name.trim() !== "" && !/[/\\]/.test(name) && name !== "." && name !== "..";

export const movePresentation: StructureKind<PresentationMove> = {
  phase: 0,

  resolve(request, { file, once }) {
    if (!file) throw new StructureError("noFile", request);
    once("movePresentation", request);
    if (file.library === undefined) throw new StructureError("noLibrary", request);
    const { library } = request;
    if (!oneFolder(library)) throw new StructureError("badLibrary", request);
    if (fileNameKey(library) === fileNameKey(file.library)) throw new StructureError("sameLibrary", request);
    return {
      kind: "movePresentation",
      name: file.name,
      before: file.library,
      after: library,
      ...(request.exceptions?.length && { exceptions: [...request.exceptions] }),
      ...(request.exceptionsThere?.length && { exceptionsThere: [...request.exceptionsThere] }),
    };
  },

  // Nothing of the structure changes.
  stale: () => undefined,
  expect: () => undefined,

  // Nothing of the message changes either: only the file's path does.
  toMessage: () => undefined,

  // Nothing in a ProPresenter 22 workspace's document, which ProPresenter leaves as it is: its library is its row's path, which
  // the writer sets itself, and only so (`pathChange` in `stageDatabaseEdits()`, which refuses a move without one).
  toLoro: () => ({ values: [], ops: [] }),

  view: (n, { name, before, after, exceptions, exceptionsThere }) => ({
    n,
    kind: "movePresentation",
    name,
    before,
    after,
    ...(exceptions && { exceptions }),
    ...(exceptionsThere && { exceptionsThere }),
  }),

  slides: () => [],

  // No part of the message: `sameOutside()` then holds the whole of it as read.
  footprint: () => [],
};
