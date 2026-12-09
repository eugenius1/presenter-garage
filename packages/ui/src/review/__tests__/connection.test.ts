import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchConnection } from "../connection";

/** Every request the page makes, answered with `reply`. */
function server(reply: () => Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return reply();
  });
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe("the page's connection to the server that served it", () => {
  it("saves the choices beside the page as JSON, kept alive only when the saver says it fits", async () => {
    const sent = server(() => Response.json({ saved: true }));
    const body = JSON.stringify({ changes: { 1: { ticked: false } } });
    await fetchConnection("/r/token/").saveChoices(body, true);
    await fetchConnection("/r/token/").saveChoices(body, false);
    expect(sent).toEqual([
      { url: "/r/token/choices", init: { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: true } },
      { url: "/r/token/choices", init: { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: false } },
    ]);
  });

  it("asks for a read-only copy as JSON, which a cross-site form cannot send, and answers where it was written", async () => {
    const sent = server(() => Response.json({ file: "/out/review/review.html" }));
    expect(await fetchConnection("/r/token/").saveSnapshot()).toBe("/out/review/review.html");
    expect(sent).toEqual([{ url: "/r/token/snapshot", init: { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" } }]);
  });

  it("fails with the server's own words, which are written for the person", async () => {
    server(() => new Response("The plan has no change 9.", { status: 409 }));
    const connection = fetchConnection("/r/token/");
    await expect(connection.saveChoices("{}", true)).rejects.toThrow("The plan has no change 9.");
    await expect(connection.saveSnapshot()).rejects.toThrow("The plan has no change 9.");
  });
});
