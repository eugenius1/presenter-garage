import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { messageType } from "@presenter-garage/core/lib/decode";
import { decodePresentation, encodePresentation, readPresentation, slidesInOrder } from "@presenter-garage/core/lib/presentation";
import { slideOf, themeStyles } from "@presenter-garage/core/lib/style";
import { compareLook } from "@presenter-garage/core/lib/style-look";
import { syntheticMacroSong, syntheticMacrosFile, syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { connect, byFile } from "./connect";

/**
 * Giving a song's slides a theme style's look through the MCP server, end
 * to end: planned a change a slide, asked with each slide's look as it is
 * and as it would be, written only as left ticked, and read back.
 */

const SONG = "Libraries/Chants/Macro Song.pro";
const STYLED = "Libraries/Chants/Styled.pro";

const encode = (s: string) => new TextEncoder().encode(s);
const STYLE_RTF =
  "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2709\n{\\fonttbl\\f0\\fnil\\fcharset0 CMGSans-ExtraBold;}\n" +
  "{\\colortbl;\\red255\\green255\\blue255;}\n{\\*\\expandedcolortbl;;}\n" +
  "\\pard\\qc\\partightenfactor0\n\n\\f0\\fs200 \\cf1 Your words here\\\nand here}";
const LYRICS = {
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
          attributes: { font: { name: "CMGSans-ExtraBold", family: "CMG Sans ExtraBold", face: "ExtraBold", size: 100 } },
        },
      },
    },
  ],
};

let dir: string;
let church: string;
let file: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult;
let client: Client;
let call: Awaited<ReturnType<typeof connect>>["call"];

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string }> } };
const form = (request: ElicitRequest) => request.params as unknown as Form;
const read = () => decodePresentation(new Uint8Array(fs.readFileSync(file)));
const slides = (doc: any) => slidesInOrder(doc).map(({ cue }) => slideOf(cue));
const theme = () => themeStyles(new Uint8Array(fs.readFileSync(path.join(church, "Themes", "Louanges", "Theme"))))[0];

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-restyle-")));
  church = path.join(dir, "Church");
  fs.mkdirSync(path.join(church, "Libraries", "Chants"), { recursive: true });
  fs.mkdirSync(path.join(church, "Configuration"));
  fs.writeFileSync(path.join(church, "Configuration", "Macros"), syntheticMacrosFile());
  const Theme = messageType("rv.data.Template.Document");
  fs.mkdirSync(path.join(church, "Themes", "Louanges"), { recursive: true });
  fs.writeFileSync(
    path.join(church, "Themes", "Louanges", "Theme"),
    Theme.encode(
      Theme.fromObject({
        slides: [
          { name: "Pour importation", base_slide: LYRICS },
          { name: "Vide", base_slide: { elements: [] } },
        ],
      })
    ).finish()
  );
  // A presentation whose second slide's box is marked as a text element, so it can lend its look.
  const styled = decodePresentation(syntheticTextPresentation("Styled")) as any;
  slidesInOrder(styled)[1].cue.actions[0].slide.presentation.base_slide.elements[0].info = 3;
  fs.writeFileSync(path.join(church, STYLED), encodePresentation(styled));
  file = path.join(church, SONG);
  ({ client, call } = await connect(church, { backupDir: path.join(dir, "Backups") }, { elicitation: { form: {} } }));
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    asked.push(request);
    return reply(request);
  });
});

beforeEach(() => {
  fs.writeFileSync(file, syntheticMacroSong());
  asked = [];
  reply = (request) => ({
    action: "accept",
    content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, true])),
  });
});

