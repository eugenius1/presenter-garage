import path from "node:path";
import { describe, expect, it } from "vitest";
import { inRoot, lean } from "../operations/lean";

/** How an answer says a path, and what it leaves out (docs/adr/0004-mcp-payloads.md). */

const root = path.join(path.sep, "church");

describe("a path as an answer says it", () => {
  it("is relative to the workspace, with `/` between its parts", () => {
    expect(inRoot(root, path.join(root, "Libraries", "Default", "Song.pro"))).toBe("Libraries/Default/Song.pro");
  });

  it("is `.` for the workspace itself, which a name joined to it with `/` still finds", () => {
    expect(inRoot(root, root)).toBe(".");
  });

  it("stays as it is outside the workspace", () => {
    const backup = path.join(path.sep, "backups", "Song.pro");
    expect(inRoot(root, backup)).toBe(backup);
    expect(inRoot(root, path.join(root, "..", "elsewhere"))).toBe(path.join(path.sep, "elsewhere"));
  });

  it("is inside for a name that only starts with two dots", () => {
    expect(inRoot(root, path.join(root, "..Songs", "Song.pro"))).toBe("..Songs/Song.pro");
  });
});

describe("a lean answer", () => {
  it("leaves out what holds nothing, at any depth, and keeps an empty line", () => {
    expect(lean({ a: undefined, b: null, c: [], d: { e: [], f: 0, g: false }, lines: ["", "x"], h: [{ i: null }] })).toEqual({
      d: { f: 0, g: false },
      lines: ["", "x"],
      h: [{}],
    });
  });
});
