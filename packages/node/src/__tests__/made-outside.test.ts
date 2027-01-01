import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { madeOutside } from "../commands/out-folder";

let dir: string;
let root: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-made-")));
  root = path.join(dir, "Workspace");
  fs.mkdirSync(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const refused = (real: string) => new Error(`inside: ${real}`);

/** A folder found, once made, to be inside the workspace: as a parent turned into a link to it in between would leave it. */
function insideOnceMade(folder: string) {
  const realpath = fsp.realpath.bind(fsp);
  vi.spyOn(fsp, "realpath").mockImplementation(async (at, ...rest) => {
    const real = await realpath(at, ...(rest as []));
    return String(at) === folder ? path.join(root, "Taken") : real;
  });
}

describe("a folder made outside every workspace", () => {
  it("is made and given back where it really is", async () => {
    const folder = path.join(dir, "Out", "Journals");
    expect(await madeOutside(folder, [root], refused)).toBe(folder);
    expect(fs.statSync(folder).isDirectory()).toBe(true);
  });

  it("is refused where it would be inside, and nothing is made", async () => {
    await expect(madeOutside(path.join(root, "Journals", "x"), [root], refused)).rejects.toThrow(/inside/);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("is refused where it turns out inside once made", async () => {
    const folder = path.join(dir, "Made", "Journals");
    insideOnceMade(folder);
    await expect(madeOutside(folder, [root], refused)).rejects.toThrow(/inside/);
  });
});
