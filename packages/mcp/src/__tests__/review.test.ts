import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";
import { syntheticTextPresentation, textLines } from "@presenter-garage/core/lib/__tests__/synthetic";
import { sqlite } from "@presenter-garage/node/__tests__/database-db";
import { createWritableWorkspace, presentationRoot, putPresentation } from "@presenter-garage/node/__tests__/database-writable";
import { claimApply, FOLDER_LOCK } from "@presenter-garage/node/review";
import { lockFolder, lockFolderNeeds, lockKey, lockText } from "@presenter-garage/node/file-lock";
import { thisMachine } from "@presenter-garage/node/machine";

/** This process's machine, as its locks say it: fixed, so a lock held elsewhere reads the same on any computer, one with no machine id included. */
vi.mock("@presenter-garage/node/machine", () => ({ thisMachine: async () => ({ host: "a".repeat(64), boot: "b".repeat(64), name: "studio mac" }) }));
import { sha256 } from "@presenter-garage/node/hash";
import { openInBrowser } from "../loopback";
import { connect, byFile } from "./connect";

/**
 * Choosing slide edits on a review page: docs/design/guard3-review-file.md.
 * Each test has its own workspace, `out` and reviews folder, and servers that
 * share the reviews folder, as one computer's servers do across restarts.
 */

/** Make saving an apply's outcome fail, as a full disk would, while its start still saves. */
const outcome = vi.hoisted(() => ({ fails: false }));
vi.mock("@presenter-garage/node/review", async (original) => {
  const actual = await original<typeof import("@presenter-garage/node/review")>();
  return {
    ...actual,
    finishRun: (...args: Parameters<typeof actual.finishRun>) =>
      outcome.fails && args[3] ? Promise.reject(new Error("no space left on the disk")) : actual.finishRun(...args),
  };
});
afterEach(() => {
  outcome.fails = false;
});

let dir: string;
let library: string;
let song: string;
let other: string;
let out: string;
let reviewsDir: string;
let backups: string;
/** Every URL the server opened in "the browser". */
let opened: string[];
const clients: { close(): Promise<void> }[] = [];

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-review-")));
  library = path.join(dir, "ProPresenter");
  const songs = path.join(library, "Libraries", "Default");
  fs.mkdirSync(songs, { recursive: true });
  song = path.join(songs, "Song.pro");
  other = path.join(songs, "Other.pro");
  fs.writeFileSync(song, syntheticTextPresentation("Song"));
  fs.writeFileSync(other, syntheticTextPresentation("Other"));
  out = path.join(dir, "out");
  reviewsDir = path.join(dir, "Reviews");
  backups = path.join(dir, "Backups");
  opened = [];
});

afterAll(async () => {
  for (const client of clients) await client.close();
});

const lines = (file: string) => textLines(new Uint8Array(fs.readFileSync(file)));
/** A file's path in the library as the server says it: with forward slashes on every platform. */
const rel = (file: string) => path.relative(library, file).split(path.sep).join("/");

/** A server on `folder` with a client of `capabilities`, answering any question with `reply`. */
async function server(
  capabilities: ClientCapabilities = {},
  reply: (request: ElicitRequest) => ElicitResult | Promise<ElicitResult> = () => ({ action: "accept", content: {} }),
  folder = library
) {
  const asked: ElicitRequest[] = [];
  const { client, call } = await connect(
    folder,
    { backupDir: backups, reviewsDir, openUrl: async (url) => (opened.push(url), true) },
    capabilities,
    (c) =>
      capabilities.elicitation &&
      c.setRequestHandler(ElicitRequestSchema, (request) => {
        asked.push(request);
        return reply(request);
      })
  );
  clients.push(client);
  return { call, asked };
}

const EDITS = [
  { path: "Libraries/Default/Song.pro", boxIndex: 0, lineIndex: 0, text: "A tidier line" },
  { path: "Libraries/Default/Song.pro", boxIndex: 6, lineIndex: 0, text: "Que ton nom" },
  { path: "Libraries/Default/Other.pro", boxIndex: 0, lineIndex: 0, text: "Another tidier line" },
];

/** Plan into a review, and have the page show it to the person, as their browser would, unless `shown` is false. */
async function planReview(call: Awaited<ReturnType<typeof server>>["call"], { edits = EDITS, shown = true, lang = undefined as string | undefined } = {}) {
  const result = await call("plan_edits", byFile({ edits, review: out, ...(lang && { lang }) }));
  expect(result.isError, result.text).toBe(false);
  const planned = result.json() as { review: string; url: string; opened: string; chosen: number; presentations: number };
  if (shown) expect((await request(`${planned.url}review.json`)).status).toBe(200);
  return planned;
}

/** A request to the page's server, with any `Host` and headers a test wants. */
function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const { hostname, port, pathname } = new URL(url);
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, method: init.method ?? "GET", headers: init.headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

const put = (url: string, changes: unknown, headers: Record<string, string> = {}) =>
  request(`${url}choices`, { method: "PUT", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ changes }) });

const choicesOf = (review: string) => JSON.parse(fs.readFileSync(path.join(review, "choices.json"), "utf8"));

/** Folders `which` names will not flush, as on a disk that can rename but not flush a folder: opening one to flush it fails. */
function noFlush(which: (folder: string) => boolean) {
  const open = fs.promises.open;
  return vi.spyOn(fs.promises, "open").mockImplementation((file, ...rest) =>
    rest[0] === "r" && which(String(file)) ? Promise.reject(Object.assign(new Error("EIO: i/o error, fsync"), { code: "EIO" })) : open(file, ...rest)
  );
}

