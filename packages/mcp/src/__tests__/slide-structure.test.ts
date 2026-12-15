import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

/** Changes to the song, as `plan_edits` takes them: under the file they are in. */
const song = (changes: Record<string, unknown[]>) => ({ files: [{ path: SONG, ...changes }] });

const PLAN = song({
  moveSlides: [{ slideIndex: 7, toGroup: 1 }],
  duplicateSlides: [{ slideIndex: 0 }],
  removeSlides: [{ slideIndex: 5 }],
  addMacros: [{ slideIndex: 7, macro: "Louange" }],
  dropGroups: [{ groupIndex: 2 }],
});

describe("arranging a song's slides through the MCP server", () => {
  it("plans each change as it is and as it would be, writing nothing", async () => {
    const before = fs.readFileSync(file);
    const planned = (await call("plan_edits", PLAN)).json();
    // Each by its kind, the slide it is on, if one, and a line: the person's form says the rest.
    expect(planned.files[0].changes).toEqual([
      { n: 1, kind: "addMacro", slideIndex: 7, summary: expect.stringMatching(/^Macro added: “Louange”/) },
      { n: 2, kind: "moveSlide", slideIndex: 7, summary: expect.stringMatching(/^Slide moved: group “Bridge”, its last slide → group “Chorus”/) },
      { n: 3, kind: "duplicateSlide", slideIndex: 0, summary: expect.stringMatching(/^Slide copied: a new slide in group “Couplet.1”, right after slide 1/) },
      { n: 4, kind: "removeSlide", slideIndex: 5, summary: "Slide removed from group “Chorus”: “”." },
      { n: 5, kind: "dropGroup", summary: expect.stringMatching(/^Group dropped: “Bridge”, .* arrangement “Default” too, where it is 2 times \(place 3, 5\)/) },
    ]);
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it("asks with one tick box per change, each said and marked among the slides, and writes them", async () => {
    const { planId } = (await call("plan_edits", PLAN)).json();
    const result = (await call("apply_edits", { planId })).json();
    const { message, requestedSchema } = form(asked[0]);
    expect(message).toMatch(/^Writing to .* \(folder of \.pro files\)\. Make 5 changes in 1 presentation\?/);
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
    const refused = await call("plan_edits", song({ dropGroups: [{ groupIndex: 2 }] }));
    expect(refused.text).toMatch(/group 2: the group still holds slides once the plan's other changes are made\. Nothing was planned/);
    const conflict = await call("plan_edits", song({ removeSlides: [{ slideIndex: 3 }], moveSlides: [{ slideIndex: 0, beforeSlide: 3 }] }));
    expect(conflict.text).toMatch(/slide 0: another change in the plan moves, removes or drops what this one needs/);
  });
});

describe("adding a slide with its own words through the MCP server", () => {
  it("plans it with what it reads and what it is made from, asks, and writes it", async () => {
    const plan = song({ addSlides: [{ like: 3, lines: ["Brand new", "Second line"], beforeSlide: 5 }] });
    const planned = (await call("plan_edits", plan)).json();
    expect(planned.files[0].changes).toEqual([
      {
        n: 1,
        kind: "addSlide",
        summary: expect.stringMatching(/^Slide added: a new slide in group “Chorus”, before slide 6, reading “Brand new ⏎ Second line”\. It is made from slide 4/),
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
    const refused = await call("plan_edits", song({ addSlides: [{ like: 3, lines: ["one\u0007"] }] }));
    expect(refused.text).toMatch(/a new slide like slide 3: a new slide needs at least one line/);
  });
});

describe("macros over ranges of slides, and groups renamed by name, through the MCP server", () => {
  const OTHER = "Libraries/Chants/Other Song.pro";
  const other = () => path.join(path.dirname(file), "Other Song.pro");
  beforeEach(() => fs.writeFileSync(other(), syntheticBridgeSong()));
  afterEach(() => fs.rmSync(other(), { force: true }));

  it("plans a change a slide for a range, each its own tick box, and writes those left ticked", async () => {
    const planned = (
      await call(
        "plan_edits",
        song({ removeMacros: [{ slides: [{ from: 1, to: 3 }], macro: "Louange" }], addMacros: [{ slides: [5, 7], macro: "Bienvenue" }] })
      )
    ).json();
    expect(planned.files[0].changes.map((c: { n: number; kind: string }) => [c.n, c.kind])).toEqual([
      [1, "addMacro"],
      [2, "addMacro"],
      [3, "removeMacro"],
      [4, "removeMacro"],
      [5, "removeMacro"],
    ]);
    expect(planned.files[0].changes[2]).toEqual({
      n: 3,
      kind: "removeMacro",
      slideIndex: 1,
      summary: "Macro taken off: “Louange”, its action removed from the slide; the slide's other actions stay as they are.",
    });
    reply = (request) => ({
      action: "accept",
      content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, k !== "change4"])),
    });
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    const said = Object.values(form(asked[0]).requestedSchema.properties);
    expect(said[2].title).toBe("3. Macro Song (slide 2, Couplet\u00a01)");
    expect(said[2].description.split("\n\n")[0]).toBe("Macro taken off: “Louange”, its action removed from the slide; the slide's other actions stay as they are.");
    expect(result).toMatchObject({ answer: "accept", files: [{ written: true, structural: 4 }] });
    expect(readStructure(read()).slides.map((s) => s.macros.map((m) => m.name))).toEqual([
      ["Bienvenue"],
      [],
      ["Louange"],
      ["Lumières"],
      ["Louange"],
      ["Bienvenue"],
      ["Louange"],
      ["Bienvenue"],
    ]);
  });

  it("refuses slides named both ways or by a backwards range", async () => {
    expect((await call("plan_edits", song({ removeMacros: [{ slideIndex: 1, slides: [2], macro: "Louange" }] }))).text).toMatch(/one of the two/);
    expect((await call("plan_edits", song({ removeMacros: [{ macro: "Louange" }] }))).text).toMatch(/one of the two/);
    expect((await call("plan_edits", song({ addMacros: [{ slides: [{ from: 4, to: 2 }], macro: "Louange" }] }))).text).toMatch(/is backwards/);
    expect((await call("plan_edits", song({ addMacros: [{ slides: [{ from: 0, to: 1e6 }], macro: "Louange" }] }))).text).toMatch(/At most 200 changes/);
  });

  it("renames every group of one name across the workspace, each taking the configured group's look", async () => {
    const planned = (await call("plan_edits", { renameGroupsNamed: [{ from: "Chorus", to: "Refrain" }] })).json();
    // What it found, not the names it was given again.
    expect(planned.renamedByName).toEqual([{ groups: 2, presentations: 2 }]);
    expect(planned.files.map((f: { changes: { kind: string; summary: string }[] }) => f.changes.map((c) => [c.kind, c.summary]))).toEqual([
      [["renameGroup", expect.stringContaining("Refrain")]],
      [["renameGroup", expect.stringContaining("Refrain")]],
    ]);
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files.map((f: { written: boolean }) => f.written)).toEqual([true, true]);
    for (const bytes of [fs.readFileSync(file), fs.readFileSync(other())]) {
      const chorus = readStructure(decodePresentation(new Uint8Array(bytes))).groups[1];
      expect(chorus).toMatchObject({ name: "Refrain", color: { red: 1, green: expect.closeTo(0.27, 6), blue: 0, alpha: 0.5 } });
    }
  });

  it("renames only in the presentations listed, and refuses a name nobody configured or no group has", async () => {
    // Named twice, once by its full path: one presentation, its group renamed once.
    const planned = (await call("plan_edits", { renameGroupsNamed: [{ from: "Bridge", to: "Refrain", presentations: [OTHER, other()] }] })).json();
    expect(planned.files.map((f: { name: string; path: string }) => path.basename(f.path))).toEqual(["Other Song.pro"]);
    expect(planned.renamedByName).toMatchObject([{ groups: 1, presentations: 1 }]);
    fs.writeFileSync(path.join(path.dirname(file), "notes.txt"), "Bridge");
    try {
      expect((await call("plan_edits", { renameGroupsNamed: [{ from: "Bridge", to: "Refrain", presentations: ["Libraries/Chants/notes.txt"] }] })).text).toMatch(/Not a presentation \(\.pro\) file/);
    } finally {
      fs.rmSync(path.join(path.dirname(file), "notes.txt"), { force: true });
    }
    // A presentation that cannot be read may hold the group: it is named, not taken to hold none.
    const broken = path.join(path.dirname(file), "Broken.pro");
    fs.writeFileSync(broken, Buffer.from([0xff, 0xff, 0xff]));
    try {
      const unread = (await call("plan_edits", { renameGroupsNamed: [{ from: "Pont", to: "Refrain", presentations: [broken] }] })).text;
      expect(unread).toMatch(/No group is named exactly “Pont” in those presentations that could be read; these could not: .*Broken\.pro\. Nothing was planned/);
      // Where a group was found, what could not be read is said beside it, relative to the root like every path.
      const found = (await call("plan_edits", { renameGroupsNamed: [{ from: "Bridge", to: "Refrain" }] })).json();
      expect(found.renamedByName).toEqual([
        { groups: 2, presentations: 2, unreadable: [path.relative(found.root, broken).split(path.sep).join("/")] },
      ]);
    } finally {
      fs.rmSync(broken, { force: true });
    }
    expect((await call("plan_edits", { renameGroupsNamed: [{ from: "Chorus", to: "Chœur" }] })).text).toMatch(/No configured group is named exactly “Chœur”/);
    expect((await call("plan_edits", { renameGroupsNamed: [{ from: "Pont", to: "Refrain" }] })).text).toMatch(/No group is named exactly “Pont” in the workspace/);
  });
});

describe("plan_edits given file by file", () => {
  it("plans each file's changes under it, and refuses a file listed with nothing to change", async () => {
    const other = path.join(path.dirname(file), "Other.pro");
    fs.writeFileSync(other, syntheticBridgeSong());
    try {
      const planned = (
        await call("plan_edits", {
          files: [
            { path: SONG, renameGroups: [{ groupIndex: 1, name: "Refrain" }] },
            { path: other, removeMacros: [{ slideIndex: 4, macro: "Louange" }] },
          ],
        })
      ).json();
      expect(planned.files.map((f: { path: string; changes: { kind: string }[] }) => [path.basename(f.path), f.changes.map((c) => c.kind)])).toEqual([
        ["Bridge Song.pro", ["renameGroup"]],
        ["Other.pro", ["removeMacro"]],
      ]);
    } finally {
      fs.rmSync(other, { force: true });
    }
    expect((await call("plan_edits", { files: [{ path: SONG }] })).text).toMatch(/is listed in `files` with no change to it/);
  });

  it("takes changes only under their file", async () => {
    const before = fs.readFileSync(file);
    const answer = await call("plan_edits", { renameGroups: [{ path: SONG, groupIndex: 1, name: "Refrain" }] });
    expect(answer.text).toMatch(/No edits given: list them under `files`/);
    expect(fs.readFileSync(file)).toEqual(before);
  });
});
