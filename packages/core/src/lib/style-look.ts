import { messageType } from "./decode";
import { shownBounds } from "./presentation";
import { decodeRtf, extractLines } from "./rtf";
import { isTextElement, restyleRtf, slideOf, type SlideStyle } from "./style";

/**
 * Whether a slide has a style's look: what the `slide-style` rule reports,
 * and what restyling a slide is read back against.
 *
 * Applying a style replaces a slide's elements with the style's and pours the
 * slide's words into its text boxes (`style.ts`), so a slide has the look when
 * its elements are the style's in every way but the ones that follow the
 * words: the RTF's text, each element's uuid and name, and the per-range
 * `custom_attributes`, whose ranges are over the text. Nothing else in the
 * file says which style a slide came from, so this is the only way to tell.
 *
 * Every field of every element is compared, named by where it is in the
 * message (`bounds`, `text.scale_behavior`, `text.attributes.paragraph_style`),
 * so a field nobody thought to list still counts. Numbers are compared within
 * {@link TOLERANCE}: a frame read back from ProPresenter says
 * `43.00000000000006` where the style says 43. What the RTF sets is compared
 * apart from its text, as the fonts, sizes, colours, capitals, alignment and
 * every other formatting control word it uses (`rtf.fonts` and so on).
 */

const Element = messageType("rv.data.Graphics.Element");
const Slide = messageType("rv.data.Slide");

/** How far apart two numbers may be and still be one value. */
export const TOLERANCE = 0.01;

/** What a slide's look is compared on, besides the fields of its elements. */
export type LookProperty =
  /** How many text boxes it has. */
  | "textBoxes"
  /** How many elements besides its text boxes. */
  | "otherElements"
  /** The font a text box gives text typed into it later, named any way that is still the same font. */
  | "text.attributes.font"
  /** What the RTF sets, by kind. */
  | `rtf.${RtfKind}`
  /** Any other field of an element, by its path in the message. */
  | (string & {});

export interface LookComparison {
  /** What differs from the style, each named once, in the order met. */
  differences: LookProperty[];
  /**
   * Only the text box's own font differs, and it is another font from the
   * style's, though everything the RTF sets matches. Text on the slide reads
   * the same, so it is worth saying, but not as loudly: the box's font only
   * matters for text typed into it later.
   */
  boxFont: boolean;
}

/**
 * A style made ready to compare slides with, once rather than for every slide:
 * each element as plain data, and what each text box's RTF sets once a
 * slide's words are poured in, by how many lines the slide gives it.
 */
interface PreparedLook {
  /** The slide apart from its elements, as {@link plainSlide} has it. */
  slide: any;
  text: { plain: any; font: any; rtf: string; looks: Map<number, RtfLook> }[];
  other: any[];
}

const prepared = new WeakMap<SlideStyle, PreparedLook>();

function prepare(style: SlideStyle): PreparedLook {
  let look = prepared.get(style);
  if (!look) {
    const elements: any[] = style.baseSlide?.elements ?? [];
    look = {
      slide: plainSlide(style.baseSlide),
      text: elements.filter(isTextElement).map((w) => ({
        plain: plainElement(w.element),
        font: w.element.text.attributes?.font,
        rtf: decodeRtf(w.element.text.rtf_data),
        looks: new Map(),
      })),
      other: elements.filter((w) => !isTextElement(w)).map((w) => plainElement(w.element)),
    };
    prepared.set(style, look);
  }
  return look;
}

/**
 * What a style box's RTF sets once a box of `lines` lines is poured into it.
 *
 * Not what the style's own RTF sets: restyling cuts out the style's sample
 * words with whatever formatting lies among them, and puts the words back
 * with only what the style puts between its first two lines
 * (`restyleRtf()`), so a style whose sample is two lines, or holds a bold
 * word, leaves something else on a slide of one line. Only how many lines
 * matters, none, one or more, since the words themselves add only escapes
 * and tabs, which set nothing.
 */