/** Hold a review folder's lock as another server would, process `ppid` (alive, so never taken over); returns its release. */
async function heldElsewhere(review: string): Promise<() => void> {
  const lock = path.join(lockFolder(), `${sha256(new TextEncoder().encode(await lockKey(review)))}.lock`);
  fs.mkdirSync(lockFolder(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(lock, lockText(process.ppid, "2026-12-21T09:00:00.000Z", await thisMachine()));
  return () => fs.rmSync(lock, { force: true });
}

describe("planning into a review folder", () => {
  it("keeps the plan in a new folder inside the one named, answers counts rather than lines, and opens the page", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const { call } = await server();
    const result = await call("plan_edits", byFile({ edits: EDITS, review: out }));
    expect(result.text).not.toContain("tidier");
    const planned = result.json();
    expect(planned).toMatchObject({ presentations: 2, changes: { lines: 3, structural: 0 }, chosen: 3, written: 0, shown: false, opened: "browser" });
    expect(path.dirname(planned.review)).toBe(fs.realpathSync(out));
    expect(fs.readdirSync(planned.review).sort()).toEqual(["choices.json", "plan.json", "review.html", "runs.json"]);
    expect(planned.snapshot).toBe(path.join(planned.review, "review.html"));
    expect(opened).toEqual([planned.url]);
    expect(planned.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r\/[\w-]+\/$/);
    // The plan's hash recorded outside out, so a plan changed since is known.
    expect(fs.readdirSync(reviewsDir)).toHaveLength(1);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
  });

  // Windows flushes no folder, so there is nothing to refuse.
  it.skipIf(process.platform === "win32")("makes no review where the folder's disk cannot flush it, saying where to plan instead", async () => {
    const { call } = await server();
    const spy = noFlush((folder) => path.dirname(folder) === out);
    let result;
    try {
      result = await call("plan_edits", byFile({ edits: EDITS, review: out }));
    } finally {
      spy.mockRestore();
    }
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(
      /^The disk of .*review-[^ ]+ cannot flush a folder \(EIO\), which a review needs before it writes, so no review was made\. Plan again with `review` set to a folder on a local disk\.$/
    );
    expect(fs.readdirSync(out)).toEqual([]);
    expect(fs.readdirSync(reviewsDir)).toEqual([]);
  });

  it("never makes the folder inside the workspace, nor anywhere a relative path would land", async () => {
    const { call } = await server();
    const result = await call("plan_edits", byFile({ edits: EDITS, review: path.join(library, "out") }));
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/inside the workspace/);
    expect(fs.existsSync(path.join(library, "out"))).toBe(false);
    expect((await call("plan_edits", byFile({ edits: EDITS, review: "out" }))).text).toMatch(/Give an absolute folder for the review, not out/);
  });

  it("never makes the folder it records plans in inside the workspace", async () => {
    const inside = path.join(library, "Reviews");
    const { call } = await connect(library, { backupDir: backups, reviewsDir: inside, openUrl: async () => true });
    const result = await call("plan_edits", byFile({ edits: EDITS, review: out }));
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/is inside a workspace/)]);
    expect(fs.existsSync(inside)).toBe(false);
  });

  it("takes more than a form's 200 changes with review, up to 2,000", async () => {
    const { call } = await server();
    const many = (k: number) => Array.from({ length: k }, () => EDITS[0]);
    expect((await call("plan_edits", byFile({ edits: many(201) }))).text).toMatch(/At most 200 changes/);
    // Past the count with review: refused for what the edits say, not for how many there are.
    expect((await call("plan_edits", byFile({ edits: many(201), review: out }))).text).not.toMatch(/At most/);
    expect((await call("plan_edits", byFile({ edits: many(2001), review: out }))).isError).toBe(true);
  });

  it("shows the page through the client where it can open a URL, and not in the browser", async () => {
    const { call, asked } = await server({ elicitation: { url: {} } }, () => ({ action: "accept" }));
    const planned = await planReview(call);
    expect(planned.opened).toBe("client");
    expect(asked[0].params).toMatchObject({ mode: "url", url: planned.url });
    expect(opened).toEqual([]);
  });

  it("never says the person declined the page when their client did, and gives the URL instead", async () => {
    // As a client that declines a URL without showing it to anyone.
    const { call } = await server({ elicitation: { url: {} } }, () => ({ action: "decline" }));
    const planned = await planReview(call, { shown: false });
    expect(planned.opened).toBe("notOpened");
    expect((planned as unknown as { next: string }).next).toMatch(/give them `url`/);
    expect(JSON.stringify(planned)).not.toMatch(/declined/);
    expect(opened).toEqual([]);
  });
});

