import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultWorkspace, type RegisteredWorkspace } from "../registry";
import { discover } from "../commands/discover";
import { activeWorkspace } from "../commands/source";
import { defaultWorkspaceDir } from "../session";
import { sqlite, writeRegistry } from "./songs";
import {
  exportPreferences,
  olderActive,
  parseProPaths,
  parseUserWorkspaces,
  proPathsFile,
  recordedActive,
  recordedWorkspaces,
  type RecordedWorkspace,
} from "../recorded-workspaces";

/**
 * `PathSettings.proPaths` as ProPresenter writes it: each entry a JSON object
 * made a string, and that string escaped once more, so a quote reads `\\u0022`
 * and a backslash in a path eight backslashes.
 */
function proPaths(entries: readonly Record<string, unknown>[]): string {
  const once = entries.map((entry) => JSON.stringify(entry).replaceAll("\\", "\\\\").replaceAll('"', "\\u0022"));
  return `Workspaces=${JSON.stringify(once)};`;
}

/** The preferences as `defaults export` prints them, `userWorkspaces` among the other keys. */
function preferences(entries: readonly Record<string, unknown>[] | string): string {
  const json = typeof entries === "string" ? entries : JSON.stringify(entries);
  const data = Buffer.from(json).toString("base64").replace(/(.{52})/g, "$1\n\t");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<plist version=\"1.0\">",
    "<dict>",
    "\t<key>applicationShowDirectory</key>",
    "\t<string>~/Documents/ProPresenter</string>",
    "\t<key>userWorkspaces</key>",
    `\t<data>\n\t${data}\n\t</data>`,
    "</dict>",
    "</plist>",
  ].join("\n");
}

const WINDOWS_PATH = "C:\\Users\\video\\AppData\\Roaming\\RenewedVision\\ProPresenter\\LocalWorkspaces\\Youth\\";

