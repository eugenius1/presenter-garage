import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openInBrowser } from "../loopback";

/**
 * `openInBrowser()` runs the system's own opener -- `open` on macOS,
 * `xdg-open` elsewhere -- found on the PATH, so a stand-in on the PATH
 * records what it was asked to open instead of opening a browser.
 */
const unix = process.platform !== "win32";

afterEach(() => vi.unstubAllEnvs());

describe("openInBrowser", () => {
  it.skipIf(!unix)("hands the server's own page to the system's opener, and says it did", async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "pp-open-"));
    const log = path.join(bin, "opened.txt");
    for (const name of ["open", "xdg-open"]) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s' "$1" > "${log}"\n`, { mode: 0o755 });
    }
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const url = "http://127.0.0.1:4321/a/token_-1/";
    expect(await openInBrowser(url)).toBe(true);
    // The opener runs on its own, after `openInBrowser()` answers: on a busy machine, well past a second.
    await vi.waitFor(() => expect(fs.readFileSync(log, "utf8")).toBe(url), { timeout: 10_000 });
  }, 15_000);

  it.skipIf(!unix)("says it could not when there is no opener to run", async () => {
    vi.stubEnv("PATH", fs.mkdtempSync(path.join(os.tmpdir(), "pp-empty-")));
    expect(await openInBrowser("http://127.0.0.1:4321/r/token/")).toBe(false);
  });
});
