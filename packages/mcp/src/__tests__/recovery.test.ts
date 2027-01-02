import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { writeLibrary, writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { lockFile } from "@presenter-garage/node/file-lock";
import { claimApply, claimRecovery } from "@presenter-garage/node/review";
import { connect } from "./connect";

/**
 * A run stopped between renaming a song and writing the playlist entries
 * following it (#189), as the MCP server offers it at the next apply_edits:
 * asked song by song where the client can ask, taken from the review's page
 * where it cannot, nothing else written in that call, and said to the
 * person, with neither choice, where its files no longer match.
 */

const OTHER = { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others at all here"]] }] };
const SONG = { name: "Song", groups: [{ name: "Verse", slides: [["A line to tidy up"]] }] };

/** A recovery's journal closes at once but on Windows, where `syncDir()` cannot flush: there the next look closes it. */
const closed = process.platform === "win32" ? {} : { closed: true as const };

let dir: string;
let show: string;
let backups: string;
let reviewsDir: string;
let out: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult | Promise<ElicitResult>;
const clients: { close(): Promise<void> }[] = [];

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string; oneOf?: { const: string }[]; default?: string }>; required?: string[] } };
const form = (request: ElicitRequest) => request.params as unknown as Form;
const tickAll = (request: ElicitRequest): ElicitResult => ({
  action: "accept",
  content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, true])),
});
const songAt = (name: string) => path.join(show, "Libraries", "Default", `${name}.pro`);
const playlistsFile = () => path.join(show, "Playlists", "Library");
const entries = () => {
  const text = fs.readFileSync(playlistsFile()).toString("latin1");
  return { old: text.includes("Other.pro"), renamed: text.includes("Grace.pro") };
};

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-recovery-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Other.pro": OTHER, "Libraries/Default/Song.pro": SONG });
  writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
  backups = path.join(dir, "Backups");
  reviewsDir = path.join(dir, "Reviews");
  out = path.join(dir, "out");
  fs.mkdirSync(out);
  asked = [];
  reply = tickAll;
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

afterAll(async () => {
  for (const client of clients) await client.close();
});

async function server({ ask = true } = {}) {
  const { client, call } = await connect(show, { backupDir: backups, reviewsDir, openUrl: async () => true }, ask ? { elicitation: { form: {} } } : {}, (c) =>
    ask &&
    c.setRequestHandler(ElicitRequestSchema, (request) => {
      asked.push(request);
      return reply(request);
    })
  );
  clients.push(client);
  return Object.assign(call, { client });
}

/** Rename Other, played on Sunday, to Grace, and stop the run after the song, as a process killed between the two writes. */
async function stop(call: Awaited<ReturnType<typeof server>>) {
  const { planId } = (await call("plan_edits", { files: [{ path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Grace" }] }] })).json();
  const rename = fsp.rename.bind(fsp);
  const spy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(to) === playlistsFile()) throw Object.assign(new Error("killed"), { code: "EIO" });
    return rename(from, to);
  });
  const run = await call("apply_edits", { planId });
  spy.mockRestore();
  expect(run.isError, run.text).toBe(false);
  expect(fs.existsSync(songAt("Grace"))).toBe(true);
  expect(entries()).toEqual({ old: true, renamed: false });
  asked = [];
}

const lineEdit = { files: [{ path: "Libraries/Default/Song.pro", edits: [{ boxIndex: 0, lineIndex: 0, text: "A tidier line" }] }] };

function request(url: string, init: { method?: string; body?: string } = {}) {
  const { hostname, port, pathname } = new URL(url);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, method: init.method ?? "GET", headers: { "Content-Type": "application/json" } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body }));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