describe("the page", () => {
  it("serves every change in words, with the person's choices, and saves what they send", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);

    const page = await request(url);
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toMatch(/script-src 'nonce-/);
    const data = JSON.parse((await request(`${url}review.json`)).body);
    expect(data.files.map((f: { name: string }) => f.name)).toEqual(["Song", "Other"]);
    // What the person is told before a write, said by the page in its own language.
    expect(data.writing).toEqual({ to: [{ name: library, database: false, cloud: false }], cloud: false, database: false });
    expect(data.files[0].changes[0]).toMatchObject({ n: 1, kind: "line", before: "A tidy line", after: "A tidier line" });
    // Each change in its line's place among the slides around it, as they read.
    const first = data.files[0].runs[0];
    expect(first[0]).toMatchObject({ slideIndex: 0, group: "Verse", holds: true, entries: [{ n: 1 }, { text: "And another", boxIndex: 0 }] });
    // One slide either side, by default.
    expect(first.map((slide: { slideIndex: number }) => slide.slideIndex)).toEqual([0, 1]);
    expect(data.files[0].stray).toEqual([]);
    expect(data.choices).toEqual({ 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } });

    const saved = await put(url, { 2: { ticked: false, note: "Not this one,\nthe accent is right" } });
    expect(saved.status).toBe(200);
    expect(choicesOf(review).changes).toEqual({
      1: { ticked: true },
      2: { ticked: false, note: "Not this one, the accent is right" },
      3: { ticked: true },
    });
  });

  it("puts a save on disk, the file and then its folder, before it answers", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const handle = await fs.promises.open(path.join(review, "choices.json"), "r");
    const proto = Object.getPrototypeOf(handle) as { sync(): Promise<void> };
    await handle.close();
    const said: string[] = [];
    const sync = proto.sync;
    const synced = vi.spyOn(proto, "sync").mockImplementation(function (this: unknown) {
      said.push("sync");
      return sync.call(this);
    });
    const rename = fs.promises.rename;
    const renamed = vi.spyOn(fs.promises, "rename").mockImplementation((from, to) => {
      said.push(`rename ${path.basename(String(to))}`);
      return rename(from, to);
    });
    try {
      expect((await put(url, { 1: { ticked: false } })).status).toBe(200);
    } finally {
      synced.mockRestore();
      renamed.mockRestore();
    }
    const at = said.indexOf("rename choices.json");
    expect(said[at - 1]).toBe("sync");
    // The folder, but where Windows journals its entries and cannot open one.
    if (process.platform !== "win32") expect(said[at + 1]).toBe("sync");
  });

  it("loads the page, and keeps it shown, though the review's folder will not flush after the save", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call, { shown: false });
    const spy = noFlush((folder) => folder === review);
    try {
      expect((await request(`${url}review.json`)).status).toBe(200);
      expect((await put(url, { 1: { ticked: false } })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(choicesOf(review)).toMatchObject({ shown: expect.any(String), changes: { 1: { ticked: false } } });
  });

  it("keeps every choice a save does not name, so a second tab's save cannot undo the first's", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    await put(url, { 1: { ticked: false } });
    await put(url, { 2: { ticked: false, note: "From the other tab" } });
    expect(choicesOf(review).changes).toEqual({
      1: { ticked: false },
      2: { ticked: false, note: "From the other tab" },
      3: { ticked: true },
    });
    // Field by field: a note sent alone keeps the tick, and a tick sent alone keeps the note.
    await put(url, { 1: { note: "Why not" } });
    await put(url, { 2: { ticked: true } });
    expect(choicesOf(review).changes).toMatchObject({ 1: { ticked: false, note: "Why not" }, 2: { ticked: true, note: "From the other tab" } });
    await put(url, { 1: { note: "" } });
    expect(choicesOf(review).changes[1]).toEqual({ ticked: false });
    expect((await put(url, { 3: {} })).body).toBe("Nothing was sent for change 3.");
  });

  it("waits for another server saving the same review, and keeps what each unticked", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    // Another server mid-save: it read the choices before this one, holds the review's lock, and lands change 2 unticked before letting go.
    const read = choicesOf(review);
    const release = await heldElsewhere(review);
    // Long enough a wait that theirs always lands within it, however slow the machine.
    const { tries } = FOLDER_LOCK;
    FOLDER_LOCK.tries = 400;
    const theirs = setTimeout(() => {
      fs.writeFileSync(path.join(review, "choices.json"), JSON.stringify({ ...read, changes: { ...read.changes, 2: { ticked: false } } }));
      release();
    }, 100);
    try {
      expect((await put(url, { 1: { ticked: false } })).status).toBe(200);
    } finally {
      clearTimeout(theirs);
      release();
      FOLDER_LOCK.tries = tries;
    }
    // Read only once theirs landed: neither save put back the tick the other took off.
    expect(choicesOf(review).changes).toEqual({ 1: { ticked: false }, 2: { ticked: false }, 3: { ticked: true } });
  });

  it("says a choice was not saved while another server holds the review for more than a moment", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const release = await heldElsewhere(review);
    const { tries } = FOLDER_LOCK;
    FOLDER_LOCK.tries = 2;
    try {
      const refused = await put(url, { 1: { ticked: false } });
      expect([refused.status, refused.body]).toEqual([
        409,
        `Another server is saving this review (another Presenter Garage write holds it, process ${process.ppid} since 2026-12-21T09:00:00.000Z), so the review was not saved. Try again in a moment.`,
      ]);
      expect(choicesOf(review).changes[1]).toEqual({ ticked: true });
    } finally {
      release();
      FOLDER_LOCK.tries = tries;
    }
    expect((await put(url, { 1: { ticked: false } })).status).toBe(200);
    expect(choicesOf(review).changes[1]).toEqual({ ticked: false });
  });

  it("does not load where the lock folder can make no lock, saying how to put it right, and changes no choice", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call, { shown: false });
    const before = fs.readFileSync(path.join(review, "choices.json"));
    // No hard link made in the lock folder: what one on a disk without them, exFAT say, gives.
    const link = fs.promises.link;
    const spy = vi.spyOn(fs.promises, "link").mockImplementation((from, to) =>
      String(to).startsWith(lockFolder()) ? Promise.reject(Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" })) : link(from, to)
    );
    let refused;
    try {
      refused = await request(`${url}review.json`);
    } finally {
      spy.mockRestore();
    }
    expect([refused.status, refused.body]).toEqual([
      409,
      `The review's lock could not be taken in ${lockFolder()} (EPERM), so the review was not saved. ${lockFolderNeeds()}`,
    ]);
    expect(lockFolderNeeds()).toContain(`delete ${lockFolder()} so it is made again; then try again.`);
    expect(fs.readFileSync(path.join(review, "choices.json"))).toEqual(before);
    // Once a lock can be made there, the page loads and records it was shown.
    expect((await request(`${url}review.json`)).status).toBe(200);
    expect(choicesOf(review).shown).toEqual(expect.any(String));
  });

  it("saves no choice once an apply has saved itself as pending: that apply writes the set it read", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    fs.writeFileSync(path.join(review, "runs.json"), JSON.stringify([{ at: "2026-12-21T09:00:01.000Z", pending: true, written: [], files: [] }]));
    const refused = await put(url, { 1: { ticked: false } });
    expect([refused.status, refused.body]).toEqual([409, "An apply of this review is under way, or one stopped before saving its outcome, so this choice was not saved."]);
    expect(choicesOf(review).changes[1]).toEqual({ ticked: true });
  });

  it("answers only at 127.0.0.1, only with the review's token, and saves only JSON from itself", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const { port } = new URL(url);
    expect((await request(url, { headers: { Host: `evil.example:${port}` } })).status).toBe(403);
    expect((await request(url.replace(/\/r\/[\w-]+\//, "/r/guessed/"))).status).toBe(404);
    expect((await put(url, { 1: { ticked: false } }, { Origin: "https://evil.example" })).status).toBe(403);
    const form = await request(`${url}choices`, { method: "PUT", headers: { "Content-Type": "text/plain" }, body: "{}" });
    expect(form.status).toBe(415);
    expect((await request(url, { headers: { Host: `localhost:${port}` } })).status).toBe(403);
    expect((await put(url, { 1: { ticked: false } }, { Origin: "null" })).status).toBe(403);
    const snapshot = await request(`${url}snapshot`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}" });
    expect(snapshot.status).toBe(403);
    const unknown = await put(url, { 9: { ticked: false } });
    expect([unknown.status, unknown.body]).toEqual([409, "The plan has no change 9."]);
    const vague = await put(url, { 1: { ticked: "yes" } });
    expect([vague.status, vague.body]).toEqual([409, "Change 1 is neither ticked nor unticked."]);
    expect(choicesOf(review).changes[1]).toEqual({ ticked: true });
  });
});

describe("the read-only snapshot", () => {
  it("names a folder of .pro files by its path on the page, and by its last segment alone in the snapshot", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const served = JSON.parse((await request(`${url}review.json`)).body);
    expect(served.writing.to).toEqual([{ name: library, database: false, cloud: false }]);
    const html = fs.readFileSync(path.join(review, "review.html"), "utf8");
    const embedded = JSON.parse(html.match(/<script type="application\/json" id="data">(.*?)<\/script>/s)![1]).review;
    expect(embedded.writing.to).toEqual([{ name: "ProPresenter", database: false, cloud: false }]);
    expect(html).not.toContain(dir);
  });

  it("is written at plan time, after every apply, and when asked for, holding the choices and notes as they stand", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const file = path.join(review, "review.html");
    const embedded = () => {
      const html = fs.readFileSync(file, "utf8");
      return JSON.parse(html.match(/<script type="application\/json" id="data">(.*?)<\/script>/s)![1]).review;
    };
    expect(embedded().choices[1]).toEqual({ ticked: true });

    // Written again as soon as the choices are saved. A note can hold anything a person types, a closing script tag included.
    await put(url, { 1: { ticked: false, note: "Not </script> this" } });
    expect(fs.readFileSync(file, "utf8")).not.toContain("Not </script>");
    expect(embedded().choices[1]).toEqual({ ticked: false, note: "Not </script> this" });

    // And when the page asks for it.
    fs.rmSync(file);
    const copied = await request(`${url}snapshot`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect([copied.status, JSON.parse(copied.body).file]).toEqual([200, file]);
    expect(embedded().choices[1]).toEqual({ ticked: false, note: "Not </script> this" });

    // And when the page shows the review again.
    fs.rmSync(file);
    expect((await request(`${url}review.json`)).status).toBe(200);
    expect(embedded().choices[1]).toEqual({ ticked: false, note: "Not </script> this" });

    await put(url, { 1: { ticked: true } });
    expect(embedded().choices[1]).toEqual({ ticked: true, note: "Not </script> this" });

    await call("apply_edits", { review });
    expect(embedded().written).toEqual([1, 2, 3]);
    expect(embedded().runs).toHaveLength(1);
  });

  it("is saved from the page only, as the choices are", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const before = fs.readFileSync(path.join(review, "review.html"));
    const post = (headers: Record<string, string>) => request(`${url}snapshot`, { method: "POST", headers, body: "{}" });
    expect((await post({ "Content-Type": "application/json", Origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ "Content-Type": "text/plain" })).status).toBe(415);
    expect(fs.readFileSync(path.join(review, "review.html"))).toEqual(before);
  });

  it("is written only into a review this server made, as planned", async () => {
    const { call } = await server();
    const elsewhere = path.join(dir, "not-a-review");
    fs.mkdirSync(elsewhere);
    expect((await call("open_review", { folder: elsewhere })).text).toMatch(/is not a review folder/);
    expect(fs.existsSync(path.join(elsewhere, "review.html"))).toBe(false);

    const { review } = await planReview(call);
    const planFile = path.join(review, "plan.json");
    fs.writeFileSync(planFile, fs.readFileSync(planFile, "utf8").replace("A tidier line", "Something nobody saw"));
    fs.rmSync(path.join(review, "review.html"));
    expect((await call("open_review", { folder: review })).text).toMatch(/is not a plan this server wrote into this folder/);
    expect(fs.existsSync(path.join(review, "review.html"))).toBe(false);
  });

  it("holds the page's script and style, each with the server's nonce, served and as a snapshot", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const served = await request(url);
    const nonce = served.headers["content-security-policy"]!.toString().match(/'nonce-([^']+)'/)![1];
    for (const [html, expected] of [
      [served.body, nonce],
      [fs.readFileSync(path.join(review, "review.html"), "utf8"), ""],
    ]) {
      expect(html).not.toContain("__presenter_garage_nonce__");
      const [script] = [...html.matchAll(/<script nonce="[^"]*" type="module">(.*?)<\/script>/gs)].map((m) => m[1]);
      expect(script).toContain("createRoot");
      // Every element the browser runs or styles from carries the nonce the policy names, outside the code,
      // which holds a `<script>` of React's own in a string; the data block is not run.
      const tags = [...html.replace(script, "").matchAll(/<(script|style)\b([^>]*)>/g)].filter(([, , attributes]) => !attributes.includes("application/json"));
      expect(tags.map(([, tag]) => tag)).toEqual(["script", "style", "script"]);
      for (const [, , attributes] of tags) expect(attributes).toContain(`nonce="${expected}"`);
      expect(() => new Function(script)).not.toThrow();
    }
  });
});

