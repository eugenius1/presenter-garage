import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { entryRule, usesOf, type ClassedEntry } from "../entry-rule";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * An entry kept relative to another root, Documents say, with no absolute
 * path: read by its tail alone, nothing looked up, so `~/Documents/ProPresenter`
 * may be another ProPresenter folder than this one. Its new path could never be
 * checked, so it never follows: one naming the song, however spelled, or where
 * it goes, refuses the change, named; any other is left alone.
 */

let dir: string;
let show: string;
const song = () => path.join(show, "Libraries", "Default", "Other.pro");

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-other-root-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others"]] }] } });
  writePlaylists(show, {
    Sunday: [
      { path: "x", documentsOnly: "ProPresenter/Libraries/Default/Other.pro" },
      { path: "x", documentsOnly: "ProPresenter/Libraries/default/OTHER.pro" },
      { path: "x", documentsOnly: "ProPresenter/Libraries/Default/Grace.pro" },
      { path: "x", documentsOnly: "ProPresenter/Libraries/Default/Else.pro" },
    ],
  });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an entry relative to another root, with no absolute path", () => {
  it("never follows: refused where its tail names the song, however spelled, or where it goes, left alone otherwise", async () => {
    const [root] = await openRoots([show]);
    const read = (await readPresentationPlaylists(root!))!;
    const classed = await entryRule(read, show)({ file: song(), relative: "Libraries/Default/Other.pro", to: path.join(show, "Libraries", "Default", "Grace.pro") });
    expect(classed.map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([
      [0, "refuse", "2b"],
      [1, "refuse", "2b"],
      [2, "refuse", "2b"],
    ]);
    // Planned, the rename is refused with each such entry named, and nothing planned.
    const change = { path: "Libraries/Default/Other.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange;
    const files = await planFiles([root!], [], [change], undefined, undefined, read.path);
    const follows = await followsPlayed(root!, read, pathsChanged(files));
    await expect(planPlaylists([root!], root!, {}, nextNumber(files), follows)).rejects.toThrow(
      /its playlist entries “Sunday: x \(1\)”, “Sunday: x \(2\)”, “Sunday: x \(3\)” cannot follow it to its new path: .*from a path not on this computer, where its new path cannot be checked.*Nothing was planned/
    );
  });

  it("passes over an entry with no path at all, and follows the song's own", async () => {
    writePlaylists(show, { Sunday: [{ path: "x", documentsOnly: "" }, { path: "Libraries/Default/Other.pro", arrangement: "Short" }] });
    const [root] = await openRoots([show]);
    const read = (await readPresentationPlaylists(root!))!;
    const classed = await entryRule(read, show)({ file: song() });
    expect(classed.map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([[1, "follow", "1a"]]);
  });

  it("refuses for an entry whose path cannot be looked up", async ({ skip }) => {
    const locked = path.join(dir, "Locked");
    fs.mkdirSync(locked);
    writePlaylists(show, {
      Sunday: [
        { path: "Locked/Other.pro", recordedAt: dir, absoluteOnly: true },
        { path: "Libraries/Default/Other.pro" },
      ],
    });
    fs.chmodSync(locked, 0o000);
    try {
      // Only where taking a folder's permissions away denies a look inside it: not on Windows, nor for root.
      if (lookupError(path.join(locked, "Other.pro")) !== "EACCES") skip("a folder's permissions taken away do not deny a lookup inside it here");
      const [root] = await openRoots([show]);
      const read = (await readPresentationPlaylists(root!))!;
      const classed = await entryRule(read, show)({ file: song() });
      expect(classed.map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([
        [0, "refuse", "3"],
        [1, "follow", "1a"],
      ]);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });
});

/** What looking `file` up fails with, or nothing where it does not fail but for its absence. */
function lookupError(file: string): string | undefined {
  try {
    fs.statSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? undefined : code;
  }
  return undefined;
}

describe("an entry naming the song's new name through a folder alias", () => {
  it("refuses the rename, naming the entry, though nothing is at its path yet", async () => {
    fs.symlinkSync(path.join(show, "Libraries", "Default"), path.join(show, "Libraries", "Alias"), "dir");
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro" }, { path: "Libraries/Alias/Grace.pro", name: "Grace" }] });
    const [root] = await openRoots([show]);
    const read = (await readPresentationPlaylists(root!))!;
    const classed = await entryRule(read, show)({ file: song(), to: path.join(show, "Libraries", "Default", "Grace.pro") });
    expect(classed.map(({ at, verdict, rule }) => [at, verdict, rule])).toEqual([
      [0, "follow", "1a"],
      [1, "refuse", "2a"],
    ]);
    const change = { path: "Libraries/Default/Other.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange;
    const files = await planFiles([root!], [], [change], undefined, undefined, read.path);
    const follows = await followsPlayed(root!, read, pathsChanged(files));
    await expect(planPlaylists([root!], root!, {}, nextNumber(files), follows)).rejects.toThrow(/its playlist entry “Sunday: Grace \(2\)” cannot follow it to its new path.*Nothing was planned/);
  });
});

describe("the playlists an entry rule's entries are in", () => {
  it("counts each playlist once, with every arrangement its entries play, once each", () => {
    const entry = (playlist: string, at: number, arrangement?: string) =>
      ({ playlist, path: playlist, at, entry: "u", name: "Other", verdict: "follow", rule: "1a", ...(arrangement && { arrangement }) }) as ClassedEntry;
    expect(usesOf([entry("Sunday", 0, "Short"), entry("Sunday", 1, "Short"), entry("Sunday", 2), entry("Later", 0, "Long")])).toEqual([
      { playlist: "Sunday", entries: 3, arrangements: ["Short"] },
      { playlist: "Later", entries: 1, arrangements: ["Long"] },
    ]);
  });
});
