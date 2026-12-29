import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { decodePresentation } from "@presenter-garage/core/lib/presentation";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { encodeDocument } from "@presenter-garage/core/lib/decode";
import { followsOutcome, unreadIn, type Review } from "@presenter-garage/node/review";
import { renamesWithLibrary, type AppliedFile } from "@presenter-garage/node/apply";
import { entriesPlaying, entryMatcher, readPresentationPlaylists } from "@presenter-garage/node/playlists";
import { entryRule } from "@presenter-garage/node/entry-rule";
import { proFile, writeLibrary, writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { connect } from "./connect";

/**
 * Renaming presentations through the MCP server, end to end
 * (docs/adr/0005-path-changes.md): one new name to a file, or every copy of
 * a song but the one kept, marked; asked with one tick box a rename, and
 * written as a new file made beside the old one, read back, and the old one
 * removed only then.
 */

const V1 = { name: "Verse 1", slides: [["Amazing grace how sweet the sound", "That saved a wretch like me"], ["I once was lost but now am found", "Was blind but now I see"]] };
const V2 = { name: "Verse 2", slides: [["Twas grace that taught my heart to fear", "And grace my fears relieved"], ["How precious did that grace appear", "The hour I first believed"]] };
const V3 = { name: "Verse 3", slides: [["Through many dangers toils and snares", "I have already come"]] };
const CHORUS = { name: "Chorus", slides: [["My chains are gone I've been set free", "My God my Saviour has ransomed me"]] };
const OTHER = { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others at all here"]] }] };

let dir: string;
let show: string;
let songs: string;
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
const at = (name: string) => path.join(songs, `${name}.pro`);
const innerName = (name: string) => decodePresentation(new Uint8Array(fs.readFileSync(at(name)))).name;
const listed = () => fs.readdirSync(songs).sort();

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-rename-")));
  show = path.join(dir, "ProPresenter");
  songs = path.join(show, "Libraries", "Default");
  writeLibrary(show, {
    "Libraries/Default/Amazing Grace.pro": { name: "Amazing Grace", groups: [V1, CHORUS, V2] },
    "Libraries/Default/Amazing Grace 2.pro": { name: "Amazing Grace 2", groups: [V1, CHORUS, V2, V3] },
    "Libraries/Default/Grace copy.pro": { name: "Grace copy", groups: [V1, CHORUS, V2] },
    "Libraries/Default/Other.pro": OTHER,
  });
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

/** A server on the show folder whose client can be asked, or not. */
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

const MARK = { markDuplicates: { keep: ["Libraries/Default/Amazing Grace.pro"], prefix: "zz delete - " } };
const rename = (file: string, name: string) => ({ files: [{ path: `Libraries/Default/${file}.pro`, renamePresentations: [{ name }] }] });

describe("renaming a presentation through the MCP server", () => {
  it("plans it as one change, writing nothing", async () => {
    const call = await server();
    const before = listed();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.files).toEqual([
      {
        path: "Libraries/Default/Other.pro",
        changes: [{ n: 1, kind: "renamePresentation", summary: expect.stringMatching(/^Renamed: “Other” → “Something Else”\./) }],
      },
    ]);
    expect(listed()).toEqual(before);
  });

  it("asks with one tick box, then writes the new file, removes the old one, and keeps a backup of it", async () => {
    const call = await server();
    const original = fs.readFileSync(at("Other"));
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    const result = (await call("apply_edits", { planId })).json();

    const { message, requestedSchema } = form(asked[0]);
    expect(message).toMatch(/^Updating a folder of \.pro files:\n.+\n1 change in 1 presentation\n\n/);
    // A running ProPresenter can save a renamed song again as a new one: closing it is not enough.
    expect(message).toContain("Quit ProPresenter first, otherwise it may save a renamed or moved presentation again");
    expect(Object.values(requestedSchema.properties).map((p) => [p.title, p.description.split("\n\n")[0]])).toEqual([
      ["1. Other (its name)", expect.stringMatching(/^Renamed: “Other” → “Something Else”\./)],
    ]);

    expect(result).toMatchObject({ answer: "accept", files: [{ path: "Libraries/Default/Other.pro", written: true, renamedTo: "Libraries/Default/Something Else.pro" }] });
    expect(listed()).toEqual(["Amazing Grace 2.pro", "Amazing Grace.pro", "Grace copy.pro", "Something Else.pro"]);
    // Nothing it holds changed, the name inside included: the new file is the old one's bytes, as ProPresenter's own rename leaves it.
    expect(innerName("Something Else")).toBe("Other");
    expect(fs.readFileSync(at("Something Else")).equals(original)).toBe(true);
    // The backup is of the file as it was, under the name it had.
    const { backup } = result.files[0];
    expect(path.basename(backup)).toBe("Other.pro");
    expect(fs.readFileSync(backup)).toEqual(original);
  });

  it("writes nothing when the person leaves it unticked", async () => {
    const call = await server();
    const before = fs.readFileSync(at("Other"));
    reply = () => ({ action: "accept", content: { change1: false } });
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    await call("apply_edits", { planId });
    expect(fs.readFileSync(at("Other"))).toEqual(before);
    expect(fs.existsSync(at("Something Else"))).toBe(false);
  });

  it("writes nothing for a client that cannot ask", async () => {
    const call = await server({ ask: false });
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    const result = await call("apply_edits", { planId });
    expect(result.text).toMatch(/review/);
    expect(fs.existsSync(at("Other"))).toBe(true);
    expect(fs.existsSync(at("Something Else"))).toBe(false);
  });

  it("refuses at plan time a name that is taken, however cased or composed, or that differs only in case", async () => {
    const call = await server();
    const taken = await call("plan_edits", rename("Other", "AMAZING GRACE"));
    expect([taken.isError, taken.text]).toEqual([true, expect.stringMatching(/Amazing Grace\.pro is already in the library it would be in, however it is cased or composed\. Nothing was planned/)]);
    const cased = await call("plan_edits", rename("Other", "other"));
    expect(cased.text).toMatch(/differs only in capitals .*; rename it in ProPresenter\. Nothing was planned/);
    expect(listed()).toContain("Other.pro");
  });

  it("refuses a name a Mac or Windows could not give a file", async () => {
    const call = await server();
    for (const name of ["A/B", "A:B", "Trailing.", " Leading", "", "CON", "conout$", "Doubled.PRO", "\uD800 Half", "x".repeat(260)]) {
      const refused = await call("plan_edits", rename("Other", name));
      expect(refused.isError, name).toBe(true);
    }
    expect(listed()).toContain("Other.pro");
  });

  it("refuses a rename beside any other change to the same presentation, and two renames to one name", async () => {
    const call = await server();
    const alongside = await call("plan_edits", {
      files: [{ path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Something Else" }], edits: [{ boxIndex: 0, lineIndex: 0, text: "Changed" }] }],
    });
    expect(alongside.text).toMatch(/its name: a presentation is renamed on its own: plan no other change to it with the rename\. Nothing was planned/);
    const same = await call("plan_edits", {
      files: [
        { path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Same" }] },
        { path: "Libraries/Default/Grace copy.pro", renamePresentations: [{ name: "same" }] },
      ],
    });
    expect(same.text).toMatch(/would be given the same name in the same library\. Nothing was planned/);
    const twice = await call("plan_edits", { files: [{ path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "A" }, { name: "B" }] }] });
    expect(twice.text).toMatch(/its name: a presentation is renamed once in a plan, to one name\. Nothing was planned/);
  });

  it("writes nothing over a name taken after the plan was made, and leaves the old file as it was", async () => {
    const call = await server();
    const before = fs.readFileSync(at("Other"));
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    fs.writeFileSync(at("something else"), proFile({ name: "something else", groups: [V3] }));
    const squatter = fs.readFileSync(at("something else"));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "nameTaken" });
    expect(fs.readFileSync(at("Other"))).toEqual(before);
    expect(fs.readFileSync(at("something else"))).toEqual(squatter);
  });

  it("refuses, just before writing, a rename a playlist has come to play since the plan, naming it, and writes the plan's other changes", async () => {
    const call = await server();
    const other = fs.readFileSync(at("Other"));
    const planned = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Something Else" }] },
          { path: "Libraries/Default/Grace copy.pro", renamePresentations: [{ name: "Grace" }] },
        ],
      })
    ).json();
    // ProPresenter saves its playlists when it quits: one can come to play the song after the plan.
    writePlaylists(show, { "Sunday 5 Jan": [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    const byPath = Object.fromEntries(result.files.map((f: { path: string }) => [f.path, f]));
    expect(byPath["Libraries/Default/Other.pro"]).toMatchObject({ written: false, detail: expect.stringMatching(/a playlist plays it now.*“Sunday 5 Jan”/) });
    expect(byPath["Libraries/Default/Grace copy.pro"]).toMatchObject({ written: true });
    expect(fs.readFileSync(at("Other"))).toEqual(other);
    expect(listed()).toEqual(["Amazing Grace 2.pro", "Amazing Grace.pro", "Grace.pro", "Other.pro"]);
  });

  it("renames nothing when the playlists cannot be read just before writing", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    fs.mkdirSync(path.join(show, "Playlists"), { recursive: true });
    fs.writeFileSync(path.join(show, "Playlists", "Library"), "not a playlist");
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, detail: expect.stringMatching(/^the playlists could not be read.*: Playlists\/Library: not ProPresenter's/) });
    expect(result.files[0].detail).not.toContain(show);
    expect(listed()).toEqual(["Amazing Grace 2.pro", "Amazing Grace.pro", "Grace copy.pro", "Other.pro"]);
  });

  it("refuses a rename where the song's playlists are outside the folder given", async () => {
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
    const library = await server({ root: songs });
    const refused = await library("plan_edits", { files: [{ path: "Other.pro", renamePresentations: [{ name: "Something Else" }] }] });
    expect(refused.text).toMatch(/Other\.pro, its name: the playlists could not be read \(Other\.pro is in a ProPresenter folder, holding its playlists, that is not the folder given.*give the ProPresenter folder itself\)/);
    const marked = await library("plan_edits", { markDuplicates: { keep: ["Amazing Grace.pro"], prefix: "zz " } });
    expect(marked.text).toMatch(/The playlists could not be read \((Amazing Grace 2|Grace copy)\.pro is in a ProPresenter folder, holding its playlists, that is not the folder given/);
  });

  it("reads the playlists of the song's own ProPresenter folder where the folder given holds playlists too", async () => {
    writePlaylists(dir, { Elsewhere: [] });
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
    // Backups never go inside the folder given, which here holds them.
    backups = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-rename-backups-")));
    try {
      const call = await server({ root: dir });
      const refused = await call("plan_edits", { files: [{ path: "ProPresenter/Libraries/Default/Other.pro", renamePresentations: [{ name: "Something Else" }] }] });
      expect(refused.text).toMatch(/a playlist plays it \(“Sunday”\)/);
    } finally {
      fs.rmSync(backups, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses a rename when the playlists' folder cannot be looked into, rather than taking it as empty", async () => {
    const playlists = path.join(show, "Playlists");
    fs.mkdirSync(playlists);
    fs.chmodSync(playlists, 0o000);
    try {
      const call = await server();
      const refused = await call("plan_edits", rename("Other", "Something Else"));
      expect(refused.text).toMatch(/the playlists could not be read \(EACCES/);
    } finally {
      fs.chmodSync(playlists, 0o755);
    }
  });

  it("says when a team's rule exception names the presentation by the name it has", async () => {
    fs.writeFileSync(
      path.join(team, "rules.json"),
      JSON.stringify({ version: 1, rules: [{ id: "groupes", check: "group-names", tier: 2 }], exceptions: [{ rule: "groupes", song: "Other", reason: "kept" }] })
    );
    const call = await server();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.files[0].changes[0].summary).toMatch(/groupes/);
  });
});

/** The workspace's playlists as they read now: each playlist's name and the paths its entries name, local and absolute. */
function playlistPaths() {
  const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
  return Object.fromEntries(
    doc.root_node.playlists.playlists.map((p: any) => [
      p.name,
      (p.items?.items ?? []).map((item: any) => [item.presentation.document_path.local?.path, decodeURI(item.presentation.document_path.absolute_string)]),
    ])
  );
}
const entryAt = (file: string) => [`Libraries/Default/${file}.pro`, `file://${path.join(songs, `${file}.pro`)}`];

describe("a renamed song's playlist entries", () => {
  beforeEach(() =>
    writePlaylists(show, {
      "Sunday 5 Jan": [
        { path: "Libraries/Default/Other.pro", recordedAt: show },
        { path: "Libraries/Default/Grace copy.pro", recordedAt: show },
      ],
      Later: [{ path: "Libraries/Default/Other.pro", recordedAt: show }],
    })
  );

  it("follow it in the same plan, said under its one tick box, and are written with it", async () => {
    const call = await server();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.playlists.changes).toEqual([
      { n: 2, kind: "followSong", follows: 1, summary: expect.stringMatching(/^Playlist “Sunday 5 Jan”: “Other” \(entry 1\) now plays “Something Else” instead of “Other”/) },
      { n: 3, kind: "followSong", follows: 1, summary: expect.stringMatching(/^Playlist “Later”: “Other” \(entry 1\) now plays “Something Else”/) },
    ]);
    const result = (await call("apply_edits", { planId: planned.planId })).json();

    // Left as it is too if ProPresenter runs: the rename is never written without the entries that follow it.
    expect(form(asked[0]).message).toContain("otherwise the playlists won't be updated, and the presentations they play won't be renamed or moved.");
    // One tick box, the rename's: an entry never follows apart from its song.
    const { properties } = form(asked[0]).requestedSchema;
    expect(Object.keys(properties)).toEqual(["change1"]);
    expect(properties.change1!.description).toBe("Renamed: “Other” → “Something Else”.\nUpdated in playlists “Sunday 5 Jan” (entry 1) and “Later” (entry 1), names included.");

    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: true, renamedTo: "Libraries/Default/Something Else.pro" }),
      expect.objectContaining({ path: "Playlists/Library", written: true, structural: 2 }),
    ]);
    expect(playlistPaths()).toEqual({ "Sunday 5 Jan": [entryAt("Something Else"), entryAt("Grace copy")], Later: [entryAt("Something Else")] });
    // Both backed up before either was written.
    const saved = fs.readdirSync(result.backupFolder, { recursive: true }).map(String);
    expect(saved.some((f) => f.endsWith("Other.pro"))).toBe(true);
    expect(saved.some((f) => f.endsWith(path.join("Playlists", "Library")))).toBe(true);
  });

  it("rename an entry named as its song's file with it, as ProPresenter 7 does, in the form the old name shows, and keep a name a person gave", async () => {
    writePlaylists(show, {
      Sunday: [
        { path: "Libraries/Default/Other.pro", recordedAt: show },
        { path: "Libraries/Default/Other.pro", recordedAt: show, name: "Opening song" },
      ],
    });
    const call = await server();
    // Off a Mac, whose disks read either Unicode form as one file, the decomposed path the entry is followed to would name nothing.
    if (process.platform !== "darwin") {
      const refused = await call("plan_edits", rename("Other", "Élan ÜBER"));
      expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/“Sunday: Other \(1\)”.*cannot follow it to its new path/)]);
      return;
    }
    const planned = (await call("plan_edits", rename("Other", "Élan ÜBER"))).json();
    // Said under the rename's box, the entry's name as it is and as it would be.
    expect(planned.playlists.changes.map((c: { summary: string }) => c.summary.normalize("NFC"))).toEqual([
      "Playlist “Sunday”: “Other” (entry 1) now plays “Élan ÜBER” instead of “Other”, and is renamed “Élan ÜBER”",
      "Playlist “Sunday”: “Opening song” (entry 2) now plays “Élan ÜBER” instead of “Other”",
    ]);
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(form(asked[0]).requestedSchema.properties.change1!.description.split("\n").slice(1)).toEqual([
      "Updated in playlist “Sunday” (entry 2, named “Opening song”).",
      "Updated in playlist “Sunday” (entry 1), name included.",
    ]);
    expect(result.files.map((f: { written: boolean; reason?: string }) => [f.written, f.reason])).toEqual([[true, undefined], [true, undefined]]);
    const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
    const names = doc.root_node.playlists.playlists[0].items.items.map((item: any) => item.name);
    // Decomposed on a Mac, as ProPresenter writes it and the old name said nothing.
    expect(names).toEqual(["Élan ÜBER".normalize("NFD"), "Opening song"]);
    // The file too, typed composed: the entry and the file it names share one form, as ProPresenter's own rename leaves them.
    // The name inside is left as it was, as ProPresenter's own rename leaves it: rewritten beside these entries, ProPresenter 20
    // listed the song twice.
    expect(listed()).toContain("Élan ÜBER.pro".normalize("NFD"));
    expect(listed()).not.toContain("Élan ÜBER.pro".normalize("NFC"));
    expect(innerName("Élan ÜBER".normalize("NFD"))).toBe("Other");
  });

  it("never take the entry of the same song's path in another ProPresenter folder on this computer, and still rename it", async () => {
    // A second ProPresenter folder, a copy say, holding a song at the same Libraries/Default/Other.pro.
    const copy = path.join(dir, "ProPresenter copy");
    fs.mkdirSync(path.join(copy, "Libraries", "Default"), { recursive: true });
    fs.copyFileSync(at("Other"), path.join(copy, "Libraries", "Default", "Other.pro"));
    writePlaylists(show, {
      Sunday: [
        { path: "Libraries/Default/Other.pro", recordedAt: show },
        // Named by its absolute path alone, in the other folder.
        { path: "Libraries/Default/Other.pro", recordedAt: copy, absoluteOnly: true },
      ],
    });
    const read = (await readPresentationPlaylists(show))!;
    expect(entriesPlaying(read.decoded, read.playlists, "Libraries/Default/Other.pro").map(({ at }) => at)).toEqual([0, 1]);
    // The first is the song itself, by its own name in its own folder; the second another file, left alone.
    expect((await entryRule(read, show)({ file: at("Other") })).map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([[0, "follow", "1a"]]);
    const before = playlistPaths().Sunday[1];

    const call = await server();
    const answer = await call("plan_edits", rename("Other", "Something Else"));
    if (answer.isError) throw new Error(answer.text);
    const planned = answer.json();
    expect(planned.playlists.changes).toHaveLength(1);
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files.map((f: { written: boolean }) => f.written)).toEqual([true, true]);
    // The other folder's entry names its own song as it did.
    expect(playlistPaths().Sunday[1]).toEqual(before);
    expect(decodeURI(before[1])).toBe(`file://${path.join(copy, "Libraries", "Default", "Other.pro")}`);
    expect(playlistPaths().Sunday[0]).toEqual(entryAt("Something Else"));
    expect(fs.existsSync(path.join(copy, "Libraries", "Default", "Other.pro"))).toBe(true);
  });

  it("rename a song whose only entry names, by its absolute path, the same path in another ProPresenter folder, and leave that entry", async () => {
    const copy = path.join(dir, "ProPresenter copy");
    fs.mkdirSync(path.join(copy, "Libraries", "Default"), { recursive: true });
    fs.copyFileSync(at("Other"), path.join(copy, "Libraries", "Default", "Other.pro"));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: copy, absoluteOnly: true }] });
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    const call = await server();
    const answer = await call("plan_edits", rename("Other", "Something Else"));
    if (answer.isError) throw new Error(answer.text);
    const planned = answer.json();
    expect(planned.playlists).toBeUndefined();
    // Apply agrees with planning: the entry plays another file, so it does not hold the rename back.
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ path: "Libraries/Default/Other.pro", written: true, renamedTo: "Libraries/Default/Something Else.pro" })]);
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("refuse, naming the entry, a rename whose entry by its tail plays it from a path not on this computer and cannot be followed", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    // Come to play it since the plan, by a path in a folder that is not there: the apply's check counts it, as it cannot tell otherwise.
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: path.join(dir, "Gone"), absoluteOnly: true }] });
    const result = (await call("apply_edits", { planId })).json();
    // Its tail is the song's exactly, but it cannot be followed (its other root's path names nothing): refused, the entry named.
    expect(result.files[0]).toMatchObject({ written: false, reason: "stale", detail: expect.stringMatching(/Sunday: Other \(1\)/) });
  });

  it("refuse a rename, writing nothing, whose following entry has come to name another file since the plan", async () => {
    // Recorded through a folder linked to this one: at plan time its absolute path is the song, and so is its new one.
    const linked = path.join(dir, "Linked");
    fs.symlinkSync(show, linked);
    writePlaylists(show, {
      Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: linked, absoluteOnly: true, localPath: "Linked/Libraries/Default/Other.pro" }],
    });
    const call = await server();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.playlists.changes).toEqual([expect.objectContaining({ kind: "followSong", follows: 1 })]);
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    // That folder is a ProPresenter folder of its own now, with its own song at the path: the entry plays it, not this one.
    fs.unlinkSync(linked);
    fs.mkdirSync(path.join(linked, "Libraries", "Default"), { recursive: true });
    fs.copyFileSync(at("Grace copy"), path.join(linked, "Libraries", "Default", "Other.pro"));
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "stale", detail: expect.stringMatching(/Sunday: Other \(1\)/) });
    expect(result.files[1]).toMatchObject({ written: false });
    expect(listed()).toContain("Other.pro");
    expect(listed()).not.toContain("Something Else.pro");
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("refuse a rename, writing nothing, whose following entry still plays it but would no longer name it once followed", async () => {
    const linked = path.join(dir, "Linked");
    fs.symlinkSync(show, linked);
    writePlaylists(show, {
      Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: linked, absoluteOnly: true, localPath: "Linked/Libraries/Default/Other.pro" }],
    });
    const call = await server();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.playlists.changes).toEqual([expect.objectContaining({ kind: "followSong", follows: 1 })]);
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    // A folder of its own now, holding a hard link to the song: the entry still plays it, but its new path would be beside that link.
    fs.unlinkSync(linked);
    fs.mkdirSync(path.join(linked, "Libraries", "Default"), { recursive: true });
    fs.linkSync(at("Other"), path.join(linked, "Libraries", "Default", "Other.pro"));
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "stale", detail: expect.stringMatching(/Sunday: Other \(1\)/) });
    expect(result.files[1]).toMatchObject({ written: false });
    expect(listed()).toContain("Other.pro");
    expect(listed()).not.toContain("Something Else.pro");
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("refuse a rename whose entry names the song by a hard link in another folder, which once followed would name nothing, naming the entry", async () => {
    // A hard link to the song, in another folder whose library is cased otherwise: its tail matches only loosely.
    const linked = path.join(dir, "Linked");
    const copy = path.join(linked, "Libraries", "default");
    fs.mkdirSync(copy, { recursive: true });
    fs.linkSync(at("Other"), path.join(copy, "Other.pro"));
    // Where the disk keeps case apart, that tail resolved in the show is another song.
    const lower = path.join(show, "Libraries", "default", "Other.pro");
    if (!fs.existsSync(lower)) {
      fs.mkdirSync(path.dirname(lower));
      fs.copyFileSync(at("Grace copy"), lower);
    }
    writePlaylists(show, { Sunday: [{ path: "Libraries/default/Other.pro", recordedAt: linked, absoluteOnly: true, localPath: "Linked/Libraries/default/Other.pro" }] });
    const read = (await readPresentationPlaylists(show))!;
    expect(entriesPlaying(read.decoded, read.playlists, "Libraries/Default/Other.pro").map(({ loose }) => loose)).toEqual(["Libraries/default/Other.pro"]);
    // Its own path is the song, but by another way than its own name in its own folder: the rule refuses it.
    expect((await entryRule(read, show)({ file: at("Other") })).map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([[0, "refuse", "1b"]]);

    const song = fs.readFileSync(at("Other"));
    const playlists = fs.readFileSync(path.join(show, "Playlists", "Library"));
    const call = await server();
    const answer = await call("plan_edits", rename("Other", "Something Else"));
    // Followed by its tail, it would name Linked/…/Something Else.pro, which the rename never makes.
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/Libraries\/Default\/Other\.pro: its playlist entry “Sunday: Other \(1\)” cannot follow it to its new path.*Nothing was planned\./);
    expect(listed()).toContain("Other.pro");
    expect(listed()).not.toContain("Something Else.pro");
    expect(fs.readFileSync(at("Other"))).toEqual(song);
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(playlists);
  });

  it("rename an entry named as its song's file with it whatever the case of the song's extension", async () => {
    fs.renameSync(at("Other"), path.join(songs, "Other.PRO"));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.PRO", recordedAt: show }] });
    const call = await server();
    const planned = (await call("plan_edits", { files: [{ path: "Libraries/Default/Other.PRO", renamePresentations: [{ name: "Grace" }] }] })).json();
    expect(planned.playlists.changes.map((c: { summary: string }) => c.summary)).toEqual([expect.stringMatching(/, and is renamed “Grace”$/)]);
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files.map((f: { written: boolean }) => f.written)).toEqual([true, true]);
    expect(listed()).toContain("Grace.PRO");
    const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
    const item = doc.root_node.playlists.playlists[0].items.items[0];
    expect(item.name).toBe("Grace");
    expect(item.presentation.document_path.local.path).toBe("Libraries/Default/Grace.PRO");
  });

  it("never take the entries of another song whose path differs only in case, beside it or in a library of another case", async () => {
    // A disk ignoring case holds no second song of either path; one keeping case apart holds all three.
    const caseless = fs.existsSync(path.join(songs, "other.pro"));
    const lower = path.join(show, "Libraries", "default", "Other.pro");
    if (!caseless) {
      fs.copyFileSync(at("Other"), path.join(songs, "other.pro"));
      fs.mkdirSync(path.dirname(lower));
      fs.copyFileSync(at("Other"), lower);
    }
    writePlaylists(show, {
      Sunday: [
        { path: "Libraries/Default/Other.pro", recordedAt: show },
        { path: "Libraries/Default/other.pro", recordedAt: show },
        { path: "Libraries/default/Other.pro", recordedAt: show },
      ],
    });
    const read = (await readPresentationPlaylists(show))!;
    // By their paths alone, all three are taken for it, two only however cased; held to the disk, only what is its own file.
    expect(entriesPlaying(read.decoded, read.playlists, "Libraries/Default/Other.pro").map(({ at, loose }) => [at, loose])).toEqual([
      [0, undefined],
      [1, "Libraries/Default/other.pro"],
      [2, "Libraries/default/Other.pro"],
    ]);
    const own = (await entryRule(read, show)({ file: at("Other") })).filter(({ verdict }) => verdict === "follow").map(({ at }) => at);
    expect(own).toEqual(caseless ? [0, 1, 2] : [0]);
    if (caseless) return;
    const call = await server();
    const planned = (await call("plan_edits", rename("Other", "Something Else"))).json();
    expect(planned.playlists.changes).toHaveLength(1);
    await call("apply_edits", { planId: planned.planId });
    expect(playlistPaths()).toEqual({ Sunday: [entryAt("Something Else"), entryAt("other"), ["Libraries/default/Other.pro", `file://${lower}`]] });
  });

  it("keeps two songs whose names differ only in how their accents are composed apart, each entry to its own", () => {
    const nfc = "Libraries/Chants/Église.pro".normalize("NFC");
    const nfd = "Libraries/Chants/Église.pro".normalize("NFD");
    const songOf = entryMatcher([nfd, nfc]);
    const entry = (file: string) => ({ kind: "presentation" as const, file: `/Show/${file}` });
    // Spelled as written: neither takes the other's, as a disk keeping the forms apart would not.
    expect([songOf(entry(nfc)), songOf(entry(nfd))]).toEqual([nfc, nfd]);
    // Either form still finds the one song there is.
    expect(entryMatcher([nfd])(entry(nfc))).toBe(nfd);
  });

  it("never hold back a song no entry plays, though the playlists could not be written whole", async () => {
    // A field the schema does not declare: the playlists fail the fidelity gate, but nothing in them would change.
    const file = path.join(show, "Playlists", "Library");
    fs.writeFileSync(file, Buffer.concat([fs.readFileSync(file), Buffer.from([0xb8, 0x3e, 0x01])]));
    const call = await server();
    const planned = (await call("plan_edits", rename("Amazing Grace 2", "Amazing"))).json();
    expect(planned.playlists).toBeUndefined();
    // One played, though, is refused for them, its entries unable to follow it.
    const played = await call("plan_edits", rename("Other", "Something Else"));
    expect([played.isError, played.text]).toEqual([true, expect.stringMatching(/Playlists[/\\]Library: .*Nothing was planned/)]);
  });

  it("are left as they are with the song when its tick box is left unticked", async () => {
    reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, false])) });
    const call = await server();
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    await call("apply_edits", { planId });
    expect(listed()).toContain("Other.pro");
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("keep the song from being renamed when an entry playing it has come since the plan, and none is written", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    // One more entry, in a playlist added since: the plan's entries are still there, under their own uuids.
    const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
    const later = doc.root_node.playlists.playlists.find((p: any) => p.name === "Later");
    doc.root_node.playlists.playlists.push({ ...later, uuid: { string: "AAAAAAAA-0000-4000-8000-000000000001" }, name: "Evening", items: { items: later.items.items.map((item: any) => ({ ...item, uuid: { string: "AAAAAAAA-0000-4000-8000-000000000002" } })) } });
    fs.writeFileSync(path.join(show, "Playlists", "Library"), encodeDocument(doc));
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: false, reason: "inPlaylist", detail: expect.stringMatching(/“Evening”/) }),
      expect.objectContaining({ path: "Playlists/Library", written: false, reason: "noneFollowed" }),
    ]);
    expect(listed()).toContain("Other.pro");
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("keep the song from being renamed when the playlists cannot be written as shown", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Something Else"))).json();
    // The playlist renamed in ProPresenter since: no longer as the person saw it, though its entries are the same.
    const doc: any = decodePlaylistsDocument(fs.readFileSync(path.join(show, "Playlists", "Library")));
    doc.root_node.playlists.playlists.find((p: any) => p.name === "Later").name = "Later on";
    fs.writeFileSync(path.join(show, "Playlists", "Library"), encodeDocument(doc));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([
      // Each reason its own, said in the surface's language: the song's names no English sentence of the playlists'.
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: false, reason: "playlistsUnwritten" }),
      expect.objectContaining({ path: "Playlists/Library", written: false, reason: "stale" }),
    ]);
    expect(result.files[0].detail).not.toMatch(/Playlists\/Library|changed since it was scanned/);
    expect(listed()).toContain("Other.pro");
  });

  it("follow only the songs whose rename was written, the playlists made again without the others", async () => {
    const call = await server();
    const { planId } = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Something Else" }] },
          { path: "Libraries/Default/Grace copy.pro", renamePresentations: [{ name: "Grace" }] },
        ],
      })
    ).json();
    // The name the second takes, taken after the plan: refused as it is written, after the backups.
    fs.writeFileSync(at("grace"), proFile({ name: "grace", groups: [V3] }));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: true }),
      expect.objectContaining({ path: "Libraries/Default/Grace copy.pro", written: false, reason: "nameTaken" }),
      expect.objectContaining({ path: "Playlists/Library", written: true, structural: 2 }),
    ]);
    expect(playlistPaths()).toEqual({ "Sunday 5 Jan": [entryAt("Something Else"), entryAt("Grace copy")], Later: [entryAt("Something Else")] });
  });

  it("follow a name its letters are composed otherwise, each segment as the entry spells it", async () => {
    const call = await server();
    // Off a Mac, whose disks read either Unicode form as one file, the decomposed path the entry is followed to would name nothing.
    if (process.platform !== "darwin") {
      const refused = await call("plan_edits", rename("Other", "Été"));
      expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/cannot follow it to its new path/)]);
      return;
    }
    const { planId } = (await call("plan_edits", rename("Other", "Été")))
      .json();
    await call("apply_edits", { planId });
    const [[local, absolute]] = playlistPaths().Later;
    // A Mac keeps a file's name decomposed; an entry gives no other clue, so the new name is too.
    expect(local).toBe("Libraries/Default/" + "Été.pro".normalize("NFD"));
    expect(absolute).toBe(`file://${path.join(songs, "Été.pro".normalize("NFD"))}`);
  });
});