describe("reading and applying a review", () => {
  it("writes nothing while another server holds the review past a moment, reading the choices only under its lock", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const { call } = await server();
    const { review } = await planReview(call);
    const release = await heldElsewhere(review);
    try {
      const result = await call("apply_edits", { review });
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`Another server is saving this review (another Presenter Garage write holds it, process ${process.ppid} since 2026-12-21T09:00:00.000Z), so nothing was written.`);
    } finally {
      release();
    }
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([]);
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
  });

  it.skipIf(process.platform === "win32")("writes nothing when the record that an apply is under way cannot be flushed, and takes that record back", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const { call } = await server();
    const { review } = await planReview(call);
    const runs = fs.readFileSync(path.join(review, "runs.json"), "utf8");
    const spy = noFlush((folder) => folder === review);
    let result;
    try {
      result = await call("apply_edits", { review });
    } finally {
      spy.mockRestore();
    }
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      `The disk of the review folder ${review} could not flush the record that an apply is under way (EIO), so nothing was written. Plan again with \`review\` set to a folder on a local disk.`
    );
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
    expect(fs.readFileSync(path.join(review, "runs.json"), "utf8")).toBe(runs);
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
    // Once the disk flushes again, the review applies as if nothing had happened.
    expect((await call("apply_edits", { review })).json()).toMatchObject({ files: [{ path: rel(song), written: true }, { path: rel(other), written: true }] });
  });

  it.skipIf(process.platform === "win32")("leaves the review closed when that record can neither be flushed nor taken back, nothing written", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const { call } = await server();
    const { review } = await planReview(call);
    const spy = noFlush((folder) => folder === review);
    // The pending run renamed into place, and putting the old one back failing.
    const rename = fs.promises.rename;
    let renames = 0;
    const renamed = vi.spyOn(fs.promises, "rename").mockImplementation((from, to) =>
      path.basename(String(to)) === "runs.json" && ++renames === 2 ? Promise.reject(Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" })) : rename(from, to)
    );
    let result;
    try {
      result = await call("apply_edits", { review });
    } finally {
      spy.mockRestore();
      renamed.mockRestore();
    }
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "so nothing was written, though that record could not be taken back, so the review now reads as an apply whose outcome is unknown. Plan again with `review` set to a folder on a local disk."
    );
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([expect.objectContaining({ pending: true })]);
    // The safe way round: nothing more is applied from it.
    expect((await call("apply_edits", { review })).text).toMatch(/An earlier apply of this review never saved its outcome, so this one wrote nothing\./);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
  });

  it("reads the notes back with the change each is on, and whether it was left ticked", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    await put(url, { 1: { ticked: false, note: "Keep the old spelling" }, 3: { ticked: true, note: "And slide 7 too" } });
    const read = (await call("read_review", { folder: review })).json();
    expect(read).toMatchObject({ changes: { lines: 3, structural: 0 }, chosen: 2, written: 0, needNewPlan: 0, page: { offset: 0, shown: 2, total: 2 } });
    expect(read.notes).toEqual([
      // With the box and line it is at, which a new plan names it by.
      { n: 1, path: "Libraries/Default/Song.pro", slideIndex: 0, boxIndex: 0, lineIndex: 0, before: "A tidy line", after: "A tidier line", ticked: false, note: "Keep the old spelling" },
      expect.objectContaining({ n: 3, path: "Libraries/Default/Other.pro", ticked: true, note: "And slide 7 too" }),
    ]);
  });

  it("asks the person once to confirm the chosen set, writes only that, backs up first, and never writes it twice", async () => {
    const original = fs.readFileSync(song);
    const { call, asked } = await server({ elicitation: { form: {} } });
    const { review, url } = await planReview(call);
    await put(url, { 2: { ticked: false, note: "Leave it" } });

    const result = (await call("apply_edits", { review })).json();
    expect(asked).toHaveLength(1);
    const { message, requestedSchema } = asked[0].params as { message: string; requestedSchema: { properties: object } };
    // What it writes into first, then the chosen set counted as the page counts it.
    expect(message.startsWith(`Updating a folder of .pro files:\n${library}\n2 of 3 changes in 2 of 2 presentations in Default: Song and Other\n\n`)).toBe(true);
    expect(message).toContain("A backup is made before anything changes.");
    expect(requestedSchema.properties).toEqual({});
    expect(result).toMatchObject({ answer: "accept", files: [{ written: true }, { written: true }] });
    expect(result.notes).toEqual([expect.objectContaining({ n: 2, note: "Leave it", ticked: false })]);
    expect(lines(song)[0][0]).toBe("A tidier line");
    expect(lines(song)[6][0]).not.toBe("Que ton nom");
    expect(lines(other)[0][0]).toBe("Another tidier line");
    expect(result.root).toBe(library);
    const backup = result.files.find((f: { path: string }) => path.join(library, f.path) === song).backup;
    expect(fs.readFileSync(backup)).toEqual(original);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))[0].written).toEqual([1, 3]);

    // Again: what was written is not written twice, and what stays unticked stays unwritten.
    // Nor can the change left unticked in a presentation since written: its file has moved on, and needs a new plan.
    await put(url, { 2: { ticked: true } });
    const again = (await call("apply_edits", { review })).json();
    expect(again).toMatchObject({ answer: "nothingChosen" });
    expect(again).not.toHaveProperty("files");
    expect(asked).toHaveLength(1);
    const read = (await call("read_review", { folder: review })).json();
    expect(read).toMatchObject({ needNewPlan: 1, lastApply: { written: 2 } });
    // Which ones, with `out`: everything the review holds, in a file beside nothing of the workspace's.
    const whole = (await call("read_review", { folder: review, out })).json();
    const file = JSON.parse(fs.readFileSync(whole.file, "utf8"));
    expect(file.needNewPlan).toEqual([expect.objectContaining({ n: 2, path: "Libraries/Default/Song.pro", boxIndex: expect.any(Number), lineIndex: expect.any(Number), after: "Que ton nom" })]);
    expect(file.runs).toHaveLength(1);
    expect(whole).toMatchObject({ counts: { needNewPlan: 1, runs: 1, notes: 1 } });
    expect(whole).not.toHaveProperty("notes");
    expect(JSON.parse((await request(`${url}review.json`)).body).needNewPlan).toEqual([2]);
  });

  it("applies nothing from a review whose page nobody has opened", async () => {
    const before = fs.readFileSync(song);
    const { call } = await server();
    const { review } = await planReview(call, { shown: false });
    const result = await call("apply_edits", { review });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/has not opened this review's page yet/)]);
    expect(fs.readFileSync(song)).toEqual(before);
  });

  it("refuses a review's files copied into another folder", async () => {
    const { call } = await server();
    const { review } = await planReview(call);
    const copy = path.join(dir, "copy");
    fs.cpSync(review, copy, { recursive: true });
    const result = await call("apply_edits", { review: copy });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/not a plan this server wrote into this folder/)]);
    expect((await call("apply_edits", { review: "out/review" })).text).toMatch(/Give an absolute folder for the review/);
  });

  // 14, the last before a ProPresenter 22 entry's arrangement was written as ProPresenter 22 writes it, whose server would write it otherwise; and 16, as a later server's plan reaches this one, as this one's reaches a server of 14.
  it.each([14, 16])("refuses a plan made by another version of the server, %i, its hash recorded as this one records it", async (version) => {
    const before = fs.readFileSync(song);
    const { call } = await server();
    const { review } = await planReview(call);
    const planFile = path.join(review, "plan.json");
    expect(JSON.parse(fs.readFileSync(planFile, "utf8")).version).toBe(15);
    const older = JSON.stringify({ ...JSON.parse(fs.readFileSync(planFile, "utf8")), version }, null, 1);
    fs.writeFileSync(planFile, older);
    const hash = createHash("sha256").update(older).digest("hex");
    fs.writeFileSync(path.join(reviewsDir, hash), JSON.stringify({ folder: fs.realpathSync(review) }));
    const choicesFile = path.join(review, "choices.json");
    fs.writeFileSync(choicesFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(choicesFile, "utf8")), plan: hash }));
    const result = await call("apply_edits", { review });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/made by another version of this server/)]);
    expect(fs.readFileSync(song)).toEqual(before);
  });

  it("writes nothing when the choices change while the confirmation is open", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    let url = "";
    // The person unticks a change on the page, and only then accepts the question asked before it.
    const { call } = await server({ elicitation: { form: {} } }, async () => {
      expect((await put(url, { 3: { ticked: false } })).status).toBe(200);
      return { action: "accept", content: {} };
    });
    const planned = await planReview(call);
    url = planned.url;
    const result = await call("apply_edits", { review: planned.review });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/changed while the confirmation was open/)]);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
  });

  it("writes nothing when the person declines", async () => {
    const before = fs.readFileSync(song);
    const { call } = await server({ elicitation: { form: {} } }, () => ({ action: "decline" }));
    const { review } = await planReview(call);
    expect((await call("apply_edits", { review })).json()).toEqual({ answer: "decline", next: expect.any(String) });
    expect(fs.readFileSync(song)).toEqual(before);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([]);
  });

  it("writes nothing when the confirmation fails rather than being answered", async () => {
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const { call } = await server({ elicitation: { form: {} } }, () => {
      throw new Error("the client closed the question");
    });
    const { review } = await planReview(call);
    const result = await call("apply_edits", { review });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/No answer came back from the confirmation \(.*the client closed the question.*\), so nothing was written/)]);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
    // Refused before the run was saved as pending, and its lock released: the review applies as it was.
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([]);
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
  });

  it("refuses a second apply of one review while the first waits on its confirmation", async () => {
    let review = "";
    let second: Promise<{ isError?: boolean; text: string }> | undefined;
    let call: Awaited<ReturnType<typeof server>>["call"];
    // While the person is asked about the first, the model applies the same review again.
    ({ call } = await server({ elicitation: { form: {} } }, async () => {
      if (!second) {
        second = call("apply_edits", { review });
        await second;
      }
      return { action: "accept", content: {} };
    }));
    review = (await planReview(call)).review;
    const first = (await call("apply_edits", { review })).json();
    expect(first).toMatchObject({ answer: "accept", files: [{ written: true }, { written: true }] });
    const refused = await second!;
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/Another apply of this review is under way, or one stopped before it finished, so nothing was written/)]);
    // Released once over: the lock is gone with it.
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([expect.objectContaining({ written: [1, 2, 3] })]);
  });

  it("closes a review whose apply wrote but could not save its outcome, saying so on its page", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    await put(url, { 3: { ticked: false } });
    outcome.fails = true;
    const result = (await call("apply_edits", { review })).json();
    expect(result).toMatchObject({ answer: "notAsked", files: [{ path: rel(song), written: true }, { path: rel(other), written: false }] });
    expect(result.unrecorded).toMatch(/no space left on the disk.*nothing more can be applied from it/);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([expect.objectContaining({ pending: true, written: [] })]);
    // The snapshot, written once the apply is over, says it as not saved rather than under way.
    expect(fs.readFileSync(path.join(review, "review.html"), "utf8")).toContain('"pending":"unsaved"');

    // Saved again, nothing more is written from it: what the lost run wrote is unknown.
    outcome.fails = false;
    const before = fs.readFileSync(other);
    await put(url, { 3: { ticked: true } });
    const again = await call("apply_edits", { review });
    expect([again.isError, again.text]).toEqual([
      true,
      expect.stringMatching(/An earlier apply of this review never saved its outcome, so this one wrote nothing\. That apply may have written some of its presentations/),
    ]);
    expect(fs.readFileSync(other)).toEqual(before);
    expect(JSON.parse((await request(`${url}review.json`)).body).runs).toEqual([expect.objectContaining({ pending: "unsaved" })]);
    // Said as unknown, with none of the placeholder counts the pending run was saved with.
    expect((await call("read_review", { folder: review })).json().lastApply).toEqual({
      at: expect.any(String),
      outcome: "unknown",
      next: expect.stringMatching(/nothing more is applied from this review\. It may have written some of its presentations: look at them before making a new plan/),
    });
    // And so in the whole review, with `out`.
    const whole = (await call("read_review", { folder: review, out })).json();
    expect(JSON.parse(fs.readFileSync(whole.file, "utf8")).runs).toEqual([{ at: expect.any(String), outcome: "unknown", next: expect.any(String) }]);
  });

  it("refuses an apply while the review's lock is held, by another server or one that stopped, and writes nothing", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    fs.writeFileSync(path.join(review, ".apply.lock"), "4242 2026-12-19T09:00:00.000Z\n");
    const refused = await call("apply_edits", { review });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringMatching(
        /An apply of this review may be under way in another server: its lock was taken at 2026-12-19T09:00:00\.000Z by process 4242\. Nothing was written\. If none is running, make a new plan/
      ),
    ]);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);
    expect(JSON.parse(fs.readFileSync(path.join(review, "runs.json"), "utf8"))).toEqual([]);
    // Another server's lock is left as it is.
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(true);

    // That server's run, pending, is said as possibly under way there, with its lock, not as lost.
    fs.writeFileSync(path.join(review, "runs.json"), JSON.stringify([{ at: "2026-12-19T09:00:01.000Z", pending: true, written: [], files: [] }]));
    expect((await call("read_review", { folder: review })).json().lastApply).toEqual({
      at: "2026-12-19T09:00:01.000Z",
      outcome: "under way elsewhere",
      lock: { pid: 4242, at: "2026-12-19T09:00:00.000Z" },
      next: expect.stringMatching(/may be under way in another server.*process 4242\.(?!.*Nothing was written).*if none is running, make a new plan/),
    });
    expect(JSON.parse((await request(`${url}review.json`)).body).runs).toEqual([
      expect.objectContaining({ pending: "elsewhere", lock: { pid: 4242, at: "2026-12-19T09:00:00.000Z" } }),
    ]);
    // A lock whose words cannot be read still refuses, its holder said as unknown rather than as what it holds.
    fs.writeFileSync(path.join(review, ".apply.lock"), "\n");
    const unread = await call("apply_edits", { review });
    expect([unread.isError, unread.text]).toEqual([true, expect.stringMatching(/its lock was taken at an unknown time by process unknown\. Nothing was written/)]);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);

    // Its lock gone, the same run's outcome is unknown.
    fs.rmSync(path.join(review, ".apply.lock"));
    expect((await call("read_review", { folder: review })).json().lastApply).toMatchObject({ outcome: "unknown" });
  });

  // Windows makes a link to a folder only with a right most accounts lack.
  it.skipIf(process.platform === "win32")("refuses to hold a review whose folder is now reached through a link, and leaves no lock in it", async () => {
    const { call } = await server();
    const { review } = await planReview(call);
    const link = `${review}-link`;
    fs.symlinkSync(review, link, "dir");
    await expect(claimApply(link)).rejects.toThrow(`${link} has moved, so nothing was written.`);
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
    // Nothing of the refused claim is left behind: the folder by its own name is held, and released, at once.
    const release = await claimApply(review);
    await release();
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
  });

  it("takes away a lock it made but could not write, so the review is not closed by it", async () => {
    const { call } = await server();
    const { review } = await planReview(call);
    const before = [fs.readFileSync(song), fs.readFileSync(other)];
    const open = fs.promises.open;
    const spy = vi.spyOn(fs.promises, "open").mockImplementationOnce(async (...args: Parameters<typeof open>) => {
      const handle = await open(...args);
      handle.writeFile = async () => {
        throw Object.assign(new Error("no space left on the disk"), { code: "ENOSPC" });
      };
      return handle;
    });
    let failed;
    try {
      failed = await call("apply_edits", { review });
    } finally {
      spy.mockRestore();
    }
    expect([failed.isError, failed.text]).toEqual([true, expect.stringMatching(/no space left on the disk/)]);
    expect(fs.existsSync(path.join(review, ".apply.lock"))).toBe(false);
    expect([fs.readFileSync(song), fs.readFileSync(other)]).toEqual(before);

    expect((await call("apply_edits", { review })).json()).toMatchObject({ files: [{ written: true }, { written: true }] });
  });

  it("takes the saved choices as the person's where the client cannot ask", async () => {
    const { call } = await server();
    const { review, url } = await planReview(call);
    await put(url, { 3: { ticked: false } });
    const result = (await call("apply_edits", { review })).json();
    expect(result).toMatchObject({
      answer: "notAsked",
      files: [
        { path: rel(song), written: true, lines: 2 },
        { path: rel(other), written: false, reason: "unchanged" },
      ],
    });
    expect(lines(song)[0][0]).toBe("A tidier line");
    expect(lines(other)[0][0]).toBe("A tidy line");
    // Read back later, each refusal is said to the model as the apply said it, though the page says its own.
    const refused = result.files.find((f: { path: string }) => path.join(library, f.path) === other);
    const read = (await call("read_review", { folder: review })).json();
    expect(read.lastApply.files).toContainEqual(expect.objectContaining({ name: "Other", reason: "unchanged", detail: refused.detail }));
    expect(refused.detail).toMatch(/^nothing was selected in this file/);
  });

  it("asks to confirm the chosen set in the plan's language", async () => {
    const { call, asked } = await server({ elicitation: { form: {} } }, () => ({ action: "decline" }));
    const { review } = await planReview(call, { lang: "fr" });
    await call("apply_edits", { review });
    const { message } = asked[0].params as { message: string };
    expect(message).toContain(
      `Mise à jour d'un dossier de fichiers .pro\u202f:\n${library}\n3 sur 3 modifications dans 2 sur 2 présentations dans Default\u202f: Song et Other\n\n`
    );
    expect(message).toContain("Une sauvegarde est faite avant toute modification.");
  });

  it("skips a presentation changed since the plan, and writes the rest", async () => {
    const { call } = await server();
    const { review } = await planReview(call);
    fs.writeFileSync(other, syntheticTextPresentation("Other, edited"));
    const result = (await call("apply_edits", { review })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: rel(song), written: true }),
      expect.objectContaining({ path: rel(other), written: false, reason: "stale" }),
    ]);
    expect(lines(song)[0][0]).toBe("A tidier line");
  });

  it("refuses a plan changed since it was made, or choices about another plan, writing nothing", async () => {
    const before = fs.readFileSync(song);
    const { call } = await server();
    const { review, url } = await planReview(call);
    const planFile = path.join(review, "plan.json");
    const plan = fs.readFileSync(planFile, "utf8");
    fs.writeFileSync(planFile, plan.replace("A tidier line", "Something nobody saw"));
    const changed = await call("apply_edits", { review });
    expect([changed.isError, changed.text]).toEqual([true, expect.stringMatching(/is not a plan this server wrote/)]);
    expect((await request(`${url}review.json`)).status).toBe(409);

    fs.writeFileSync(planFile, plan);
    const choices = path.join(review, "choices.json");
    fs.writeFileSync(choices, JSON.stringify({ ...choicesOf(review), plan: "0".repeat(64) }));
    const elsewhere = await call("apply_edits", { review });
    expect([elsewhere.isError, elsewhere.text]).toEqual([true, expect.stringMatching(/not about the plan beside it/)]);
    expect(fs.readFileSync(song)).toEqual(before);
  });

  it("refuses a review made in another workspace", async () => {
    const { call } = await server();
    const { review } = await planReview(call);
    const elsewhere = path.join(dir, "Elsewhere");
    fs.mkdirSync(path.join(elsewhere, "Libraries", "Default"), { recursive: true });
    const second = await server({}, undefined, elsewhere);
    const result = await second.call("apply_edits", { review });
    expect([result.isError, result.text]).toEqual([true, expect.stringMatching(/This plan was made in .*nothing was written/)]);
  });

  it("opens a review again from another server, as after a restart, with the choices as left", async () => {
    const first = await server();
    const { review, url } = await planReview(first.call);
    await put(url, { 1: { ticked: false, note: "Later" } });
    const second = await server();
    const reopened = (await second.call("open_review", { folder: review })).json();
    expect(reopened).toEqual({ url: expect.any(String), opened: "browser", next: expect.any(String), changes: 3, chosen: 2, written: 0, notes: 1 });
    expect(reopened.url).not.toBe(url);
    const data = JSON.parse((await request(`${reopened.url}review.json`)).body);
    expect(data.choices[1]).toEqual({ ticked: false, note: "Later" });
  });

  it("asks for either a planId or a review, not both", async () => {
    const { call } = await server();
    expect((await call("apply_edits", {})).text).toBe("Give either planId or review.");
    expect((await call("apply_edits", { planId: "x", review: "/y" })).text).toBe("Give either planId or review.");
  });
});

