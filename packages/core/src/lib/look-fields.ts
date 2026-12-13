import protobuf from "protobufjs";
import { messageType } from "./decode";
import { RTF_KINDS } from "./rtf-look";

/**
 * Which fields of a slide's look are compared, and how each is named and
 * said: one place for what `style-look.ts` compares and for what a person
 * reads it by, so that a field the comparison can report is one the
 * dictionaries can be held to name (`everyLookProperty()`), and a value
 * that is a code (an enum, a oneof's choice, `info`'s flags) can be said
 * in words rather than as the number the file holds (`lookCode()`).
 */

const Element = messageType("rv.data.Graphics.Element");
const SlideElement = messageType("rv.data.Slide.Element");
const Slide = messageType("rv.data.Slide");

/**
 * What of an element is not its look: what follows the words or names it,
 * and the box's font, compared by what it is called rather than field by
 * field. A slide's elements and the order they build in are compared one by
 * one, and its guides, which a style brings as the theme's, show nothing.
 */
export const NOT_LOOK: { element: readonly string[][]; slide: readonly string[][] } = {
  element: [["element"], ["name"], ["text", "rtf_data"], ["text", "attributes", "custom_attributes"], ["text", "attributes", "font"]],
  slide: [["elements"], ["element_build_order"], ["guidelines"]],
};

/** Whether a key names a uuid, its own or another's: never compared, as a slide's are not its style's. */
export const isUuidKey = (key: string) => /uuid$/i.test(key);

/**
 * The name a difference at `path` is reported by: down to two levels inside
 * the text (`text.attributes.paragraph_style`) or the slide
 * (`slide.background_color`), and one elsewhere (`fill`), which is as far as
 * a person needs telling.
 */
export function lookPropertyAt(path: readonly string[]): string {
  return path.slice(0, depthOf(path[0])).join(".");
}

const depthOf = (first: string | undefined) => (first === "text" ? 3 : first === "slide" ? 2 : 1);

/** An item of a list that holds no code, said as "—" so that each item keeps its place. */
export const NO_CODE = "—";

/** Fields whose number is a set of flags, by the enum naming them. */
const FLAGS: Record<string, string> = { info: "rv.data.Slide.Element.Info" };

/**
 * How a code is read from a property's value: `enum` and `flags` from a
 * number, `oneof` from the choice's name, as plain data gives it.
 */
type CodeReader = (value: unknown) => string[];

const cache = new Map<string, CodeReader | null>();

/**
 * How to read `property`'s value as codes -- the name of an enum's value,
 * each flag set, or a oneof's choice -- or nothing for a property whose
 * value is not a code. A field left out is its default: an enum's first
 * value, no flag, no choice.
 */
export function lookCode(property: string): CodeReader | undefined {
  if (!cache.has(property)) cache.set(property, codeReader(property));
  return cache.get(property) ?? undefined;
}

function codeReader(property: string): CodeReader | null {
  const flags = FLAGS[property];
  if (flags) {
    const values = Element.lookupEnum(flags).values;
    return (value) => {
      const n = typeof value === "number" ? value : 0;
      const named = Object.entries(values).filter(([, bit]) => bit !== 0 && (n & bit) === bit);
      // Bits the schema has no name for are said as their number, so two values differing only there never read alike.
      // `info` is a uint32: kept unsigned, so a high bit left over is said as the number the file holds.
      const rest = named.reduce((left, [, bit]) => left & ~bit, n) >>> 0;
      return [...named.map(([name]) => name), ...(rest !== 0 ? [String(rest)] : [])];
    };
  }
  const found = typeAndName(property.split("."));
  if (!found) return null;
  const { type, name } = found;
  const oneof = type.oneofs?.[name];
  if (oneof) return (value) => (typeof value === "string" && value !== "" ? [value] : []);
  const field = type.fields[name];
  if (!field || field.repeated) return null;
  field.resolve();
  const resolved = field.resolvedType;
  if (!(resolved instanceof protobuf.Enum)) return null;
  return (value) => {
    const n = typeof value === "number" ? value : 0;
    return [resolved.valuesById[n] ?? String(n)];
  };
}

/** The message type holding the last part of `path`, and that part's name, found from the element or the slide. */
function typeAndName(path: readonly string[]): { type: protobuf.Type; name: string } | undefined {
  let type: protobuf.Type;
  let at = path;
  if (path[0] === "slide") {
    type = Slide;
    at = path.slice(1);
  } else {
    type = SlideElement.fields[path[0]] && path[0] !== "element" ? SlideElement : Element;
  }
  for (const [i, name] of at.entries()) {
    if (i === at.length - 1) return { type, name };
    const field = type.fields[name];
    if (!field) return undefined;
    field.resolve();
    if (!(field.resolvedType instanceof protobuf.Type)) return undefined;
    type = field.resolvedType;
  }
  return undefined;
}

/**
 * Every property a comparison of looks can report: those it names itself,
 * and every field of an element or a slide the schema holds, as
 * {@link lookPropertyAt} names a difference in it. What the dictionaries
 * are held to name, so that no property reaches a person as its path.
 */
export function everyLookProperty(): string[] {
  const found = new Set<string>(["textBoxes", "otherElements", "elementOrder", "buildOrder", "text.attributes.font"]);
  for (const kind of RTF_KINDS) found.add(`rtf.${kind}`);
  fieldsOf(SlideElement, [], NOT_LOOK.element, found);
  fieldsOf(Element, [], NOT_LOOK.element, found);
  fieldsOf(Slide, ["slide"], NOT_LOOK.slide.map((p) => ["slide", ...p]), found);
  return [...found];
}

/** Every code any property can be said by: what the dictionaries are held to say in words. */
export function everyLookCode(): string[] {
  const codes = new Set<string>();
  for (const property of everyLookProperty()) {
    if (FLAGS[property]) {
      for (const [name, bit] of Object.entries(Element.lookupEnum(FLAGS[property]).values)) if (bit !== 0) codes.add(name);
      continue;
    }
    const found = typeAndName(property.split("."));
    if (!found) continue;
    const oneof = found.type.oneofs?.[found.name];
    if (oneof) for (const choice of oneof.fieldsArray) codes.add(choice.name);
    const field = found.type.fields[found.name];
    if (!field || field.repeated) continue;
    field.resolve();
    if (field.resolvedType instanceof protobuf.Enum) for (const name of Object.keys(field.resolvedType.values)) codes.add(name);
  }
  return [...codes];
}

/**
 * The properties of `type`'s fields at `path`: a field's own name where a
 * difference in it is reported by that name -- a value, a list whose
 * lengths can differ, or a message as deep as names go -- and its fields'
 * where names go deeper, with every oneof's, which plain data names
 * beside it.
 */
function fieldsOf(type: protobuf.Type, path: readonly string[], skip: readonly string[][], found: Set<string>): void {
  const skipped = (p: readonly string[]) => skip.some((s) => s.length === p.length && s.every((part, i) => part === p[i]));
  for (const oneof of type.oneofsArray) found.add(lookPropertyAt([...path, oneof.name]));
  for (const field of type.fieldsArray) {
    const p = [...path, field.name];
    if (isUuidKey(field.name) || skipped(p)) continue;
    field.resolve();
    const message = field.resolvedType instanceof protobuf.Type ? field.resolvedType : undefined;
    const deeper = message !== undefined && p.length < depthOf(p[0]);
    if (!deeper || field.repeated) found.add(lookPropertyAt(p));
    if (deeper) fieldsOf(message, p, skip, found);
  }
}