function styleRtfLook(box: PreparedLook["text"][number], lines: number): RtfLook {
  const bucket = Math.min(lines, 2);
  let look = box.looks.get(bucket);
  if (!look) {
    look = rtfLook(restyleRtf(box.rtf, Array.from({ length: bucket }, () => "x")));
    box.looks.set(bucket, look);
  }
  return look;
}

/** How many lines a box shows, the blank padding above and below aside, as restyling counts them. */
function shownLines(rtf: string): number {
  const lines = extractLines(rtf).map((l) => l.text);
  const [first, last] = shownBounds(lines);
  return Math.max(0, last - first + 1);
}

/**
 * How `slide` (an `rv.data.PresentationSlide`) differs from `style`.
 *
 * Text boxes are paired in order, as restyling pours a slide's words into the
 * style's boxes in order, and so are the other elements. The slide itself is
 * compared too, apart from its elements: applying a style brings the style's
 * background and size with it.
 */
export function compareLook(slide: any, style: SlideStyle): LookComparison {
  const theirs = prepare(style);
  const elements: any[] = slide?.base_slide?.elements ?? [];
  const mine = { text: elements.filter(isTextElement), other: elements.filter((e) => !isTextElement(e)) };
  const differences = new Set<LookProperty>();
  diff(plainSlide(slide?.base_slide), theirs.slide, ["slide"], differences);
  if (mine.text.length !== theirs.text.length) differences.add("textBoxes");
  if (mine.other.length !== theirs.other.length) differences.add("otherElements");

  let boxFont = false;
  mine.text.forEach((wrapper, i) => {
    const other = theirs.text[i];
    if (!other) return;
    diff(plainElement(wrapper.element), other.plain, [], differences);
    const text = decodeRtf(wrapper.element.text.rtf_data);
    const rtf = rtfLook(text);
    const styleRtf = styleRtfLook(other, shownLines(text));
    const rtfDiffers = RTF_KINDS.filter((kind) => !sameList(rtf[kind], styleRtf[kind]));
    for (const kind of rtfDiffers) differences.add(`rtf.${kind}`);
    switch (compareFonts(wrapper.element.text.attributes?.font, other.font, rtf.fonts)) {
      case "differs":
        differences.add("text.attributes.font");
        break;
      case "otherFont":
        // A box font that is not the style's is only a note while the text
        // itself is set as the style sets it; otherwise it is one more
        // difference among those.
        if (rtfDiffers.length > 0) differences.add("text.attributes.font");
        else boxFont = true;
        break;
    }
  });
  mine.other.forEach((wrapper, i) => {
    const other = theirs.other[i];
    if (other) diff(plainElement(wrapper.element), other, [], differences);
  });
  return { differences: [...differences], boxFont };
}

const PLAIN = { defaults: false, arrays: true, objects: true, enums: Number, longs: String, bytes: String } as const;

/**
 * An element as plain data, without what follows the words or names it:
 * uuids at any depth, the name, the RTF, the per-range attributes, and the
 * box's font, which {@link compareFonts} compares by what it is called.
 */
function plainElement(element: any): any {
  const plain = Element.toObject(Element.fromObject(element ?? {}), PLAIN);
  delete plain.name;
  delete plain.text?.rtf_data;
  delete plain.text?.attributes?.custom_attributes;
  delete plain.text?.attributes?.font;
  return withoutUuids(plain);
}

/**
 * A slide as plain data apart from its elements, which are compared one by
 * one, the order they build in, which names them, and its guides, which a
 * style brings as the theme's (`template_guidelines`) and which show nothing.
 */
function plainSlide(slide: any): any {
  const plain = Slide.toObject(Slide.fromObject(slide ?? {}), PLAIN);
  delete plain.elements;
  delete plain.element_build_order;
  delete plain.guidelines;
  return withoutUuids(plain);
}

function withoutUuids(value: any): any {
  if (Array.isArray(value)) return value.map(withoutUuids);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (key !== "uuid") out[key] = withoutUuids(v);
  return out;
}

/**
 * Where two elements, or two slides, differ: each place named by its path,
 * down to two levels inside the text (`text.attributes.paragraph_style`) or
 * the slide (`slide.background_color`) and one elsewhere (`fill`), which is
 * as far as a person needs telling.
 */
