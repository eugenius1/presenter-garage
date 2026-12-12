import type { RawDoc } from "@presenter-garage/core/lib/decode";
import { macroNames } from "@presenter-garage/core/lib/slide-context";
import { presentationName } from "../presentations";
import { hasText, readDetails, shownBounds, type PresentationDoc } from "@presenter-garage/core/lib/presentation";
import { readStructure } from "@presenter-garage/core/lib/structure";
import type { Group } from "@presenter-garage/core/lib/song-view";
import { checkRules, countByTier, DEFAULT_RULES, type Finding, type RuleConfiguration, type RuleSet } from "@presenter-garage/core/lib/rules";

/**
 * A song as the comparison sees it: its groups in ProPresenter's order, each
 * slide's lines and macros, and what is known of when it was last edited.
 * Everything a person would notice on screen, and nothing about how the file
 * stores it, so two workspaces that store one song differently compare equal.
 * A group and its slides are typed in `song-view.ts`, which the desktop
 * app's page draws too.
 */

export type { Group, Slide } from "@presenter-garage/core/lib/song-view";

/**
 * When a song was last edited, and how that is known.
 *
 * - `file`: the date a `.pro` file records inside itself, which survives
 *   copying where the file system's does not.
 * - `modified`: the file system's date, for a file that records none.
 * - `history`: the last change a person made to a ProPresenter 22 document,
 *   with the computer (`peer`) that made it; opening the song is not one.
 * - `beforeUpgrade`: a ProPresenter 22 document nobody has edited since the
 *   upgrade, dated by the `.pro` file it was made from.
 * - `none`: nothing to go by.
 *
 * Only `history` ranks two versions (`laterOf()` in `compare.ts`): a `.pro`
 * file's date moves when the song is shown, so the others are shown as
 * "edited or shown" and decide nothing. `notAfter` is set for every
 * ProPresenter 22 document nobody has edited since the upgrade, which
 * cannot have been edited after it.
 */
export interface Edited {
  at?: string;
  source: "file" | "modified" | "history" | "beforeUpgrade" | "none";
  peer?: string;
  notAfter?: string;
}

export interface Song {
  /** The file's name without `.pro`, which is what ProPresenter lists. */
  name: string;
  /** Inside the source, `Libraries/` left out: `Chants/Amazing Grace.pro`. */
  file: string;
  /** The presentation's uuid, lower-case: ProPresenter writes it upper-case in a database. */
  id?: string;
  groups: Group[];
  edited: Edited;
  /** What the rules found, each with the group it is in. */
  findings: SongFinding[];
  /** Rule breaks by tier, 1 to 3, leaving out what a person excepted. */
  breaks: [number, number, number];
}

export interface SongFinding extends Finding {
  /** Which of the song's `groups` it is in: the group of the slide it is shown at. */
  group: number;
  /**
   * Every group of the song it is about, in order: its own, and, for a
   * finding that names several slides (a slide style one, shown once for
   * the song), the group of each slide it names.
   */
  groups: number[];
}

/** The rules a song is checked against, and what they need to know. */
export interface SongRules {
  set: RuleSet;
  config?: RuleConfiguration;
  /** The library the song is in, for rules kept to some libraries. */
  library?: string;
}

/**
 * Where a song's pieces are in its presentation: for each group, the stored
 * groups it is made of (two in a row with one name are one group to a
 * person), and for each slide, its index and where each of its lines is.
 * What a plan names to change one; kept apart from `Group`, which is what
 * is on screen, so that two workspaces storing one song differently still
 * compare equal.
 */
export interface GroupPlace {
  /** In the stored group order; none for slides no group holds. */
  groupIndexes: number[];
  slides: SlidePlace[];
}

export interface SlidePlace {
  slideIndex: number;
  /** Each of the slide's `lines`, in order. */
  lines: { boxIndex: number; lineIndex: number }[];
}

