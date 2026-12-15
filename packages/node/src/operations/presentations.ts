import path from "node:path";
import { type Fidelity } from "@presenter-garage/core/lib/decode";
import {
  checkPresentationFidelity,
  hasText,
  decodePresentation,
  readDetails,
  type PresentationDetails,
  type PresentationDoc,
  type SlideMacro,
} from "@presenter-garage/core/lib/presentation";
import { fold } from "@presenter-garage/core/lib/search";
import { groupSlides, readStructure } from "@presenter-garage/core/lib/structure";
import {
  findPresentations,
  UserError,
  readFoundFile,
  readWorkspaceFile,
  resolveFolder,
  statFoundFile,
} from "../workspace";
import { open, presentationName } from "../presentations";
import { isInDatabase } from "../database";
import { fidelityOf } from "./fidelity";
import { inRoot, lean } from "./lean";

/**
 * Listing, searching and reading presentations: `list_presentations`, by
 * name or with `text` by their words, and `read_presentation`. Every list is
 * answered whole: a surface pages it (see `catalogue.ts`).
 */

/**
 * A presentation listed with what the call asked to know of it: its file's
 * name, and its size and file system date with `details`, or when it was
 * last shown and edited with a date filter or sort. No creation date, on
 * purpose: see `PresentationDetails`.
 *
 * `fileModified` is the file system's, and is free to read. `lastUsed` and
 * `lastModified` are ProPresenter's own and live inside the file, so they are
 * only present when the call asked for them by filtering or sorting on use;
 * `lastUsed` is absent for a presentation never shown.
 */
export interface ListedDetails {
  file: string;
  sizeBytes?: number;
  fileModified?: string;
  lastUsed?: string;
  lastModified?: string;
}

/**
 * The presentations of one folder, by file name: its `folder` and a name
 * joined with `/` are the path read_presentation takes. With nothing asked
 * beyond the names, each is only its file's name.
 */
export interface ListedFolder {
  folder: string;
  presentations: (string | ListedDetails)[];
}

export interface PresentationListing {
  /** The workspace the folders are inside, said once. */
  root: string;
  total: number;
  /** The walk stopped at its limit: not every presentation was listed. */
  truncated?: true;
  /** Files that could not be decoded when dates were needed, so they are not silently dropped. */
  unreadable?: string[];
  /** Each run of presentations in one folder, in the order listed: a folder can come again when sorted by use. Absent when none is listed. */
  folders?: ListedFolder[];
}

export interface ListOptions {
  query?: string;
  /** Each presentation's size and file system date beside its name. */
  details?: boolean;
  /** ISO date: only presentations not shown since then, including never shown. */
  notUsedSince?: string;
  /** ISO date: only presentations shown on or after it. */
  usedSince?: string;
  sort?: "name" | "lastUsed";
}

function parseDate(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new UserError(`${name} is not a date: ${value}. Use ISO 8601, e.g. 2025-10-24.`);
  return ms;
}

/** How many files the date filters read at once: overlaps the wait on a slow folder. */
const READ_CONCURRENCY = 8;

/** `fn` over `items`, at most `limit` at a time, results in the order of `items`. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

interface Listed extends ListedDetails {
  /** The file's absolute path, for its folder. */
  path: string;
}

type Dated = Listed & { usedAt: number };

/** A listing entry, from the bytes' own handle when they were read anyway. */
function listed(file: string, size: number, modified: Date, details: boolean): Listed {
  return { path: file, file: path.basename(file), ...(details && { sizeBytes: size, fileModified: modified.toISOString() }) };
}

/** Read when each file was last shown and edited; a file that will not decode is named, not guessed at. */
async function readDates(files: readonly string[], details: boolean): Promise<{ dated: Dated[]; unreadable: string[] }> {
  const read = await mapLimit(files, READ_CONCURRENCY, async (file): Promise<Dated | string> => {
    try {
      const { bytes, size, modified } = await readFoundFile(file);
      const { lastUsed, lastModified } = readDetails(decodePresentation(bytes));
      return {
        ...listed(file, size, modified, details),
        ...(lastUsed && { lastUsed }),
        ...(lastModified && { lastModified }),
        // Parsed once here, for both the filter and the sort.
        usedAt: lastUsed ? Date.parse(lastUsed) : -Infinity,
      };
    } catch {
      return file;
    }
  });
  return {
    dated: read.filter((r): r is Dated => typeof r !== "string"),
    unreadable: read.filter((r): r is string => typeof r === "string"),
  };
}

/**
 * The entries as the listing answers them: each run of one folder's
 * presentations under that folder, relative to `root`, and each a file's
 * name alone when nothing more was asked of it.
 */
