import { describe, expect, it } from "vitest";
import { decodePresentation, encodePresentation, slidesInOrder } from "../presentation";
import { StaleChange, StructureError, type StyleApply } from "../structure";
import { planStructure } from "../structure-plan";
import { encodeLook, presentationStyle, restyle, prepareStyle, type SlideStyle } from "../style";
import { applyStyle, presentationSeen, restyleReadsBack } from "../edit-kinds/apply-style";
import { syntheticTextPresentation } from "./synthetic";

/**
 * The `applyStyle` edit kind on its own terms: each refusal when it is
 * planned, a change that no longer fits the slide, and each way a slide
 * read back is not what restyling promised. Writing it, end to end, is in
 * `style.test.ts` and `packages/mcp`'s `restyle.test.ts`.
 */

type Json = any;

/** A song whose first slide's box is moved and marked a text element: a style with a look of its own. */
function model(edit: (slide: Json) => void = () => {}): SlideStyle {
  const doc = decodePresentation(syntheticTextPresentation("Model")) as Json;
  const slide = slidesInOrder(doc)[0].cue.actions[0].slide.presentation;
  slide.base_slide.elements[0].info = 3;
  slide.base_slide.elements[0].element.bounds = { origin: { x: 40, y: 600 }, size: { width: 1840, height: 400 } };
  edit(slide);
  return presentationStyle(encodePresentation(doc), 0);
}

const look = (style: SlideStyle) => ({ name: style.name, look: encodeLook(style) });
const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureError || e instanceof StaleChange) return e.reason;
    throw e;
  }
  return undefined;
};
const plan = (raw: Json, style: SlideStyle, slideIndex = 0) => planStructure(raw, [{ kind: "applyStyle", slideIndex, style: look(style) }], {})[0] as StyleApply;

describe("a slide given a style's look, planned", () => {
  it("refuses a style with no text box, a slide with more words than it has boxes, and a slide with its look already", () => {
    const raw = decodePresentation(syntheticTextPresentation());
    const noBox = model((slide) => (slide.base_slide.elements[0].info = 1));
    expect(reason(() => plan(raw, noBox))).toBe("noStyleBox");

    const twoBoxes = decodePresentation(syntheticTextPresentation()) as Json;
    const base = slidesInOrder(twoBoxes)[0].cue.actions[0].slide.presentation.base_slide;
    base.elements.push(structuredClone(base.elements[0]));
    expect(reason(() => plan(twoBoxes, model()))).toBe("moreText");

    // The style's own slide, given its own look.
    const doc = decodePresentation(syntheticTextPresentation()) as Json;
    slidesInOrder(doc)[0].cue.actions[0].slide.presentation.base_slide.elements[0].info = 3;
    expect(reason(() => plan(doc, presentationStyle(encodePresentation(doc), 0)))).toBe("unchanged");
  });

  it("refuses a presentation changed since its slide was chosen, and plans one that is as it was read", () => {
    const request = (seen: string) => [{ kind: "applyStyle" as const, slideIndex: 0, style: look(model()), seen }];
    const read = () => decodePresentation(syntheticTextPresentation()) as Json;
    const seen = presentationSeen(read());
    expect(planStructure(read(), request(seen), {})).toHaveLength(1);
    // An image put on the slide in between, which restyling would drop though the slide was chosen without one.
    const imaged = read();
    const base = slidesInOrder(imaged)[0].cue.actions[0].slide.presentation.base_slide;
    base.elements.push(structuredClone(base.elements[0]));
    expect(reason(() => planStructure(imaged, request(seen), {}))).toBe("changed");
    // Another slide changed, which can change which macro is the commonest, and so which slides are left alone.
    const other = read();
    slidesInOrder(other)[1].cue.name = "Renamed";
    expect(reason(() => planStructure(other, request(seen), {}))).toBe("changed");
  });

  it("refuses to write into a slide that no longer holds what it was planned on", () => {
    const raw = decodePresentation(syntheticTextPresentation());
    const change = plan(raw, model());
    expect(reason(() => applyStyle.toMessage(structuredClone(raw), { ...change, elements: ["another"] }))).toBe("stale");
    expect(reason(() => applyStyle.toMessage(structuredClone(raw), { ...change, cueUuid: "another" }))).toBe("stale");
    expect(applyStyle.stale!({ slides: [] } as never, change)).toBe("stale");
  });
});

describe("a restyled slide, read back", () => {
  const raw = decodePresentation(syntheticTextPresentation());
  const style = model();
  const change = plan(raw, style);
  const restyled = () => {
    const after = structuredClone(raw);
    applyStyle.toMessage(after, change);
    return after;
  };
  const slideOf = (doc: Json) => slidesInOrder(doc)[0].cue.actions[change.actionIndex].slide.presentation;

  it("is what restyling the slide read makes, every field, and nothing else", () => {
    expect(applyStyle.check!(raw, restyled(), change, {} as never)).toBe(true);
    const moved = restyled();
    slideOf(moved).base_slide.elements[0].element.bounds.origin.x = 41;
    expect(applyStyle.check!(raw, moved, change, {} as never)).toBe(false);
    expect(applyStyle.check!(raw, restyled(), { ...change, cueUuid: "another" }, {} as never)).toBe(false);
  });

  it("keeps the slide's own uuid, and has none where the slide had none", () => {
    expect(slideOf(restyled()).base_slide.uuid).toEqual(slideOf(raw).base_slide.uuid);
    const unnamed = structuredClone(raw);
    slideOf(unnamed).base_slide.uuid = null;
    applyStyle.toMessage(unnamed, change);
    expect(slideOf(unnamed).base_slide.uuid ?? null).toBeNull();
  });

  it("gives each of the style's guides a uuid of its own, one the style holds without one too", () => {
    const guided = model((slide) => {
      slide.template_guidelines = [{ uuid: { string: "6A1DE000-0000-4000-8000-000000000001" }, location: 840 }, { location: 120 }];
    });
    const planned = plan(raw, guided);
    const after = structuredClone(raw);
    applyStyle.toMessage(after, planned);
    const guides = slideOf(after).template_guidelines;
    expect(guides.map((g: Json) => g.location)).toEqual([840, 120]);
    const uuids = guides.map((g: Json) => g.uuid?.string);
    expect(uuids.every((u: string | undefined) => /^[0-9A-F-]{36}$/.test(u ?? ""))).toBe(true);
    expect(new Set([...uuids, "6A1DE000-0000-4000-8000-000000000001"]).size).toBe(3);
    // Planned, so the check makes the same one.
    expect(applyStyle.check!(raw, after, planned, {} as never)).toBe(true);
  });

  it("has the slide's words, each in the box that held it, and the style's look", () => {
    const slide = slideOf(restyled());
    expect(restyleReadsBack(slide, change)).toBe(true);
    expect(restyleReadsBack(undefined, change)).toBe(false);
    expect(restyleReadsBack(slide, { ...change, words: change.words.map((w) => ({ ...w, lines: ["other words"] })) })).toBe(false);
    expect(restyleReadsBack(slide, { ...change, words: change.words.map((w) => ({ ...w, uuid: "another" })) })).toBe(false);
    // Restyled with another style: its words read right, not its look.
    const other = slideOf(structuredClone(raw));
    restyle(other, prepareStyle(model((s) => (s.base_slide.elements[0].element.bounds.origin.x = 80))), new Map());
    expect(restyleReadsBack(other, change)).toBe(false);
  });
});
