import { messageType } from "./decode";
import { formatColor } from "./model";
import { shownBounds } from "./presentation";
import { decodeRtf, extractLines } from "./rtf";
import { RTF_KINDS, rtfLook, type RtfKind, type RtfLook } from "./rtf-look";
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
 * every other formatting control word in effect on the text it shows
 * (`rtf.fonts` and so on).
 */

const Element = messageType("rv.data.Graphics.Element");
const SlideElement = messageType("rv.data.Slide.Element");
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
  text: { plain: any; font: any; rtf: string; looks: Map<string, RtfLook> }[];
  /** The other elements, any text they carry their own: restyling copies them as they are. */
  other: { plain: any; font: any; look: RtfLook }[];
}

const prepared = new WeakMap<SlideStyle, PreparedLook>();

function prepare(style: SlideStyle): PreparedLook {
  let look = prepared.get(style);
  if (!look) {
    const elements: any[] = style.baseSlide?.elements ?? [];
    look = {
      slide: plainSlide(style.baseSlide),
      text: elements.filter(isTextElement).map((w) => ({
        plain: plainElement(w),
        font: w.element.text.attributes?.font,
        rtf: decodeRtf(w.element.text.rtf_data),
        looks: new Map(),
      })),
      other: elements.filter((w) => !isTextElement(w)).map((w) => ({
        plain: plainElement(w),
        font: w.element?.text?.attributes?.font,
        look: rtfLook(elementRtf(w.element)),
      })),
    };
    prepared.set(style, look);
  }
  return look;
}

/**
 * What a style box's RTF sets once `lines`, the lines a box shows, are
 * poured into it.
 *
 * Not what the style's own RTF sets: restyling cuts out the style's sample
 * words with whatever formatting lies among them, and puts the words back
 * with only what the style puts between its first two lines
 * (`restyleRtf()`), so a style whose sample is two lines, or holds a bold
 * word, leaves something else on a slide of one line. What the words are
 * matters only as far as which lines show any text, since what is set is
 * read line by line on the text shown (`rtfLook()`).
 */
function styleRtfLook(box: PreparedLook["text"][number], lines: readonly string[]): RtfLook {
  const words = lines.map((line) => (/\S/.test(line) ? "x" : ""));
  const key = words.join("|") + `#${words.length}`;
  let look = box.looks.get(key);
  if (!look) {
    look = rtfLook(restyleRtf(box.rtf, words));
    box.looks.set(key, look);
  }
  return look;
}

/** The lines a box shows, the blank padding above and below aside, as restyling counts them. */
function shownLines(rtf: string): string[] {
  const lines = extractLines(rtf).map((l) => l.text);
  const [first, last] = shownBounds(lines);
  return lines.slice(first, last + 1);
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
    diff(plainElement(wrapper), other.plain, [], differences);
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
    if (!other) return;
    diff(plainElement(wrapper), other.plain, [], differences);
    // Text a shape carries of its own, which restyling copies with it, words and all: its look is the style's own.
    const rtf = rtfLook(elementRtf(wrapper.element));
    for (const kind of RTF_KINDS) if (!sameList(rtf[kind], other.look[kind])) differences.add(`rtf.${kind}`);
    if (compareFonts(wrapper.element?.text?.attributes?.font, other.font, rtf.fonts) !== "same") differences.add("text.attributes.font");
  });
  return { differences: [...differences], boxFont };
}

/** An element's RTF, as text; none for an element without any. */
function elementRtf(element: any): string {
  const data = element?.text?.rtf_data;
  return data?.length ? decodeRtf(data) : "";
}

/** One property of a slide's look that restyling changes, as it is and as it would be, each in a few words. */
export interface LookChange {
  property: LookProperty;
  was: string;
  now: string;
}

/**
 * What restyling `slide` (an `rv.data.PresentationSlide`) with `style`
 * changes of its look, each property {@link compareLook} finds, as it is
 * and as it would be: what a person is shown to choose by. A box font that
 * is another font is among them, though the rule only notes it: restyling
 * changes it all the same. Values are said as the file holds them, numbers
 * rounded, a colour as `rgb()`; where several elements differ in one
 * property, each pair is said, apart by " | ".
 */
