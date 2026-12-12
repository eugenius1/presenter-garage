import { describe, expect, it } from "vitest";
import { createI18n } from "../../i18n/core";
import { describeFinding, findingTags } from "../../i18n/rules";
import { messageType } from "../decode";
import { decodePresentation, encodePresentation, readPresentation, slidesInOrder } from "../presentation";
import { checkRules, parseRules, styleKey, type Rule, type RuleSet } from "../rules";
import { applyStyle, slideOf, type SlideStyle } from "../style";
import { compareLook, fontNames, rtfLook } from "../style-look";
import { MACROS, syntheticMacroSong } from "./synthetic";

const Slide = messageType("rv.data.Slide");
const encode = (s: string) => new TextEncoder().encode(s);

/** The issue's style: CMG Sans ExtraBold, 100 pt, white, centred, in a box that shrinks to fit. */
const STYLE_RTF =
  "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2709\n{\\fonttbl\\f0\\fnil\\fcharset0 CMGSans-ExtraBold;}\n" +
  "{\\colortbl;\\red255\\green255\\blue255;}\n{\\*\\expandedcolortbl;;}\n" +
  "\\pard\\qc\\partightenfactor0\n\n\\f0\\fs200 \\cf1 Your words here\\\nand here}";

const BOX_FONT = { name: "CMGSans-ExtraBold", family: "CMG Sans ExtraBold", face: "ExtraBold", size: 100 };

function style(): SlideStyle {
  return {
    name: "Pour importation",
    baseSlide: Slide.fromObject({
      uuid: { string: "STYLE-SLIDE" },
      elements: [
        {
          info: 3,
          element: {
            uuid: { string: "STYLE-LYRICS" },
            name: "Lyrics",
            bounds: { origin: { x: 43, y: 43 }, size: { width: 1835, height: 986 } },
            opacity: 1,
            text: {
              rtf_data: encode(STYLE_RTF),
              scale_behavior: "SCALE_BEHAVIOR_SCALE_FONT_DOWN",
              attributes: { font: BOX_FONT },
            },
          },
        },
      ],
    }),
  };
}

/** The macro song restyled, all but its Bienvenue slide, as the Themes menu would leave it. */
function restyled(): any {
  const { bytes } = applyStyle(syntheticMacroSong(), style(), { skipMacros: ["Bienvenue"], replaceOtherElements: true });
  return decodePresentation(bytes);
}

const slidesOf = (doc: any): any[] => slidesInOrder(doc).map(({ cue }) => slideOf(cue));
const lyricBox = (slide: any) => slide.base_slide.elements[0].element;

const RULE: Rule = { id: "louanges", check: "slide-style", tier: 2, theme: "Louanges", style: "Pour importation", skipMacros: ["Bienvenue"] };
const set = (rule: Rule = RULE): RuleSet => ({ version: 1, rules: [rule], exceptions: [] });
const check = (doc: any, rule: Rule = RULE) =>
  checkRules(readPresentation(doc), set(rule), { song: "Song", raw: doc }, { styles: new Map([[styleKey("Louanges", "Pour importation"), style()]]) });

describe("what an RTF sets", () => {
  it("names fonts and colours from the document's own tables, and ignores the words", () => {
    const look = rtfLook(STYLE_RTF);
    expect(look).toMatchObject({ fonts: ["CMGSans-ExtraBold"], sizes: ["100"], colours: ["cf rgb(255,255,255)"], alignment: ["qc"], caps: [] });
    const renumbered = STYLE_RTF.replace("\\f0\\fnil", "\\f3\\fnil").replace("\\f0\\fs200", "\\f3\\fs200").replace("Your words here", "Autre {\\\\} chose");
    expect(rtfLook(renumbered)).toEqual(look);
  });

  it("tells a size, a colour and capitals apart", () => {
    const other = STYLE_RTF.replace("\\fs200", "\\fs150\\caps").replace("\\red255", "\\red128");
    const look = rtfLook(other);
    expect(look.sizes).toEqual(["75"]);
    expect(look.caps).toEqual(["caps"]);
    expect(look.colours).toEqual(["cf rgb(128,255,255)"]);
  });
});

describe("a font named two ways", () => {
  it("comes to one name however the family and face split it", () => {
    for (const font of [
      { family: "CMG Sans ExtraBold", face: "ExtraBold" },
      { family: "CMGSans-ExtraBold", face: "Regular" },
      { family: "CMG Sans", face: "ExtraBold" },
    ]) {
      expect(fontNames(font)).toContain("cmgsansextrabold");
    }
  });
});

