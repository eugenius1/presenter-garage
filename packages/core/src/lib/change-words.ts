import { createI18n, type I18n, type Lang } from "../i18n/core";
import type { LineChange, StylingNote } from "./change-view";
import type { PlannedChange, PlannedPlace, PlannedRef, PlannedTie } from "./planned-change";
import type { SlideMacro } from "./presentation";
import { lookPropertyName } from "../i18n/rules";
import type { OrderName } from "./style-look";
import { NO_CODE } from "./look-fields";
import { diffText, lineDiff, sharesWords, visibleParts } from "./word-diff";
import { markedSetWords } from "./marked-set-words";
import { visibleWhitespace } from "./whitespace";

/**
 * How a planned change is said to whoever reads it, in their language:
 * where it is, for its tick box's title, and what it does, as it is and as
 * it would be. One place, so a change never reads one way in the form and
 * another on the page. Every part of a change that is written is said.
 */

export type ChangeWords = ReturnType<typeof changeWords>;

const cache = new Map<Lang, ChangeWords>();

/** The words for `lang`, made once. */
export const wordsFor = (lang: Lang): ChangeWords => {
  let words = cache.get(lang);
  if (!words) cache.set(lang, (words = changeWords(createI18n(lang))));
  return words;
};

/** The line mark: between a slide's lines wherever they are joined on one line of text. */
export const LINE_MARK = "⏎";

/**
 * A structural change as said: what it does, in a line, and where there is
 * more to it than a line can hold, the rest, each part a sentence or one
 * property of a look as it is and as it would be, for whoever opens it. A
 * surface may fold the details away but never hides that there are some.
 */
export interface ChangeSaid {
  summary: string;
  details?: string[];
}

/**
 * What a write goes into, as a person is told before it: a ProPresenter 22
 * workspace by the name ProPresenter gives it, and whether it is a Cloud
 * one; a folder of `.pro` files by its folder. One to each root a plan
 * writes in.
 */
export interface Destination {
  name: string;
  database: boolean;
  cloud: boolean;
}

/** How many of a plan's changes, in how many of its presentations, are chosen. */
export interface ChosenCount {
  chosen: number;
  changes: number;
  chosenPresentations: number;
  presentations: number;
}

/** A change as one text, where nothing can be opened: its summary, then each part of its details on a line of its own. */
export const saidAsText = ({ summary, details }: ChangeSaid): string => [summary, ...(details ?? []).map((part) => `• ${part}`)].join("\n");

/**
 * Whether a change of this kind renames or moves a presentation: what
 * ProPresenter must be quit for, not only the song closed, since one running
 * while a song it has open is renamed saves it again under a new uuid, and
 * one moved is left open where it cannot be edited.
 */
export const changesPath = (kind: string) => kind === "renamePresentation" || kind === "movePresentation";