/** A song's groups as on screen, and where each piece of them is, built in one walk so the two cannot disagree. */
function layout(raw: RawDoc, doc: PresentationDoc): { groups: Group[]; places: GroupPlace[]; groupOfSlide: number[] } {
  const linesBySlide = new Map<number, { text: string; boxIndex: number; lineIndex: number }[]>();
  for (const box of doc.textBoxes) {
    if (!hasText(box)) continue;
    const texts = box.lines.map((line) => line.text);
    const [first, last] = shownBounds(texts);
    const shown = texts.slice(first, last + 1).map((text, k) => ({ text, boxIndex: box.boxIndex, lineIndex: first + k }));
    linesBySlide.set(box.slideIndex, [...(linesBySlide.get(box.slideIndex) ?? []), ...shown]);
  }
  const stored = readStructure(raw).slides;

  const groups: Group[] = [];
  const places: GroupPlace[] = [];
  const groupOfSlide: number[] = [];
  for (const slide of doc.slides) {
    const groupName = slide.groupName ?? "";
    let group = groups.at(-1);
    if (!group || group.name !== groupName) {
      groups.push((group = { name: groupName, slides: [] }));
      places.push({ groupIndexes: [], slides: [] });
    }
    const place = places.at(-1)!;
    const groupIndex = stored[slide.slideIndex]?.groupIndex;
    if (groupIndex !== undefined && !place.groupIndexes.includes(groupIndex)) place.groupIndexes.push(groupIndex);
    groupOfSlide.push(groups.length - 1);
    const lines = linesBySlide.get(slide.slideIndex) ?? [];
    group.slides.push({ lines: lines.map((l) => l.text), macros: macroNames(slide.macros) });
    place.slides.push({ slideIndex: slide.slideIndex, lines: lines.map(({ boxIndex, lineIndex }) => ({ boxIndex, lineIndex })) });
  }
  return { groups, places, groupOfSlide };
}

/** The song's groups as `songOf` gives them, and where each of their pieces is, group for group and slide for slide. */
export function songPlaces(raw: RawDoc, doc: PresentationDoc): { groups: Group[]; places: GroupPlace[] } {
  const { groups, places } = layout(raw, doc);
  return { groups, places };
}

/** Turn a decoded presentation into a song. `edited` is the caller's: only it knows where the bytes came from. */
export function songOf(file: string, raw: RawDoc, doc: PresentationDoc, edited: Edited, rules: SongRules = { set: DEFAULT_RULES }): Song {
  const name = presentationName(file);
  const { groups, groupOfSlide } = layout(raw, doc);

  const groupOf = (slideIndex: number) => groupOfSlide[slideIndex] ?? 0;
  const findings = checkRules(doc, rules.set, { song: name, library: rules.library, raw }, rules.config).map((f) => ({
    ...f,
    group: groupOf(f.slideIndex),
    groups: [...new Set([f.slideIndex, ...slidesNamed(f)].map(groupOf))].sort((a, b) => a - b),
  }));
  const id = (raw as { uuid?: { string?: string } }).uuid?.string?.toLowerCase() || undefined;
  return {
    name,
    file,
    id,
    groups,
    edited,
    findings,
    breaks: countByTier(findings),
  };
}

/** The slides a finding names beyond the one it is shown at: each a slide style finding says differs. */
function slidesNamed(finding: Finding): number[] {
  return finding.detail.kind === "slideStyle" ? finding.detail.differences.flatMap((d) => d.slides) : [];
}

/** The date a `.pro` file records for its last edit, or its file system date when it records none. */
export function fileEdited(raw: RawDoc, modified: Date): Edited {
  const at = readDetails(raw).lastModified;
  return at ? { at, source: "file" } : { at: modified.toISOString(), source: "modified" };
}

/**
 * A song as plain text: `[Group]`, then each slide's lines, slides apart by
 * a blank line and macros above the slide they are on. Made for
 * `git diff --no-index --word-diff`, so it carries nothing that is not on
 * screen.
 */
export function songText(song: Song): string {
  const out: string[] = [];
  for (const group of song.groups) {
    if (out.length) out.push("");
    out.push(`[${group.name}]`);
    group.slides.forEach((slide, i) => {
      if (i > 0) out.push("");
      for (const macro of slide.macros) out.push(`(macro: ${macro})`);
      out.push(...slide.lines);
    });
  }
  return `${out.join("\n")}\n`;
}

/**
 * A name as both machines would agree on it.
 *
 * One of them wrote `'` as `_` in file names, an apostrophe can be typed
 * curly or straight, and the same accented name arrives composed from one
 * computer and decomposed from another. Case and runs of spaces are folded
 * too: neither is a different song.
 */
export function nameKey(name: string): string {
  return name
    .normalize("NFC")
    .replace(/[_’‘ʼ`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("fr");
}

/** What is said about a song without its words: for JSON an agent reads, and for the summary. */
export function songMeta(song: Song) {
  const { groups: _groups, findings, ...meta } = song;
  // A finding on a line carries the line; the summary carries where it is and what it says, not the words.
  return { ...meta, findings: findings.map(({ text: _text, ...finding }) => finding) };
}