function byFolder(root: string, entries: readonly Listed[]): ListedFolder[] {
  const folders: ListedFolder[] = [];
  for (const { path: file, ...entry } of entries) {
    const folder = inRoot(root, path.dirname(file));
    let last = folders.at(-1);
    if (!last || last.folder !== folder) folders.push((last = { folder, presentations: [] }));
    last.presentations.push(Object.keys(entry).length === 1 ? entry.file : entry);
  }
  return folders;
}

/** The listing's `folders`, left out when there are none: an answer says nothing of what holds nothing. */
function listedIn(root: string, entries: readonly Listed[]): Pick<PresentationListing, "folders"> {
  return entries.length > 0 ? { folders: byFolder(root, entries) } : {};
}

/**
 * List presentations, by name alone or by when they were last shown.
 *
 * The two cost very differently. A name is the file's name, so a plain listing
 * never opens a file. When a song was last shown is recorded only inside it,
 * so filtering or sorting on use reads and decodes every file the name filter
 * left -- the whole workspace, unless `query` narrowed it first. The tool
 * description says so, so the calling model can choose.
 */
export async function listPresentations(
  root: string,
  { query, details = false, notUsedSince, usedSince, sort = "name" }: ListOptions = {}
): Promise<PresentationListing> {
  const before = parseDate(notUsedSince, "notUsedSince");
  const since = parseDate(usedSince, "usedSince");

  const { files, truncated } = await findPresentations([root]);
  const wanted = query ? fold(query) : undefined;
  const named = files.filter((file) => !wanted || fold(presentationName(file)).includes(wanted));

  if (before === undefined && since === undefined && sort !== "lastUsed") {
    const stated = await mapLimit(named, READ_CONCURRENCY, async (file) => {
      const stat = await statFoundFile(file);
      return stat && listed(file, stat.size, stat.modified, details);
    });
    // A file gone since the walk, as one caught mid-save, is no presentation to count.
    const presentations = stated.filter((entry) => entry !== undefined);
    return { root, total: presentations.length, ...(truncated && { truncated: true as const }), ...listedIn(root, presentations) };
  }

  // ProPresenter 22 keeps no date of use, in the presentation or anywhere
  // else in the workspace (docs/propresenter-22-workspaces.md, *Dates*).
  // Answering from its absence would report every song as never shown.
  for (const file of named) {
    if (await isInDatabase(file)) {
      throw new UserError(
        "A ProPresenter 22 workspace does not record when a presentation was last shown, in the presentation or " +
          "anywhere else, so presentations cannot be filtered or sorted by use. List them without `notUsedSince`, " +
          "`usedSince` or `sort`. Its history says roughly when it was edited: read_presentation with `revisions`, " +
          "where an edit and an opening on one computer, at most ten minutes apart with no other change between them, " +
          "share one revision."
      );
    }
  }

  const { dated, unreadable } = await readDates(named, details);
  const matching = dated.filter(
    ({ usedAt }) => (before === undefined || usedAt < before) && (since === undefined || usedAt >= since)
  );
  // Most recent first; never shown last.
  if (sort === "lastUsed") matching.sort((a, b) => b.usedAt - a.usedAt);

  return {
    root,
    total: matching.length,
    ...(truncated && { truncated: true as const }),
    ...(unreadable.length > 0 && { unreadable: unreadable.map((file) => inRoot(root, file)) }),
    ...listedIn(
      root,
      matching.map(({ usedAt: _sortKey, ...entry }) => entry)
    ),
  };
}

/**
 * A presentation as read_presentation answers it. Its path is the one the
 * call named, so it is not said again; nothing that holds nothing is said
 * either -- a slide with no label, macros or words is its `slideIndex` alone.
 */
export interface PresentationContent extends Omit<PresentationDetails, "arrangements"> {
  name: string;
  /** The file system's modification time. `lastModified` is ProPresenter's own. */
  fileModified: string;
  slideCount: number;
  /** Whether writing this file back would keep everything in it. See CONTRIBUTING.md. */
  fidelity: Fidelity;
  /** Theme placeholders with no text in them, left out of their slides' `textBoxes`. */
  emptyTextBoxes: number;
  /**
   * Each named order of the song's groups, by group name, and how many of
   * its entries name no group in the file, which are left out.
   */
  arrangements?: { name: string; groups?: string[]; missing?: number }[];
  /**
   * Every group, in the stored group order: the `groupIndex` a rename names
   * it by, its exact name, and the slides it holds, which say each slide's
   * group, so a slide does not.
   */
  groups?: { groupIndex: number; name: string; slides?: number[] }[];
  /** Every slide, in ProPresenter's order. */
  slides?: {
    slideIndex: number;
    label?: string;
    /** Every macro the slide triggers. */
    macros?: SlideMacroEntry[];
    textBoxes?: { boxIndex: number; lines: string[] }[];
  }[];
}

