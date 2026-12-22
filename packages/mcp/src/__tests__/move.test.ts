import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { proFile, writeLibrary, writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { connect } from "./connect";

/**
 * Moving presentations into another library through the MCP server, end to
 * end (docs/adr/0005-path-changes.md): listed libraries to name, one tick
 * box a move, and written through the same path change as a rename, the
 * new file made in the other library, read back, and the old one removed
 * only then, nothing in it changed.
 */

const VERSE = { name: "Verse 1", slides: [["Amazing grace how sweet the sound", "That saved a wretch like me"]] };
const OTHER = { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others at all here"]] }] };

let dir: string;
let show: string;
let backups: string;
let team: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult;
const clients: { close(): Promise<void> }[] = [];

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string }> } };
const form = (request: ElicitRequest) => request.params as unknown as Form;
const tickAll = (request: ElicitRequest): ElicitResult => ({
  action: "accept",
  content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, true])),
});
const library = (name: string) => path.join(show, "Libraries", name);
const at = (lib: string, name: string) => path.join(library(lib), `${name}.pro`);
const listed = (lib: string) => fs.readdirSync(library(lib)).sort();

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-move-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, {
    "Libraries/Default/Amazing Grace.pro": { name: "Amazing Grace", groups: [VERSE] },
    "Libraries/Default/Other.pro": OTHER,
    "Libraries/Default/Third.pro": { name: "Third", groups: [VERSE] },
    "Libraries/Archive/Old Song.pro": { name: "Old Song", groups: [VERSE] },
    "Libraries/Chants/Other.pro": OTHER,
    "Libraries/Loose.pro": { name: "Loose", groups: [VERSE] },
  });
  fs.mkdirSync(library("Empty"));
  backups = path.join(dir, "Backups");
  team = path.join(dir, "team");
  fs.mkdirSync(team);
  asked = [];
  reply = tickAll;
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

afterAll(async () => {
  for (const client of clients) await client.close();
});

/** A server on the show folder, or another, whose client can be asked, or not. */
async function server({ ask = true, reviewsDir = undefined as string | undefined, root = show } = {}) {
  const { client, call } = await connect(
    root,
    { backupDir: backups, rulesDirs: [team], ...(reviewsDir && { reviewsDir, openUrl: async () => true }) },
    ask ? { elicitation: { form: {} } } : {},
    (c) =>
      ask &&
      c.setRequestHandler(ElicitRequestSchema, (request) => {
        asked.push(request);
        return reply(request);
      })
  );
  clients.push(client);
  return call;
}

/**
 * A message's top-level fields in the reverse order: the same message, as
 * any decoder reads it, encoded in a layout protobuf.js never writes, as a
 * file ProPresenter wrote its own way would be.
 */
function reordered(bytes: Uint8Array): Uint8Array {
  const fields: Uint8Array[] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.length) {
    const start = at;
    const wire = varint() & 7;
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const length = varint();
      at += length;
    }
    else throw new Error(`wire type ${wire}`);
    fields.push(bytes.slice(start, at));
  }
  return new Uint8Array(Buffer.concat(fields.reverse()));
}

const move = (file: string, to: string, from = "Default") => ({ files: [{ path: `Libraries/${from}/${file}.pro`, movePresentations: [{ library: to }] }] });

