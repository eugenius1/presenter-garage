import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { decodePresentation, readPresentation } from "@presenter-garage/core/lib/presentation";
import { readStructure } from "@presenter-garage/core/lib/structure";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { connect } from "./connect";

/**
 * Moving, copying and removing slides, dropping a group and adding a macro
 * through the MCP server, end to end: planned, asked with one tick box per
 * change among the slides around it, and written only as left ticked.
 */

const SONG = "Libraries/Chants/Bridge Song.pro";

let dir: string;
let file: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult;
let client: Client;
let call: Awaited<ReturnType<typeof connect>>["call"];

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string }> } };
const form = (request: ElicitRequest) => request.params as unknown as Form;
const read = () => decodePresentation(new Uint8Array(fs.readFileSync(file)));
const order = () => readPresentation(read()).slides.map((s) => s.cueName);

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-slides-")));
  const church = path.join(dir, "Church");
  fs.mkdirSync(path.join(church, "Libraries", "Chants"), { recursive: true });
  fs.mkdirSync(path.join(church, "Configuration"));
  fs.writeFileSync(path.join(church, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(church, "Configuration", "Macros"), syntheticMacrosFile());
  file = path.join(church, SONG);
  ({ client, call } = await connect(church, { backupDir: path.join(dir, "Backups") }, { elicitation: { form: {} } }));
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    asked.push(request);
    return reply(request);
  });
});