function diff(a: unknown, b: unknown, path: string[], found: Set<string>): void {
  if (isEmpty(a) && isEmpty(b)) return;
  // A number protobuf left out is 0: a frame at 0 on one side may read back
  // as 2.8e-14 on the other.
  if (typeof a === "number" && b === undefined) b = 0;
  if (typeof b === "number" && a === undefined) a = 0;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > TOLERANCE || Number.isNaN(a) !== Number.isNaN(b)) found.add(name(path));
    return;
  }
  const objects = (v: unknown) => (v === undefined || (typeof v === "object" && v !== null)) && !Array.isArray(v);
  if (Array.isArray(a) || Array.isArray(b)) {
    const left = (a as unknown[] | undefined) ?? [];
    const right = (b as unknown[] | undefined) ?? [];
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      found.add(name(path));
      return;
    }
    left.forEach((item, i) => diff(item, right[i], path, found));
    return;
  }
  if (objects(a) && objects(b)) {
    const left = (a ?? {}) as Record<string, unknown>;
    const right = (b ?? {}) as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) diff(left[key], right[key], [...path, key], found);
    return;
  }
  if (a !== b) found.add(name(path));
}

/** What protobuf leaves out of a message anyway: a field at its default is a field not set. */
function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === 0 || v === false || v === "" || v === "0") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.values(v as object).every(isEmpty);
  return false;
}