describe("ProPresenter 20 and 21's record of its workspaces", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg-recorded-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("reads PathSettings.proPaths as ProPresenter escapes it", () => {
    const text = proPaths([
      { Name: "ProPresenter", Active: false, Path: "C:\\Users\\video\\Documents\\ProPresenter\\", CloudId: null, WorkspaceType: 1 },
      { Name: "Youth", Active: true, Path: WINDOWS_PATH, CloudId: null, WorkspaceType: 1, MinimumRequiredAppVersion: "21.0.0" },
    ]);
    // The escaping the real file has, so the fixture is not a friendlier one.
    expect(text).toContain("{\\\\u0022Name\\\\u0022:");
    expect(text).toContain("C:\\\\\\\\\\\\\\\\Users");
    expect(parseProPaths(text)).toEqual([
      { name: "ProPresenter", path: "C:\\Users\\video\\Documents\\ProPresenter\\", active: false },
      { name: "Youth", path: WINDOWS_PATH, active: true },
    ]);
    // Escaped one level less, or with a byte-order mark and a line ending, it reads the same.
    const plain = `Workspaces=${JSON.stringify([JSON.stringify({ Name: "Youth", Active: true, Path: WINDOWS_PATH })])};`;
    expect(parseProPaths(`\uFEFF${plain}\r\n`)).toEqual([{ name: "Youth", path: WINDOWS_PATH, active: true }]);
    // Found among other settings, should the file keep any.
    expect(parseProPaths(`Media=[];\r\n${plain}\r\nOther="x";`)).toEqual([{ name: "Youth", path: WINDOWS_PATH, active: true }]);
  });

  it("reads nothing from a proPaths file that does not parse, and skips an entry without a path", () => {
    for (const text of ["", "Workspaces=", "Workspaces=[\"{\\\\u0022Name\";", "Paths={};", "Workspaces={};", "Workspaces=[\"{\\\"\"];"]) {
      expect(parseProPaths(text), text).toEqual([]);
    }
    // A list that is not JSON at all.
    expect(parseProPaths("Workspaces=[not json];")).toEqual([]);
    expect(parseProPaths(proPaths([{ Name: "No path", Active: true }, { Active: true, Path: WINDOWS_PATH }]))).toEqual([
      { name: "", path: WINDOWS_PATH, active: true },
    ]);
    // An entry that will not decode is left out, not the ones beside it.
    const good = proPaths([{ Name: "Youth", Active: true, Path: WINDOWS_PATH }]);
    expect(parseProPaths(good.replace('Workspaces=["', 'Workspaces=["{\\"", "'))).toEqual([{ name: "Youth", path: WINDOWS_PATH, active: true }]);
  });

  it("reads the userWorkspaces preference as ProPresenter 20 writes it", () => {
    const youth = path.join(tmp, "UserWorkspaces", "Youth group");
    const text = preferences([
      { isActive: false, name: "ProPresenter", url: pathToFileURL(path.join(tmp, "Documents", "ProPresenter")).href + "/" },
      { isActive: true, name: "Youth", url: pathToFileURL(youth).href + "/" },
      { isActive: false, name: "Web", url: "https://example.com/" },
      // No name: kept, named "".
      { isActive: false, url: pathToFileURL(path.join(tmp, "Unnamed")).href },
      // One that names no path this system can have (an encoded slash): left out rather than losing the rest.
      { isActive: false, name: "Odd", url: "file:///Volumes/a%2Fb/" },
    ]);
    const read = parseUserWorkspaces(text);
    expect(read.map((w) => [w.name, w.active])).toEqual([
      ["ProPresenter", false],
      ["Youth", true],
      ["", false],
    ]);
    // The url decoded, its escaped space included.
    expect(path.resolve(read[1].path)).toBe(youth);
  });

  it("reads nothing from preferences without the key, or with a value that is not the list", () => {
    for (const text of ["", "<plist><dict></dict></plist>", preferences("not json"), preferences('{"isActive":true}')]) {
      expect(parseUserWorkspaces(text)).toEqual([]);
    }
  });

  it("asks each system its own record, and the others none", async () => {
    const readers = {
      proPaths: async () => proPaths([{ Name: "Youth", Active: true, Path: WINDOWS_PATH }]),
      preferences: async () => preferences([{ isActive: true, name: "Youth", url: pathToFileURL(tmp).href }]),
    };
    expect(await recordedWorkspaces("win32", readers)).toEqual([{ name: "Youth", path: WINDOWS_PATH, active: true }]);
    expect((await recordedWorkspaces("darwin", readers)).map((w) => w.name)).toEqual(["Youth"]);
    expect(await recordedWorkspaces("linux", readers)).toEqual([]);
    // A record that cannot be read is no record.
    const failing = { proPaths: () => Promise.reject(new Error("ENOENT")), preferences: () => Promise.reject(new Error("no")) };
    expect(await recordedWorkspaces("win32", failing)).toEqual([]);
    expect(await recordedWorkspaces("darwin", failing)).toEqual([]);
    expect(path.basename(proPathsFile())).toBe("PathSettings.proPaths");
    // `defaults` that cannot be run gives nothing rather than an error.
    expect(await exportPreferences(path.join(tmp, "no-defaults"))).toBe("");
  });

  it.skipIf(process.platform === "win32")("hands back what the command prints, asking only to export", async () => {
    // `echo` in place of `defaults`, to see the arguments it is given: an export, never a write.
    expect(await exportPreferences("/bin/echo")).toBe("export com.renewedvision.propresenter -\n");
  });

  it("reads this system's own record when none is given, and never fails for it", async () => {
    // Whatever this computer holds: on one without ProPresenter, nothing.
    for (const platform of ["win32", "darwin"] as const) expect(Array.isArray(await recordedWorkspaces(platform))).toBe(true);
    const found = await olderActive({ workspaces: [] });
    expect(found === undefined || typeof found === "string").toBe(true);
  });

  it("is the one workspace marked active, only while its folder is there", async () => {
    const youth = path.join(tmp, "Youth");
    fs.mkdirSync(youth);
    const at = (p: string, active = true): RecordedWorkspace => ({ name: path.basename(p), path: p, active });
    expect(await recordedActive([at(path.join(tmp, "Main"), false), at(`${youth}${path.sep}`)])).toBe(youth);
    // A path that no longer exists, or a file where the folder was.
    expect(await recordedActive([at(path.join(tmp, "Moved"))])).toBeUndefined();
    fs.writeFileSync(path.join(tmp, "File"), "");
    expect(await recordedActive([at(path.join(tmp, "File"))])).toBeUndefined();
    // None marked, or two: no answer either way.
    expect(await recordedActive([at(youth, false)])).toBeUndefined();
    expect(await recordedActive([at(youth), at(youth)])).toBeUndefined();
    // A relative path would name a folder near the one this process runs in, which is always there.
    // (path.relative() could not make one: across Windows drives it gives the path absolute.)
    expect(await recordedActive([at(".")])).toBeUndefined();
    expect(await recordedActive([at(path.join("..", path.basename(process.cwd())))])).toBeUndefined();
  });

  it("is asked only where ProPresenter 22 has registered no workspace", async () => {
    const youth = path.join(tmp, "Youth");
    fs.mkdirSync(youth);
    const record: RecordedWorkspace[] = [{ name: "Youth", path: youth, active: true }];
    expect(await olderActive({ workspaces: [] }, record)).toBe(youth);
    // Any registered workspace, open or not, its folder there or not, makes the record stale.
    expect(await olderActive({ workspaces: [{ root: path.join(tmp, "gone"), active: false }] }, record)).toBeUndefined();
    // Nor where the registry could not be read, and may list one.
    expect(await olderActive({ workspaces: [], problem: "It could not be read." }, record)).toBeUndefined();
  });
});

