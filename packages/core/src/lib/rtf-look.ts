/**
 * What an RTF document sets on the text it shows, apart from the text
 * itself: what the `slide-style` rule compares a text box's formatting by
 * (`style-look.ts`). Formatting is read as a reader applies it, in effect
 * on each character shown, line by line in the order the text shows it, so
 * two documents that set the same things on different lines, or switch one
 * off before any text, are told apart, and two that write the same control
 * words in another order, or number their font and colour tables
 * differently, are not.
 */
import { BREAKS, LITERAL } from "./rtf";

/** The kinds of thing an RTF sets that are compared. */
export const RTF_KINDS = ["fonts", "sizes", "colours", "caps", "alignment", "other"] as const;
export type RtfKind = (typeof RTF_KINDS)[number];

/**
 * What an RTF sets, by kind: each a list of what it uses, in the order the
 * text it shows uses it, once for each line that shows text and again
 * wherever it changes within a line, so bold on the first line of three
 * reads `b, none, none` and on the first two `b, b, none`. Where some of
 * that text has a setting of a kind and some has none, `none` stands where
 * it has none; where none of it has one, the list is empty.
 */
export type RtfLook = Record<RtfKind, string[]>;

/**
 * Control words that are syntax or text rather than look: the header, the
 * Unicode escapes and their fallback count, and line and paragraph breaks.
 */
const NOT_LOOK = new Set([
  "rtf", "ansi", "mac", "pc", "pca", "ansicpg", "deff", "deflang", "deflangfe", "uc", "par", "line", "tab",
  "cocoartf", "cocoatextscaling", "cocoaplatform", "cocoasubrtf", "cocoascreenfonts", "fonttbl", "colortbl", "expandedcolortbl",
  // The page and window a word processor would show the document in, and
  // its default tab stops and paragraph direction: what an editor writes
  // into the header, which one version or editor writes and another does
  // not, and which a text box does not show.
  "paperw", "paperh", "margl", "margr", "margt", "margb", "vieww", "viewh", "viewkind", "viewscale", "deftab", "pardirnatural",
]);
const ALIGNMENT = new Set(["ql", "qr", "qc", "qj", "qd", "qn"]);
const CAPS = new Set(["caps", "scaps"]);
/** Control words whose parameter is a colour table index. */
const COLOUR_WORDS = new Set(["cf", "cb", "highlight", "strokec", "ulc", "chcbpat", "chcfpat", "cbpat", "cfpat"]);
/** Control words a paragraph keeps until `\pard`, besides its alignment; any other keeps until `\plain`. */
const PARAGRAPH = new Set([
  "li", "ri", "fi", "sb", "sa", "sl", "slmult", "slleading", "slmaximum", "slminimum", "partightenfactor",
  "tx", "tqr", "tqc", "tqdec", "tb", "keep", "keepn", "widctlpar", "nowidctlpar", "hyphpar", "intbl", "itap",
]);
/**
 * Whether a control word sets or resets a paragraph's settings, which RTF
 * applies as they stand where the paragraph ends.
 */
export function isParagraphWord(word: string): boolean {
  return ALIGNMENT.has(word) || PARAGRAPH.has(word) || PARAGRAPH_OTHER.has(word);
}
/** Paragraph words this module reads no look from, but that move with a paragraph's end all the same. */
const PARAGRAPH_OTHER = new Set(["pard", "pardirnatural", "s", "ls", "ilvl", "rtlpar", "ltrpar", "pagebb", "outlinelevel"]);

/** Each a tab stop of its own, so a paragraph can have several. */
const TAB_STOPS = new Set(["tx", "tqr", "tqc", "tqdec", "tb"]);

/** One setting in effect: what it is of, how it is said, and whether the paragraph keeps it. */
interface Setting {
  kind: RtfKind;
  value: string;
  paragraph: boolean;
}

/**
 * What an RTF document sets on the text it shows: the fonts by name, the
 * sizes in points, the colours by value, capitals, alignment, and every other
 * control word with its parameter, each as it is in effect on a character the
 * text shows rather than wherever it is written. A setting written where no
 * text follows it, or switched off before any does, sets nothing; one switched
 * off with a parameter of 0 (`\b0`), or set to the automatic colour, is no
 * setting. A group keeps its settings to itself, as RTF scopes them. A font
 * or colour is looked up in the document's own tables, so two documents
 * numbering their tables differently still set the same look.
 */