export function lookChanges(slide: any, style: SlideStyle): LookChange[] {
  const { differences, boxFont } = compareLook(slide, style);
  const properties = boxFont ? [...differences, "text.attributes.font"] : differences;
  if (properties.length === 0) return [];
  const theirs = prepare(style);
  const elements: any[] = slide?.base_slide?.elements ?? [];
  const mine = { text: elements.filter(isTextElement), other: elements.filter((e) => !isTextElement(e)) };
  const pairs = (was: string[], now: string[]) => ({ was: was.join(" | ") || "—", now: now.join(" | ") || "—" });
  return properties.map((property): LookChange => {
    if (property === "textBoxes") return { property, was: String(mine.text.length), now: String(theirs.text.length) };
    if (property === "otherElements") return { property, was: String(mine.other.length), now: String(theirs.other.length) };
    if (property.startsWith("slide.")) {
      const at = property.split(".").slice(1);
      return { property, was: said(valueAt(plainSlide(slide?.base_slide), at)), now: said(valueAt(theirs.slide, at)) };
    }
    const was: string[] = [];
    const now: string[] = [];
    const each = (a: string, b: string) => {
      if (a !== b) was.push(a), now.push(b);
    };
    if (property.startsWith("rtf.")) {
      const kind = property.slice(4) as RtfKind;
      const listed = (look: RtfLook | undefined) => runs(look?.[kind] ?? []).join(", ") || "—";
      mine.text.forEach((wrapper, i) => {
        const text = decodeRtf(wrapper.element.text.rtf_data);
        const other = theirs.text[i];
        each(listed(rtfLook(text)), listed(other && styleRtfLook(other, shownLines(text))));
      });
      mine.other.forEach((wrapper, i) => each(listed(rtfLook(elementRtf(wrapper.element))), listed(theirs.other[i]?.look)));
      return { property, ...pairs(was, now) };
    }
    if (property === "text.attributes.font") {
      mine.text.forEach((wrapper, i) => each(fontSaid(wrapper.element.text.attributes?.font), fontSaid(theirs.text[i]?.font)));
      mine.other.forEach((wrapper, i) => each(fontSaid(wrapper.element?.text?.attributes?.font), fontSaid(theirs.other[i]?.font)));
      return { property, ...pairs(was, now) };
    }
    const at = property.split(".");
    mine.text.forEach((wrapper, i) => each(said(valueAt(plainElement(wrapper), at)), said(valueAt(theirs.text[i]?.plain, at))));
    mine.other.forEach((wrapper, i) => each(said(valueAt(plainElement(wrapper), at)), said(valueAt(theirs.other[i]?.plain, at))));
    return { property, ...pairs(was, now) };
  });
}

/** A look's list as said: a value the lines after it repeat said once, with how many (`75 ×3`). */
function runs(values: readonly string[]): string[] {
  const out: { value: string; count: number }[] = [];
  for (const value of values) {
    const last = out.at(-1);
    if (last?.value === value) last.count++;
    else out.push({ value, count: 1 });
  }
  return out.map(({ value, count }) => (count > 1 ? `${value} ×${count}` : value));
}

const valueAt = (value: any, path: readonly string[]): unknown => path.reduce((at, key) => (at && typeof at === "object" ? at[key] : undefined), value);

/** A font as said: its family and face, or its name, and its size. */
function fontSaid(font: any): string {
  if (!font) return "—";
  // A face the family already names, as "CMG Sans ExtraBold" names ExtraBold, is said once.
  const face = font.face && !PLAIN_FACES.has(String(font.face).toLowerCase()) && !String(font.family ?? "").endsWith(font.face) ? font.face : undefined;
  const name = [font.family, face].filter(Boolean).join(" ") || font.name || "—";
  return typeof font.size === "number" ? `${name} ${round(font.size)}` : name;
}

const round = (n: number) => String(Math.round(n * 100) / 100);

/** A value of the look in a few words: a colour as `rgb()`, a number rounded, a message as its fields. */
function said(value: unknown): string {
  const text = sayValue(value);
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

function sayValue(value: unknown): string {
  if (isEmpty(value)) return "—";
  if (typeof value === "number") return round(value);
  if (typeof value === "boolean") return value ? "✓" : "✗";
  if (typeof value !== "object" || value === null) return String(value);
  if (Array.isArray(value)) return `[${value.map(sayValue).join(", ")}]`;
  const fields = value as Record<string, unknown>;
  // A colour's channels at 0 are left out, so black is its alpha alone.
  if (["red", "green", "blue", "alpha"].some((channel) => channel in fields)) return formatColor(fields);
  return Object.entries(fields)
    .filter(([, v]) => !isEmpty(v))
    .map(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) && !("red" in v) ? `${k} (${sayValue(v)})` : `${k} ${sayValue(v)}`))
    .join(", ");
}

/**
 * Plain data as protobuf.js gives it, each oneof's choice named beside it
 * (`EffectType: "backgroundInvert"`), so a choice of a message with nothing
 * in it, which says something, is not taken for nothing chosen.
 */
const PLAIN = { defaults: false, arrays: true, objects: true, enums: Number, longs: String, bytes: String, oneofs: true } as const;

/**
 * An element as plain data, without what follows the words or names it:
 * uuids at any depth, the name, the RTF, the per-range attributes, and the
 * box's font, which {@link compareFonts} compares by what it is called.
 * What the slide keeps of the element beside it (`rv.data.Slide.Element`:
 * how it scrolls, reveals and builds, which restyling copies with it) is
 * one with it, its fields at the top beside the element's.
 */
function plainElement(wrapper: any): any {
  const slide = SlideElement.toObject(SlideElement.fromObject(wrapper ?? {}), PLAIN);
  delete slide.element;
  const plain = Element.toObject(Element.fromObject(wrapper?.element ?? {}), PLAIN);
  delete plain.name;
  delete plain.text?.rtf_data;
  delete plain.text?.attributes?.custom_attributes;
  delete plain.text?.attributes?.font;
  return withoutUuids({ ...slide, ...plain });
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

/** `value` without the uuids it names, at any depth: its own, and another's, as a build names its element's (`elementUUID`). */
function withoutUuids(value: any): any {
  if (Array.isArray(value)) return value.map(withoutUuids);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (!/uuid$/i.test(key)) out[key] = withoutUuids(v);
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