afterAll(async () => {
  await client?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const RESTYLE = { applyStyles: [{ path: SONG, theme: "louanges", style: "Pour importation" }] };

describe("giving a song's slides a theme style through the MCP server", () => {
  it("plans a change a slide, each with its look as it is and as it would be, and says which slides it leaves alone", async () => {
    const before = fs.readFileSync(file);
    const planned = (await call("plan_edits", byFile(RESTYLE))).json();
    const changes = planned.files[0].changes;
    expect(changes.map((c: any) => c.slideIndex)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(changes[0]).toMatchObject({ kind: "applyStyle", slideIndex: 1, style: "Pour importation", theme: "Louanges", lines: ["Fine here", " leading space"] });
    // The song's boxes are not marked as text boxes, as a slide no theme filled often is not: counted, not
    // paired, and the style's box said field by field against nothing, with how it sets the words it takes.
    expect(changes[0].look).toEqual([
      { property: "textBoxes", was: "0", now: "1" },
      { property: "otherElements", was: "1", now: "0" },
      { property: "info", was: "—", now: "3", codes: { was: [null], now: [["INFO_IS_TEMPLATE_ELEMENT", "INFO_IS_TEXT_ELEMENT"]] } },
      { property: "bounds", was: "—", now: "origin (x 43, y 43), size (width 1835, height 986)" },
      { property: "opacity", was: "—", now: "1" },
      { property: "text.scale_behavior", was: "—", now: "2", codes: { was: [null], now: [["SCALE_BEHAVIOR_SCALE_FONT_DOWN"]] } },
      { property: "rtf.fonts", was: "—", now: "CMGSans-ExtraBold ×2" },
      { property: "rtf.sizes", was: "—", now: "100 ×2" },
      { property: "rtf.colours", was: "—", now: "cf rgb(255,255,255) ×2" },
      { property: "rtf.alignment", was: "—", now: "qc ×2" },
      { property: "text.attributes.font", was: "—", now: "CMG Sans ExtraBold 100" },
    ]);
    // Said too, in a line and then the rest, each property by its name and a code in words.
    expect(changes[0].summary).toBe("Slide given the style “Pour importation” of theme “Louanges”.");
    expect(changes[0].details).toEqual([
      expect.stringMatching(/^Every element on it is replaced by the style's, with uuids of its own, and its words, “Fine here ⏎  leading space”, go into/),
      "The style's guides come with it, as the theme's; the slide's own stay.",
      "How many text boxes: 0 → 1",
      "How many other elements: 1 → 0",
      "What kind of element it is: — → a theme's element, text",
      "Position and size: — → origin (x 43, y 43), size (width 1835, height 986)",
      "Opacity: — → 1",
      "Shrink to fit: — → the text shrinks to fit",
      "The text's font: — → CMGSans-ExtraBold ×2",
      "The text's size: — → 100 ×2",
      "The text's colour: — → cf rgb(255,255,255) ×2",
      "Alignment: — → qc ×2",
      "The text box's own font: — → CMG Sans ExtraBold 100",
    ]);
    expect(planned.restyles).toEqual([
      {
        path: file,
        style: "Pour importation",
        theme: "Louanges",
        restyled: [1, 2, 3, 4, 5, 6, 7],
        leftAlone: [{ slideIndex: 0, label: "Clean", reason: "distinctMacro" }],
      },
    ]);
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it("asks with a tick box a slide, writes only those left ticked, and each reads back with the style's look", async () => {
    const before = slides(read());
    const { planId } = (await call("plan_edits", byFile(RESTYLE))).json();
    reply = (request) => ({
      action: "accept",
      content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, k !== "change2"])),
    });
    const result = (await call("apply_edits", { planId })).json();
    const { message, requestedSchema } = form(asked[0]);
    expect(message).toMatch(/^Writing to .* \(folder of \.pro files\)\. Make 7 changes in 1 presentation\?/);
    const first = requestedSchema.properties.change1;
    expect(first.title).toBe("1. Macro Song (slide 2, Couplet 1)");
    // The tick box left unticked is the slide left as it was.
    expect(requestedSchema.properties.change2.title).toMatch(/^2\. Macro Song \(slide 3\b/);
    // Its summary first, then every detail on a line of its own: nothing in a form can be opened.
    expect(first.description).toMatch(/^Slide given the style “Pour importation” of theme “Louanges”\.\n• Every element on it is replaced by the style's/);
    expect(first.description).toMatch(/\n• How many text boxes: 0 → 1\n• How many other elements: 1 → 0\n• What kind of element it is: — → a theme's element, text\n• Position and size: — → origin/);
    expect(Object.values(requestedSchema.properties).map((p) => p.description).join("\n")).toContain("⟦1: given “Pour importation”⟧");

    expect(result).toMatchObject({ answer: "accept", files: [{ written: true, lines: 0, structural: 6 }] });
    const after = slides(read());
    const style = theme();
    for (const i of [1, 3, 4, 5, 6, 7]) expect(compareLook(after[i], style)).toEqual({ differences: [], boxFont: false });
    // The slide left unticked, and the title slide left alone, are as they were.
    for (const i of [0, 2]) expect(after[i]).toEqual(before[i]);
    expect(readPresentation(read()).textBoxes.map((b) => b.lines.map((l) => l.text))).toEqual(
      readPresentation(decodePresentation(syntheticMacroSong())).textBoxes.map((b) => b.lines.map((l) => l.text)).map((lines) => (lines.length ? lines : [""]))
    );
    expect(fs.readdirSync(path.join(dir, "Backups")).length).toBeGreaterThan(0);
  });

  it("restyles only the slides asked for, and none that has the look already", async () => {
    const only = (await call("plan_edits", byFile({ applyStyles: [{ ...RESTYLE.applyStyles[0], slides: [2, 3] }] }))).json();
    expect(only.files[0].changes.map((c: any) => c.slideIndex)).toEqual([2, 3]);
    expect(only.restyles[0].leftAlone).toContainEqual({ slideIndex: 4, label: "Doubled", reason: "notChosen" });
    await call("apply_edits", { planId: only.planId });
    const again = (await call("plan_edits", byFile(RESTYLE))).json();
    expect(again.restyles[0].leftAlone).toContainEqual({ slideIndex: 2, label: "Trailing", reason: "hasLook" });
    expect(again.files[0].changes.map((c: any) => c.slideIndex)).toEqual([1, 4, 5, 6, 7]);
  });

  it("takes a look from another presentation's slide, numbered as read_presentation numbers it", async () => {
    const planned = (await call("plan_edits", byFile({ applyStyles: [{ path: SONG, fromPresentation: STYLED, style: 1 }] }))).json();
    expect(planned.restyles[0]).toMatchObject({ style: "Styled 2" });
    expect(planned.files[0].changes[0]).toMatchObject({ kind: "applyStyle", style: "Styled 2", from: path.join(church, STYLED) });
  });

  it("refuses a restyle beside another change to the same presentation", async () => {
    const mixed = await call("plan_edits", byFile({ ...RESTYLE, edits: [{ path: SONG, boxIndex: 1, lineIndex: 0, text: "Changed" }] }));
    expect(mixed.isError).toBe(true);
    expect(mixed.text).toMatch(/restyled on its own, with no other change to the same presentation/);
    const structural = await call("plan_edits", byFile({ ...RESTYLE, removeSlides: [{ path: SONG, slideIndex: 0 }] }));
    expect(structural.text).toMatch(/restyled on its own/);
  });

  it("says what is wrong with a style it cannot use, or a song it would not change", async () => {
    const error = async (request: Record<string, unknown>) => {
      const result = await call("plan_edits", byFile({ applyStyles: [{ path: SONG, ...request }] }));
      expect(result.isError).toBe(true);
      return result.text;
    };
    expect(await error({ theme: "Louanges" })).toMatch(/2 styles.*0: Pour importation, 1: Vide/);
    expect(await error({ theme: "Louanges", style: "Chorus" })).toMatch(/No style "Chorus"/);
    expect(await error({ theme: "Louanges", style: "Vide" })).toMatch(/has no text box/);
    expect(await error({ theme: "Navy" })).toMatch(/No theme named "Navy"/);
    expect(await error({ theme: "Louanges", fromPresentation: STYLED })).toMatch(/exactly one/);
    expect(await error({ fromPresentation: STYLED, style: 99 })).toMatch(/no slide 100/);
    expect(await error({ fromPresentation: STYLED, style: "Lyrics" })).toMatch(/`style` is the slideIndex/);
    expect(await error({ theme: "Louanges", style: 0, slides: [42] })).toMatch(/has no slide 42/);
    expect(await error({ theme: "Louanges", style: 0, slides: [0] })).toMatch(/no slide would be given Pour importation \(slide 0: distinctMacro\)/);
    expect(await error({ theme: "Louanges", style: 7 })).toMatch(/No style 7 in theme "Louanges"/);
    // Only slides outside those asked for: nothing to say of why.
    expect(await error({ theme: "Louanges", style: 0, slides: [], skipSlides: [] })).toMatch(/no slide would be given Pour importation\. Nothing was planned/);
  });
});