export function changeWords(i18n: I18n) {
  const { t, f, plural, list, num } = i18n;
  const c = t.change;
  const q = (text: string) => `${c.quoteOpen}${text}${c.quoteClose}`;
  const marked = markedSetWords(i18n, q);
  const slide = (i: number) => f(c.slide, { n: i + 1 });
  const slides = (indexes: readonly number[]) =>
    indexes.length === 0 ? c.noSlides : indexes.length === 1 ? slide(indexes[0]) : f(c.slides, { list: indexes.map((i) => i + 1).join(", ") });
  // By its place too: two groups can share a name, and an empty one has no slides to tell it by.
  const group = (index: number, name: string) => f(c.group, { n: index + 1, name: q(name) });
  /** A group's colour as `plannedGroup()` names it: its value, or "none", which is said in the reader's language. */
  const colour = (name: string) => (name === "none" ? c.noColour : name);
  /** A slide's lines on one line, quoted, or that it has none. */
  const lines = (text: readonly string[]) => (text.length === 0 ? c.noText : q(text.join(` ${LINE_MARK} `)));
  const ref = ({ name, uuid }: PlannedRef) => (uuid === undefined ? q(name) : f(c.named, { name: q(name), uuid: uuid ?? c.noUuid }));
  const tie = ({ name, uuid }: PlannedTie) => (name ? (uuid ? f(c.named, { name: q(name), uuid }) : q(name)) : uuid ? f(c.uuid, { uuid }) : c.none);

  const place = (to: PlannedPlace) => {
    const g = q(to.group);
    if (to.beforeSlide !== undefined) return f(c.beforeSlide, { group: g, n: to.beforeSlide + 1 });
    if (to.afterSlide !== undefined) return f(c.rightAfter, { group: g, n: to.afterSlide + 1 });
    return f(to.lastSlide !== undefined ? c.atEnd : c.atEndEmpty, { group: g });
  };

  const styling = (note: StylingNote) => {
    const part = (text: string) => (text === "" ? c.noneOfIt : q(text));
    switch (note.kind) {
      case "moves":
        return f(c.stylingMoves, { attribute: note.attribute, before: part(note.before), after: part(note.after) });
      case "goes":
        return f(c.stylingGoes, { attribute: note.attribute, before: part(note.before) });
      case "added":
        return f(c.stylingAdded, { attribute: note.attribute, after: part(note.after) });
      case "likeBeside":
        return f(c.stylingBeside, { attribute: note.attribute });
      case "cutBack":
        return c.cutBack;
    }
  };

  /** Where a structural change is, for its tick box's title. */
  const changeWhere = (change: PlannedChange): string => {
    const on = (i: number, name: string | undefined) => [slide(i), name].filter((part) => part !== undefined).join(", ");
    switch (change.kind) {
      case "renameGroup":
        return `${group(change.groupIndex, change.before.name)}, ${slides(change.slides)}`;
      case "dropGroup":
        return group(change.groupIndex, change.name);
      case "moveSlide":
        return f(c.moveAt, { n: change.slideIndex + 1, from: change.from.group, to: change.to.group });
      case "removeSlide":
        return on(change.slideIndex, change.group);
      case "addSlide":
        return f(c.newSlideAt, { group: q(change.to.group) });
      case "addMacro":
      case "removeMacro":
      case "swapMacro":
      case "duplicateSlide":
      case "applyStyle":
        return on(change.slideIndex, change.group);
      case "renamePresentation":
        return c.fileNameAt;
      case "movePresentation":
        return c.libraryAt;
    }
  };

  /** A structural change as it is and as it would be, every part of it that changes said. */
  const describeChange = (change: PlannedChange): ChangeSaid => {
    if (change.kind === "applyStyle") return restyleSaid(change);
    // A marked copy's set, every copy of it, for whoever opens it.
    if (change.kind === "renamePresentation" && change.set) return { summary: inALine(change), details: marked.details(change.set) };
    return { summary: inALine(change) };
  };

  /** A look's code as said: each of its codes in words, or none where a value holds none, "—" where the element is not there. */
  const codesSaid = (codes: readonly string[] | null) =>
    codes === null ? "—" : codes.length === 0 ? c.none : codes.map((code) => (code === NO_CODE ? code : (c.lookValues as Record<string, string>)[code] ?? code.toLowerCase().replace(/_/g, " "))).join(", ");
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

  /** A slide given a style's look: the style in a line, and what is replaced and kept, and every property of its look, as details. */
  const restyleSaid = (change: Extract<PlannedChange, { kind: "applyStyle" }>): ChangeSaid => {
    const style = change.theme !== undefined ? f(c.themeStyle, { style: q(change.style), theme: q(change.theme) }) : f(c.slideStyle, { style: q(change.style) });
    // An order's elements without a name are said by their kind, in the reader's language; a name is
    // quoted, so that one a person gave, "(text box 1)" say, never reads as a kind, and followed by the
    // kind too where two elements on either side share it, so that the reader sees which one moves.
    const order = (names: OrderName[], shared: ReadonlySet<string>) =>
      names
        .map((e) => {
          if (e.kind === "none") return "—";
          const kind = f(c[e.kind], { n: e.n });
          return e.name === undefined ? kind : shared.has(e.name) ? `${q(e.name)} ${kind}` : q(e.name);
        })
        .join(", ") || "—";
    const sharedNames = (sides: OrderName[][]) => {
      const shared = new Set<string>();
      for (const side of sides) {
        const seen = new Set<string>();
        for (const e of side) {
          if (!("name" in e) || e.name === undefined) continue;
          if (seen.has(e.name)) shared.add(e.name);
          seen.add(e.name);
        }
      }
      return shared;
    };
    const looks = change.look.map(({ property, was, now, order: names, codes }) => {
      const said = (values: { was: string; now: string }) => f(c.lookChanged, { property: capital(lookPropertyName(t, property)), ...values });
      if (codes) return said({ was: codes.was.map(codesSaid).join(" | ") || "—", now: codes.now.map(codesSaid).join(" | ") || "—" });
      if (!names) return said({ was, now });
      const shared = sharedNames([names.was, names.now]);
      return said({ was: order(names.was, shared), now: order(names.now, shared) });
    });
    return { summary: f(c.slideRestyled, { style }), details: [f(c.restyleReplaces, { lines: lines(change.lines) }), c.restyleGuides, ...looks] };
  };

  /** Every other structural change, all of it said in a line. */
  const inALine = (change: Exclude<PlannedChange, { kind: "applyStyle" }>): string => {
    switch (change.kind) {
      case "renamePresentation":
        return [
          // Its whitespace made visible, as a line's is: a doubled space taken out or put in is never said as no change.
          f(c.presentationRenamed, { before: q(visibleWhitespace(change.before)), after: q(visibleWhitespace(change.after)) }),
          ...(change.set ? [marked.summary(change.set)].filter((said) => said !== undefined) : []),
          ...(change.exceptions?.length ? [f(c.exceptionsName, { rules: list(change.exceptions.map(q)) })] : []),
        ].join(" ");
      case "movePresentation":
        return [
          f(c.presentationMoved, { before: q(change.before), after: q(change.after) }),
          ...(change.exceptions?.length ? [f(c.exceptionsLeft, { library: q(change.before), rules: list(change.exceptions.map(q)) })] : []),
          ...(change.exceptionsThere?.length ? [f(c.exceptionsThere, { library: q(change.after), rules: list(change.exceptionsThere.map(q)) })] : []),
        ].join(" ");
      case "addMacro":
        return [
          f(c.macroAdded, { name: q(change.macro), n: change.like + 1 }),
          ...(change.collection ? [f(c.macroCollection, { name: q(change.collection) })] : []),
        ].join(" ");
      case "removeMacro":
        return f(c.macroRemoved, { name: q(change.macro) });
      case "moveSlide": {
        const from = change.from.beforeSlide === undefined ? f(c.lastSlideOf, { group: q(change.from.group) }) : f(c.beforeSlide, { group: q(change.from.group), n: change.from.beforeSlide + 1 });
        return f(c.slideMoved, { from, to: place(change.to) });
      }
      case "duplicateSlide":
        return f(c.slideCopied, { to: place(change.to), n: change.slideIndex + 1 });
      case "addSlide": {
        const box = change.was.length > 0 ? f(c.boxReplaces, { lines: lines(change.was) }) : change.adds ? f(c.boxAdds, { lines: lines(change.adds) }) : c.boxSame;
        return f(c.slideAdded, { to: place(change.to), lines: lines(change.lines), n: change.like + 1, box });
      }
      case "removeSlide":
        return [
          f(c.slideRemoved, { group: q(change.group), lines: lines(change.lines) }),
          ...(change.macros.length > 0 ? [f(c.slideTriggers, { macros: change.macros.map(q).join(", ") })] : []),
        ].join(" ");
      case "dropGroup":
        return [
          change.slides.length === 0
            ? f(c.groupDroppedEmpty, { name: q(change.name) })
            : plural(c.groupDropped, change.slides.length, { name: q(change.name), slides: slides(change.slides) }),
          ...change.arrangements.map(({ name, positions }) =>
            plural(c.arrangement, positions.length, { name: q(name), places: positions.map((p) => p + 1).join(", ") })
          ),
        ].join(" ");
      case "swapMacro": {
        const macro = (name: string, uuid: string | null | undefined) => (change.uuids ? ref({ name, uuid }) : q(name));
        const said = [f(c.macroSwapped, { before: macro(change.before, change.uuids?.before), after: macro(change.after, change.uuids?.after) })];
        if (change.recorded) {
          said.push(f(c.collectionChanged, { after: ref(change.recorded.after), before: change.recorded.before ? ref(change.recorded.before) : c.none }));
        }
        if (change.actionName) said.push(f(c.actionRenamed, { before: q(change.actionName.before), after: q(change.actionName.after) }));
        return said.join(" ");
      }
      case "renameGroup": {
        const { before, after } = change;
        // Its whitespace made visible, as a presentation's is: a rename that only puts a no-break space right is never said as no change.
        const said = [before.name === after.name ? f(c.groupKept, { name: q(after.name) }) : f(c.groupRenamed, { before: q(visibleWhitespace(before.name)), after: q(visibleWhitespace(after.name)) })];
        if (change.recolored) {
          const source = change.restored ? c.asRevision : c.asConfigured;
          said.push(f(change.recolored.sameToEye ? c.colourSameToEye : c.colour, { before: colour(before.color), after: colour(after.color), source }));
        }
        if (change.untied) said.push(f(change.restored ? c.untiedRestored : c.untied, { was: tie(change.untied) }));
        if (change.retied) said.push(f(change.restored ? c.retiedRestored : c.retied, { will: tie(change.retied.to), was: tie(change.retied.from) }));
        said.push(c.arrangementsKeep);
        return said.join(" ");
      }
    }
  };

  /**
   * Where a line is, for its tick box's title. Box and line too: a slide can
   * hold the same line twice, and a person choosing one of them has to be
   * able to tell which.
   */
  const lineWhere = (line: Pick<LineChange, "slideIndex" | "group" | "boxIndex" | "lineIndex" | "insert">) =>
    [
      slide(line.slideIndex),
      line.group,
      f(line.insert === "before" ? c.addedBeforeAt : line.insert === "after" ? c.addedAfterAt : c.lineAt, { box: line.boxIndex + 1, line: line.lineIndex + 1 }),
    ]
      .filter(Boolean)
      .join(", ");

  /**
   * A line as it is and as it would read, and what it does to the styling on
   * it. An added line as it would read, and the line it goes beside as it
   * reads now, so it can be placed without the slide in front of them.
   * `diff`, where given, is its word diff (`lineDiffSaid()`), in parentheses
   * after its two readings, never in place of them.
   */
  const lineSaid = (line: Pick<LineChange, "insert" | "before" | "after" | "styling">, diff?: string) => {
    const after = line.after === null ? c.lineRemoved : q(line.after);
    const read = line.insert
      ? f(line.insert === "before" ? c.addedBefore : c.addedAfter, { beside: line.before ? q(line.before) : c.emptyLine, after })
      : f(c.lineChanged, { before: q(line.before), after });
    const said = diff === undefined ? read : `${read} (${diff})`;
    return line.styling?.length ? `${said}. ${f(c.styling, { list: stylingList(line.styling) })}` : said;
  };

  /**
   * A changed line as a word diff, for wherever it is said as plain text:
   * the line once, what goes marked `[-…-]` and what comes `{+…+}`, the
   * whitespace that matters made visible. Only where it says more than the
   * line as it is and as it would read, which it never replaces: not for a
   * line added or removed, nor two lines sharing no word.
   */
  const lineDiffSaid = (line: Pick<LineChange, "insert" | "before" | "after">): string | undefined => {
    if (line.insert || line.after === null) return undefined;
    const parts = lineDiff(line.before, line.after);
    return sharesWords(parts) ? diffText(visibleParts(parts)) : undefined;
  };

  /** What a line's change does to its styling, every range that changes, as one list. */
  const stylingList = (notes: readonly StylingNote[]) => notes.map(styling).join("; ");

  /** A slide's macros by name, one switched off said so. */
  const macroNames = (macros: readonly SlideMacro[]) => macros.map((m) => (m.enabled ? m.name : f(c.macroOff, { name: m.name })));

  /** What a write goes into: "Updating Sunday Services (Cloud workspace)". */
  const writingTo = ({ name, database, cloud }: Destination) =>
    f(c.writingTo, { name, kind: database ? (cloud ? c.cloudWorkspace : c.localWorkspace) : c.proFolder });

  /** The same in a confirmation, line by line: a folder of `.pro` files' path on a line of its own. */
  const writingToLines = (to: Destination): string[] => (to.database ? [writingTo(to)] : [c.writingToFolder, to.name]);

  /** "42 changes in 7 presentations". */
  const changesIn = (changes: number, presentations: number) =>
    f(c.changesIn, { changes: plural(c.changes, changes), presentations: plural(c.presentations, presentations) });

  /** "30 of 42 changes in 5 of 7 presentations", every number in the reader's locale, as `plural` gives its own. */
  const chosenIn = ({ chosen, changes, chosenPresentations, presentations }: ChosenCount) =>
    f(c.changesIn, {
      changes: plural(c.chosenChanges, changes, { chosen: num(chosen) }),
      presentations: plural(c.chosenPresentations, presentations, { chosen: num(chosenPresentations) }),
    });

  /**
   * A Cloud workspace's warning after its opening sentence: of text boxes for its songs, of what the check before a write
   * cannot see for its playlists (`syncedWithCloud()` says only that this computer's changes reached Cloud), both in one.
   */
  const cloudWarning = (presentations: boolean, playlists: boolean) =>
    !playlists ? t.tools.presentations.cloudWrite : presentations ? t.playlistChange.cloudWriteBoth : t.playlistChange.cloudWrite;

  /**
   * Said before anything is written: to quit ProPresenter, or close what it has open, and a Cloud workspace's whole warning.
   * `paths` when a presentation is renamed or moved (`changesPath()`), which a running ProPresenter can save again as a new one;
   * `playlists` when the plan changes ProPresenter's playlists, and `presentations` when it changes any presentation too.
   */
  const beforeWriting = ({
    cloud,
    database,
    paths,
    playlists = false,
    presentations = true,
  }: {
    cloud: boolean;
    database: boolean;
    paths: boolean;
    playlists?: boolean;
    presentations?: boolean;
  }) => ({
    cloud: cloud ? `${t.tools.presentations.cloudIntro} ${cloudWarning(presentations, playlists)}` : "",
    // ProPresenter's playlists, in a folder of `.pro` files, are refused if it runs as the run starts, and it must stay closed until the run ends: it saves them over the change when it quits.
    // A song renamed or moved with the entries that follow it is then left as it is with them; a presentation only edited is still written.
    closed: database
      ? c.quitFirst
      : playlists
        ? paths
          ? t.playlistChange.quitFirstFollowed
          : presentations
            ? t.playlistChange.quitFirstBoth
            : t.playlistChange.quitFirst
        : paths
          ? c.quitBeforePathChange
          : c.closeFirst,
  });

  return {
    t,
    f,
    plural,
    list,
    q,
    slide,
    lines,
    changeWhere,
    describeChange,
    cloudWarning,
    lineWhere,
    lineSaid,
    lineDiffSaid,
    stylingList,
    macroNames,
    writingTo,
    writingToLines,
    changesIn,
    chosenIn,
    beforeWriting,
  };
}
