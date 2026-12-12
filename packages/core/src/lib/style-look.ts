import { messageType } from "./decode";
import { decodeRtf } from "./rtf";
import { isTextElement, slideOf, type SlideStyle } from "./style";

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
 * How `slide` (an `rv.data.PresentationSlide`) differs from `style`.
 *
 * Text boxes are paired in order, as restyling pours a slide's words into the
 * style's boxes in order, and so are the other elements.
 */
export function compareLook(slide: any, style: SlideStyle): LookComparison {
  const split = (elements: any[] = []) => ({
    text: elements.filter(isTextElement),
    other: elements.filter((e) => !isTextElement(e)),
  });
  const mine = split(slide?.base_slide?.elements);
  const theirs = split(style.baseSlide?.elements);
  const differences = new Set<LookProperty>();
  if (mine.text.length !== theirs.text.length) differences.add("textBoxes");
  if (mine.other.length !== theirs.other.length) differences.add("otherElements");

  let boxFont = false;
  mine.text.forEach((wrapper, i) => {
    const other = theirs.text[i];
    if (!other) return;
    for (const path of elementDifferences(wrapper.element, other.element)) differences.add(path);
    const rtf = rtfLook(decodeRtf(wrapper.element.text.rtf_data));
    const styleRtf = rtfLook(decodeRtf(other.element.text.rtf_data));
    const rtfDiffers = RTF_KINDS.filter((kind) => !sameList(rtf[kind], styleRtf[kind]));
    for (const kind of rtfDiffers) differences.add(`rtf.${kind}`);
    switch (compareFonts(wrapper.element.text.attributes?.font, other.element.text.attributes?.font, rtf.fonts)) {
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
    if (other) for (const path of elementDifferences(wrapper.element, other.element)) differences.add(path);
  });
  return { differences: [...differences], boxFont };
}

/** Whether the slide has the style's look, the box's own font included. */
export function hasLook(slide: any, style: SlideStyle): boolean {
  const { differences, boxFont } = compareLook(slide, style);
  return differences.length === 0 && !boxFont;
}

/**
 * An element as plain data, without what follows the words or names it:
 * uuids at any depth, the name, the RTF, the per-range attributes, and the
 * box's font, which {@link compareFonts} compares by what it is called.
 */
function plainElement(element: any): any {
  const plain = Element.toObject(Element.fromObject(element ?? {}), {
    defaults: false,
    arrays: true,
    objects: true,
    enums: Number,
    longs: String,
    bytes: String,
  });
  delete plain.name;
  delete plain.text?.rtf_data;
  delete plain.text?.attributes?.custom_attributes;
  delete plain.text?.attributes?.font;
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
 * Where two elements differ, each place named by its path down to two
 * levels inside the text (`text.attributes.paragraph_style`) and one
 * elsewhere (`fill`), which is as far as a person needs telling.
 */
function elementDifferences(a: any, b: any): string[] {
  const found = new Set<string>();
  diff(plainElement(a), plainElement(b), [], found);
  return [...found];
}

function diff(a: unknown, b: unknown, path: string[], found: Set<string>): void {
  if (isEmpty(a) && isEmpty(b)) return;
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
  return path.slice(0, path[0] === "text" ? 3 : 1).join(".");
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
  const names = fontNames(mine);
  const styleNames = fontNames(theirs);
  if ([...names].some((n) => styleNames.has(n))) return "same";
  // Named for the font its own text is set in, the box is the style's box
  // with its font named another way, as a slide ProPresenter restyled can be.
  if (rtfFonts.length > 0 && rtfFonts.every((f) => names.has(compact(f)))) return "same";
  return "otherFont";
}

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
  "rtf", "ansi", "mac", "pc", "pca", "ansicpg", "deff", "deflang", "uc", "u", "par", "line", "tab", "pard", "plain",
  "cocoartf", "cocoatextscaling", "cocoaplatform", "cocoasubrtf", "fonttbl", "colortbl", "expandedcolortbl",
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
  const fontNames = new Map<string, string>();
  for (const match of (fonts?.body ?? "").matchAll(/\\f(\d+)((?:\\[a-zA-Z]+-?\d* ?)*)([^;{}\\]*);/g)) {
    fontNames.set(match[1], match[3].trim());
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
    if (word === "f") look.fonts.add(fontNames.get(param ?? "") ?? `f${param ?? ""}`);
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