describe("every place that asks which workspace is open, with ProPresenter 20 or 21's record", () => {
  let tmp: string;
  let youth: string;
  let record: RecordedWorkspace[];
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pg-recorded-"));
    youth = path.join(tmp, "UserWorkspaces", "Youth");
    fs.mkdirSync(youth, { recursive: true });
    record = [
      { name: "Youth", path: youth, active: true },
      { name: "Gone", path: path.join(tmp, "Gone"), active: false },
    ];
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const nowhere = () => path.join(tmp, "nowhere");

  it("opens the recorded workspace by default, find_workspaces calls it active, and so does the source `active`", async () => {
    const dirs = { workspaces: nowhere(), folders: path.join(tmp, "UserWorkspaces"), documents: nowhere(), recorded: record };
    expect(await defaultWorkspaceDir(dirs)).toBe(youth);
    const found = await discover(dirs);
    expect(found.active).toBe(youth);
    expect(found.recorded!.map((w) => [w.name, w.present])).toEqual([
      ["Youth", true],
      ["Gone", false],
    ]);
    expect(await activeWorkspace(nowhere(), record)).toBe(youth);
  });

  it("falls back to Documents with no record, and says neither record names a workspace", async () => {
    const dirs = { workspaces: nowhere(), folders: nowhere(), documents: path.join(tmp, "Documents"), recorded: [] };
    expect(await defaultWorkspaceDir(dirs)).toBe(path.join(tmp, "Documents"));
    expect((await discover(dirs)).active).toBeUndefined();
    await expect(activeWorkspace(nowhere(), [])).rejects.toThrow("records none whose folder is still there");
    // Documents is the person's own, there or not.
    expect(await defaultWorkspaceDir({ ...dirs, documents: undefined })).toBe(path.join(os.homedir(), "Documents", "ProPresenter"));
    // With nothing given, this computer's own record is read, whatever it holds.
    // Left out when it records none.
    const { recorded } = await discover({ workspaces: nowhere(), folders: nowhere(), documents: nowhere() });
    expect(recorded === undefined || recorded.length > 0).toBe(true);
  });

  it.skipIf(!sqlite)("leaves the record alone beside a registry, even one with nothing open", async () => {
    const registry = path.join(tmp, "Workspaces");
    writeRegistry(registry, path.join(registry, "ebcb5c83-0000-4000-8000-000000000000"), undefined, false);
    const dirs = { workspaces: registry, folders: nowhere(), documents: path.join(tmp, "Documents"), recorded: record };
    expect(await defaultWorkspaceDir(dirs)).toBe(path.join(tmp, "Documents"));
    expect((await discover(dirs)).active).toBeUndefined();
    await expect(activeWorkspace(registry, record)).rejects.toThrow("ProPresenter 22 has no active workspace on this computer.");
  });
});

describe("the workspace read when none is named, with ProPresenter 20 or 21's record", () => {
  const DOCUMENTS = path.resolve("/home/Documents/ProPresenter");
  const RECORDED = path.resolve("/ws/Youth");
  const v22 = (active: boolean): RegisteredWorkspace => ({ root: "/ws/v22", name: "Church", active, cloud: false, schemaVersion: "22.9.0" });
  const none = { registered: [], documents: DOCUMENTS, documentsExists: true, folders: ["/ws/Main", RECORDED] };

  it("is the recorded one before Documents and before asking", () => {
    expect(defaultWorkspace({ ...none, recorded: RECORDED })).toBe(RECORDED);
    expect(defaultWorkspace({ ...none, documentsExists: false, recorded: RECORDED })).toBe(RECORDED);
  });

  it("never outranks ProPresenter 22's registry, which the upgrade leaves it stale beside", () => {
    expect(defaultWorkspace({ ...none, registered: [v22(true)], recorded: RECORDED })).toBe("/ws/v22");
    // Registered but none open: still not the record, which names the folder the upgrade left.
    expect(defaultWorkspace({ ...none, registered: [v22(false)], recorded: RECORDED })).toBe(DOCUMENTS);
  });

  it("falls back to today's order when the record gives nothing", () => {
    expect(defaultWorkspace({ ...none, recorded: undefined })).toBe(DOCUMENTS);
    expect(() => defaultWorkspace({ ...none, documentsExists: false, recorded: undefined })).toThrow("/ws/Main");
  });
});
