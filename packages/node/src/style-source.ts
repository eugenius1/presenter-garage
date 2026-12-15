import { LoroDoc } from "loro-crdt/base64";
import { slidesInOrder } from "@presenter-garage/core/lib/presentation";
import { encodeLook, planStyle, presentationStyle, slideOf, type SkipReason, type SlideStyle, type StyleOptions } from "@presenter-garage/core/lib/style";
import { lookChanges } from "@presenter-garage/core/lib/style-look";
import { cueKey, locate, type LoroKey, type TypedNode } from "@presenter-garage/core/lib/database-structure";
import { uuidOf, type StyleLook } from "@presenter-garage/core/lib/structure";
import { presentationSeen } from "@presenter-garage/core/lib/edit-kinds/apply-style";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { convertSnapshot, documentAt } from "./database";
import { containerAt } from "./loro-edit";
import { readKinds, scoped } from "./loro-kinds";
import { open } from "./presentations";
import { findThemeStyle, styleProblem } from "./themes";
import { UserError, readWorkspaceFile } from "./workspace";

/**
 * Where a slide's new look comes from, for `plan_edits`' `applyStyles`: a
 * theme's slide style or another presentation's slide, read as a plan
 * carries it (`StyleLook`), and the slides of a presentation it is to be
 * given to, each one a change of its own, a tick box apiece.
 *
 * Which slides are left alone, and why, is worked out by `planStyle()`,
 * and a slide that already has the look is left alone too.
 */

export interface StyleSource {
  /** A theme's name, as `list_themes` gives it, or the path of its `Theme` file. */
  theme?: string;
  /** A presentation whose slide's look is copied. */
  fromPresentation?: string;
  /** With `theme`: the style's name or `styleIndex`. With `fromPresentation`: the slide's `slideIndex`. */
  style?: string | number;
}

/** A style read for planning: as a plan carries it, and decoded. */
interface ReadStyle {
  look: StyleLook;
  style: SlideStyle;
}

/** A container of a document and everything in it, every number of its kind, without the ids that are the document's own. */
function nodeAt(doc: LoroDoc, path: readonly LoroKey[]): TypedNode | undefined {
  return scoped(() => {
    const container = containerAt(doc, path);
    if (!container) return undefined;
    const strip = (node: TypedNode): TypedNode =>
      node.type === "Value"
        ? { type: "Value", value: node.value }
        : node.type === "Map"
          ? { type: "Map", value: Object.fromEntries(Object.entries(node.value as Record<string, TypedNode>).map(([k, v]) => [k, strip(v)])) }
          : { type: node.type, value: (node.value as TypedNode[]).map(strip) };
    return strip(readKinds(doc, [container])[0]);
  });
}

/**
 * A style's slide and guides as a ProPresenter 22 document holds them, from
 * one snapshot: what a restyle of a slide of the same workspace puts in.
 * `slide` and `guides` are paths from the document's `root`.
 */
function loroStyle(snapshot: Uint8Array, slide: (root: any) => LoroKey[] | undefined, guides: (root: any) => LoroKey[] | undefined, source: string): StyleLook["loro"] {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    const root = (doc.toJSON() as { root?: unknown }).root;
    const at = slide(root);
    const node = at && nodeAt(doc, at);
    if (!node) throw new UserError(`${source}: its slide is not where its conversion read it, so its look cannot be copied.`);
    const guidesAt = guides(root);
    const list = guidesAt && nodeAt(doc, guidesAt);
    return { slide: node, ...(list && { guides: list }) };
  } catch (e) {
    if (e instanceof FixError) {
      throw new UserError(`${source}: holds a value whose numbers cannot all be told integer or double, so its look cannot be copied exactly.`);
    }
    throw e;
  } finally {
    doc.free();
  }
}

/** The snapshot of a document of a ProPresenter 22 workspace, and the bytes of the old file it converts to, from the one read; none for a file. */
async function storedDocument(file: string, kind: string): Promise<{ snapshot: Uint8Array; bytes: Uint8Array } | undefined> {
  const found = await documentAt(file);
  if (!found) return undefined;
  const { snapshot } = await found.database.snapshot(found.document);
  return { snapshot, bytes: convertSnapshot(kind, snapshot, file) };
}

/**
 * A style read from `source`: with `loro` when it is a document of a
 * ProPresenter 22 workspace, which is the one form a slide of one can be
 * given it in.
 */