describe("the libraries", () => {
  it.skipIf(process.platform === "win32")("are never listed through a link, of the Libraries folder or of a library", async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-move-outside-")));
    try {
      writeLibrary(outside, { "Secret/Hidden Song.pro": { name: "Hidden Song", groups: [VERSE] } });
      fs.symlinkSync(path.join(outside, "Secret"), library("Linked"));
      const linked = path.join(dir, "Linked show");
      fs.mkdirSync(linked);
      fs.symlinkSync(outside, path.join(linked, "Libraries"));
      expect((await (await server())("list_libraries")).json().libraries.map((l: { name: string }) => l.name)).toEqual(["Archive", "Chants", "Default", "Empty"]);
      const { client, call } = await connect(linked, { backupDir: backups, rulesDirs: [team] });
      clients.push(client);
      const listed = (await call("list_libraries")).json();
      expect(listed.libraries).toBeUndefined();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("are listed by name, with their folder and how many presentations each holds, an empty one included, never a hidden folder", async () => {
    fs.mkdirSync(library(".cache"));
    const call = await server();
    expect((await call("list_libraries")).json()).toEqual({
      root: show,
      libraries: [
        { name: "Archive", path: "Libraries/Archive", presentations: 1 },
        { name: "Chants", path: "Libraries/Chants", presentations: 1 },
        { name: "Default", path: "Libraries/Default", presentations: 3 },
        { name: "Empty", path: "Libraries/Empty", presentations: 0 },
      ],
    });
  });
});

describe("moving a presentation through the MCP server", () => {
  it("plans it as one change, writing nothing", async () => {
    const call = await server();
    const planned = (await call("plan_edits", move("Third", "Archive"))).json();
    expect(planned.files).toEqual([
      {
        path: "Libraries/Default/Third.pro",
        changes: [
          {
            n: 1,
            kind: "movePresentation",
            summary: "Presentation moved: “Third”, from library “Default” to library “Archive”. Only its file moves, under the same name; nothing it holds changes.",
          },
        ],
      },
    ]);
    expect(listed("Archive")).toEqual(["Old Song.pro"]);
  });

  it("asks with one tick box, then writes the file into the other library unchanged, removes the old one, and keeps a backup of it", async () => {
    const call = await server();
    const original = fs.readFileSync(at("Default", "Third"));
    const { planId } = (await call("plan_edits", move("Third", "archive"))).json();
    const result = (await call("apply_edits", { planId })).json();

    const { message, requestedSchema } = form(asked[0]);
    expect(message).toMatch(/^Writing to .* \(folder of \.pro files\)\. Make 1 change in 1 presentation\?/);
    expect(Object.values(requestedSchema.properties).map((p) => [p.title, p.description.split("\n\n")[0]])).toEqual([
      ["1. Third (its library)", expect.stringMatching(/^Presentation moved: “Third”, from library “Default” to library “Archive”\./)],
    ]);

    // Named as the folder is spelled, whatever case it was asked in.
    expect(result).toMatchObject({ answer: "accept", files: [{ path: "Libraries/Default/Third.pro", written: true, renamedTo: "Libraries/Archive/Third.pro" }] });
    expect(listed("Default")).toEqual(["Amazing Grace.pro", "Other.pro"]);
    expect(listed("Archive")).toEqual(["Old Song.pro", "Third.pro"]);
    // Nothing in it changes: the same bytes, at the new path.
    expect(fs.readFileSync(at("Archive", "Third"))).toEqual(original);
    const { backup } = result.files[0];
    expect(path.relative(path.dirname(path.dirname(backup)), backup)).toBe(path.join("Default", "Third.pro"));
    expect(fs.readFileSync(backup)).toEqual(original);
  });

  it("writes a file encoded in a layout of its own byte for byte as it was, not re-encoded", async () => {
    const canonical = fs.readFileSync(at("Default", "Third"));
    const own = reordered(canonical);
    expect(Buffer.compare(Buffer.from(own), canonical)).not.toBe(0);
    fs.writeFileSync(at("Default", "Third"), own);
    const call = await server();
    const { planId } = (await call("plan_edits", move("Third", "Archive"))).json();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: true, renamedTo: "Libraries/Archive/Third.pro" });
    expect(fs.readFileSync(at("Archive", "Third"))).toEqual(Buffer.from(own));
    // A moved song left open in a running ProPresenter can no longer be edited there: it is to be quit.
    expect(form(asked[0]).message).toContain("Quit ProPresenter first: if it is running when a presentation is renamed or moved");
  });

  it("moves several at once, into an empty library too, one tick box each", async () => {
    const call = await server();
    const { planId } = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Empty" }] },
          { path: "Libraries/Default/Amazing Grace.pro", movePresentations: [{ library: "Empty" }] },
        ],
      })
    ).json();
    reply = (request) => ({ action: "accept", content: { ...tickAll(request).content, change2: false } });
    const result = (await call("apply_edits", { planId })).json();
    expect(Object.keys(form(asked[0]).requestedSchema.properties)).toHaveLength(2);
    // Only what was left ticked.
    expect(result.files.filter((f: { written: boolean }) => f.written).map((f: { path: string }) => f.path)).toEqual(["Libraries/Default/Third.pro"]);
    expect(listed("Empty")).toEqual(["Third.pro"]);
    expect(listed("Default")).toEqual(["Amazing Grace.pro", "Other.pro"]);
  });

  it("writes nothing when the person leaves it unticked, or for a client that cannot ask", async () => {
    const call = await server();
    reply = () => ({ action: "accept", content: { change1: false } });
    const { planId } = (await call("plan_edits", move("Third", "Archive"))).json();
    await call("apply_edits", { planId });
    expect(listed("Default")).toContain("Third.pro");

    const cannot = await server({ ask: false });
    const again = (await cannot("plan_edits", move("Third", "Archive"))).json();
    expect((await cannot("apply_edits", { planId: again.planId })).text).toMatch(/review/);
    expect(listed("Archive")).toEqual(["Old Song.pro"]);
  });

  it("refuses a library that is not there, naming those that are, and never makes one", async () => {
    const call = await server();
    const refused = await call("plan_edits", move("Third", "Hymns"));
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringMatching(/its library: no library beside its own is named “Hymns” \(there are “Archive”, “Chants”, “Empty”\), and a library is never made here.*Nothing was planned/),
    ]);
    expect(fs.existsSync(library("Hymns"))).toBe(false);
    const outward = await call("plan_edits", move("Third", "../Archive"));
    expect(outward.text).toMatch(/no library beside its own is named “\.\.\/Archive”/);
  });

  it("refuses the library it is in, however cased", async () => {
    const call = await server();
    const refused = await call("plan_edits", move("Third", "DEFAULT"));
    expect(refused.text).toMatch(/Third\.pro, its library: the presentation is in that library already\. Nothing was planned/);
  });

  it("refuses at plan time a name the library holds, however cased, and two going to one name", async () => {
    fs.writeFileSync(at("Archive", "THIRD"), proFile({ name: "THIRD", groups: [VERSE] }));
    const call = await server();
    const taken = await call("plan_edits", move("Third", "Archive"));
    expect(taken.text).toMatch(/Third\.pro, its library: .*THIRD\.pro is already in the library it would be in, however it is cased or composed\. Nothing was planned/);
    const both = await call("plan_edits", {
      files: [
        { path: "Libraries/Default/Other.pro", movePresentations: [{ library: "Empty" }] },
        { path: "Libraries/Chants/Other.pro", movePresentations: [{ library: "Empty" }] },
      ],
    });
    expect(both.text).toMatch(/would be given the same name in the same library\. Nothing was planned/);
  });

  it("refuses a move beside any other change to it, a rename included, and two moves of one presentation", async () => {
    const call = await server();
    const alongside = await call("plan_edits", {
      files: [{ path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Archive" }], edits: [{ boxIndex: 0, lineIndex: 0, text: "Changed" }] }],
    });
    expect(alongside.text).toMatch(/its library: a presentation is moved on its own: plan no other change to it with the move\. Nothing was planned/);
    const renamed = await call("plan_edits", {
      files: [{ path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Archive" }], renamePresentations: [{ name: "Fourth" }] }],
    });
    expect([renamed.isError, renamed.text]).toEqual([true, expect.stringMatching(/on its own.*Nothing was planned/)]);
    const twice = await call("plan_edits", { files: [{ path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Archive" }, { library: "Empty" }] }] });
    expect(twice.text).toMatch(/its library: a presentation is moved once in a plan, to one library\. Nothing was planned/);
    expect(listed("Default")).toContain("Third.pro");
  });

  it("refuses a presentation that is in no library, whatever the team's rule exceptions name", async () => {
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({
        version: 1,
        rules: [{ id: "espaces", check: "repeated-space", tier: 3 }],
        exceptions: [{ rule: "espaces", song: "Loose", library: "Archive", reason: "kept" }],
      })
    );
    const call = await server();
    const refused = await call("plan_edits", { files: [{ path: "Libraries/Loose.pro", movePresentations: [{ library: "Archive" }] }] });
    expect(refused.text).toMatch(/its library: the presentation is not straight inside a library's folder/);
    // Given the Libraries folder itself, the song is in no library by its folder's name either.
    const fromLibraries = await server({ root: path.join(show, "Libraries") });
    const there = await fromLibraries("plan_edits", { files: [{ path: "Loose.pro", movePresentations: [{ library: "Archive" }] }] });
    expect([there.isError, there.text]).toEqual([true, expect.stringMatching(/its library: the presentation is not straight inside a library's folder/)]);
    expect(fs.existsSync(path.join(show, "Libraries", "Loose.pro"))).toBe(true);
  });

  it("refuses a library outside the folder given, where that folder is a library itself", async () => {
    const call = await server({ root: library("Default") });
    const refused = await call("plan_edits", { files: [{ path: "Third.pro", movePresentations: [{ library: "Archive" }] }] });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringMatching(/Third\.pro, its library: the library “Archive” is outside the folder given; give the ProPresenter folder itself\. Nothing was planned/),
    ]);
    expect(listed("Default")).toContain("Third.pro");
  });

  it("refuses a library two folders read as, on a disk that tells them apart, until it is given as spelled", async ({ skip }) => {
    try {
      fs.mkdirSync(library("archive"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      skip("this disk reads “archive” as “Archive”, so it cannot hold both");
    }
    const call = await server();
    const refused = await call("plan_edits", move("Third", "ARCHIVE"));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/Third\.pro, its library: more than one library reads as “ARCHIVE” \(.*\); give one as it is spelled\. Nothing was planned/);
    expect(refused.text).toContain("“Archive”");
    expect(refused.text).toContain("“archive”");
    const spelled = await call("plan_edits", move("Third", "archive"));
    expect(spelled.isError, spelled.text).toBe(false);
    expect(spelled.json().files[0].changes[0].summary).toContain("“archive”");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses when its libraries cannot be listed, so the one asked for cannot be found", async () => {
    const call = await server();
    const libraries = path.join(show, "Libraries");
    fs.chmodSync(libraries, 0o300);
    try {
      const refused = await call("plan_edits", move("Third", "Archive"));
      expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/Third\.pro, its library: its libraries could not be listed \(EACCES\)\. Nothing was planned/)]);
    } finally {
      fs.chmodSync(libraries, 0o755);
    }
    expect(listed("Default")).toContain("Third.pro");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses when the library it would go in cannot be listed, so whether its name is free there cannot be told",
    async () => {
      const call = await server();
      fs.chmodSync(library("Archive"), 0o300);
      try {
        const refused = await call("plan_edits", move("Third", "Archive"));
        expect([refused.isError, refused.text]).toEqual([
          true,
          expect.stringMatching(/Third\.pro, its library: the folder it would be in could not be listed \(EACCES\), so whether the name is free cannot be told\. Nothing was planned/),
        ]);
      } finally {
        fs.chmodSync(library("Archive"), 0o755);
      }
      expect(listed("Default")).toContain("Third.pro");
      expect(listed("Archive")).toEqual(["Old Song.pro"]);
    }
  );

  it("moves a presentation a playlist plays, its entries following it into the other library under the same tick box", async () => {
    writePlaylists(show, { "Sunday 5 Jan": [{ path: "Libraries/Default/Third.pro", recordedAt: show }] });
    const call = await server();
    const planned = (await call("plan_edits", move("Third", "Archive"))).json();
    expect(planned.playlists.changes).toEqual([
      { n: 2, kind: "followSong", follows: 1, summary: expect.stringMatching(/follows its song: “Third” from library “Default” becomes “Third” from library “Archive”$/) },
    ]);
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(Object.keys(form(asked[0]).requestedSchema.properties)).toEqual(["change1"]);
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Third.pro", written: true, renamedTo: "Libraries/Archive/Third.pro" }),
      expect.objectContaining({ path: "Playlists/Library", written: true }),
    ]);
    const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
    const { document_path } = doc.root_node.playlists.playlists[0].items.items[0].presentation;
    expect([document_path.local.path, decodeURI(document_path.absolute_string)]).toEqual(["Libraries/Archive/Third.pro", `file://${at("Archive", "Third")}`]);
    // A move keeps the entry's name, as ProPresenter 7 does.
    expect(doc.root_node.playlists.playlists[0].items.items[0].name).toBe("Third");
  });

  it("writes nothing over a name the library took after the plan was made, and leaves the old file as it was", async () => {
    const call = await server();
    const before = fs.readFileSync(at("Default", "Third"));
    const { planId } = (await call("plan_edits", move("Third", "Archive"))).json();
    fs.writeFileSync(at("Archive", "third"), proFile({ name: "third", groups: [VERSE] }));
    const squatter = fs.readFileSync(at("Archive", "third"));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "nameTaken" });
    expect(fs.readFileSync(at("Default", "Third"))).toEqual(before);
    expect(fs.readFileSync(at("Archive", "third"))).toEqual(squatter);
  });

  it("refuses, just before writing, a move a playlist has come to play since the plan, and writes the plan's other moves", async () => {
    const call = await server();
    const third = fs.readFileSync(at("Default", "Third"));
    const { planId } = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Archive" }] },
          { path: "Libraries/Default/Amazing Grace.pro", movePresentations: [{ library: "Archive" }] },
        ],
      })
    ).json();
    writePlaylists(show, { "Sunday 5 Jan": [{ path: "Libraries/Default/Third.pro", recordedAt: show }] });
    const result = (await call("apply_edits", { planId })).json();
    const byPath = Object.fromEntries(result.files.map((f: { path: string }) => [f.path, f]));
    expect(byPath["Libraries/Default/Third.pro"]).toMatchObject({ written: false, reason: "inPlaylist", detail: expect.stringMatching(/a playlist plays it now.*“Sunday 5 Jan”/) });
    expect(byPath["Libraries/Default/Amazing Grace.pro"]).toMatchObject({ written: true, renamedTo: "Libraries/Archive/Amazing Grace.pro" });
    expect(fs.readFileSync(at("Default", "Third"))).toEqual(third);
    expect(listed("Archive")).toEqual(["Amazing Grace.pro", "Old Song.pro"]);
  });

  it("moves nothing once the library it would go to is gone", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", move("Third", "Empty"))).json();
    fs.rmdirSync(library("Empty"));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "writeFailed", detail: expect.stringMatching(/the library it would go in, Empty, is no longer there as planned$/) });
    expect(listed("Default")).toContain("Third.pro");
    expect(fs.existsSync(library("Empty"))).toBe(false);
  });

  it("says the team's rule exceptions naming it in the library it leaves, and in the one it goes to", async () => {
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({
        version: 1,
        rules: [
          { id: "groupes", check: "group-names", tier: 2 },
          { id: "ordre", check: "blank-line", tier: 2 },
          { id: "anywhere", check: "repeated-space", tier: 3 },
        ],
        exceptions: [
          { rule: "groupes", song: "Third", library: "Default", reason: "kept" },
          { rule: "ordre", song: "Third", library: "Archive", reason: "kept" },
          { rule: "anywhere", song: "Third", reason: "kept wherever it is" },
        ],
      })
    );
    const call = await server();
    const planned = await call("plan_edits", move("Third", "Archive"));
    expect(planned.isError, planned.text).toBe(false);
    const [change] = planned.json().files[0].changes;
    expect(change.summary).toContain("The team's rules have an exception naming it in “Default” (“groupes”), which will no longer match it.");
    expect(change.summary).toContain("The team's rules have an exception naming it in “Archive” (“ordre”), which will match it there.");
    // One naming no library follows it.
    expect(change.summary).not.toContain("anywhere");
  });

  it("says the rule exceptions for a move alone, planned beside another presentation's change to its slides", async () => {
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({
        version: 1,
        rules: [{ id: "groupes", check: "group-names", tier: 2 }],
        exceptions: [
          { rule: "groupes", song: "Third", library: "Default", reason: "kept" },
          { rule: "groupes", song: "Amazing Grace", library: "Default", reason: "kept" },
        ],
      })
    );
    const call = await server();
    const planned = await call("plan_edits", {
      files: [
        { path: "Libraries/Default/Third.pro", movePresentations: [{ library: "Archive" }] },
        { path: "Libraries/Default/Amazing Grace.pro", duplicateSlides: [{ slideIndex: 0 }] },
      ],
    });
    expect(planned.isError, planned.text).toBe(false);
    const byPath = Object.fromEntries(planned.json().files.map((f: { path: string; changes: { kind: string; summary: string }[] }) => [f.path, f.changes]));
    expect(byPath["Libraries/Default/Third.pro"][0].summary).toContain("The team's rules have an exception naming it in “Default” (“groupes”), which will no longer match it.");
    expect(byPath["Libraries/Default/Amazing Grace.pro"]).toEqual([{ n: expect.any(Number), kind: "duplicateSlide", slideIndex: 0, summary: expect.not.stringContaining("exception") }]);
  });

  it("says the same library for a song as the check does, so a move's exceptions are the ones the check applies", async () => {
    const spaced = { name: "Verse 1", slides: [["Two  spaces"]] };
    writeLibrary(show, { "Libraries/Chants/Song.pro": { name: "Song", groups: [spaced] }, "Libraries/Archive/Old Song.pro": { name: "Old Song", groups: [spaced] } });
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({
        version: 1,
        rules: [{ id: "espaces", check: "repeated-space", tier: 3 }],
        exceptions: [
          { rule: "espaces", song: "Song", library: "Chants", reason: "kept" },
          { rule: "espaces", song: "Old Song", library: "Chants", reason: "kept" },
        ],
      })
    );
    const call = await server();
    // The check takes Song as in Chants, so its exception holds; Old Song, in Archive, still breaks the rule.
    expect((await call("check_presentations")).json()).toMatchObject({ totals: { espaces: { tier: 3, breaks: 1 } }, excepted: 1 });

    const out = await call("plan_edits", move("Song", "Archive", "Chants"));
    expect(out.isError, out.text).toBe(false);
    expect(out.json().files[0].changes[0].summary).toBe(
      "Presentation moved: “Song”, from library “Chants” to library “Archive”. Only its file moves, under the same name; nothing it holds changes. " +
        "The team's rules have an exception naming it in “Chants” (“espaces”), which will no longer match it."
    );

    const into = await call("plan_edits", move("Old Song", "Chants", "Archive"));
    expect(into.isError, into.text).toBe(false);
    expect(into.json().files[0].changes[0].summary).toContain("The team's rules have an exception naming it in “Chants” (“espaces”), which will match it there.");
    expect((await call("apply_edits", { planId: into.json().planId })).json().files[0]).toMatchObject({ written: true });
    // Moved in, the check agrees: both are excepted.
    expect((await call("check_presentations")).json()).toMatchObject({ totals: { espaces: { tier: 3, breaks: 0 } }, excepted: 2 });
  });
});