/**
 * A slide's macro by its name, as an edit names it, with `disabled` only for
 * one switched off on the slide, and its `uuid` only where another macro on
 * the slide has the same name, so the two can be told apart.
 */
export interface SlideMacroEntry {
  name: string;
  uuid?: string;
  disabled?: true;
}

/** A slide's macros as read_presentation says them. */
function macroEntries(macros: readonly SlideMacro[]): SlideMacroEntry[] {
  const named = new Map<string, number>();
  for (const { name } of macros) named.set(name, (named.get(name) ?? 0) + 1);
  return macros.map(({ name, uuid, enabled }) => ({
    name,
    ...(uuid && named.get(name)! > 1 && { uuid }),
    ...(enabled ? {} : { disabled: true as const }),
  }));
}

export async function readPresentationFile(root: string, file: string): Promise<PresentationContent> {
  const { path: real, bytes, modified, converted } = await readWorkspaceFile([root], file);
  const { doc, raw } = open(file, bytes);

  // Every slide, not only those with words: a blank or image-only slide is
  // still one ProPresenter shows, and leaving it out read as a gap in the
  // numbering with nothing to say why.
  const boxes = new Map<number, { boxIndex: number; lines: string[] }[]>();
  let emptyTextBoxes = 0;
  for (const box of doc.textBoxes) {
    if (!hasText(box)) {
      emptyTextBoxes++;
      continue;
    }
    const on = boxes.get(box.slideIndex) ?? [];
    boxes.set(box.slideIndex, on);
    on.push({ boxIndex: box.boxIndex, lines: box.lines.map((line) => line.text) });
  }
  const slides = doc.slides.map(({ slideIndex, cueName, macros }) => ({
    slideIndex,
    ...(cueName && { label: cueName }),
    macros: macroEntries(macros),
    textBoxes: boxes.get(slideIndex),
  }));

  const structure = readStructure(raw);
  const { arrangements, ...details } = readDetails(raw);
  return lean({
    name: doc.name || presentationName(real),
    fileModified: modified.toISOString(),
    ...details,
    arrangements: arrangements.map(({ name, groups }) => {
      const named = groups.filter((group): group is string => group !== null);
      return { name, groups: named, ...(named.length < groups.length && { missing: groups.length - named.length }) };
    }),
    slideCount: doc.slideCount,
    fidelity: fidelityOf(converted, checkPresentationFidelity(bytes).fidelity),
    emptyTextBoxes,
    groups: structure.groups.map((group, groupIndex) => ({
      groupIndex,
      name: group.name,
      slides: groupSlides(structure, groupIndex),
    })),
    slides,
  });
}

/** A line the search found, where it is: the addresses plan_edits takes. */
export interface TextMatch {
  slideIndex: number;
  group?: string;
  boxIndex: number;
  lineIndex: number;
  text: string;
}

export interface SearchResult {
  /** The workspace each match's `path` is inside, said once. */
  root: string;
  filesSearched: number;
  /** Files that could not be read as presentations, so a miss is not mistaken for absence. */
  unreadable?: string[];
  /** The walk stopped at its limit: not every presentation was searched. */
  truncated?: true;
  /** Each presentation with a match, and every line in it that matched. Absent when nothing matched. */
  matches?: { path: string; lines: TextMatch[] }[];
}

/**
 * Find a phrase in the text of every presentation.
 *
 * Accent- and case-insensitive through the same `fold` the app's search uses,
 * so "cene" finds "Cène" here exactly as it does in the browser.
 */
export async function searchText(
  root: string,
  { query, folder }: { query: string; folder?: string }
): Promise<SearchResult> {
  const wanted = fold(query.trim());
  if (!wanted) throw new UserError("Search for at least one visible character.");

  const dirs = folder ? [await resolveFolder([root], folder)] : [root];
  const { files, truncated } = await findPresentations(dirs);
  const matches: NonNullable<SearchResult["matches"]> = [];
  const unreadable: string[] = [];

  let searched = 0;
  for (const file of files) {
    searched++;
    let doc: PresentationDoc;
    try {
      doc = open(file, (await readFoundFile(file)).bytes).doc;
    } catch {
      unreadable.push(inRoot(root, file));
      continue;
    }
    const lines: TextMatch[] = [];
    for (const box of doc.textBoxes) {
      for (const line of box.lines) {
        if (!fold(line.text).includes(wanted)) continue;
        lines.push({
          slideIndex: box.slideIndex,
          ...(box.groupName && { group: box.groupName }),
          boxIndex: box.boxIndex,
          lineIndex: line.index,
          text: line.text,
        });
      }
    }
    if (lines.length > 0) matches.push({ path: inRoot(root, file), lines });
  }

  return {
    root,
    filesSearched: searched,
    ...(unreadable.length > 0 && { unreadable }),
    ...(truncated && { truncated: true as const }),
    ...(matches.length > 0 && { matches }),
  };
}