export function rtfLook(rtf: string): RtfLook {
  const fonts = tableGroup(rtf, "fonttbl");
  const colours = tableGroup(rtf, "colortbl");
  const fontByIndex = new Map<string, string>();
  // A font's name can carry a `{\*\panose ...}` group, and accents as `\'e9`.
  const table = withoutDestinations((fonts?.body ?? "").replace(/^\\fonttbl/, "")).replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  for (const match of table.replace(/[{}]/g, "").matchAll(/\\f(\d+)((?:\\[a-zA-Z]+-?\d* ?)*)([^;\\]*);/g)) {
    fontByIndex.set(match[1], match[3].trim());
  }
  const colourValues = (colours?.body.replace(/^\\colortbl\s*/, "") ?? "").split(";").map((entry) => {
    const part = (word: string) => entry.match(new RegExp(`\\\\${word}(\\d+)`))?.[1];
    const [r, g, b] = ["red", "green", "blue"].map(part);
    return r === undefined && g === undefined && b === undefined ? "auto" : `rgb(${r ?? 0},${g ?? 0},${b ?? 0})`;
  });

  const seen: Record<RtfKind, string[]> = { fonts: [], sizes: [], colours: [], caps: [], alignment: [], other: [] };
  let state = new Map<string, Setting>();
  const groups: Map<string, Setting>[] = [];
  // What the text shown so far was set in, said once each time the settings change rather than for every character,
  // and once more at the start of each line.
  let said = false;
  let lineStarts = true;
  // The characters after a \u escape that stand in for it on a reader without Unicode, \ucN of them, scoped to the
  // group as extractLines() reads them: they are not shown, so they set nothing.
  let unicodeSkip = 1;
  const ucStack: number[] = [];
  let skipChars = 0;
  const set = (slot: string, setting: Setting | undefined) => {
    said = false;
    if (setting) state.set(slot, setting);
    else state.delete(slot);
  };
  const reset = (paragraph: boolean) => {
    said = false;
    for (const [slot, setting] of state) if (setting.paragraph === paragraph) state.delete(slot);
  };

  for (const token of rtfTokens(withoutDestinations(rtf))) {
    if (token.kind === "open") {
      groups.push(new Map(state));
      ucStack.push(unicodeSkip);
    } else if (token.kind === "break") {
      said = false;
      lineStarts = true;
    } else if (token.kind === "close") {
      state = groups.pop() ?? state;
      unicodeSkip = ucStack.pop() ?? 1;
      said = false;
    } else if (token.kind === "text") {
      if (token.unicode) skipChars = unicodeSkip;
      else if (skipChars > 0) {
        skipChars--;
        continue;
      }
      if (said || /^\s$/.test(token.char)) continue;
      said = true;
      const fresh = lineStarts;
      lineStarts = false;
      const byKind: Record<RtfKind, string[]> = { fonts: [], sizes: [], colours: [], caps: [], alignment: [], other: [] };
      for (const { kind, value } of state.values()) byKind[kind].push(value);
      for (const kind of RTF_KINDS) {
        const value = byKind[kind].sort().join(" ");
        if (fresh || seen[kind].at(-1) !== value) seen[kind].push(value);
      }
    } else {
      const { word, param } = token;
      const written = `${word}${param ?? ""}`;
      if (word === "uc") unicodeSkip = Number(param ?? 1);
      else if (word === "pard") reset(true);
      else if (word === "plain") reset(false);
      else if (NOT_LOOK.has(word)) continue;
      else if (word === "f") set("f", { kind: "fonts", value: fontByIndex.get(param ?? "") ?? `f${param ?? ""}`, paragraph: false });
      else if (word === "fs") set("fs", { kind: "sizes", value: String(Number(param ?? 24) / 2), paragraph: false });
      else if (COLOUR_WORDS.has(word)) {
        const colour = colourValues[Number(param ?? 0)] ?? `#${param}`;
        set(word, colour === "auto" ? undefined : { kind: "colours", value: `${word} ${colour}`, paragraph: false });
      } else if (CAPS.has(word)) set(word, param === "0" ? undefined : { kind: "caps", value: written, paragraph: false });
      else if (ALIGNMENT.has(word)) set("align", { kind: "alignment", value: word, paragraph: true });
      else if (word === "ulnone" || (word.startsWith("ul") && param === "0")) set("ul", undefined);
      else if (word.startsWith("ul")) set("ul", { kind: "other", value: written, paragraph: false });
      else if (word === "nosupersub") set("supersub", undefined);
      else if (word === "super" || word === "sub") set("supersub", { kind: "other", value: word, paragraph: false });
      else if (TAB_STOPS.has(word)) set(written, { kind: "other", value: written, paragraph: true });
      else set(word, param === "0" ? undefined : { kind: "other", value: written, paragraph: PARAGRAPH.has(word) });
    }
  }
  const listed = (kind: RtfKind) => {
    const values = seen[kind];
    if (values.every((v) => v === "")) return [];
    return values.map((v) => v || "none");
  };
  return {
    fonts: listed("fonts"),
    sizes: listed("sizes"),
    colours: listed("colours"),
    caps: listed("caps"),
    alignment: listed("alignment"),
    other: listed("other"),
  };
}