describe("a song's library, where folders are named Libraries", () => {
  // Issue #178's cases, each in its ProPresenter folder `show`. `other` is the library a move would go to, beside the song's own;
  // where the song is not straight inside its library (`move: "nested"`), a folder of that name is put beside the one it is in,
  // which a library read from folder names would take.
  const CASES = [
    { root: "pp", show: "pp", song: "pp/Libraries/Libraries/Holy.pro", library: "Libraries", other: "pp/Libraries/Other", move: "shown" },
    { root: "pp", show: "pp", song: "pp/Libraries/Libraries/Advent/Holy.pro", library: "Libraries", other: "pp/Libraries/Libraries/Other", move: "nested" },
    { root: "pp/Libraries/Libraries/Advent", show: "pp", song: "pp/Libraries/Libraries/Advent/Holy.pro", library: "Libraries", other: "pp/Libraries/Libraries/Other", move: "nested" },
    { root: "pp", show: "pp", song: "pp/Libraries/Songs/Libraries/Song.pro", library: "Songs", other: "pp/Libraries/Songs/Other", move: "nested" },
    { root: "pp", show: "pp", song: "pp/Libraries/Songs/Libraries/Advent/Holy.pro", library: "Songs", other: "pp/Libraries/Songs/Libraries/Other", move: "nested" },
    { root: "archive/Libraries", show: "archive/Libraries", song: "archive/Libraries/Libraries/Songs/Holy.pro", library: "Songs", other: "archive/Libraries/Libraries/Other", move: "shown" },
    { root: "x", show: "x/Libraries/pp", song: "x/Libraries/pp/Libraries/Songs/a.pro", library: "Songs", other: "x/Libraries/pp/Libraries/Other", move: "shown" },
  ];

  it.each(CASES)("is $library for $song read from $root, in the check and in a move alike", async ({ root, show, song, library, other, move }) => {
    const cases = path.join(dir, "cases");
    const name = path.basename(song, ".pro");
    fs.mkdirSync(path.join(cases, show, "Playlists"), { recursive: true });
    fs.mkdirSync(path.join(cases, other), { recursive: true });
    writeLibrary(cases, { [song]: { name, groups: [{ name: "Verse 1", slides: [["Two  spaces"]] }] } });
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({ version: 1, rules: [{ id: "espaces", check: "repeated-space", tier: 3 }], exceptions: [{ rule: "espaces", song: name, library, reason: "kept" }] })
    );
    const call = await server({ root: path.join(cases, root) });
    // The check takes the song as in `library`: the exception kept to it holds.
    expect((await call("check_presentations")).json()).toMatchObject({ totals: { espaces: { tier: 3, breaks: 0 } }, excepted: 1 });

    const planned = await call("plan_edits", { files: [{ path: path.relative(root, song), movePresentations: [{ library: "Other" }] }] });
    if (move === "nested") {
      // Never read as a library of the folder it is in.
      expect([planned.isError, planned.text]).toEqual([true, expect.stringMatching(/its library: the presentation is not straight inside a library's folder/)]);
    } else {
      expect(planned.isError, planned.text).toBe(false);
      expect(planned.json().files[0].changes[0].summary).toBe(
        `Presentation moved: “${name}”, from library “${library}” to library “Other”. Only its file moves, under the same name; nothing it holds changes. ` +
          `The team's rules have an exception naming it in “${library}” (“espaces”), which will no longer match it.`
      );
    }
  });
});

describe("moving from a review page", () => {
  /** A GET to the page's server. */
  function request(url: string) {
    const { hostname, port, pathname } = new URL(url);
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ hostname, port, path: pathname }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      req.on("error", reject);
      req.end();
    });
  }

  it("shows the move, writes it as chosen, and never twice", async () => {
    const call = await server({ ask: false, reviewsDir: path.join(dir, "Reviews") });
    const planned = (await call("plan_edits", { ...move("Third", "Archive"), review: path.join(dir, "out") })).json();
    const page = await request(`${planned.url}review.json`);
    expect(page.status).toBe(200);
    expect(page.body).toContain("movePresentation");

    const result = (await call("apply_edits", { review: planned.review })).json();
    expect(result.files).toEqual([expect.objectContaining({ path: "Libraries/Default/Third.pro", written: true, renamedTo: "Libraries/Archive/Third.pro" })]);
    expect(listed("Archive")).toEqual(["Old Song.pro", "Third.pro"]);

    const again = (await call("apply_edits", { review: planned.review })).json();
    expect(again).toMatchObject({ answer: "nothingChosen" });
    expect(listed("Archive")).toEqual(["Old Song.pro", "Third.pro"]);
  });
});