describe("a run stopped half done, at the next apply_edits", () => {
  it("is asked song by song, with no choice made, and finished, nothing else written; the plan applies at the next call", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    const song = fs.readFileSync(songAt("Song"));
    reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, "finish"])) });
    const result = (await call("apply_edits", { planId })).json();
    const { message, requestedSchema } = form(asked[0]);
    // Short paragraphs, the workspace's folder on a line of its own, as the confirmation form says what it writes into.
    expect(message.split("\n\n")).toEqual([
      `Updating a folder of .pro files:\n${show}`,
      "A run stopped after renaming or moving 1 song, before updating the playlists.\nIts playlist entries still point to where it was, so they play nothing.",
      "Choose for each song:\nFinish: update its playlist entries so they follow it.\nPut back: move it back where it was, and leave the playlists as they are.",
      "Quit ProPresenter first, otherwise nothing will be updated.\nA backup is made before anything changes.\nNothing else is updated now: apply the other changes again afterwards.",
    ]);
    const [key] = Object.keys(requestedSchema.properties);
    // The song once, by its path as it is, and only what it becomes.
    expect(requestedSchema.properties[key]).toMatchObject({ title: "Libraries/Default/Other.pro", oneOf: [{ const: "finish" }, { const: "putBack" }] });
    expect(requestedSchema.properties[key].default).toBeUndefined();
    expect(requestedSchema.properties[key].description).toMatch(/^Renamed to “Grace”\.\nIf you finish it:\nUpdated in playlist “Sunday” \(entry 1\), name included\.$/);
    expect(requestedSchema.required).toEqual([key]);
    expect(result).toMatchObject({ answer: "accept", recovered: { ...closed, files: [{ path: "Playlists/Library", written: true }] } });
    expect(entries()).toEqual({ old: false, renamed: true });
    // The plan was not taken: nothing else written, and it applies now.
    expect(fs.readFileSync(songAt("Song"))).toEqual(song);
    reply = tickAll;
    const applied = (await call("apply_edits", { planId })).json();
    expect(applied).toMatchObject({ answer: "accept", files: [{ path: "Libraries/Default/Song.pro", written: true }] });
  });

  it("says each song's entries alone, never its playlist as the whole run leaves it, which a mixed choice would not", async () => {
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }, { path: "Libraries/Default/Song.pro", recordedAt: show }] });
    const call = await server();
    const { planId } = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Grace" }] },
          { path: "Libraries/Default/Song.pro", renamePresentations: [{ name: "Tune" }] },
        ],
      })
    ).json();
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (String(to) === playlistsFile()) throw Object.assign(new Error("killed"), { code: "EIO" });
      return rename(from, to);
    });
    await call("apply_edits", { planId });
    vi.restoreAllMocks();
    asked = [];
    reply = () => ({ action: "decline" });
    const next = (await call("plan_edits", { files: [{ path: "Libraries/Default/Tune.pro", edits: [{ boxIndex: 0, lineIndex: 0, text: "A tidier line" }] }] })).json();
    await call("apply_edits", { planId: next.planId });
    const songs = Object.values(form(asked[0]).requestedSchema.properties);
    const of = (name: string) => songs.find((p) => p.title === `Libraries/Default/${name}.pro`)!.description;
    expect(of("Other")).toContain("Grace");
    expect(of("Other")).not.toContain("Tune");
    expect(of("Song")).toContain("Tune");
    expect(of("Song")).not.toContain("Grace");
  });

  // On Windows the flush cannot fail, but the journal waits all the same: the sentence holds there too.
  it("says a run recovered once every file is written, though its journal waits for the next look to close", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, "finish"])) });
    // The playlists' folder that cannot be flushed: written, but not surely on the disk, so the journal is not closed yet.
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(playlistsFile()) && rest[0] === "r") throw Object.assign(new Error("cannot flush"), { code: "EIO" });
      return open(file, ...(rest as [never]));
    });
    const result = (await call("apply_edits", { planId })).json();
    vi.restoreAllMocks();
    expect(result.recovered.closed).toBeUndefined();
    expect(result.next).toMatch(/recovered as the person chose/);
    expect(entries()).toEqual({ old: false, renamed: true });
  });

  it("never says a run recovered when a file it wrote did not read back as written", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, "finish"])) });
    // The playlists put in place, then changed under the writer before it reads them back.
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to) === playlistsFile()) fs.appendFileSync(playlistsFile(), "x");
    });
    const result = (await call("apply_edits", { planId })).json();
    vi.restoreAllMocks();
    expect(result.recovered.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: "Playlists/Library", written: true, reason: "readBackFailed" })]));
    expect(result.recovered.closed).toBeUndefined();
    expect(result.next).toMatch(/Not all of the run stopped half done could be recovered/);
  });

  it("puts the song back where the person chooses, the playlists left as they are", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, "putBack"])) });
    const result = (await call("apply_edits", { planId })).json();
    expect(result).toMatchObject({ answer: "accept", recovered: { ...closed, files: [{ path: "Libraries/Default/Grace.pro", written: true, renamedTo: "Libraries/Default/Other.pro" }] } });
    expect(fs.existsSync(songAt("Other"))).toBe(true);
    expect(fs.existsSync(songAt("Grace"))).toBe(false);
    expect(entries()).toEqual({ old: true, renamed: false });
  });

  it("writes nothing when the client gives up on the call before the person answers", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    const controller = new AbortController();
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    reply = (request) => {
      // The person is still choosing when the client cancels; they choose finish after.
      controller.abort();
      return answered.then(() => ({ action: "accept" as const, content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, "finish"])) }));
    };
    await expect(call.client.callTool({ name: "apply_edits", arguments: { planId } }, undefined, { signal: controller.signal })).rejects.toThrow();
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fs.existsSync(songAt("Grace"))).toBe(true);
    expect(entries()).toEqual({ old: true, renamed: false });
  });

  it("writes nothing where the person declines, or leaves a song without a choice", async () => {
    const call = await server();
    await stop(call);
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = () => ({ action: "decline" });
    expect((await call("apply_edits", { planId })).json()).toMatchObject({ answer: "decline" });
    reply = () => ({ action: "accept", content: {} });
    // The client itself refuses an answer leaving a song without a choice: either way, nothing is written.
    const unchosen = await call("apply_edits", { planId });
    expect(unchosen.isError).toBe(true);
    expect(unchosen.text).toMatch(/nothing was written/);
    expect(fs.existsSync(songAt("Grace"))).toBe(true);
    expect(entries()).toEqual({ old: true, renamed: false });
  });

  it("is never chosen for a client that cannot ask: a form's plan is refused, pointing to the review page", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const { planId } = (await quiet("plan_edits", lineEdit)).json();
    const refused = await quiet("apply_edits", { planId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/cannot ask its user, and a run stopped half done.*Plan with `review`/);
    expect(fs.existsSync(songAt("Grace"))).toBe(true);
  });

  it("is taken from the review's page for a client that cannot ask, only once the page showed that run", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    // Not yet shown on its page: nothing taken.
    expect((await quiet("apply_edits", { review: planned.review })).text).toMatch(/run stopped half done.*open_review/);
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    expect(data.recovery).toMatchObject({ kind: "open", songs: [{ from: "Libraries/Default/Other.pro", to: "Libraries/Default/Grace.pro" }], chosen: {} });
    const n = data.recovery.songs[0].n;
    // A choice for another run than the one shown is refused.
    expect((await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: "0".repeat(64), songs: { [n]: "finish" } } }) })).status).not.toBe(200);
    // So is one sending no songs, or a song given neither choice.
    for (const songs of [undefined, [n], { [n]: "keep" }, { song1: "finish" }]) {
      const refused = await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs } }) });
      expect(refused.status, JSON.stringify(songs)).not.toBe(200);
    }
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.chosen).toEqual({});
    const saved = await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [n]: "finish" } } }) });
    expect(saved.status).toBe(200);
    const applied = await quiet("apply_edits", { review: planned.review });
    expect(applied.isError, applied.text).toBe(false);
    const result = applied.json();
    expect(result).toMatchObject({ answer: "notAsked", recovered: closed });
    expect(entries()).toEqual({ old: false, renamed: true });
    // The review's own changes were not written in that call.
    expect(fs.readFileSync(songAt("Song")).toString("latin1")).not.toContain("tidier");
  });

  it("offers the review page's choices filled in, to confirm, where the client can ask", async () => {
    const call = await server();
    await stop(call);
    const planned = (await call("plan_edits", { ...lineEdit, review: out })).json();
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [data.recovery.songs[0].n]: "putBack" } } }) });
    reply = (r) => ({ action: "accept", content: Object.fromEntries(Object.entries(form(r).requestedSchema.properties).map(([k, p]) => [k, p.default ?? ""])) });
    const result = (await call("apply_edits", { review: planned.review })).json();
    expect(Object.values(form(asked[0]).requestedSchema.properties)[0].default).toBe("putBack");
    expect(result).toMatchObject({ answer: "accept", recovered: closed });
    expect(fs.existsSync(songAt("Other"))).toBe(true);
  });

  it("is said to the person, with neither choice, once its files have changed, and closed once they have seen it", async () => {
    const call = await server();
    await stop(call);
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = (request) => (Object.keys(form(request).requestedSchema.properties).length === 0 ? { action: "accept", content: {} } : tickAll(request));
    const applied = await call("apply_edits", { planId });
    expect(applied.isError, applied.text).toBe(false);
    const result = applied.json();
    // Each file, and the backup folder, on a line of its own.
    expect(form(asked[0]).message.split("\n\n")).toEqual([
      "A run stopped half done, and can no longer be finished or put back here: these files have changed since it stopped.\nPlaylists/Library (changed)",
      `Its backups are in:\n${(await fs.promises.readdir(backups)).map((b) => path.join(backups, b))[0]}`,
      "Accept to stop being told of it. Nothing is updated.",
    ]);
    // Seen, so closed, and the plan's own confirmation follows in the same call.
    expect(form(asked[1]).requestedSchema.properties).toHaveProperty("line1");
    expect(result).toMatchObject({ answer: "accept", files: [{ path: "Libraries/Default/Song.pro", written: true }] });
    asked = [];
    const next = (await call("plan_edits", { files: [{ path: "Libraries/Default/Song.pro", edits: [{ boxIndex: 0, lineIndex: 0, text: "Tidier still" }] }] })).json();
    await call("apply_edits", { planId: next.planId });
    expect(form(asked[0]).message).not.toMatch(/half done/);
  });

  it("writes nothing where the person declines the notice that it can no longer be recovered, and tells them again", async () => {
    const call = await server();
    await stop(call);
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const { planId } = (await call("plan_edits", lineEdit)).json();
    reply = () => ({ action: "decline" });
    expect((await call("apply_edits", { planId })).json()).toMatchObject({ answer: "decline", next: expect.stringMatching(/Nothing was written/) });
    expect(fs.readFileSync(songAt("Song")).toString("latin1")).not.toContain("tidier");
    asked = [];
    await call("apply_edits", { planId });
    expect(form(asked[0]).message).toMatch(/can no longer be finished or put back here/);
  });

  it("says in read_review that its files have changed since, and where its backups are", async () => {
    const call = await server();
    await stop(call);
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const planned = (await call("plan_edits", { ...lineEdit, review: out })).json();
    const read = (await call("read_review", { folder: planned.review })).json();
    expect(read.unfinishedRun).toMatchObject({ state: "mismatch", backupFolder: expect.stringContaining(backups), next: expect.stringMatching(/can no longer be recovered/) });
  });

  it("says in read_review that another apply is under way while its journal is held", async () => {
    const call = await server();
    await stop(call);
    const planned = (await call("plan_edits", { ...lineEdit, review: out })).json();
    const [run] = fs.readdirSync(backups);
    const lock = await lockFile(path.join(backups, run, "journal.json"));
    try {
      expect((await call("read_review", { folder: planned.review })).json().unfinishedRun).toMatchObject({ state: "inProgress", next: expect.stringMatching(/under way.*\(another Presenter Garage write holds it, process \d+/) });
    } finally {
      if ("release" in lock) await lock.release();
    }
  });

  it("is said on the review's page, for a client that cannot ask, and closed once the page showed it", async () => {
    const call = await server();
    await stop(call);
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    const unseen = await quiet("apply_edits", { review: planned.review });
    expect(unseen.text).toMatch(/can no longer be recovered, and the person has not been told, so nothing was written/);
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    expect(data.recovery).toEqual({ kind: "mismatch", journal: expect.any(String), backup: expect.stringContaining(backups), why: [{ path: "Playlists/Library", how: "changed" }] });
    const applied = await quiet("apply_edits", { review: planned.review });
    expect(applied.isError, applied.text).toBe(false);
    expect(applied.json()).toMatchObject({ answer: "notAsked", files: [{ path: "Libraries/Default/Song.pro", written: true }] });
    expect((await quiet("read_review", { folder: planned.review })).json().unfinishedRun).toBeUndefined();
  });

  it("is said on the page as a check that failed, offering nothing, and the page is not taken as shown", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    const readdir = fsp.readdir.bind(fsp);
    const spy = vi.spyOn(fsp, "readdir").mockImplementation(async (at, ...rest) => {
      if (path.basename(String(at)) === "Journals") throw Object.assign(new Error("denied"), { code: "EACCES" });
      return (readdir as (...args: unknown[]) => Promise<unknown>)(at, ...rest) as never;
    });
    const failed = await request(`${planned.url}review.json`);
    spy.mockRestore();
    expect(failed.status).toBe(409);
    expect(failed.body).toMatch(/could not be checked.*nothing was written/s);
    const choices = path.join(planned.review, "choices.json");
    expect(fs.existsSync(choices) && JSON.parse(fs.readFileSync(choices, "utf8")).shown).toBeFalsy();
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.kind).toBe("open");
  });

  it("is not closed as seen where its files read otherwise than the page showed them", async () => {
    const call = await server();
    await stop(call);
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.why).toEqual([{ path: "Playlists/Library", how: "changed" }]);
    fs.rmSync(playlistsFile());
    expect((await quiet("apply_edits", { review: planned.review })).text).toMatch(/the person has not been told, so nothing was written/);
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.why).toEqual([{ path: "Playlists/Library", how: "gone" }]);
    expect((await quiet("apply_edits", { review: planned.review })).isError).toBe(false);
  });

  it("is not closed as seen by a page that showed it only while it could still be recovered", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.kind).toBe("open");
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    expect((await quiet("apply_edits", { review: planned.review })).text).toMatch(/the person has not been told, so nothing was written/);
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery.kind).toBe("mismatch");
    expect((await quiet("apply_edits", { review: planned.review })).isError).toBe(false);
  });

  it("recovers the choice saved when its apply began, refusing another sent while it recovers", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    const n = data.recovery.songs[0].n;
    const put = (choice: string) => request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [n]: choice } } }) });
    expect((await put("finish")).status).toBe(200);
    const rename = fsp.rename.bind(fsp);
    let meanwhile: { status: number; body: string } | undefined;
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (String(to) === playlistsFile() && !meanwhile) meanwhile = await put("putBack");
      return rename(from, to);
    });
    expect((await quiet("apply_edits", { review: planned.review })).json()).toMatchObject({ answer: "notAsked", recovered: closed });
    expect(meanwhile?.status).toBe(409);
    expect(meanwhile?.body).toMatch(/being recovered.*not saved/s);
    expect(entries()).toEqual({ old: false, renamed: true });
    expect((await put("finish")).status).not.toBe(500);
  });

  it("says a hold on the page's choices it could not let go of, beside why it wrote nothing, and the next apply lets go of it", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    const choicesFile = path.join(planned.review, "choices.json");
    const rename = fsp.rename.bind(fsp);
    let saves = 0;
    const spy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      // The hold is saved, then letting go of it fails.
      if (String(to) === choicesFile && ++saves === 2) throw Object.assign(new Error("disk error"), { code: "EIO" });
      return rename(from, to);
    });
    const refused = await quiet("apply_edits", { review: planned.review });
    spy.mockRestore();
    expect(refused.text).toMatch(/cannot ask its user.*nothing was written/s);
    expect(refused.text).toMatch(/could not be let go of \(disk error\).*apply_edits/s);
    expect(JSON.parse(fs.readFileSync(choicesFile, "utf8")).recovery.claimed).toBeDefined();
    await quiet("apply_edits", { review: planned.review });
    expect(JSON.parse(fs.readFileSync(choicesFile, "utf8")).recovery.claimed).toBeUndefined();
    const n = data.recovery.songs[0].n;
    expect((await request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [n]: "finish" } } }) })).status).toBe(200);
  });

  it("takes the page's choices again once a claim on them is left by an apply no longer under way", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    const n = data.recovery.songs[0].n;
    const put = (choice: string) => request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [n]: choice } } }) });
    // A claim its apply could not let go of, with that apply ended.
    await claimRecovery(planned.review, reviewsDir, "2026-12-30T09:00:00.000Z");
    expect(JSON.parse((await request(`${planned.url}review.json`)).body).recovery).toBeDefined();
    expect((await put("finish")).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(planned.review, "choices.json"), "utf8")).recovery.claimed).toBeUndefined();
    // Held while an apply is under way.
    const release = await claimApply(planned.review);
    try {
      await claimRecovery(planned.review, reviewsDir, "2026-12-30T09:00:01.000Z");
      expect((await put("putBack")).status).toBe(409);
    } finally {
      await release();
    }
    expect((await quiet("apply_edits", { review: planned.review })).json()).toMatchObject({ answer: "notAsked", recovered: closed });
    expect(entries()).toEqual({ old: false, renamed: true });
  });

  it("takes the page's choice for a stopped run from a review whose own apply stopped before saving its outcome", async () => {
    const call = await server();
    await stop(call);
    const quiet = await server({ ask: false });
    const planned = (await quiet("plan_edits", { ...lineEdit, review: out })).json();
    fs.writeFileSync(path.join(planned.review, "runs.json"), JSON.stringify([{ at: "2026-12-21T09:00:01.000Z", pending: true, written: [], files: [] }]));
    const data = JSON.parse((await request(`${planned.url}review.json`)).body);
    const n = data.recovery.songs[0].n;
    const put = (body: unknown) => request(`${planned.url}choices`, { method: "PUT", body: JSON.stringify(body) });
    // A change's choice is still refused; the stopped run's is not.
    expect((await put({ changes: { 1: { ticked: false } }, recovery: { journal: data.recovery.journal, songs: { [n]: "finish" } } })).status).not.toBe(200);
    expect((await put({ changes: {}, recovery: { journal: data.recovery.journal, songs: { [n]: "finish" } } })).status).toBe(200);
    expect((await quiet("apply_edits", { review: planned.review })).json()).toMatchObject({ answer: "notAsked", recovered: closed });
    expect(entries()).toEqual({ old: false, renamed: true });
  });

  it("says where it stands in read_review, writing nothing", async () => {
    const call = await server();
    await stop(call);
    const planned = (await call("plan_edits", { ...lineEdit, review: out })).json();
    const read = (await call("read_review", { folder: planned.review })).json();
    expect(read.unfinishedRun).toMatchObject({ state: "open", songs: 1, next: expect.stringMatching(/apply_edits/) });
    // And in the whole report written out.
    const whole = (await call("read_review", { folder: planned.review, out })).json();
    expect(JSON.parse(fs.readFileSync(whole.file, "utf8")).unfinishedRun).toMatchObject({ state: "open", songs: 1 });
    expect(fs.existsSync(songAt("Grace"))).toBe(true);
  });
});