/** The group `{\<word> ...}`, by where it closes; none when the document has none. */
function tableGroup(rtf: string, word: string): { start: number; end: number; body: string } | undefined {
  const start = rtf.indexOf(`{\\${word}`);
  if (start < 0) return undefined;
  const end = groupEnd(rtf, start);
  return { start, end, body: rtf.slice(start + 1, end - 1) };
}

/** One past the brace that closes the group opening at `start`. */
function groupEnd(rtf: string, start: number): number {
  let depth = 0;
  for (let i = start; i < rtf.length; i++) {
    if (rtf[i] === "\\") i++;
    else if (rtf[i] === "{") depth++;
    else if (rtf[i] === "}" && --depth === 0) return i + 1;
  }
  return rtf.length;
}

/**
 * The document without its tables and the groups a reader skips (`{\*...}`,
 * and the `\info` block), whose control words set nothing on the text.
 */
function withoutDestinations(rtf: string): string {
  let out = "";
  let i = 0;
  while (i < rtf.length) {
    if (rtf[i] === "\\") {
      out += rtf.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (rtf[i] === "{" && /^\{\\(\*|fonttbl|colortbl|info|stylesheet)/.test(rtf.slice(i, i + 20))) {
      i = groupEnd(rtf, i);
      continue;
    }
    out += rtf[i++];
  }
  return out;
}

type RtfToken = { kind: "open" } | { kind: "close" } | { kind: "break" } | { kind: "text"; char: string; unicode?: true } | { kind: "word"; word: string; param?: string };

/**
 * An RTF document as a reader meets it: groups opening and closing, control
 * words with their parameter, and the characters of its text, an escaped
 * one (`\\`, `\'e9`, `\u233`, `\~`, and a word that is a character, as `\emdash`
 * is, as `extractLines()` reads them) as one character, and each line break:
 * a paragraph or line break, or a backslash before a newline. A newline on
 * its own is no character.
 */
function* rtfTokens(rtf: string): Generator<RtfToken> {
  const word = /\\([a-zA-Z]+)(-?\d+)? ?/y;
  for (let i = 0; i < rtf.length; ) {
    const c = rtf[i];
    if (c === "{" || c === "}") {
      yield { kind: c === "{" ? "open" : "close" };
      i++;
    } else if (c === "\\") {
      word.lastIndex = i;
      const match = word.exec(rtf);
      if (match) {
        i += match[0].length;
        // A Unicode escape is a character of the text.
        if (match[1] === "u" && match[2] !== undefined) yield { kind: "text", char: String.fromCharCode(Number(match[2]) & 0xffff), unicode: true };
        else if (match[1] in LITERAL) yield { kind: "text", char: LITERAL[match[1]] };
        else if (BREAKS.has(match[1])) yield { kind: "break" };
        else yield { kind: "word", word: match[1], ...(match[2] !== undefined ? { param: match[2] } : {}) };
      } else if (rtf[i + 1] === "'") {
        yield { kind: "text", char: String.fromCharCode(parseInt(rtf.slice(i + 2, i + 4), 16) || 0x3f) };
        i += 4;
      } else {
        if (rtf[i + 1] === "\\" || rtf[i + 1] === "{" || rtf[i + 1] === "}") yield { kind: "text", char: rtf[i + 1] };
        // A non-breaking space and hyphen are characters too, and so take a \u escape's fallback count, as extractLines() reads them.
        else if (rtf[i + 1] === "~") yield { kind: "text", char: "\u00a0" };
        else if (rtf[i + 1] === "_") yield { kind: "text", char: "\u2011" };
        else if (rtf[i + 1] === "\n" || rtf[i + 1] === "\r") yield { kind: "break" };
        i += 2;
      }
    } else {
      if (c !== "\n" && c !== "\r") yield { kind: "text", char: c };
      i++;
    }
  }
}