beforeEach(() => {
  fs.writeFileSync(file, syntheticBridgeSong());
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

const PLAN = {
  moveSlides: [{ path: SONG, slideIndex: 7, toGroup: 1 }],
  duplicateSlides: [{ path: SONG, slideIndex: 0 }],
  removeSlides: [{ path: SONG, slideIndex: 5 }],
  addMacros: [{ path: SONG, slideIndex: 7, macro: "Louange" }],
  dropGroups: [{ path: SONG, groupIndex: 2 }],
};

describe("arranging a song's slides through the MCP server", () => {
  it("plans each change as it is and as it would be, writing nothing", async () => {
    const before = fs.readFileSync(file);
    const planned = (await call("plan_edits", PLAN)).json();
    expect(planned.files[0].changes).toEqual([
      { n: 1, kind: "addMacro", slideIndex: 7, group: "Bridge", macro: "Louange", like: 1, summary: expect.stringMatching(/^Macro added: “Louange”/) },
      { n: 2, kind: "moveSlide", slideIndex: 7, from: { groupIndex: 2, group: "Bridge" }, to: { groupIndex: 1, group: "Chorus", lastSlide: 6 }, summary: expect.stringMatching(/^Slide moved: /) },
      { n: 3, kind: "duplicateSlide", slideIndex: 0, group: "Couplet 1", to: { groupIndex: 0, group: "Couplet 1", afterSlide: 0 }, summary: expect.stringMatching(/^Slide copied: /) },
      { n: 4, kind: "removeSlide", slideIndex: 5, group: "Chorus", lines: [""], macros: [], summary: "Slide removed from group “Chorus”: “”." },
      { n: 5, kind: "dropGroup", groupIndex: 2, name: "Bridge", slides: [7], arrangements: [{ name: "Default", positions: [2, 4] }], summary: expect.stringMatching(/^Group dropped: “Bridge”/) },
    ]);
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it("asks with one tick box per change, each said and marked among the slides, and writes them", async () => {
    const { planId } = (await call("plan_edits", PLAN)).json();
    const result = (await call("apply_edits", { planId })).json();
    const { message, requestedSchema } = form(asked[0]);
    expect(message).toMatch(/^Make 5 other changes in 1 presentation\?/);
    const said = Object.fromEntries(Object.entries(requestedSchema.properties).map(([k, v]) => [k, [v.title, v.description.split("\n\n")[0]]]));
    expect(said.change1).toEqual([
      "1. Macro Song (slide 8, Bridge)",
      "Macro added: “Louange”, after the slide's other actions, switched on. Stored as the macro on slide 2 is, any delay or label it has included, with its own uuid.",
    ]);
    expect(said.change2).toEqual([
      "2. Macro Song (slide 8, Bridge → Chorus)",
      "Slide moved: group “Bridge”, its last slide → group “Chorus”, at its end, after any slide an earlier change here puts there. " +
        "Its text, macros and everything else on it go with it.",
    ]);
    expect(said.change3[1]).toMatch(/^Slide copied: a new slide in group “Couplet 1”, right after slide 1, the same as slide 1 /);
    expect(said.change4).toEqual(["4. Macro Song (slide 6, Chorus)", "Slide removed from group “Chorus”: “”."]);
    // Named by the group, not by its index and slides.
    expect(said.change5[0]).toBe("5. Macro Song (group 3 “Bridge”)");
    expect(said.change5[1]).toBe(
      "Group dropped: “Bridge”, once slide 8 is moved or removed by the other changes here. " +
        "Taken out of arrangement “Default” too, where it is 2 times (place 3, 5)."
    );
    const context = Object.values(requestedSchema.properties).map((p) => p.description).join("\n");
    expect(context).toContain("> 8 [Bridge] (⟦1: + Louange⟧) ⟦2: moves to “Chorus”⟧ ⟦5: its group dropped⟧");
    expect(context).toContain("⟦2: slide 8 goes at the end of “Chorus”⟧");
    expect(context).toContain("⟦3: copied⟧");
    expect(context).toContain("⟦4: removed⟧");

    // Structural changes are counted apart: none of the five is a line of text.
    expect(result).toMatchObject({ answer: "accept", files: [{ written: true, lines: 0, structural: 5 }] });
    expect(order()).toEqual(["Clean", "Clean", "Leading", "Trailing", "Gap", "Doubled", "Comma", "Punctuation"]);
    const structure = readStructure(read());
    expect(structure.groups.map((g) => g.name)).toEqual(["Couplet 1", "Chorus"]);
    expect(structure.slides.at(-1)!.macros.map((m) => m.name)).toEqual(["Louange"]);
  });

  it("writes nothing in a song whose group is dropped without the move that empties it", async () => {
    const before = fs.readFileSync(file);
    const { planId } = (await call("plan_edits", PLAN)).json();
    reply = () => ({ action: "accept", content: { change1: true, change2: false, change3: true, change4: true, change5: true } });
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "needsChange" });
    expect(result.files[0].detail).toMatch(/a group is dropped only once every slide it holds is moved or removed/);
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it("refuses at plan time what cannot be planned, saying which", async () => {
    const refused = await call("plan_edits", { dropGroups: [{ path: SONG, groupIndex: 2 }] });
    expect(refused.text).toMatch(/group 2: the group still holds slides once the plan's other changes are made\. Nothing was planned/);
    const conflict = await call("plan_edits", {
      removeSlides: [{ path: SONG, slideIndex: 3 }],
      moveSlides: [{ path: SONG, slideIndex: 0, beforeSlide: 3 }],
    });
    expect(conflict.text).toMatch(/slide 0: another change in the plan moves, removes or drops what this one needs/);
  });
});

describe("adding a slide with its own words through the MCP server", () => {
  it("plans it with what it reads and what it is made from, asks, and writes it", async () => {
    const plan = { addSlides: [{ path: SONG, like: 3, lines: ["Brand new", "Second line"], beforeSlide: 5 }] };
    const planned = (await call("plan_edits", plan)).json();
    expect(planned.files[0].changes).toEqual([
      {
        n: 1,
        kind: "addSlide",
        like: 3,
        group: "Chorus",
        lines: ["Brand new", "Second line"],
        was: expect.any(Array),
        to: { groupIndex: 1, group: "Chorus", beforeSlide: 5 },
        summary: expect.stringMatching(/^Slide added: a new slide in group “Chorus”, before slide 6/),
      },
    ]);
    const { planId } = planned;
    const result = (await call("apply_edits", { planId })).json();
    const said = Object.values(form(asked[0]).requestedSchema.properties);
    expect(said[0].title).toBe("1. Macro Song (new slide in “Chorus”)");
    expect(said[0].description).toMatch(/^Slide added: a new slide in group “Chorus”, before slide 6, reading “Brand new ⏎ Second line”\. It is made from slide 4/);
    expect(said.map((p) => p.description).join("\n")).toContain("a new slide: Brand new ⏎ Second line");
    expect(result).toMatchObject({ answer: "accept", files: [{ written: true }] });
    const now = readPresentation(read());
    expect(now.textBoxes.filter((b) => b.slideIndex === 5).flatMap((b) => b.lines.map((l) => l.text))).toEqual(["Brand new", "Second line"]);
  });

  it("refuses a new slide without words, saying which", async () => {
    const refused = await call("plan_edits", { addSlides: [{ path: SONG, like: 3, lines: ["one\u0007"] }] });
    expect(refused.text).toMatch(/a new slide like slide 3: a new slide needs at least one line/);
  });
});
