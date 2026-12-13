import { describe, expect, it } from "vitest";
import { createI18n } from "../../i18n/core";
import { describeFinding, findingTags } from "../../i18n/rules";
import { messageType } from "../decode";
import { decodePresentation, encodePresentation, readPresentation, slidesInOrder } from "../presentation";
import { checkRules, parseRules, styleKey, unknownMacros, type Rule, type RuleSet } from "../rules";
import { slideOf, type SlideStyle } from "../style";
import { applyStyle } from "./restyle";
import { rtfLook } from "../rtf-look";
import { compareLook, fontNames, lookChanges } from "../style-look";
import { saidAsText, wordsFor } from "../change-words";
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

/** The style with a shape of its own after its text box: `element`, an `rv.data.Graphics.Element`. */
function withShape(element: object): SlideStyle {
  const shaped: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
  shaped.baseSlide.elements.push(messageType("rv.data.Slide.Element").fromObject({ info: 0, element: { uuid: { string: "STYLE-SHAPE" }, ...element } }));
  return shaped;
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
    // Once for each of its two lines.
    expect(look).toMatchObject({ fonts: ["CMGSans-ExtraBold", "CMGSans-ExtraBold"], sizes: ["100", "100"], colours: ["cf rgb(255,255,255)", "cf rgb(255,255,255)"], alignment: ["qc", "qc"], caps: [] });
    const renumbered = STYLE_RTF.replace("\\f0\\fnil", "\\f3\\fnil").replace("\\f0\\fs200", "\\f3\\fs200").replace("Your words here", "Autre {\\\\} chose");
    expect(rtfLook(renumbered)).toEqual(look);
  });

  it("leaves out what an editor writes into the header, which the box does not show", () => {
    const header = STYLE_RTF.replace("\\pard", "\\paperw11900\\paperh16840\\margl1440\\vieww10800\\viewh8400\\viewkind0\\deftab720\n\\pard\\pardirnatural");
    expect(rtfLook(header)).toEqual(rtfLook(STYLE_RTF));
  });

  it("reads a font's name past its panose group and its accents", () => {
    const table = "{\\rtf1{\\fonttbl{\\f0\\fnil\\fcharset0{\\*\\panose 02000000000000000000}Fran\\'e7ois One;}}\\f0 Mot}";
    expect(rtfLook(table).fonts).toEqual(["François One"]);
  });

  it("reads a table that never closes as running to the end, the words in it set nothing", () => {
    const empty = { fonts: [], sizes: [], colours: [], caps: [], alignment: [], other: [] };
    expect(rtfLook("{\\rtf1{\\fonttbl\\f0\\fnil Helvetica;\n\\f0\\fs40 Words")).toEqual(empty);
  });

  it("reads what is in effect on the text, not which control words are written", () => {
    // Bold on, then off once no text follows; against bold off, then on once none does.
    expect(rtfLook("{\\rtf1\\b Sample\\b0}").other).toEqual(["b"]);
    expect(rtfLook("{\\rtf1\\b0 Words\\b}").other).toEqual([]);
    // A group keeps its settings to itself; text with a setting and text without says both.
    expect(rtfLook("{\\rtf1{\\b Bold} plain}").other).toEqual(["b", "none"]);
    expect(rtfLook("{\\rtf1\\b Bold\\par\\plain plain}").other).toEqual(["b", "none"]);
    // A paragraph keeps its alignment and tab stops until \\pard; \\plain leaves them.
    expect(rtfLook("{\\rtf1\\qc\\tx720\\b One\\par\\plain Two}")).toMatchObject({ alignment: ["qc", "qc"], other: ["b tx720", "tx720"] });
    expect(rtfLook("{\\rtf1\\qc One\\par\\pard Two}").alignment).toEqual(["qc", "none"]);
    // Underlining, raised text and the automatic colour, each switched off as RTF has it.
    expect(rtfLook("{\\rtf1\\uldb\\super One\\ulnone\\nosupersub Two}").other).toEqual(["super uldb", "none"]);
    expect(rtfLook("{\\rtf1{\\colortbl;\\red9\\green9\\blue9;}\\cf1 One\\cf0 Two}").colours).toEqual(["cf rgb(9,9,9)", "none"]);
    // In the order the text has it: bold on the first line is not bold on the second.
    expect(rtfLook("{\\rtf1\\b First\\par\\b0 Second}").other).toEqual(["b", "none"]);
    expect(rtfLook("{\\rtf1\\b0 First\\par\\b Second}").other).toEqual(["none", "b"]);
    expect(rtfLook("{\\rtf1\\b One\\par\\b0 Two\\par\\b Three\\par Four}").other).toEqual(["b", "none", "b", "b"]);
    // Line by line, so bold on the first of three lines is not bold on the first two.
    expect(rtfLook("{\\rtf1\\b One\\par\\b0 Two\\par Three}").other).toEqual(["b", "none", "none"]);
    expect(rtfLook("{\\rtf1\\b One\\par Two\\par\\b0 Three}").other).toEqual(["b", "b", "none"]);
    // Within a line, each change, and a line break written as a backslash before a newline.
    expect(rtfLook("{\\rtf1\\b One\\b0  two\\\nThree}").other).toEqual(["b", "none", "none"]);
    // A word that is a character is text, as extractLines() reads it, not formatting.
    expect(rtfLook("{\\rtf1\\b Praise\\emdash God\\bullet  \\ldblquote Amen\\rdblquote}").other).toEqual(["b"]);
    // What stands in for a \\u escape on a reader without Unicode is not shown, so it starts no line: \\ucN of them,
    // kept to the group that sets it, as extractLines() reads them.
    expect(rtfLook("{\\rtf1\\uc1\\fs24 A\\par\\u160 ?\\par B}").sizes).toEqual(["12", "12"]);
    expect(rtfLook("{\\rtf1 A\\par{\\uc0\\u160 \\b ?}\\par B}").other).toEqual(["none", "b", "none"]);
    expect(rtfLook("{\\rtf1 A\\par{\\uc0}\\u160 \\b ?\\par\\b0 B}").other).toEqual([]);
    expect(rtfLook("{\\rtf1\\uc2\\u233 \\'65\\b ?}").other).toEqual([]);
    expect(rtfLook("{\\rtf1\\uc1\\u233 \\'65\\b ?}").other).toEqual(["none", "b"]);
    // A non-breaking space or hyphen written as a symbol is a character, and can be the fallback itself.
    expect(rtfLook("{\\rtf1\\uc1\\u160\\~\\b X}").other).toEqual(["b"]);
    expect(rtfLook("{\\rtf1\\uc1\\u8209\\_\\b X}").other).toEqual(["none", "b"]);
    // Escaped characters are text; a font named nowhere in the table keeps its number.
    expect(rtfLook("{\\rtf1\\f2\\caps \\'e9\\u233 ?\\{\\caps0\\~}")).toMatchObject({ fonts: ["f2"], caps: ["caps"] });
  });

  it("tells a size, a colour and capitals apart", () => {
    const other = STYLE_RTF.replace("\\fs200", "\\fs150\\caps").replace("\\red255", "\\red128");
    const look = rtfLook(other);
    expect(look.sizes).toEqual(["75", "75"]);
    expect(look.caps).toEqual(["caps", "caps"]);
    expect(look.colours).toEqual(["cf rgb(128,255,255)", "cf rgb(128,255,255)"]);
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

  it("is still that font with the suffix a PostScript name carries", () => {
    const slide = slidesOf(restyled())[1];
    const arial = STYLE_RTF.replace("CMGSans-ExtraBold", "Arial-BoldMT");
    const withArial: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    withArial.baseSlide.elements[0].element.text.rtf_data = encode(arial);
    withArial.baseSlide.elements[0].element.text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Arial-BoldMT", size: 100 });
    lyricBox(slide).text.rtf_data = encode(arial.replace("Your words here\\\nand here", "Gloire"));
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ family: "Arial", face: "Bold", size: 100 });
    expect(compareLook(slide, withArial)).toEqual({ differences: [], boxFont: false });
  });
});

