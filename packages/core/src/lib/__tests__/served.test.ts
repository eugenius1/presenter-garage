import { afterEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_GLOBAL, desktopBridge } from "../desktop";
import {
  HASH_HEADER,
  httpBridge,
  installServedBridge,
  NOT_SERVED,
  REFUSED_CALLS,
  SERVED_CALLS,
  SERVED_ELEMENT,
} from "../served";

/** A `fetch` that records each request and answers with `reply`. */
function recording(reply: (url: string) => Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  const send = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return reply(url);
  }) as typeof fetch;
  return { sent, send };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A page holding `marked` as the server's mark, or none. */
const page = (marked?: unknown) => ({
  getElementById: (id: string) => (id === SERVED_ELEMENT && marked !== undefined ? ({ textContent: JSON.stringify(marked) } as HTMLElement) : null),
});

describe("httpBridge", () => {
  it("posts each call's arguments as a JSON list below the base, and answers the JSON", async () => {
    const { sent, send } = recording(() => Response.json({ revisions: [] }));
    const bridge = httpBridge("/a/token/", send);
    expect(await bridge.history("/lib/Song.pro")).toEqual({ revisions: [] });
    expect(sent).toEqual([
      {
        url: "/a/token/call/history",
        init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(["/lib/Song.pro"]) },
      },
    ]);
  });

  it("sends every read call by its own name, with its arguments in order", async () => {
    const { sent, send } = recording(() => Response.json(null));
    const bridge = httpBridge("/a/t/", send);
    await bridge.pickFolder();
    await bridge.reopenLast();
    await bridge.forgetLast();
    await bridge.workspaces();
    await bridge.openWorkspace("/ws/1");
    await bridge.loadTeamRules();
    await bridge.readConfiguration();
    await bridge.revision("/lib/Song.pro", "r1");
    await bridge.compareRevisions("/lib/Song.pro", "r1", "r2");
    expect(sent.map(({ url, init }) => [url, init.body])).toEqual([
      ["/a/t/call/pickFolder", "[]"],
      ["/a/t/call/reopenLast", "[]"],
      ["/a/t/call/forgetLast", "[]"],
      ["/a/t/call/workspaces", "[]"],
      ["/a/t/call/openWorkspace", '["/ws/1"]'],
      ["/a/t/call/loadTeamRules", "[]"],
      ["/a/t/call/readConfiguration", "[]"],
      ["/a/t/call/revision", '["/lib/Song.pro","r1"]'],
      ["/a/t/call/compareRevisions", '["/lib/Song.pro","r1","r2"]'],
    ]);
  });

  it("uses the page's own fetch when given none", async () => {
    const fetched = vi.fn(async () => Response.json([]));
    vi.stubGlobal("fetch", fetched);
    expect(await httpBridge("/a/t/").workspaces()).toEqual([]);
    expect(fetched).toHaveBeenCalledWith("/a/t/call/workspaces", expect.objectContaining({ method: "POST" }));
  });

  it("reads bytes as they are, with their hash from the header", async () => {
    const { send } = recording(() => new Response(new Uint8Array([1, 2, 3]), { headers: { [HASH_HEADER]: "abc" } }));
    expect(await httpBridge("/a/t/", send).read("/lib/Song.pro")).toEqual({ bytes: new Uint8Array([1, 2, 3]), sha256: "abc" });
    const { send: hashless } = recording(() => new Response(new Uint8Array([1])));
    await expect(httpBridge("/a/t/", hashless).read("/lib/Song.pro")).rejects.toThrow("came back without its hash");
    // A database document stored without a hash is read with an empty one, as the desktop app reads it.
    const { send: unhashed } = recording(() => new Response(new Uint8Array([1]), { headers: { [HASH_HEADER]: "" } }));
    expect((await httpBridge("/a/t/", unhashed).read("/lib/Song.pro")).sha256).toBe("");
  });

  it("fails with the server's refusal, word for word", async () => {
    const { send } = recording(() => new Response("Not a presentation in the open folder: /etc/passwd", { status: 409 }));
    await expect(httpBridge("/a/t/", send).read("/etc/passwd")).rejects.toThrow("Not a presentation in the open folder: /etc/passwd");
    const { send: silent } = recording(() => new Response("", { status: 500 }));
    await expect(httpBridge("/a/t/", silent).workspaces()).rejects.toThrow("workspaces failed (500)");
  });

  it("is read-only, and sends nothing for the calls that write or show a folder", async () => {
    const { sent, send } = recording(() => Response.json(null));
    const bridge = httpBridge("/a/t/", send);
    expect(bridge.readOnly).toBe(true);
    await expect(bridge.applyFixes([])).rejects.toThrow("Nothing is written from this page");
    await expect(bridge.showBackups("/backups")).rejects.toThrow("Nothing is written from this page");
    expect(sent).toEqual([]);
    expect(SERVED_CALLS).not.toContain("applyFixes");
    expect(SERVED_CALLS).not.toContain("showBackups");
  });

  it("serves or refuses every call the bridge has, and no call both", async () => {
    // A call added to `DesktopBridge` fails to compile in served.ts until it is served or refused;
    // the desktop app's suite holds the two lists to every channel the shell answers.
    expect(REFUSED_CALLS.filter((name) => (SERVED_CALLS as readonly string[]).includes(name))).toEqual([]);

    const { sent, send } = recording(() => Response.json(null, { headers: { [HASH_HEADER]: "" } }));
    const bridge = httpBridge("/a/t/", send);
    const calls = Object.keys(bridge).filter((key) => key !== "readOnly");
    expect(calls.sort()).toEqual([...SERVED_CALLS, ...REFUSED_CALLS].sort());
    for (const name of REFUSED_CALLS) {
      await expect((bridge[name] as () => Promise<unknown>)(), name).rejects.toThrow(NOT_SERVED);
    }
    expect(sent).toEqual([]);
  });
});

describe("installServedBridge", () => {
  it("puts the bridge where desktopBridge finds it, only on a page the server marked with its own path", () => {
    vi.stubGlobal(BRIDGE_GLOBAL, undefined);
    expect(installServedBridge(page())).toBe(false);
    for (const base of ["https://evil.example/a/t/", "//evil.example/a/t/", "/r/token/", 42]) {
      expect(installServedBridge(page({ base })), String(base)).toBe(false);
    }
    expect(desktopBridge()).toBeUndefined();
    expect(installServedBridge(page({ base: "/a/token/" }))).toBe(true);
    expect(desktopBridge()?.readOnly).toBe(true);
  });
});
