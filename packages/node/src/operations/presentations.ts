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

/**
 * Listing, searching and reading presentations: `list_presentations`, by
 * name or with `text` by their words, and `read_presentation`. Every list is
 * answered whole: a surface pages it (see `catalogue.ts`).
 */

/**
 * A listing entry. No creation date, on purpose: see `PresentationDetails`.
 *
 * `fileModified` is the file system's, and is free to read. `lastUsed` and
 * `lastModified` are ProPresenter's own and live inside the file, so they are
 * only present when the call asked for them by filtering or sorting on use.
 */
export interface ListedPresentation {
  path: string;
  name: string;
  library: string;
  sizeBytes: number;
  fileModified: string;
  lastUsed?: string | null;
  lastModified?: string;
}

export interface PresentationListing {
  total: number;
  /** The walk stopped at its limit: not every presentation was listed. */
  truncated: boolean;
  /** Files that could not be decoded when dates were needed, so they are not silently dropped. */
  unreadable?: string[];
  presentations: ListedPresentation[];
}

export interface ListOptions {
  query?: string;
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

type Dated = ListedPresentation & { lastUsed: string | null; usedAt: number };

/** A listing entry, from the bytes' own handle when they were read anyway. */
function listed(file: string, size: number, modified: Date): ListedPresentation {
  return {
    path: file,
    name: presentationName(file),
    // ProPresenter keeps one folder per library, so the parent is its name.
    library: path.basename(path.dirname(file)),
    sizeBytes: size,
    fileModified: modified.toISOString(),
  };
}

/** Read when each file was last shown and edited; a file that will not decode is named, not guessed at. */
async function readDates(files: readonly string[]): Promise<{ dated: Dated[]; unreadable: string[] }> {
  const read = await mapLimit(files, READ_CONCURRENCY, async (file): Promise<Dated | string> => {
    try {
      const { bytes, size, modified } = await readFoundFile(file);
      const { lastUsed, lastModified } = readDetails(decodePresentation(bytes));
      return {
        ...listed(file, size, modified),
        lastUsed: lastUsed ?? null,
        lastModified,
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
  { query, notUsedSince, usedSince, sort = "name" }: ListOptions = {}
): Promise<PresentationListing> {
  const before = parseDate(notUsedSince, "notUsedSince");
  const since = parseDate(usedSince, "usedSince");

  const { files, truncated } = await findPresentations([root]);
  const wanted = query ? fold(query) : undefined;
  const named = files.filter((file) => !wanted || fold(presentationName(file)).includes(wanted));

  if (before === undefined && since === undefined && sort !== "lastUsed") {
    const stated = await mapLimit(named, READ_CONCURRENCY, async (file) => {
      const stat = await statFoundFile(file);
      return stat && listed(file, stat.size, stat.modified);
    });
    // A file gone since the walk, as one caught mid-save, is no presentation to count.
    const presentations = stated.filter((entry) => entry !== undefined);
    return { total: presentations.length, truncated, presentations };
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

  const { dated, unreadable } = await readDates(named);
  const matching = dated.filter(
    ({ usedAt }) => (before === undefined || usedAt < before) && (since === undefined || usedAt >= since)
  );
  // Most recent first; never shown last.
  if (sort === "lastUsed") matching.sort((a, b) => b.usedAt - a.usedAt);

  return {
    total: matching.length,
    truncated,
    unreadable,
    presentations: matching.map(({ usedAt: _sortKey, ...entry }) => entry),
  };
}

export interface PresentationContent extends PresentationDetails {
  path: string;
  name: string;
  /** The file system's modification time. `lastModified` is ProPresenter's own. */
  fileModified: string;
  slideCount: number;
  /** Whether writing this file back would keep everything in it. See CONTRIBUTING.md. */
  fidelity: Fidelity;
  /** Theme placeholders with no text in them, left out of their slides' `textBoxes`. */
  emptyTextBoxes: number;
  /**
   * Every group, in the stored group order: the `groupIndex` a rename names
   * it by, its exact name, and the slides it holds.
   */
  groups: { groupIndex: number; name: string; slides: number[] }[];
  /** Every slide, in ProPresenter's order; one with no text has empty `textBoxes`. */
  slides: {
    slideIndex: number;
    label: string;
    group?: string;
    /** Every macro the slide triggers; empty for none. */
    macros: SlideMacroEntry[];
    textBoxes: { boxIndex: number; lines: string[] }[];
  }[];
}

/** A slide's macro, with `disabled` only for one switched off on the slide. */
export interface SlideMacroEntry {
  name: string;
  uuid?: string;
  disabled?: true;
}

const macroEntry = ({ name, uuid, enabled }: SlideMacro): SlideMacroEntry => ({
  name,
  uuid,
  ...(enabled ? {} : { disabled: true as const }),
});

export async function readPresentationFile(root: string, file: string): Promise<PresentationContent> {
  const { path: real, bytes, modified, converted } = await readWorkspaceFile([root], file);
  const { doc, raw } = open(file, bytes);

  // Every slide, not only those with words: a blank or image-only slide is
  // still one ProPresenter shows, and leaving it out read as a gap in the
  // numbering with nothing to say why.
  const slides: PresentationContent["slides"] = doc.slides.map(({ slideIndex, cueName, groupName, macros }) => ({
    slideIndex,
    label: cueName,
    group: groupName,
    macros: macros.map(macroEntry),
    textBoxes: [],
  }));
  let emptyTextBoxes = 0;
  for (const box of doc.textBoxes) {
    if (!hasText(box)) {
      emptyTextBoxes++;
      continue;
    }
    slides[box.slideIndex].textBoxes.push({ boxIndex: box.boxIndex, lines: box.lines.map((line) => line.text) });
  }

  const structure = readStructure(raw);
  return {
    path: real,
    name: doc.name || presentationName(real),
    fileModified: modified.toISOString(),
    ...readDetails(raw),
    slideCount: doc.slideCount,
    fidelity: fidelityOf(converted, checkPresentationFidelity(bytes).fidelity),
    emptyTextBoxes,
    groups: structure.groups.map((group, groupIndex) => ({
      groupIndex,
      name: group.name,
      slides: groupSlides(structure, groupIndex),
    })),
    slides,
  };
}

export interface TextMatch {
  path: string;
  name: string;
  slideIndex: number;
  group?: string;
  boxIndex: number;
  lineIndex: number;
  text: string;
}

export interface SearchResult {
  filesSearched: number;
  /** Files that could not be read as presentations, so a miss is not mistaken for absence. */
  unreadable: string[];
  /** The walk stopped at its limit: not every presentation was searched. */
  truncated: boolean;
  matches: TextMatch[];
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
  const matches: TextMatch[] = [];
  const unreadable: string[] = [];

  let searched = 0;
  for (const file of files) {
    searched++;
    let doc: PresentationDoc;
    try {
      doc = open(file, (await readFoundFile(file)).bytes).doc;
    } catch {
      unreadable.push(file);
      continue;
    }
    for (const box of doc.textBoxes) {
      for (const line of box.lines) {
        if (!fold(line.text).includes(wanted)) continue;
        matches.push({
          path: file,
          name: doc.name || presentationName(file),
          slideIndex: box.slideIndex,
          group: box.groupName,
          boxIndex: box.boxIndex,
          lineIndex: line.index,
          text: line.text,
        });
      }
    }
  }

  return { filesSearched: searched, unreadable, truncated, matches };
}