function name(path: readonly string[]): string {
  return path.slice(0, path[0] === "text" ? 3 : path[0] === "slide" ? 2 : 1).join(".");
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * A font name with case, spaces and punctuation left out: "CMG Sans
 * ExtraBold", "CMGSans-ExtraBold" and "cmgsans extrabold" are one name.
 */
const compact = (name: string | undefined) => (name ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Faces that add nothing to a family's name. */
const PLAIN_FACES = new Set(["", "regular", "normal", "roman", "book", "plain"]);

/**
 * Every name a `rv.data.Font` can be told by, compacted: its own `name`,
 * which ProPresenter fills with the PostScript name, and its family with
 * its face. "CMG Sans" with face "ExtraBold", "CMG Sans ExtraBold" with face
 * "ExtraBold" and "CMGSans-ExtraBold" with face "Regular" all come to
 * `cmgsansextrabold`, which is how the RTF names that font.
 */
export function fontNames(font: any): Set<string> {
  const names = new Set<string>();
  if (!font) return names;
  if (compact(font.name)) names.add(compact(font.name));
  const family = compact(font.family);
  const face = compact(font.face);
  if (family) names.add(PLAIN_FACES.has(face) || family.endsWith(face) ? family : family + face);
  return names;
}

/**
 * Whether a box's font is the style's: `same`, another name for it; `otherFont`, the same size in another
 * font that is not the one the box's own RTF uses either; `differs`, a different size.
 */
function compareFonts(mine: any, theirs: any, rtfFonts: readonly string[]): "same" | "otherFont" | "differs" {
  if (!mine && !theirs) return "same";
  if (Math.abs((mine?.size ?? 0) - (theirs?.size ?? 0)) > TOLERANCE) return "differs";
  const names = [...fontNames(mine)];
  const styleNames = [...fontNames(theirs)];
  if (names.some((n) => styleNames.some((m) => sameFontName(n, m)))) return "same";
  // Named for the font its own text is set in, the box is the style's box
  // with its font named another way, as a slide ProPresenter restyled can be.
  if (rtfFonts.length > 0 && rtfFonts.every((f) => names.some((n) => sameFontName(n, compact(f))))) return "same";
  return "otherFont";
}

/**
 * Two compacted font names for one font: the same, or one the other with the
 * suffix a PostScript name can carry and a family and face never do, as
 * `Arial-BoldMT` is Arial with face Bold.
 */
function sameFontName(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length > 0 && long.startsWith(short) && POSTSCRIPT_SUFFIXES.has(long.slice(short.length));
}
const POSTSCRIPT_SUFFIXES = new Set(["mt", "ps", "psmt", "std"]);

/** The kinds of thing an RTF sets that are compared. */
export const RTF_KINDS = ["fonts", "sizes", "colours", "caps", "alignment", "other"] as const;
export type RtfKind = (typeof RTF_KINDS)[number];

/** What an RTF sets, by kind: each a sorted list of what it uses, with no repeats. */
export type RtfLook = Record<RtfKind, string[]>;

/**
 * Control words that are syntax or text rather than look: the header, the
 * Unicode escapes and their fallback count, line and paragraph breaks, and
 * the reset before each paragraph's settings.
 */
const NOT_LOOK = new Set([
  "rtf", "ansi", "mac", "pc", "pca", "ansicpg", "deff", "deflang", "deflangfe", "uc", "u", "par", "line", "tab", "pard", "plain",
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

/**
 * What an RTF document sets, apart from its text: the fonts it uses by name,
 * its sizes in points, its colours by value, capitals, alignment, and every
 * other control word with its parameter. A font or colour is looked up in the
 * document's own tables, so two documents numbering their tables differently
 * still set the same look.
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

  const look: Record<RtfKind, Set<string>> = {
    fonts: new Set(),
    sizes: new Set(),
    colours: new Set(),
    caps: new Set(),
    alignment: new Set(),
    other: new Set(),
  };
  for (const { word, param } of controlWords(withoutDestinations(rtf))) {
    if (NOT_LOOK.has(word)) continue;
    if (word === "f") look.fonts.add(fontByIndex.get(param ?? "") ?? `f${param ?? ""}`);
    else if (word === "fs") look.sizes.add(String(Number(param ?? 24) / 2));
    else if (COLOUR_WORDS.has(word)) look.colours.add(`${word} ${colourValues[Number(param ?? 0)] ?? `#${param}`}`);
    else if (CAPS.has(word)) look.caps.add(`${word}${param ?? ""}`);
    else if (ALIGNMENT.has(word)) look.alignment.add(word);
    else look.other.add(`${word}${param ?? ""}`);
  }
  const sorted = (set: Set<string>) => [...set].sort();
  return {
    fonts: sorted(look.fonts),
    sizes: sorted(look.sizes),
    colours: sorted(look.colours),
    caps: sorted(look.caps),
    alignment: sorted(look.alignment),
    other: sorted(look.other),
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

function* controlWords(rtf: string): Generator<{ word: string; param?: string }> {
  const pattern = /\\([a-zA-Z]+)(-?\d+)?/g;
  for (const match of rtf.matchAll(pattern)) {
    // `\\` before a letter is an escaped backslash in the text, not a control word.
    let slashes = 0;
    for (let i = (match.index ?? 0) - 1; i >= 0 && rtf[i] === "\\"; i--) slashes++;
    if (slashes % 2 === 1) continue;
    yield { word: match[1], ...(match[2] !== undefined ? { param: match[2] } : {}) };
  }
}

/** Where a song's slides differ from a style: each property with the slides it differs on, as `slide-style` reports it. */
export interface SongLook {
  differences: { property: LookProperty; slides: number[] }[];
  /** The slides whose only difference is the box's own font: see {@link LookComparison.boxFont}. */
  boxFont: number[];
}

/**
 * Every slide of a song compared with a style, but those `skip` says to
 * leave alone, by its index as ProPresenter numbers slides. A cue that shows
 * no slide has no look to compare.
 */
export function songLook(
  slides: readonly { cue: any }[],
  style: SlideStyle,
  skip: (slideIndex: number) => boolean
): SongLook {
  const byProperty = new Map<LookProperty, number[]>();
  const boxFont: number[] = [];
  slides.forEach(({ cue }, i) => {
    const slide = slideOf(cue);
    if (!slide || skip(i)) return;
    const look = compareLook(slide, style);
    for (const property of look.differences) byProperty.set(property, [...(byProperty.get(property) ?? []), i]);
    if (look.boxFont) boxFont.push(i);
  });
  return { differences: [...byProperty].map(([property, slides]) => ({ property, slides })), boxFont };
}
