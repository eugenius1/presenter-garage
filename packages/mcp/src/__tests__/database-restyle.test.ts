import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoroDoc, LoroMap } from "loro-crdt/base64";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import { messageType } from "@presenter-garage/core/lib/decode";
import { decodePresentation, encodePresentation, slidesInOrder } from "@presenter-garage/core/lib/presentation";
import { slideOf, themeStyles } from "@presenter-garage/core/lib/style";
import { compareLook } from "@presenter-garage/core/lib/style-look";
import { syntheticMacroSong } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspaceDocument, workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { sqlite, storeOf } from "@presenter-garage/node/__tests__/database-db";
import { createWritableWorkspace, putPresentation, putTheme } from "@presenter-garage/node/__tests__/database-writable";
import { readKinds, typedSpelling } from "@presenter-garage/node/loro-kinds";
import { callTool, connect, byFile } from "./connect";

/**
 * A song's slides given a theme style's look in a ProPresenter 22
 * workspace, end to end: the style copied from the theme's own document,
 * every number of its own kind, through Loro's JSON form, and read back.
 */

const SONG = "Libraries/Default/Song.pro";
const encode = (s: string) => new TextEncoder().encode(s);
const STYLE_RTF =
  "{\\rtf1\\ansi\\ansicpg1252\\cocoartf2709\n{\\fonttbl\\f0\\fnil\\fcharset0 CMGSans-ExtraBold;}\n" +
  "{\\colortbl;\\red255\\green255\\blue255;}\n{\\*\\expandedcolortbl;;}\n" +
  "\\pard\\qc\\partightenfactor0\n\n\\f0\\fs200 \\cf1 Your words here\\\nand here}";