describe("a slide's look", () => {
  it("is the style's once the style is applied, whatever the words", () => {
    for (const slide of slidesOf(restyled()).slice(1)) expect(compareLook(slide, style())).toEqual({ differences: [], boxFont: false });
  });

  it("allows a frame read back a hair off", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).bounds.origin.x = 43.00000000000006;
    // A number left out is 0, whatever the other side reads back as.
    lyricBox(slide).rotation = 2.842170943040401e-14;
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

  it("compares how an element scrolls and builds, which restyling copies with it, the element it names aside", () => {
    const slide = slidesOf(restyled())[1];
    slide.base_slide.elements[0].text_scroller = { should_scroll: true, scroll_rate: 0.5 };
    expect(compareLook(slide, style()).differences).toEqual(["text_scroller"]);
    // A build names its element by uuid, which restyling renames: the same build on both is no difference.
    const built = (s: any) => (s.elements[0].build_in = { uuid: { string: crypto.randomUUID() }, elementUUID: { string: s.elements[0].element.uuid.string }, duration: 1 });
    const theirs = style();
    built(theirs.baseSlide);
    const mine = slidesOf(restyled())[1];
    built(mine.base_slide);
    expect(compareLook(mine, theirs).differences).toEqual([]);
  });

  it("tells a choice of a message with nothing in it from no choice", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).fill = { enable: true, backgroundEffect: { backgroundInvert: {} } };
    const theirs = style();
    theirs.baseSlide.elements[0].element.fill = messageType("rv.data.Graphics.Fill").fromObject({ enable: true, backgroundEffect: {} });
    expect(compareLook(slide, theirs).differences).toEqual(["fill"]);
  });

  it("compares the slide itself, which brings the style's background with it", () => {
    const slide = slidesOf(restyled())[1];
    slide.base_slide.draws_background_color = true;
    slide.base_slide.background_color = messageType("rv.data.Color").fromObject({ blue: 1, alpha: 1 });
    expect(compareLook(slide, style()).differences.sort()).toEqual(["slide.background_color", "slide.draws_background_color"]);
  });

  it("is what restyling leaves, whatever formatting lies among the style's own sample words", () => {
    // A sample with a word in italics: restyling cuts the italics out with the sample.
    const sampled: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    sampled.baseSlide.elements[0].element.text.rtf_data = encode(STYLE_RTF.replace("Your words here", "Your {\\i words} here"));
    const { bytes } = applyStyle(syntheticMacroSong(), sampled, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    for (const slide of slidesOf(decodePresentation(bytes)).slice(1)) expect(compareLook(slide, sampled).differences).toEqual([]);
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

  it("finds the text set otherwise though the same control words are written", () => {
    const bold: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    bold.baseSlide.elements[0].element.text.rtf_data = encode(STYLE_RTF.replace("\\cf1 ", "\\cf1\\b ").replace("and here}", "and here\\b0}"));
    const { bytes } = applyStyle(syntheticMacroSong(), bold, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    expect(compareLook(slide, bold).differences).toEqual([]);
    lyricBox(slide).text.rtf_data = encode(STYLE_RTF.replace("\\cf1 ", "\\cf1\\b0 ").replace("and here}", "and here\\b}"));
    expect(compareLook(slide, bold).differences).toEqual(["rtf.other"]);
  });

  it("finds the style's formatting on other lines than the style has it", () => {
    const first: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    // Bold switched off between the lines, which restyling carries on between every two.
    first.baseSlide.elements[0].element.text.rtf_data = encode(STYLE_RTF.replace("\\cf1 Your words here\\\nand", "\\cf1\\b Your words here\\\n\\b0 and"));
    const { bytes } = applyStyle(syntheticMacroSong(), first, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    expect(compareLook(slide, first).differences).toEqual([]);
    // Bold on the second line instead: bold and not bold both, but on the wrong lines.
    lyricBox(slide).text.rtf_data = encode(STYLE_RTF.replace("and here}", "\\b and here}"));
    expect(compareLook(slide, first).differences).toEqual(["rtf.other"]);
  });

  it("compares the text a shape carries, which restyling copies as it is", () => {
    const shaped: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    shaped.baseSlide.elements.push(
      messageType("rv.data.Slide.Element").fromObject({
        info: 0,
        element: { uuid: { string: "STYLE-BADGE" }, name: "Badge", text: { rtf_data: encode(STYLE_RTF.replace("Your words here\\\nand here", "LIVE")), attributes: { font: BOX_FONT } } },
      })
    );
    const { bytes } = applyStyle(syntheticMacroSong(), shaped, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    expect(compareLook(slide, shaped).differences).toEqual([]);
    const badge = slide.base_slide.elements[1].element;
    badge.text.rtf_data = encode(STYLE_RTF.replace("Your words here\\\nand here", "LIVE").replace("\\fs200", "\\fs100"));
    badge.text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", size: 100 });
    expect(compareLook(slide, shaped).differences.sort()).toEqual(["rtf.sizes", "text.attributes.font"]);
  });

  it("says a box font of another size as a difference, whatever it is called", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ ...BOX_FONT, size: 80 });
    expect(compareLook(slide, style())).toEqual({ differences: ["text.attributes.font"], boxFont: false });
  });

  it("finds a box with no font of its own the style's when the style's box has none either", () => {
    const bare: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    delete bare.baseSlide.elements[0].element.text.attributes.font;
    const { bytes } = applyStyle(syntheticMacroSong(), bare, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    for (const slide of slidesOf(decodePresentation(bytes)).slice(1)) expect(compareLook(slide, bare)).toEqual({ differences: [], boxFont: false });
  });

  it("compares a list field item by item, and by how many items it has", () => {
    const tabbed: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    tabbed.baseSlide.elements[0].element.text.attributes.paragraph_style = messageType("rv.data.Graphics.Text.Attributes.Paragraph").fromObject({
      tab_stops: [{ location: 100 }],
    });
    const slide = slidesOf(restyled())[1];
    expect(compareLook(slide, tabbed).differences).toEqual(["text.attributes.paragraph_style"]);
    lyricBox(slide).text.attributes.paragraph_style = messageType("rv.data.Graphics.Text.Attributes.Paragraph").fromObject({
      tab_stops: [{ location: 100.004 }],
    });
    expect(compareLook(slide, tabbed).differences).toEqual([]);
    lyricBox(slide).text.attributes.paragraph_style.tab_stops[0].location = 200;
    expect(compareLook(slide, tabbed).differences).toEqual(["text.attributes.paragraph_style"]);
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

describe("a look as a person chooses by", () => {
  const change = (slide: any) => Object.fromEntries(lookChanges(slide, style()).map(({ property, was, now }) => [property, `${was} → ${now}`]));

  it("says nothing of a slide with the style's look", () => {
    expect(lookChanges(slidesOf(restyled())[1], style())).toEqual([]);
  });

  it("says each field as it is and as it would be: numbers rounded, a colour as rgb(), a switch as a tick", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).bounds.origin.x = 85.4567;
    lyricBox(slide).text.scale_behavior = 0;
    lyricBox(slide).text.rtf_data = encode(STYLE_RTF.replace("\\fs200", "\\fs150"));
    slide.base_slide.draws_background_color = true;
    slide.base_slide.background_color = messageType("rv.data.Color").fromObject({ alpha: 1 });
    expect(change(slide)).toMatchObject({
      bounds: expect.stringMatching(/^origin \(x 85\.46, y 43\), .* → origin \(x 43, y 43\), /),
      "text.scale_behavior": "— → 2",
      // Once a line: the box's two lines.
      "rtf.sizes": "75 ×2 → 100 ×2",
      "slide.draws_background_color": "✓ → —",
      "slide.background_color": expect.stringMatching(/^rgb\(0, ?0, ?0\) → —$/),
    });
  });

  it("says a code in words in the reader's language, keeping the number the file holds", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.scale_behavior = 0;
    lyricBox(slide).text.attributes.capitalization = 1;
    slide.base_slide.elements[0].info = 2;
    const look = lookChanges(slide, style());
    expect(look).toContainEqual({ property: "text.scale_behavior", was: "—", now: "2", codes: { was: [["SCALE_BEHAVIOR_NONE"]], now: [["SCALE_BEHAVIOR_SCALE_FONT_DOWN"]] } });
    expect(look).toContainEqual({ property: "text.attributes.capitalization", was: "1", now: "—", codes: { was: [["CAPITALIZATION_ALL_CAPS"]], now: [["CAPITALIZATION_NONE"]] } });
    // Flags, each said: 2 is a text element, 3 a theme's text element.
    expect(look).toContainEqual({ property: "info", was: "2", now: "3", codes: { was: [["INFO_IS_TEXT_ELEMENT"]], now: [["INFO_IS_TEMPLATE_ELEMENT", "INFO_IS_TEXT_ELEMENT"]] } });
    const details = (lang: "en" | "fr") =>
      wordsFor(lang).describeChange({ n: 1, kind: "applyStyle", slideIndex: 1, style: "Pour importation", theme: "Louanges", lines: [], look }).details;
    expect(details("en")).toEqual(
      expect.arrayContaining([
        "Shrink to fit: off → the text shrinks to fit",
        "Capitalization: all capitals → as typed",
        "What kind of element it is: text → a theme's element, text",
      ])
    );
    expect(details("fr")).toEqual(
      expect.arrayContaining([
        "L’ajustement automatique : désactivé → le texte rétrécit",
        "La casse : tout en majuscules → telle que saisie",
        "Le genre d’élément : texte → élément d’un thème, texte",
      ])
    );
  });

  it("says a property inside a list item by item, rather than as nothing on both sides", () => {
    const Alternate = messageType("rv.data.Graphics.Text.AlternateText");
    const keyed: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    keyed.baseSlide.elements[0].element.text.alternate_texts = [Alternate.fromObject({ key: "fr", plain_text: "Gloire" })];
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.alternate_texts = [Alternate.fromObject({ key: "en", plain_text: "Gloire" })];
    expect(lookChanges(slide, keyed)).toEqual([{ property: "text.alternate_texts.key", was: "[en]", now: "[fr]" }]);
  });

  it("keeps each item of a list in its place when said as codes, one holding none included", () => {
    const Alternate = messageType("rv.data.Graphics.Text.AlternateText");
    const keyed: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    keyed.baseSlide.elements[0].element.text.alternate_texts = [Alternate.fromObject({ key: "en" }), Alternate.fromObject({ key: "fr", plain_text: "" })];
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.alternate_texts = [Alternate.fromObject({ key: "en", plain_text: "" }), Alternate.fromObject({ key: "fr" })];
    const kind = lookChanges(slide, keyed).find((change) => change.property === "text.alternate_texts.ContentType");
    expect(kind?.codes).toEqual({ was: [["plain_text", "—"]], now: [["—", "plain_text"]] });
    const details = wordsFor("en").describeChange({ n: 1, kind: "applyStyle", slideIndex: 1, style: "Pour importation", theme: "Louanges", lines: [], look: [kind!] }).details;
    expect(details).toContain("Kind of alternate text: plain text, — → —, plain text");
  });

  it("says a restyle in a line, and what it replaces and every property of its look as details, in the reader's language", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).bounds.origin.x = 85.4567;
    const look = lookChanges(slide, style());
    const said = (lang: "en" | "fr") =>
      wordsFor(lang).describeChange({ n: 1, kind: "applyStyle", slideIndex: 1, style: "Pour importation", theme: "Louanges", lines: ["Gloire"], look });
    expect(said("en")).toEqual({
      summary: "Slide given the style “Pour importation” of theme “Louanges”.",
      details: [
        "Every element on it is replaced by the style's, with uuids of its own, and its words, “Gloire”, go into the style's text boxes, each box taking words keeping the uuid of the box that held them.",
        "The style's guides come with it, as the theme's; the slide's own stay.",
        expect.stringMatching(/^Position and size: origin \(x 85\.46, y 43\), .* → origin \(x 43, y 43\), /),
      ],
    });
    expect(said("fr")).toEqual({
      summary: "Diapositive mise au style «\u202fPour importation\u202f» du thème «\u202fLouanges\u202f».",
      details: [
        expect.stringMatching(/^Chacun de ses éléments est remplacé par ceux du style, .* et ses mots, «\u202fGloire\u202f», vont dans/),
        "Les repères du style viennent avec, comme ceux du thème ; ceux de la diapositive restent.",
        expect.stringMatching(/^La position et la taille : origin \(x 85\.46, y 43\)/),
      ],
    });
    // As plain text, where nothing can be opened: the summary, then each detail on a line of its own.
    expect(saidAsText(said("en")).split("\n")).toEqual([
      "Slide given the style “Pour importation” of theme “Louanges”.",
      expect.stringMatching(/^• Every element on it is replaced/),
      "• The style's guides come with it, as the theme's; the slide's own stay.",
      expect.stringMatching(/^• Position and size: /),
    ]);
  });

  it("says the order of the elements, a shape above the words rather than below", () => {
    const shaped = withShape({ name: "Badge" });
    const { bytes } = applyStyle(syntheticMacroSong(), shaped, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    expect(lookChanges(slide, shaped)).toEqual([]);
    slide.base_slide.elements.reverse();
    expect(compareLook(slide, shaped).differences).toEqual(["elementOrder"]);
    expect(lookChanges(slide, shaped)).toEqual([expect.objectContaining({ property: "elementOrder", was: "Badge, Lyrics", now: "Lyrics, Badge" })]);
  });

  it("says unnamed elements in their order by their kind", () => {
    const shaped = withShape({});
    shaped.baseSlide.elements[0].element.name = "";
    const { bytes } = applyStyle(syntheticMacroSong(), shaped, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    slide.base_slide.elements.reverse();
    expect(lookChanges(slide, shaped)).toEqual([
      {
        property: "elementOrder",
        was: "—, —",
        now: "—, —",
        order: { was: [{ kind: "otherElement", n: 1 }, { kind: "textBox", n: 1 }], now: [{ kind: "textBox", n: 1 }, { kind: "otherElement", n: 1 }] },
      },
    ]);
    // Said in the reader's language, a name kept as it is.
    const said = (lang: "en" | "fr", look: ReturnType<typeof lookChanges>) =>
      saidAsText(wordsFor(lang).describeChange({ n: 1, kind: "applyStyle", slideIndex: 1, style: "Pour importation", lines: [], look }));
    expect(said("en", lookChanges(slide, shaped))).toContain("(other element 1), (text box 1) → (text box 1), (other element 1)");
    expect(said("fr", lookChanges(slide, shaped))).toContain("(autre élément 1), (zone de texte 1) → (zone de texte 1), (autre élément 1)");
    slide.base_slide.elements[0].element.name = "Badge";
    expect(said("fr", lookChanges(slide, shaped))).toContain("«\u202fBadge\u202f», (zone de texte 1) → (zone de texte 1), (autre élément 1)");
    // A name that reads like a kind is still told from one.
    slide.base_slide.elements[0].element.name = "(text box 1)";
    expect(said("en", lookChanges(slide, shaped))).toContain("“(text box 1)”, (text box 1) → (text box 1), (other element 1)");
  });

  it("tells text boxes apart by their place when they build the other way round, unnamed or of one name", () => {
    // A slide given a style of two text boxes of these names, then built the other way round.
    const reversed = (names: [string, string]) => {
      const two: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
      const second = Slide.toObject(two.baseSlide).elements[0];
      second.element.uuid = { string: "STYLE-LYRICS-2" };
      two.baseSlide.elements.push(messageType("rv.data.Slide.Element").fromObject(second));
      two.baseSlide.elements.forEach((wrapper: any, i: number) => (wrapper.element.name = names[i]));
      two.baseSlide.element_build_order = ["STYLE-LYRICS", "STYLE-LYRICS-2"].map((string) => messageType("rv.data.UUID").fromObject({ string }));
      const { bytes } = applyStyle(syntheticMacroSong(), two, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
      const slide = slidesOf(decodePresentation(bytes))[1];
      slide.base_slide.element_build_order.reverse();
      return saidAsText(wordsFor("en").describeChange({ n: 1, kind: "applyStyle", slideIndex: 1, style: "Pour importation", lines: [], look: lookChanges(slide, two) }));
    };
    expect(reversed(["", ""])).toContain("(text box 2), (text box 1) → (text box 1), (text box 2)");
    // Two boxes of one name are said by their place too, so the reader sees which one moves.
    expect(reversed(["Lyrics", "Lyrics"])).toContain("“Lyrics” (text box 2), “Lyrics” (text box 1) → “Lyrics” (text box 1), “Lyrics” (text box 2)");
    // A name no other element shares needs nothing more.
    expect(reversed(["Verse", "Lyrics"])).toContain("“Lyrics”, “Verse” → “Verse”, “Lyrics”");
  });

  it("says the order the elements build in, each by the element it builds", () => {
    const shaped = withShape({ name: "Badge" });
    shaped.baseSlide.element_build_order = [{ string: "STYLE-LYRICS" }, { string: "STYLE-SHAPE" }].map((u) => messageType("rv.data.UUID").fromObject(u));
    const { bytes } = applyStyle(syntheticMacroSong(), shaped, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    // Renamed with the slide's uuids, and still the style's order.
    expect(slide.base_slide.element_build_order.map((u: any) => u.string)).not.toContain("STYLE-SHAPE");
    expect(lookChanges(slide, shaped)).toEqual([]);
    slide.base_slide.element_build_order.reverse();
    expect(compareLook(slide, shaped).differences).toEqual(["buildOrder"]);
    expect(lookChanges(slide, shaped)).toEqual([
      { property: "buildOrder", was: "Badge, Lyrics", now: "Lyrics, Badge", order: {
          was: [{ kind: "otherElement", n: 1, name: "Badge" }, { kind: "textBox", n: 1, name: "Lyrics" }],
          now: [{ kind: "textBox", n: 1, name: "Lyrics" }, { kind: "otherElement", n: 1, name: "Badge" }],
        },
      },
    ]);
    // A style that adds an element brings its build order too, said beside the count.
    const plain = slidesOf(restyled())[1];
    expect(compareLook(plain, shaped).differences).toEqual(expect.arrayContaining(["otherElements", "buildOrder"]));
    expect(lookChanges(plain, shaped)).toContainEqual(expect.objectContaining({ property: "buildOrder", was: "—", now: "Lyrics, Badge" }));
  });

  it("says how a text box the style adds sets the words restyling pours into it", () => {
    // A slide whose second words are a shape's, and a style with a second text box to take them.
    const worded = withShape({ name: "Words", text: { rtf_data: encode(STYLE_RTF.replace("\\fs200", "\\fs120")) } });
    const { bytes } = applyStyle(syntheticMacroSong(), worded, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    const two: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    const second = Slide.toObject(two.baseSlide).elements[0];
    second.element.uuid = { string: "STYLE-LYRICS-2" };
    two.baseSlide.elements.push(messageType("rv.data.Slide.Element").fromObject(second));
    const said = Object.fromEntries(lookChanges(slide, two).map(({ property, was, now }) => [property, `${was} → ${now}`]));
    expect(said).toMatchObject({ textBoxes: "1 → 2", "rtf.sizes": "— → 100 ×2" });
  });

  it("says every property of an element the style adds, against nothing", () => {
    const shaped = withShape({
      name: "Box",
      bounds: { origin: { x: 10, y: 20 }, size: { width: 300, height: 40 } },
      fill: { enable: true, color: { red: 1, alpha: 1 } },
    });
    const said = Object.fromEntries(lookChanges(slidesOf(restyled())[1], shaped).map(({ property, was, now }) => [property, `${was} → ${now}`]));
    expect(said).toMatchObject({
      otherElements: "0 → 1",
      bounds: expect.stringMatching(/^— → origin \(x 10, y 20\), size \(width 300, height 40\)$/),
      fill: expect.stringMatching(/^— → .*rgb\(255, ?0, ?0\)/),
    });
  });

  it("says a box font once, however many boxes have another", () => {
    const two: SlideStyle = { ...style(), baseSlide: Slide.fromObject(Slide.toObject(style().baseSlide)) };
    const second = Slide.toObject(two.baseSlide).elements[0];
    second.element.uuid = { string: "STYLE-LYRICS-2" };
    two.baseSlide.elements.push(messageType("rv.data.Slide.Element").fromObject(second));
    const { bytes } = applyStyle(syntheticMacroSong(), two, { skipMacros: ["Bienvenue"], replaceOtherElements: true });
    const slide = slidesOf(decodePresentation(bytes))[1];
    expect(lookChanges(slide, two)).toEqual([]);
    // One box's font another size, which differs; the other's another font, only noted.
    slide.base_slide.elements[0].element.text.attributes.font = messageType("rv.data.Font").fromObject({ ...BOX_FONT, size: 80 });
    slide.base_slide.elements[1].element.text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", family: "Helvetica", size: 100 });
    expect(lookChanges(slide, two).map((c) => c.property)).toEqual(["text.attributes.font"]);
  });

  it("says a box font that is another font among the changes, by its family and face", () => {
    const slide = slidesOf(restyled())[1];
    lyricBox(slide).text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", family: "Helvetica", face: "Regular", size: 72.5 });
    expect(change(slide)).toEqual({ "text.attributes.font": "Helvetica 72.5 → CMG Sans ExtraBold 100" });
  });
});

describe("the slide-style rule", () => {
  it("is read from rules.json, needing its theme and style", () => {
    expect(parseRules(set()).rules[0]).toEqual(RULE);
    expect(() => parseRules({ version: 1, rules: [{ id: "x", check: "slide-style", tier: 2, theme: "Louanges" }] })).toThrow(/needs style/);
    expect(() => parseRules({ version: 1, rules: [{ ...RULE, skipMacros: "Bienvenue" }] })).toThrow(/skipMacros must be a list/);
    expect(() => parseRules({ version: 1, rules: [{ ...RULE, theme: "" }] })).toThrow(/theme must be a name/);
    expect(() => parseRules({ version: 1, rules: [{ ...RULE, style: 3 }] })).toThrow(/style must be a name/);
  });

  it("names the macros it skips as ones ProPresenter must know, and none when it skips none", () => {
    const macros = [{ ...MACROS.louange, collections: [] }];
    expect(unknownMacros(set(), { macros })).toEqual(["Bienvenue"]);
    expect(unknownMacros(set({ ...RULE, skipMacros: undefined }), { macros })).toEqual([]);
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

  it("names a field by the name a restyle says it by, never by its path", () => {
    const doc = restyled();
    const slide = slidesOf(doc)[2];
    lyricBox(slide).text.shadow = { angle: 314 };
    lyricBox(slide).text.attributes.ligature_style = 1;
    const said = (lang: "en" | "fr") => describeFinding(createI18n(lang), check(doc)[0]);
    expect(said("en")).toBe('Not the look of the style "Pour importation": ligatures on slide 3; text shadow angle on slide 3');
    // French's narrow spaces read as spaces here.
    expect(said("fr").replace(/\u202f/g, " ")).toBe("N’a pas l’aspect du style « Pour importation » : les ligatures sur la diapositive 3 ; l’angle de l’ombre du texte sur la diapositive 3");
  });

  it("leaves a slide carrying the macro alone even when it is switched off, as restyling does", () => {
    const doc = restyled();
    const title = slidesInOrder(doc)[0].cue.actions.find((a: any) => a.macro);
    title.isEnabled = false;
    expect(check(doc)).toEqual([]);
  });

  it("says a background colour and whether it shows as one difference", () => {
    const doc = restyled();
    const slide = slidesOf(doc)[2];
    slide.base_slide.draws_background_color = true;
    slide.base_slide.background_color = messageType("rv.data.Color").fromObject({ blue: 1, alpha: 1 });
    expect(describeFinding(createI18n("en"), check(doc)[0])).toBe('Not the look of the style "Pour importation": background on slide 3');
  });

  it("compares the title slide too when the rule names no macro to skip", () => {
    const findings = check(restyled(), { ...RULE, skipMacros: undefined });
    expect(findings).toHaveLength(1);
    expect(findings[0].slideIndex).toBe(0);
  });

  it("says a box font that is another font as a tier-3 note of its own", () => {
    const doc = restyled();
    for (const i of [3, 4]) lyricBox(slidesOf(doc)[i]).text.attributes.font = messageType("rv.data.Font").fromObject({ name: "Helvetica", family: "Helvetica", size: 100 });
    const findings = check(doc);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ tier: 3, slideIndex: 3, detail: { boxFontOnly: true } });
    expect(findingTags(createI18n("en"), findings[0])).toBe("tier 3");
    expect(describeFinding(createI18n("en"), findings[0])).toBe(
      'The text box\'s own font is not the style "Pour importation"\'s, though its text is set as the style\'s, on slides 4, 5'
    );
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
