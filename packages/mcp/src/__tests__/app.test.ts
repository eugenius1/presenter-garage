import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ElicitRequestSchema, ListRootsRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { HASH_HEADER, SERVED_ELEMENT } from "@presenter-garage/core/lib/served";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { appHost } from "../app-server";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { showPage } from "../show-page";
import { callTool, connect } from "./connect";

/**
 * The web app served read-only: docs/design/mcp-served-app.md. Each test
 * has its own workspace, and a second one to switch to.
 */

let dir: string;
let library: string;
let second: string;
let song: string;
/** Every URL the server opened in "the browser". */
let opened: string[];
const clients: { close(): Promise<void> }[] = [];

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-app-")));
  library = path.join(dir, "ProPresenter");
  second = path.join(dir, "Second");
  for (const root of [library, second]) fs.mkdirSync(path.join(root, "Libraries", "Default"), { recursive: true });
  song = path.join(library, "Libraries", "Default", "Song.pro");
  fs.writeFileSync(song, syntheticTextPresentation("Song"));
  fs.writeFileSync(path.join(second, "Libraries", "Default", "Second.pro"), syntheticTextPresentation("Second"));
  // Beside the workspace, never listed by it.
  fs.writeFileSync(path.join(dir, "secret.txt"), "not the page's business");
  opened = [];
});

afterAll(async () => {
  for (const client of clients) await client.close();
});

/** A server on the workspace, whose client has `capabilities` and approves whatever it is asked. */
async function server(capabilities: ClientCapabilities = {}, options: { workspaceReadOnly?: boolean } = {}) {
  const asked: ElicitRequest[] = [];
  const accept = (request: ElicitRequest): ElicitResult =>
    request.params.mode === "url" ? { action: "accept" } : { action: "accept", content: {} };
  const { client, call } = await connect(
    library,
    { backupDir: path.join(dir, "Backups"), openUrl: async (url) => (opened.push(url), true), ...options },
    capabilities,
    (c) =>
      capabilities.elicitation &&
      c.setRequestHandler(ElicitRequestSchema, (request) => {
        asked.push(request);
        return accept(request);
      })
  );
  clients.push(client);
  return { call, asked };
}

/** Open the app, answering its URL. */
async function openApp(call: Awaited<ReturnType<typeof server>>["call"]) {
  const result = await call("open_app");
  expect(result.isError, result.text).toBe(false);
  return result.json() as { url: string; workspace: string; opened: string; next: string };
}

/** A request to the app's server, with any `Host` and headers a test wants; the body as bytes. */
function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const { hostname, port, pathname } = new URL(url);
  return new Promise<{ status: number; bytes: Buffer; text: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, method: init.method ?? "GET", headers: init.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode!, bytes, text: bytes.toString("utf8"), headers: res.headers });
      });
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