const THEME = {
  slides: [
    {
      name: "Pour importation",
      base_slide: {
        uuid: { string: "5e1f0000-0000-4000-8000-000000000001" },
        size: { width: 1920, height: 1080 },
        // Black, over each slide's grey: a colour, as a size, is one value in the document, put over the slide's.
        draws_background_color: true,
        background_color: { alpha: 1 },
        elements: [
          {
            info: 3,
            element: {
              uuid: { string: "5e1f0000-0000-4000-8000-000000000002" },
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
          {
            info: 1,
            element: { uuid: { string: "5e1f0000-0000-4000-8000-000000000003" }, name: "Band", opacity: 0.5, bounds: { origin: { x: 0, y: 900 }, size: { width: 1920, height: 180 } } },
          },
        ],
        guidelines: [{ uuid: { string: "5e1f0000-0000-4000-8000-000000000004" }, location: 840 }],
      },
    },
  ],
};

let dir: string;
let root: string;
let client: Client;
let asked: ElicitRequest[];
const call = (name: string, args: Record<string, unknown> = {}) => callTool(client, name, args, () => [root]);

const snapshot = () => {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE core_path = 'Default/Song'").get() as { snapshot: Uint8Array };
  db.close();
  return row.snapshot;
};
const theme = () => themeStyles(messageType("rv.data.Template.Document").encode(messageType("rv.data.Template.Document").fromObject(THEME)).finish())[0];

describe.skipIf(!sqlite)("giving slides a theme style in a ProPresenter 22 workspace", () => {
  beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-restyle-")));
    root = createWritableWorkspace(dir);
    putTheme(root, "Louanges", workspaceDocument("rv.data.Template.Document", messageType("rv.data.Template.Document").fromObject(THEME)));
    ({ client } = await connect(root, { backupDir: path.join(dir, "Backups") }, { elicitation: { form: {} } }));
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      asked.push(request);
      const { properties } = (request.params as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema;
      return { action: "accept", content: Object.fromEntries(Object.keys(properties).map((k) => [k, true])) };
    });
  });

  beforeEach(() => {
    asked = [];
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'Presentation'").run();
    db.close();
    // Every slide a size and a grey background of its own, as ProPresenter gives each.
    const song = decodePresentation(syntheticMacroSong()) as any;
    for (const { cue } of slidesInOrder(song)) {
      const base = slideOf(cue)?.base_slide;
      if (!base) continue;
      base.size = { width: 1280, height: 720 };
      base.background_color = { red: 0.5, green: 0.5, blue: 0.5, alpha: 1 };
    }
    putPresentation(root, "Song", workspacePresentation(encodePresentation(song)));
  });

  afterAll(async () => {
    await client?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("copies the theme's slide into each slide, its words in the style's box, and reads back the style's look", async () => {
    const before = (await call("read_presentation", { path: SONG })).json();
    const planned = (await call("plan_edits", byFile({ applyStyles: [{ path: SONG, theme: "Louanges" }] }))).json();
    expect(planned.restyles[0].restyled).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(planned.files[0].changes.map((c: { n: number; kind: string }) => [c.n, c.kind])).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => [n, "applyStyle"]));
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect((asked[0].params as { message: string }).message).toContain("Quit ProPresenter first");
    expect(result.files).toEqual([expect.objectContaining({ written: true, structural: 7 })]);
    expect(fs.existsSync(`${result.files[0].backup}.loro`)).toBe(true);

    // Every slide still says what it said.
    const after = (await call("read_presentation", { path: SONG })).json();
    const words = (read: { slides: { textBoxes?: { lines: string[] }[] }[] }) => read.slides.map((s) => (s.textBoxes ?? []).flatMap((b) => b.lines).filter(Boolean));
    expect(words(after)).toEqual(words(before));

    // Read through the conversion, each restyled slide has the style's look, its guides as the theme's.
    const doc = new LoroDoc();
    doc.import(snapshot());
    const { presentationFromDatabase } = await import("@presenter-garage/core/lib/database");
    const message = presentationFromDatabase((doc.toJSON() as { root: unknown }).root).message;
    const restyled = slidesInOrder(decodePresentation(messageType("rv.data.Presentation").encode(message).finish())).map(({ cue }) => slideOf(cue));
    for (const slide of restyled.slice(1)) {
      expect(compareLook(slide, theme())).toEqual({ differences: [], boxFont: false });
      expect(slide.template_guidelines.map((g: { location: number }) => g.location)).toEqual([840]);
      expect(slide.base_slide.size).toMatchObject({ width: 1920, height: 1080 });
      expect(slide.base_slide.background_color.red ?? 0).toBe(0);
    }
    expect(compareLook(restyled[0], theme()).differences).not.toEqual([]);

    // In the document itself, the band's numbers are each of the kind the theme holds them as: a whole double still a double.
    const cues = doc.getMap("root").get("cues") as LoroMap;
    const cue = [...Object.keys(cues.toJSON())].map((key) => cues.get(key) as LoroMap).find((c) => c.get("name") === "Leading")!;
    const spelling = typedSpelling(readKinds(doc, [cue])[0]);
    expect(spelling).toContain('"opacity":{"type":"Value","value":"double:0.5"}');
    expect(spelling).toContain('"opacity":{"type":"Value","value":"double:1"}');
    expect(spelling).toContain('"x":"double:43"');
    expect(spelling).toMatch(/"location":"double:840"|"location":\{"type":"Value","value":"double:840"\}/);
    expect(spelling).not.toContain("5e1f0000-0000-4000-8000-000000000003");
    doc.free();
  });

  it("takes a look from a slide of another presentation of the same workspace, as its document holds it", async () => {
    const restyle = async (request: Record<string, unknown>) => {
      const planned = (await call("plan_edits", byFile({ applyStyles: [request] }))).json();
      return (await call("apply_edits", { planId: planned.planId })).json();
    };
    expect((await restyle({ path: SONG, theme: "Louanges" })).files[0].written).toBe(true);
    putPresentation(root, "Other", workspacePresentation(syntheticMacroSong()));
    const result = await restyle({ path: "Libraries/Default/Other.pro", fromPresentation: SONG, style: 1 });
    expect(result.files).toEqual([expect.objectContaining({ written: true, structural: 7 })]);
  });

  it("carries the style's document through a review folder, every double still a double", async () => {
    // A client that cannot ask: the person chooses on the review page, and the plan goes through its plan.json.
    const { client: reviewer, call: review } = await connect(root, { backupDir: path.join(dir, "Backups"), reviewsDir: path.join(dir, "Reviews"), openUrl: async () => true });
    try {
      const planned = (await review("plan_edits", byFile({ applyStyles: [{ path: SONG, theme: "Louanges" }], review: path.join(dir, "out") }))).json();
      expect(planned.restyles[0].restyled).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect((await fetch(`${planned.url}review.json`)).status).toBe(200);
      const result = (await review("apply_edits", { review: planned.review })).json();
      expect(result.files).toEqual([expect.objectContaining({ written: true, structural: 7 })]);
    } finally {
      await reviewer.close();
    }
    const doc = new LoroDoc();
    doc.import(snapshot());
    const cues = doc.getMap("root").get("cues") as LoroMap;
    const cue = [...Object.keys(cues.toJSON())].map((key) => cues.get(key) as LoroMap).find((c) => c.get("name") === "Doubled")!;
    const spelling = typedSpelling(readKinds(doc, [cue])[0]);
    expect(spelling).toContain('"opacity":{"type":"Value","value":"double:1"}');
    expect(spelling).toContain('"x":"double:43"');
    doc.free();
  });
});