export async function readStyle(roots: readonly string[], { theme, fromPresentation, style }: StyleSource): Promise<ReadStyle> {
  if (!theme === !fromPresentation) throw new UserError("Give exactly one of `theme` and `fromPresentation`.");
  if (theme) {
    const found = await findThemeStyle(roots, theme, style, (file) => storedDocument(file, "Theme"));
    const stored = found.stored;
    const loro =
      stored &&
      loroStyle(
        stored.snapshot,
        (root) => (Array.isArray(root?.slides) && root.slides[found.index] ? ["slides", found.index, ...(locate(root.slides[found.index], ["base_slide"]) ?? [])] : undefined),
        (root) => {
          const base = root?.slides?.[found.index]?.base_slide;
          return base && Array.isArray(base.guidelines) ? ["slides", found.index, ...(locate(root.slides[found.index], ["base_slide"]) ?? []), "guidelines"] : undefined;
        },
        theme
      );
    return { style: found.style, look: { name: found.style.name, theme: found.name, look: encodeLook(found.style), ...(loro && { loro }) } };
  }

  if (typeof style !== "number") {
    throw new UserError("With `fromPresentation`, `style` is the slideIndex of the slide to copy, as read_presentation gives it.");
  }
  const { path: real, bytes: read } = await readWorkspaceFile(roots, fromPresentation!);
  // In a ProPresenter 22 workspace the style and the document its look is copied from are one snapshot's.
  const stored = await storedDocument(real, "Presentation");
  const bytes = stored?.bytes ?? read;
  const { raw } = open(fromPresentation!, bytes);
  let slideStyle: SlideStyle;
  try {
    slideStyle = presentationStyle(bytes, style);
  } catch (e) {
    throw styleProblem(e, fromPresentation!);
  }
  let loro: StyleLook["loro"];
  if (stored) {
    // The slide `presentationStyle()` read, found in the same snapshot's document.
    const cue = slidesInOrder(raw)[style]!.cue;
    const actionIndex = cue.actions.findIndex((a: any) => a.slide?.presentation);
    const toSlide = (root: any): LoroKey[] | undefined => {
      const key = cueKey(root, uuidOf(cue.uuid)!);
      const at = key === undefined ? undefined : locate(root.cues[key].actions[actionIndex], ["slide", "presentation"]);
      return at && ["cues", key!, "actions", actionIndex, ...at];
    };
    loro = loroStyle(
      stored.snapshot,
      (root) => {
        const at = toSlide(root);
        return at && [...at, "base_slide"];
      },
      (root) => {
        const at = toSlide(root);
        return at && [...at, "template_guidelines"];
      },
      fromPresentation!
    );
  }
  return { style: slideStyle, look: { name: slideStyle.name, from: real, look: encodeLook(slideStyle), ...(loro && { loro }) } };
}

/** A slide planning leaves alone, and why. */
export interface LeftAlone {
  slideIndex: number;
  label?: string;
  reason: SkipReason | "notChosen";
}

/** `applyStyles` for one presentation: which slides, and how each is to be left alone. */
export type ApplyStyles = StyleSource & StyleOptions & { path: string; slides?: number[] };

/**
 * The restyles `request` asks for, one per slide, and the slides left
 * alone with why: as `planStyle()` says (`listed`, `macro`,
 * `distinctMacro`, `otherElements`, `moreTextThanStyle`, `notASlide`),
 * `hasLook` for a slide with the look already, and `notChosen` for one
 * outside `slides`. A presentation nothing would be restyled in is refused
 * with every slide's reason.
 */
export async function restylesOf(roots: readonly string[], request: ApplyStyles) {
  const { path: file, theme, fromPresentation, style, slides, ...options } = request;
  const { style: read, look } = await readStyle(roots, { theme, fromPresentation, style });
  const { path: real, bytes } = await readWorkspaceFile(roots, file);
  const { raw } = open(file, bytes);
  const target = await documentAt(real);
  if (target && !look.loro) {
    throw new UserError(
      `${real} is in a ProPresenter 22 workspace: a slide of one is given a style only from the same workspace, a theme or a presentation of its own, whose look can be copied as it holds it.`
    );
  }
  let plan;
  try {
    plan = planStyle(raw, read, options);
  } catch (e) {
    throw styleProblem(e, file);
  }
  const chosen = slides && new Set(slides);
  const ordered = slidesInOrder(raw);
  const leftAlone: LeftAlone[] = [];
  const restyled: number[] = [];
  for (const slide of plan) {
    const reason: LeftAlone["reason"] | undefined =
      chosen && !chosen.has(slide.slideIndex)
        ? "notChosen"
        : (slide.skip ?? (lookChanges(slideOf(ordered[slide.slideIndex].cue), read).length === 0 ? "hasLook" : undefined));
    if (reason) leftAlone.push({ slideIndex: slide.slideIndex, ...(slide.cueName && { label: slide.cueName }), reason });
    else restyled.push(slide.slideIndex);
  }
  for (const index of chosen ?? []) if (!plan[index]) throw new UserError(`${real} has no slide ${index}.`);
  if (restyled.length === 0) {
    const said = leftAlone.filter((s) => s.reason !== "notChosen").map((s) => `slide ${s.slideIndex}: ${s.reason}`);
    throw new UserError(`${real}: no slide would be given ${look.name}${said.length ? ` (${said.join(", ")})` : ""}. Nothing was planned.`);
  }
  // A file's restyle carries the document's own form only where it is written into one.
  const carried: StyleLook = target ? look : { name: look.name, ...(look.theme !== undefined && { theme: look.theme }), ...(look.from !== undefined && { from: look.from }), look: look.look };
  return {
    // Each tied to the presentation as read here, which planning reads again: one changed in between is refused, not restyled unseen.
    requests: restyled.map((slideIndex) => ({ kind: "applyStyle" as const, path: file, slideIndex, style: carried, seen: presentationSeen(raw) })),
    // The theme and style asked for are not said back; a style found without its name being given is.
    report: { path: real, ...(typeof style !== "string" && { style: look.name }), restyled, ...(leftAlone.length > 0 && { leftAlone }) },
  };
}