/** A bridge call, as `httpBridge()` makes it. */
const callBridge = (url: string, name: string, args: unknown[] = [], headers: Record<string, string> = {}) =>
  request(`${url}call/${name}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(args) });

/** Every file under `root` with its bytes, to tell that nothing was written. */
function tree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(root, file)] = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  }
  return files;
}

describe("open_app", () => {
  it("opens the app in the browser on the workspace open, whether the server may change it or not", async () => {
    for (const workspaceReadOnly of [false, true]) {
      opened = [];
      const { call } = await server({}, { workspaceReadOnly });
      const app = await openApp(call);
      expect(app).toMatchObject({ workspace: library, opened: "browser" });
      expect(app.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a\/[\w-]+\/$/);
      expect(opened).toEqual([app.url]);
      expect(app.next).toContain(workspaceReadOnly ? "never changes the workspace" : "plan it for review");
    }
  });

  it("asks the client to open it, where the client can open a URL", async () => {
    const { call, asked } = await server({ elicitation: { url: {} } });
    const app = await openApp(call);
    expect(app.opened).toBe("client");
    expect(asked).toHaveLength(1);
    expect(asked[0].params).toMatchObject({ mode: "url", url: app.url });
    expect(opened).toEqual([]);
  });

  it("opens it in the browser when the client says it can open a URL and then cannot", async () => {
    const { client, call } = await connect(library, { openUrl: async (url) => (opened.push(url), true) }, { elicitation: { url: {} } }, (c) =>
      c.setRequestHandler(ElicitRequestSchema, () => {
        throw new Error("No browser here.");
      })
    );
    clients.push(client);
    const app = await openApp(call);
    expect(app.opened).toBe("browser");
    expect(opened).toEqual([app.url]);
  });

  it("answers the workspace the page opens, one switch_workspace opened while the person was asked included", async () => {
    const { client, call } = await connect(library, { openUrl: async () => true }, { elicitation: { url: {}, form: {} } }, (c) =>
      c.setRequestHandler(ElicitRequestSchema, async (request) => {
        if (request.params.mode !== "url") return { action: "accept", content: {} };
        expect((await callTool(c, "switch_workspace", { path: second })).json()).toMatchObject({ answer: "accept" });
        return { action: "accept" };
      })
    );
    clients.push(client);
    const app = await openApp(call);
    expect(app).toMatchObject({ workspace: second, opened: "client" });
    expect(JSON.parse((await callBridge(app.url, "pickFolder")).text).root).toBe(second);
  });

  it("still answers where the page is when the workspace closes while the person is asked", async () => {
    let roots = [library];
    const { client, call } = await connect(
      { problem: "No ProPresenter workspace was found." },
      { openUrl: async () => true },
      { elicitation: { url: {} }, roots: { listChanged: true } },
      (c) => {
        c.setRequestHandler(ListRootsRequestSchema, () => ({ roots: roots.map((dir) => ({ uri: pathToFileURL(dir).href })) }));
        c.setRequestHandler(ElicitRequestSchema, async () => {
          // The client drops its roots, and with them the only workspace there was.
          roots = [];
          await c.sendRootsListChanged();
          await vi.waitFor(async () => expect((await callTool(c, "read_workspace")).isError).toBe(true));
          return { action: "accept" };
        });
      }
    );
    clients.push(client);
    const app = await openApp(call);
    expect(app).not.toHaveProperty("workspace");
    expect(app).toMatchObject({ opened: "client", warning: "No workspace is open now: the page reads nothing until one is." });
    expect(app.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a\/[\w-]+\/$/);
  });

  it("opens nothing for a client that gave up while the page was made ready", async () => {
    const quit = new AbortController();
    quit.abort();
    const noUrls = { server: { getClientCapabilities: () => ({}) } } as unknown as McpServer;
    await expect(showPage(noUrls, "http://127.0.0.1:1/a/t/", "Open it.", async (url) => (opened.push(url), true), quit.signal)).rejects.toThrow();
    expect(opened).toEqual([]);
  });

  it("serves the same URL each time, and is refused with no workspace open", async () => {
    const { call } = await server();
    expect((await openApp(call)).url).toBe((await openApp(call)).url);
    const { call: none } = await connect({ problem: "No ProPresenter workspace was found." }, { openUrl: async () => true });
    const refused = await none("open_app");
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("No ProPresenter workspace was found.");
  });
});

describe("the page", () => {
  it("is the web app, told it is served and where, its scripts and styles let in by a nonce of the server's", async () => {
    const { call } = await server();
    const { url } = await openApp(call);
    const page = await request(url);
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    const csp = page.headers["content-security-policy"] as string;
    const nonce = csp.match(/script-src 'nonce-([^']+)'/)![1];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain(`style-src 'nonce-${nonce}'`);
    expect(page.text).not.toContain("__presenter_garage_nonce__");
    expect(page.text).toContain("<title>Presenter Garage</title>");
    const marked = page.text.match(new RegExp(`<script type="application/json" id="${SERVED_ELEMENT}">(.*?)</script>`))![1];
    expect(JSON.parse(marked)).toEqual({ base: new URL(url).pathname });
    // Every script and style but the data carries the nonce; the favicon, which would be a second file, is gone.
    const tags = [...page.text.replace(/<script nonce="[^"]*" type="module">[\s\S]*?<\/script>/, "<script nonce=\"" + nonce + "\" type=\"module\">").matchAll(/<(script|style)\b([^>]*)>/g)];
    for (const [, , attributes] of tags.filter(([, , a]) => !a.includes("application/json"))) expect(attributes).toContain(`nonce="${nonce}"`);
    expect(page.text).not.toContain('rel="icon"');
    // A tool's own path is the app too: it routes by the path.
    expect((await request(`${url}presentations`)).status).toBe(200);
  });

  it("answers only at 127.0.0.1, and only with the app's token", async () => {
    const { call } = await server();
    const { url } = await openApp(call);
    const { port } = new URL(url);
    expect((await request(url, { headers: { Host: `evil.example:${port}` } })).status).toBe(403);
    expect((await request(url, { headers: { Host: `localhost:${port}` } })).status).toBe(403);
    expect((await request(url.replace(/\/a\/[\w-]+\//, "/a/guessed/"))).status).toBe(404);
    expect((await request(`${url}nested/path`)).status).toBe(405);
  });
});

describe("the calls", () => {
  it("open the workspace the server has open, and read only the presentations it listed", async () => {
    const before = tree(dir);
    const { call } = await server();
    const { url } = await openApp(call);
    const folder = JSON.parse((await callBridge(url, "reopenLast")).text);
    expect(folder).toMatchObject({ root: library, name: "ProPresenter", truncated: false });
    expect(folder.files).toEqual([{ path: song, relative: "Libraries/Default/Song.pro", name: "Song.pro" }]);
    expect(JSON.parse((await callBridge(url, "pickFolder")).text).root).toBe(library);

    const read = await callBridge(url, "read", [song]);
    expect(read.status).toBe(200);
    expect(read.headers["content-type"]).toBe("application/octet-stream");
    expect(read.bytes.equals(fs.readFileSync(song))).toBe(true);
    expect(read.headers[HASH_HEADER.toLowerCase()]).toBe(createHash("sha256").update(fs.readFileSync(song)).digest("hex"));

    for (const outside of [path.join(dir, "secret.txt"), path.join(library, "Libraries", "Default", "..", "..", "..", "secret.txt"), 42]) {
      const refused = await callBridge(url, "read", [outside]);
      expect(refused.status, String(outside)).toBe(409);
      expect(refused.text).toMatch(/Not a presentation in the open folder|No file named/);
    }
    expect(JSON.parse((await callBridge(url, "readConfiguration")).text)).toHaveProperty("problems");
    expect(JSON.parse((await callBridge(url, "loadTeamRules")).text)).toMatchObject({ defaulted: true });

    // Another workspace is switch_workspace's: the page lists none and opens none.
    expect(JSON.parse((await callBridge(url, "workspaces")).text)).toEqual([]);
    const other = await callBridge(url, "openWorkspace", [second]);
    expect([other.status, other.text]).toEqual([409, "Opening another workspace is Claude's: ask it to, with switch_workspace."]);

    // One tab closing its folder closes none of another's: the server forgets nothing.
    expect((await callBridge(url, "forgetLast")).status).toBe(200);
    expect((await callBridge(url, "read", [song])).status).toBe(200);
    expect(tree(dir)).toEqual(before);
  });

  it("have no route that writes, nor one to show a folder on the server's computer", async () => {
    const before = tree(dir);
    const { call } = await server();
    const { url } = await openApp(call);
    await callBridge(url, "reopenLast");
    const files = [{ path: song, sha256: "", kinds: [], lines: [{ boxIndex: 0, lineIndex: 0, before: "x", after: "y" }] }];
    for (const [name, args] of [["applyFixes", [files]], ["showBackups", [dir]], ["writeFile", [song]]] as const) {
      const answer = await callBridge(url, name, [...args]);
      expect([answer.status, answer.text], name).toEqual([404, "Not a call this page can make."]);
    }
    expect((await request(`${url}call/read`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "[]" })).status).toBe(405);
    expect(tree(dir)).toEqual(before);
  });

  it("are taken only as JSON, from the page itself, with their arguments as a list", async () => {
    const { call } = await server();
    const { url } = await openApp(call);
    expect((await callBridge(url, "reopenLast", [], { Origin: "https://evil.example" })).status).toBe(403);
    expect((await callBridge(url, "reopenLast", [], { Origin: "null" })).status).toBe(403);
    const form = await request(`${url}call/reopenLast`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "[]" });
    expect(form.status).toBe(415);
    const notList = await request(`${url}call/read`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: song }) });
    expect([notList.status, notList.text]).toEqual([400, "A call's arguments are sent as a list."]);
    const notJson = await request(`${url}call/read`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
    expect(notJson.status).toBe(400);
  });

  it("refuse a body too big, revisions not named, and a listed file gone since", async () => {
    const { call } = await server();
    const { url } = await openApp(call);
    await callBridge(url, "reopenLast");
    const big = await callBridge(url, "read", ["x".repeat(70 * 1024)]);
    expect([big.status, big.text]).toEqual([413, "Too much was sent."]);
    expect((await callBridge(url, "revision", [song, 5])).text).toBe("No revision named.");
    expect((await callBridge(url, "compareRevisions", [song, "a", 5])).text).toBe("No revisions named.");
    // Listed, then gone: a refusal the person can read, as from the desktop app.
    fs.rmSync(song);
    const gone = await callBridge(url, "read", [song]);
    expect([gone.status, gone.text]).toEqual([409, `Not found in the configured workspaces: ${song}`]);
  });

  it("refuse a workspace the server stopped having open while the page opened it", async () => {
    // The server's workspace is the first at the open, the second by the time its walk is done.
    const session = new WorkspaceSession({ workspaceReadOnly: true, registered: async () => ({ workspaces: [] }) });
    await session.open(library, "default");
    // The first walk is overtaken: the workspace is closed while it runs, and the second opened.
    const relist = session.relist.bind(session);
    session.relist = async () => {
      session.relist = relist;
      const walking = relist();
      // Once the walk has begun: the disk answers no sooner.
      await new Promise((resolve) => setImmediate(resolve));
      session.close();
      await session.open(second, "approved");
      return walking;
    };
    const host = appHost(session);
    try {
      const url = await host.serve();
      const opening = await callBridge(url, "pickFolder");
      expect([opening.status, opening.text]).toEqual([409, "The workspace Claude has open has changed since this page read it. Read it again."]);
      expect(JSON.parse((await callBridge(url, "pickFolder")).text).root).toBe(second);
    } finally {
      await host.close();
    }
  });

  it("refuse the workspace shown once the server has opened another, until the page reads it again", async () => {
    const { call } = await server({ elicitation: { form: {} } });
    const { url } = await openApp(call);
    await callBridge(url, "reopenLast");
    expect((await call("switch_workspace", { path: second })).json()).toMatchObject({ answer: "accept" });
    const stale = await callBridge(url, "read", [song]);
    expect([stale.status, stale.text]).toEqual([409, "The workspace Claude has open has changed since this page read it. Read it again."]);
    const again = JSON.parse((await callBridge(url, "pickFolder")).text);
    expect(again.root).toBe(second);
    expect((await callBridge(url, "read", [again.files[0].path])).status).toBe(200);
  });
});