describe("marking duplicates through the MCP server", () => {

  it("renames every other copy of the kept one's song, saying which is kept, and leaves songs with no copy alone", async () => {
    const call = await server();
    const planned = (await call("plan_edits", MARK)).json();
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 2 });
    expect(planned.files.map((f: { path: string }) => f.path).sort()).toEqual(["Libraries/Default/Amazing Grace 2.pro", "Libraries/Default/Grace copy.pro"]);
    const summaries = Object.fromEntries(planned.files.map((f: { path: string; changes: { summary: string }[] }) => [f.path, f.changes[0].summary]));
    expect(summaries["Libraries/Default/Grace copy.pro"]).toContain("The copy kept is “Amazing Grace” in Default; against it, this one is the same in text, groups and macros (fonts and backgrounds not compared).");
    expect(summaries["Libraries/Default/Amazing Grace 2.pro"]).toContain(
      "The copy kept is “Amazing Grace” in Default; against it, this one is 93% alike; only here: “Verse 3”."
    );
    // No lyrics in what the model is told.
    expect(JSON.stringify(planned)).not.toContain("dangers");

    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files.every((f: { written: boolean }) => f.written)).toBe(true);
    expect(listed()).toEqual(["Amazing Grace.pro", "Other.pro", "zz delete - Amazing Grace 2.pro", "zz delete - Grace copy.pro"]);
    expect(innerName("zz delete - Grace copy")).toBe("Grace copy");

    // Again: every other copy carries the mark already, so there is nothing to plan.
    const again = await call("plan_edits", MARK);
    expect(again.text).toMatch(/already carries the mark or is played by a playlist, so there is nothing to rename\. Nothing was planned/);
  });

  it("shows the person every copy of the set beside each rename, by library, against the kept one, and the lines they would lose", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", MARK)).json();
    await call("apply_edits", { planId });
    const boxes = Object.values(form(asked[0]).requestedSchema.properties);
    expect(boxes.map((b) => b.title.replace(/^\d+\. /, "")).sort()).toEqual(["Amazing Grace 2 (its name)", "Grace copy (its name)"]);
    const variant = boxes.find((b) => b.title.includes("Amazing Grace 2"))!.description;
    expect(variant).toContain("• “Amazing Grace” in Default: kept, not renamed.");
    expect(variant).toContain("• “Amazing Grace 2” in Default, this one: 93% alike; only here: “Verse 3”.");
    expect(variant).toContain("• “Grace copy” in Default: the same in text, groups and macros (fonts and backgrounds not compared); renamed by its own change.");
    expect(variant).toContain("• Lines only in this copy: “Through many dangers toils and snares”, “I have already come”.");
  });

  it("leaves a copy a playlist plays, saying so in its set, and still renames the others", async () => {
    writePlaylists(show, { "Sunday 5 Jan": [{ path: "Libraries/Default/Grace copy.pro", recordedAt: show }] });
    const call = await server();
    const planned = (await call("plan_edits", MARK)).json();
    expect(planned.files.map((f: { path: string }) => f.path)).toEqual(["Libraries/Default/Amazing Grace 2.pro"]);
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 1, inPlaylists: [{ path: "Libraries/Default/Grace copy.pro", playlists: ["Sunday 5 Jan"] }] });
    await call("apply_edits", { planId: planned.planId });
    const [box] = Object.values(form(asked[0]).requestedSchema.properties);
    expect(box.description).toContain("• “Grace copy” in Default: the same in text, groups and macros (fonts and backgrounds not compared); won't be renamed: used in playlist “Sunday 5 Jan”.");
    expect(listed()).toEqual(["Amazing Grace.pro", "Grace copy.pro", "Other.pro", "zz delete - Amazing Grace 2.pro"]);

    // Asked for by name, it is renamed, its entry following it in the same plan.
    const named = (await call("plan_edits", rename("Grace copy", "Grace"))).json();
    expect(named.playlists.changes).toEqual([expect.objectContaining({ kind: "followSong", follows: 1 })]);
  });

  it("leaves a copy a playlist plays from any folder above it, though that folder is no ProPresenter folder", async () => {
    // Kept beside the songs and recorded on another computer: only the copy's path from that folder names it.
    writePlaylists(songs, { Sunday: [{ path: "Grace copy.pro", recordedAt: path.join(path.sep, "elsewhere", "Renamed"), absoluteOnly: true }] });
    const call = await server();
    const planned = (await call("plan_edits", MARK)).json();
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 1, inPlaylists: [{ path: "Libraries/Default/Grace copy.pro", playlists: ["Sunday"] }] });
    expect((await call("plan_edits", rename("Grace copy", "Grace"))).text).toMatch(/a playlist plays it \(“Sunday”\)/);
  });

  it("drops a set left with no copy to rename, counting it, and plans nothing when none is left", async () => {
    fs.writeFileSync(at("Other 2"), proFile({ ...OTHER, name: "Other 2" }));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other 2.pro", recordedAt: show }] });
    const call = await server();
    const both = { markDuplicates: { keep: ["Libraries/Default/Amazing Grace.pro", "Libraries/Default/Other.pro"], prefix: "zz delete - " } };
    const planned = (await call("plan_edits", both)).json();
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 2, inPlaylists: [{ path: "Libraries/Default/Other 2.pro", playlists: ["Sunday"] }], setsLeft: 1 });
    const none = await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Other.pro"], prefix: "zz delete - " } });
    expect(none.text).toContain(
      "already carries the mark or is played by a playlist, so there is nothing to rename. Don't delete this copy while a playlist plays it: Libraries/Default/Other 2.pro (“Sunday”). Nothing was planned."
    );
  });

  it("plans no marks when the playlists cannot be read, since no copy can be told unplayed", async () => {
    fs.mkdirSync(path.join(show, "Playlists"), { recursive: true });
    fs.writeFileSync(path.join(show, "Playlists", "Library"), "not a playlist");
    const call = await server();
    const refused = await call("plan_edits", MARK);
    expect(refused.text).toMatch(/The playlists could not be read .*Nothing was planned/);
  });

  it("marks nothing once the copy kept has changed since its set was shown", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", MARK)).json();
    fs.writeFileSync(at("Amazing Grace"), proFile({ name: "Amazing Grace", groups: [V1, CHORUS] }));
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files.map((f: { written: boolean; detail: string }) => [f.written, f.detail])).toEqual([
      [false, expect.stringMatching(/^the copy of the same song kept as it is is no longer as its set was shown.*: Amazing Grace\.pro has changed$/)],
      [false, expect.stringMatching(/^the copy of the same song kept as it is is no longer as its set was shown.*: Amazing Grace\.pro has changed$/)],
    ]);
    expect(listed()).toEqual(["Amazing Grace 2.pro", "Amazing Grace.pro", "Grace copy.pro", "Other.pro"]);
  });

  it("never leaves a set with no unmarked copy, when two plans keep each other's copy", async () => {
    const call = await server();
    const keepA = (await call("plan_edits", MARK)).json();
    const keepB = (await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Grace copy.pro"], prefix: "zz delete - " } })).json();
    expect((await call("apply_edits", { planId: keepA.planId })).json().files.every((f: { written: boolean }) => f.written)).toBe(true);
    const second = (await call("apply_edits", { planId: keepB.planId })).json();
    expect(second.files.map((f: { written: boolean }) => f.written)).toEqual([false, false]);
    expect(second.files[0]).toMatchObject({ reason: "keptChanged", detail: expect.stringMatching(/: Grace copy\.pro is no longer there, or cannot be read$/) });
    expect(listed()).toEqual(["Amazing Grace.pro", "Other.pro", "zz delete - Amazing Grace 2.pro", "zz delete - Grace copy.pro"]);
  });

  it("refuses a plan renaming or editing the copy it keeps", async () => {
    const call = await server();
    const keptAt = "Libraries/Default/Amazing Grace.pro";
    const renamed = await call("plan_edits", { ...MARK, files: [{ path: keptAt, renamePresentations: [{ name: "Grace" }] }] });
    expect(renamed.text).toMatch(/Amazing Grace\.pro: it is the copy kept of a duplicate set this plan marks, so it is not changed in the same plan/);
    const edited = await call("plan_edits", { ...MARK, files: [{ path: keptAt, removeSlides: [{ slideIndex: 0 }] }] });
    expect(edited.text).toMatch(/Amazing Grace\.pro: it is the copy kept of a duplicate set this plan marks, so it is not changed in the same plan/);
  });

  it("still shows the playlists of a copy already marked, so it is not deleted unaware", async () => {
    fs.renameSync(at("Grace copy"), at("zz delete - Grace copy"));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/zz delete - Grace copy.pro", recordedAt: show }] });
    const call = await server();
    const planned = (await call("plan_edits", MARK)).json();
    expect(planned.markedDuplicates).toEqual({
      sets: 1,
      renamed: 1,
      alreadyMarked: ["Libraries/Default/zz delete - Grace copy.pro"],
      inPlaylists: [{ path: "Libraries/Default/zz delete - Grace copy.pro", playlists: ["Sunday"] }],
    });
    await call("apply_edits", { planId: planned.planId });
    const [box] = Object.values(form(asked[0]).requestedSchema.properties);
    expect(box.description).toContain("already carries the mark, so not renamed again, but a playlist uses it (“Sunday”): don't delete it until it doesn't.");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "plans no marks when a copy already marked is in a library whose playlists cannot be read, rather than show it unplayed",
    async () => {
      // A ProPresenter folder inside the one given, whose playlists folder cannot be looked into.
      const elsewhere = path.join(show, "Elsewhere", "Libraries", "Default");
      fs.mkdirSync(elsewhere, { recursive: true });
      fs.renameSync(at("Grace copy"), path.join(elsewhere, "zz delete - Grace copy.pro"));
      const playlists = path.join(show, "Elsewhere", "Playlists");
      fs.mkdirSync(playlists);
      fs.chmodSync(playlists, 0o000);
      try {
        const call = await server();
        const refused = await call("plan_edits", MARK);
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/The playlists could not be read \(EACCES.*Nothing was planned/);
      } finally {
        fs.chmodSync(playlists, 0o755);
      }
    }
  );

  it("names a copy already marked that a playlist plays even when there is nothing left to rename", async () => {
    fs.renameSync(at("Grace copy"), at("zz delete - Grace copy"));
    fs.renameSync(at("Amazing Grace 2"), at("zz delete - Amazing Grace 2"));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/zz delete - Grace copy.pro", recordedAt: show }] });
    const call = await server();
    const none = await call("plan_edits", MARK);
    expect(none.isError).toBe(true);
    expect(none.text).toContain(
      "so there is nothing to rename. Don't delete this copy while a playlist plays it: Libraries/Default/zz delete - Grace copy.pro (“Sunday”), already marked. Nothing was planned."
    );
  });

  it("refuses keeping a copy that already carries the mark, which would leave none unmarked", async () => {
    fs.renameSync(at("Grace copy"), at("zz delete - Grace copy"));
    const call = await server();
    const refused = await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/zz delete - Grace copy.pro"], prefix: "zz delete - " } });
    expect(refused.text).toMatch(/zz delete - Grace copy\.pro already carries the mark, so keeping it would leave its set with every copy marked/);
  });

  it("names the copies left because their name already carries the mark", async () => {
    fs.renameSync(at("Grace copy"), at("zz delete - Grace copy"));
    const call = await server();
    const planned = (await call("plan_edits", MARK)).json();
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 1, alreadyMarked: ["Libraries/Default/zz delete - Grace copy.pro"] });
  });

  it("knows a mark however its accents are composed, and keeps the name as it is stored", async () => {
    const stored = "e\u0301 - Grace copy";
    fs.renameSync(at("Grace copy"), at(stored));
    const call = await server();
    const planned = (await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Amazing Grace.pro"], prefix: "\u00e9 - " } })).json();
    expect(planned.markedDuplicates).toEqual({ sets: 1, renamed: 1, alreadyMarked: [`Libraries/Default/${stored}.pro`] });
  });

  it("marks with a suffix as well", async () => {
    const call = await server();
    const planned = (await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Grace copy.pro"], suffix: " (old)" } })).json();
    expect(planned.files.map((f: { path: string }) => f.path).sort()).toEqual(["Libraries/Default/Amazing Grace 2.pro", "Libraries/Default/Amazing Grace.pro"]);
    await call("apply_edits", { planId: planned.planId });
    expect(listed()).toEqual(["Amazing Grace (old).pro", "Amazing Grace 2 (old).pro", "Grace copy.pro", "Other.pro"]);
  });

  it("refuses a mark that is not exactly one of a prefix and a suffix, a kept file with no copy, and two kept copies of one song", async () => {
    const call = await server();
    const keep = ["Libraries/Default/Amazing Grace.pro"];
    expect((await call("plan_edits", { markDuplicates: { keep } })).text).toMatch(/`prefix` or `suffix`, one of the two/);
    expect((await call("plan_edits", { markDuplicates: { keep, prefix: "a", suffix: "b" } })).text).toMatch(/`prefix` or `suffix`, one of the two/);
    expect((await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Other.pro"], prefix: "x " } })).text).toMatch(
      /Other\.pro is a copy of no other song.*Nothing was planned/
    );
    expect((await call("plan_edits", { markDuplicates: { keep: [...keep, "Libraries/Default/Grace copy.pro"], prefix: "x " } })).text).toMatch(
      /are copies of the same song: keep one copy of each set\. Nothing was planned/
    );
    expect(listed()).toEqual(["Amazing Grace 2.pro", "Amazing Grace.pro", "Grace copy.pro", "Other.pro"]);
  });
});

describe("renaming from a review page", () => {
  /** A request to the page's server. */
  function request(url: string, init: { method?: string; body?: string } = {}) {
    const { hostname, port, pathname } = new URL(url);
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const headers = init.body ? { "Content-Type": "application/json" } : undefined;
      const req = http.request({ hostname, port, path: pathname, method: init.method ?? "GET", headers }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      req.on("error", reject);
      req.end(init.body);
    });
  }

  it("shows the rename, writes it as chosen, and never twice", async () => {
    const call = await server({ ask: false, reviewsDir: path.join(dir, "Reviews") });
    const planned = (await call("plan_edits", { ...rename("Other", "Something Else"), review: path.join(dir, "out") })).json();
    const page = await request(`${planned.url}review.json`);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Something Else");

    const result = (await call("apply_edits", { review: planned.review })).json();
    expect(result.files).toEqual([expect.objectContaining({ path: "Libraries/Default/Other.pro", written: true, renamedTo: "Libraries/Default/Something Else.pro" })]);
    expect(fs.existsSync(at("Other"))).toBe(false);
    expect(innerName("Something Else")).toBe("Other");

    const again = (await call("apply_edits", { review: planned.review })).json();
    expect(again).toMatchObject({ answer: "nothingChosen" });
    expect(fs.existsSync(at("Something Else"))).toBe(true);
  });

  it("shows a rename's playlist entries following it, chosen with it, and writes both", async () => {
    writePlaylists(show, { "Sunday 5 Jan": [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
    const call = await server({ ask: false, reviewsDir: path.join(dir, "Reviews") });
    const planned = (await call("plan_edits", { ...rename("Other", "Something Else"), review: path.join(dir, "out") })).json();
    const page = JSON.parse((await request(`${planned.url}review.json`)).body);
    expect(page.playlists.changes).toEqual([expect.objectContaining({ n: 2, kind: "followSong", follows: 1 })]);
    // Counted as one change to choose, the rename's.
    expect((await call("read_review", { folder: planned.review })).json().changes).toEqual({ lines: 0, structural: 1, playlists: 0 });

    const result = (await call("apply_edits", { review: planned.review })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: true }),
      expect.objectContaining({ path: "Playlists/Library", written: true }),
    ]);
    expect(playlistPaths()).toEqual({ "Sunday 5 Jan": [entryAt("Something Else")] });
    // Each said written on the page by its own outcome.
    const after = JSON.parse((await request(`${planned.url}review.json`)).body);
    expect([after.written.sort(), after.needNewPlan]).toEqual([[1, 2], []]);
  });

  it("says an entry following a rename written without the playlists needs a new plan, not written", () => {
    const plan = { files: [{ path: "Libraries/Default/Other.pro", edits: [{ n: 1 }] }], playlists: { path: "Playlists/Library", changes: [{ n: 2, follows: 1 }] } };
    const run = (files: { path: string; written: boolean }[]) => ({ at: "", written: [1], files });
    const song = { path: "Libraries/Default/Other.pro", written: true };
    const outcome = (files: { path: string; written: boolean }[]) => followsOutcome({ plan, runs: [run(files)] } as unknown as Review);
    expect(outcome([song, { path: "Playlists/Library", written: false }])).toEqual({ written: [], needNewPlan: [2] });
    expect(outcome([song, { path: "Playlists/Library", written: true }])).toEqual({ written: [2], needNewPlan: [] });
    expect(followsOutcome({ plan, runs: [] } as unknown as Review)).toEqual({ written: [], needNewPlan: [] });
  });

  it("says a ProPresenter 22 rename whose library list did not read back as written, and its entries, as not read back", () => {
    const song = "/Workspace/Libraries/Default/Other.pro";
    const files = [{ path: song, name: "Other", lines: 0, structural: 1, written: true }] as AppliedFile[];
    const renamed = new Map([[song, "/Workspace/Libraries/Default/Grace.pro"]]);
    // The library list committed with it, read wrong from a fresh connection after.
    renamesWithLibrary(files, renamed, { written: true, reason: "readBackFailed" });
    expect(files[0]).toMatchObject({ written: true, renamedTo: "/Workspace/Libraries/Default/Grace.pro", reason: "readBackFailed" });
    const plan = { files: [{ path: song, edits: [{ n: 1 }] }], playlists: { path: "/Workspace/PlaylistLibrary", changes: [{ n: 2, follows: 1 }] } };
    const run = { at: "", written: [1], files: [...files, { path: "/Workspace/PlaylistLibrary", written: true }] };
    expect(unreadIn({ plan, runs: [run] } as unknown as Review)).toEqual([1, 2]);
    // A list read back as written, or a rename with its own reason already, is said as it was.
    const again = [{ path: song, name: "Other", lines: 0, written: true, reason: "notFlushed" }] as AppliedFile[];
    renamesWithLibrary(again, renamed, { written: true, reason: "readBackFailed" });
    expect(again[0].reason).toBe("notFlushed");
    const fine = [{ path: song, name: "Other", lines: 0, written: true }] as AppliedFile[];
    renamesWithLibrary(fine, renamed, { written: true });
    expect(fine[0].reason).toBeUndefined();
  });

  it("says a rename committed but not read back as written, and the entries following it, never as plainly written", () => {
    // As a ProPresenter 22 run whose row read wrong from a fresh connection after its commit: written, its reason beside it.
    const plan = {
      files: [
        { path: "Libraries/Default/Other.pro", edits: [{ n: 1 }] },
        { path: "Libraries/Default/Grace.pro", edits: [{ n: 2 }] },
      ],
      playlists: { path: "Playlists/Library", changes: [{ n: 3, follows: 1 }, { n: 4, follows: 2 }, { n: 5 }] },
    };
    const unread = (files: { path: string; written: boolean; reason?: string }[]) =>
      unreadIn({ plan, runs: [{ at: "", written: [1, 2, 5], files }] } as unknown as Review);
    const other = { path: "Libraries/Default/Other.pro", written: true };
    const grace = { path: "Libraries/Default/Grace.pro", written: true };
    const playlists = { path: "Playlists/Library", written: true };
    expect(unread([other, grace, playlists])).toEqual([]);
    expect(unread([{ ...other, reason: "readBackFailed" }, grace, playlists])).toEqual([1, 3]);
    // The playlists read wrong: every change written into them, its own and the entries following.
    expect(unread([other, grace, { ...playlists, reason: "readBackFailed" }])).toEqual([5, 3, 4]);
    // Another reason beside a written file, as a folder that could not be flushed, is no read-back failure.
    expect(unread([{ ...other, reason: "notFlushed" }, grace, playlists])).toEqual([]);
  });

  it("shows a marked copy's lines to the person on the page, and never to the model reading the review", async () => {
    const call = await server({ ask: false, reviewsDir: path.join(dir, "Reviews") });
    const planned = (await call("plan_edits", { ...MARK, review: path.join(dir, "out") })).json();
    expect((await request(`${planned.url}review.json`)).body).toContain("Through many dangers toils and snares");
    const changes = Object.fromEntries([1, 2].map((n) => [n, { ticked: true, note: "Check this one" }]));
    expect((await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes }) })).status).toBe(200);
    const read = await call("read_review", { folder: planned.review });
    expect(read.json().notes).toHaveLength(2);
    expect(read.json().notes[0].set.copies.length).toBe(3);
    expect(read.text).not.toContain("dangers");
  });
});