describe.skipIf(!sqlite)("a review of a ProPresenter 22 Cloud workspace", () => {
  it("keeps the document's id through plan.json, warns on the page that it is Cloud, and writes into the workspace", async () => {
    const root = createWritableWorkspace(path.join(dir, "cloud"), { cloud: true });
    fs.writeFileSync(path.join(root, "imprint.cloud"), "{}");
    putPresentation(root, "Song", presentationRoot(), { lastShared: "synced" });
    const { call } = await server({}, undefined, root);
    const edits = [{ path: "Libraries/Default/Song.pro", boxIndex: 6, lineIndex: 0, text: "Que ton nom" }];
    const { review, url } = await planReview(call, { edits });
    const data = JSON.parse((await request(`${url}review.json`)).body);
    // Named as ProPresenter names it, never by its folder.
    expect(data.writing).toEqual({ to: [{ name: "Church", database: true, cloud: true }], cloud: true, database: true });
    const result = (await call("apply_edits", { review })).json();
    expect(result).toMatchObject({ answer: "notAsked", files: [{ written: true, lines: 1 }] });
    const read = (await call("read_presentation", { path: "Libraries/Default/Song.pro" })).json();
    expect(read.slides[6].textBoxes[0].lines[0]).toBe("Que ton nom");
  });
});

describe("opening the page in the browser", () => {
  it("opens nothing but this server's own page", async () => {
    expect(await openInBrowser("https://example.com/")).toBe(false);
    expect(await openInBrowser("http://127.0.0.1:1/r/x/; rm -rf ~")).toBe(false);
  });
});