describe("a slide's look", () => {
  it("is the style's once the style is applied, whatever the words", () => {
    for (const slide of slidesOf(restyled()).slice(1)) expect(compareLook(slide, style())).toEqual({ differences: [], boxFont: false });
  });

  it("allows a frame read back a hair off", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).bounds.origin.x = 43.00000000000006;
    expect(compareLook(slide, style()).differences).toEqual([]);
    lyricBox(slide).bounds.origin.x = 85;
    expect(compareLook(slide, style()).differences).toEqual(["bounds"]);
  });

  it("names the box's fields and what its RTF sets that differ", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.scale_behavior = 0;
    lyricBox(slide).text.rtf_data = encode(STYLE_RTF.replace("\\fs200", "\\fs150"));
    expect(compareLook(slide, style()).differences.sort()).toEqual(["rtf.sizes", "text.scale_behavior"]);
  });

  it("counts the text boxes and the other elements", () => {
    const slide = slidesOf(restyled())[1];
    const extra = Slide.toObject(slide.base_slide).elements[0];
    slide.base_slide.elements.push(messageType("rv.data.Slide.Element").fromObject(extra));
    slide.base_slide.elements.push(messageType("rv.data.Slide.Element").fromObject({ info: 1, element: { name: "Shape" } }));
    expect(compareLook(slide, style()).differences.sort()).toEqual(["otherElements", "textBoxes"]);
  });

  it("is not changed by the box's font named another way", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ name: "", family: "CMG Sans", face: "ExtraBold", size: 100 });
    expect(compareLook(slide, style())).toEqual({ differences: [], boxFont: false });
    // Named as the font its own text is set in, though not as the style names it.
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ family: "CMGSans-ExtraBold", face: "Regular", size: 100 });
    expect(compareLook(slide, style())).toEqual({ differences: [], boxFont: false });
  });

  it("notes a box font that is another font when the text is set as the style's", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", family: "Helvetica", size: 100 });
    expect(compareLook(slide, style())).toEqual({ differences: [], boxFont: true });
    // With the text set otherwise as well, the font is one more difference, not a note.
    lyricBox(slide).text.rtf_data = encode(STYLE_RTF.replace("\\qc", "\\ql"));
    expect(compareLook(slide, style())).toEqual({ differences: ["rtf.alignment", "text.attributes.font"], boxFont: false });
  });
});

describe("the slide-style rule", () => {
  it("is read from rules.json, needing its theme and style", () => {
    expect(parseRules(set()).rules[0]).toEqual(RULE);
    expect(() => parseRules({ version: 1, rules: [{ id: "x", check: "slide-style", tier: 2, theme: "Louanges" }] })).toThrow(/needs style/);
    expect(() => parseRules({ version: 1, rules: [{ ...RULE, skipMacros: "Bienvenue" }] })).toThrow(/skipMacros must be a list/);
  });

  it("finds nothing in a song all of the style's look, the skipped title slide aside", () => {
    expect(check(restyled())).toEqual([]);
  });

  it("reports a song once, listing what differs on which slides", () => {
    const doc = restyled();
    const slides = slidesOf(doc);
    for (const i of [2, 3, 4]) lyricBox(slides[i]).bounds.size.width = 1749;
    lyricBox(slides[5]).text.scale_behavior = 0;
    const findings = check(doc);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "louanges",
      tier: 2,
      slideIndex: 2,
      value: "Pour importation",
      detail: {
        kind: "slideStyle",
        differences: [
          { property: "bounds", slides: [2, 3, 4] },
          { property: "text.scale_behavior", slides: [5] },
        ],
      },
    });
    const i18n = createI18n("en");
    expect(describeFinding(i18n, findings[0])).toBe(
      'Not the look of the style "Pour importation": position and size on slides 3–5; shrink to fit on slide 6'
    );
    expect(describeFinding(createI18n("fr"), findings[0])).toContain("la position et la taille sur les diapositives 3–5");
  });

  it("compares the title slide too when the rule names no macro to skip", () => {
    const findings = check(restyled(), { ...RULE, skipMacros: undefined });
    expect(findings).toHaveLength(1);
    expect(findings[0].slideIndex).toBe(0);
  });

  it("says a box font that is another font as a tier-3 note of its own", () => {
    const doc = restyled();
    lyricBox(slidesOf(doc)[3]).text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", family: "Helvetica", size: 100 });
    const findings = check(doc);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ tier: 3, slideIndex: 3, detail: { boxFontOnly: true } });
    expect(findingTags(createI18n("en"), findings[0])).toBe("tier 3");
  });

  it("finds nothing without the style, or without the decoded song, for the caller to say why", () => {
    const doc = restyled();
    lyricBox(slidesOf(doc)[1]).bounds.origin.x = 85;
    expect(checkRules(readPresentation(doc), set(), { song: "Song", raw: doc }, {})).toEqual([]);
    expect(checkRules(readPresentation(doc), set(), { song: "Song" }, { styles: new Map([[styleKey("Louanges", "Pour importation"), style()]]) })).toEqual([]);
  });

  it("skips a slide by its macro's uuid, through ProPresenter's list", () => {
    const doc = decodePresentation(encodePresentation(restyled()));
    const findings = checkRules(
      readPresentation(doc),
      set({ ...RULE, skipMacros: ["Bienvenue"] }),
      { song: "Song", raw: doc },
      { macros: [MACROS.bienvenue, MACROS.louange].map((m) => ({ ...m, collections: [] })), styles: new Map([[styleKey("Louanges", "Pour importation"), style()]]) }
    );
    expect(findings).toEqual([]);
  });
});
