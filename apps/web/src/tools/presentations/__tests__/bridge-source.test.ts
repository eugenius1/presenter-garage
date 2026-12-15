import { describe, expect, it, vi } from "vitest";
import type { ChosenFile, DesktopBridge, NativeFolder } from "@presenter-garage/core/lib/desktop";
import type { FolderFile } from "@presenter-garage/core/lib/folder";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import { bridgeSource } from "../bridge-source";
import type { SaveRequest } from "../source";

/**
 * The desktop shell's and the served page's folders, through the bridge:
 * the page sends the shell what was ticked as it was shown, and the shell
 * does the writing; the served page writes nothing.
 */

const folder: NativeFolder = {
  root: "/Users/me/ProPresenter",
  name: "ProPresenter",
  files: [
    { path: "/Users/me/ProPresenter/Libraries/A.pro", relative: "Libraries/A.pro", name: "A.pro" },
    { path: "/Users/me/ProPresenter/Libraries/B.pro", relative: "Libraries/B.pro", name: "B.pro" },
  ],
  truncated: false,
};

/** A bridge answering from memory, every call recorded. */
function fakeBridge(readOnly = false) {
  const sent: ChosenFile[][] = [];
  const bridge = {
    ...(readOnly ? { readOnly: true } : {}),
    pickFolder: vi.fn(async () => folder),
    reopenLast: vi.fn(async (): Promise<NativeFolder | null> => null),
    forgetLast: vi.fn(async () => {}),
    workspaces: vi.fn(async () => []),
    openWorkspace: vi.fn(async () => folder),
    read: vi.fn(async (path: string) => ({ bytes: new Uint8Array([1]), sha256: `hash of ${path}` })),
    applyFixes: vi.fn(async (files: ChosenFile[]) => {
      sent.push(files);
      return { backupFolder: "/backups/1", files: [...files.map((file) => ({ path: file.path, lines: file.lines.length, written: true })), { path: "/elsewhere/C.pro", lines: 0, written: false }] };
    }),
    loadTeamRules: vi.fn(),
    readConfiguration: vi.fn(),
    showBackups: vi.fn(async () => {}),
    history: vi.fn(async () => ({ revisions: [] })),
    revision: vi.fn(async () => ({ groups: [] })),
    compareRevisions: vi.fn(),
  } as unknown as DesktopBridge;
  return { bridge, sent };
}

const fix = (boxIndex: number, lineIndex: number, before: string, after: string | null): LineFix =>
  ({ boxIndex, lineIndex, before, after, kinds: ["leadingSpace"] }) as unknown as LineFix;

describe("bridgeSource on the desktop", () => {
  it("lists the shell's folder by each file's path inside it, and reads each through the shell", async () => {
    const { bridge } = fakeBridge();
    const source = bridgeSource(bridge);
    expect(source.access).toBe("native");
    expect(source.writes).toBe("shell");

    const opened = (await source.open())!;
    expect(opened.native).toBe(folder);
    expect(opened.source).toBe(source);
    expect(opened.files.map(({ path, name }) => [path, name])).toEqual([
      ["Libraries/A.pro", "A.pro"],
      ["Libraries/B.pro", "B.pro"],
    ]);
    await opened.files[0].read();
    expect(bridge.read).toHaveBeenCalledWith("/Users/me/ProPresenter/Libraries/A.pro");
    expect(opened.files[0].native).toEqual({ path: "/Users/me/ProPresenter/Libraries/A.pro", sha256: "hash of /Users/me/ProPresenter/Libraries/A.pro" });

    expect(await source.reopen()).toBeNull();
    expect((await source.shell!.openWorkspace("/Users/me/ProPresenter")).name).toBe("ProPresenter");
  });

  it("sends the shell each ticked line by its real path and the hash it was read at, and answers by the path listed", async () => {
    const { bridge, sent } = fakeBridge();
    const source = bridgeSource(bridge);
    const { files } = (await source.open())!;
    await files[0].read();
    const steps: [string, number, number][] = [];
    const request: SaveRequest = {
      chosen: [
        { path: "Libraries/A.pro", fixes: [fix(0, 1, " Amazing", "Amazing"), fix(1, 0, "Grace,", null)], macros: [] },
        // Never read: the shell is sent no hash, and refuses it.
        { path: "Libraries/B.pro", fixes: [fix(0, 0, "x ", "x")], macros: [] },
      ],
      files: new Map(files.map((file) => [file.path, file])),
      kinds: ["leadingSpace", "trailingComma"],
      onFile: async (...step) => void steps.push(step),
      current: () => true,
    };

    const saved = (await source.save(request))!;
    expect(sent).toEqual([
      [
        {
          path: "/Users/me/ProPresenter/Libraries/A.pro",
          sha256: "hash of /Users/me/ProPresenter/Libraries/A.pro",
          kinds: ["leadingSpace", "trailingComma"],
          lines: [
            { boxIndex: 0, lineIndex: 1, before: " Amazing", after: "Amazing" },
            { boxIndex: 1, lineIndex: 0, before: "Grace,", after: null },
          ],
        },
        { path: "/Users/me/ProPresenter/Libraries/B.pro", sha256: "", kinds: ["leadingSpace", "trailingComma"], lines: [{ boxIndex: 0, lineIndex: 0, before: "x ", after: "x" }] },
      ],
    ]);
    expect(steps).toEqual([["Libraries/A.pro", 0, 2]]);
    expect(saved.backupFolder).toBe("/backups/1");
    // A path the page never listed comes back as the shell said it.
    expect(saved.files.map(({ path }) => path)).toEqual(["Libraries/A.pro", "Libraries/B.pro", "/elsewhere/C.pro"]);
  });

  it("sends a file the shell did not list by the path it was chosen under", async () => {
    const { bridge, sent } = fakeBridge();
    const steps: [string, number, number][] = [];
    await bridgeSource(bridge).save({
      chosen: [{ path: "Loose.pro", fixes: [fix(0, 0, "a ", "a")], macros: [] }],
      files: new Map<string, FolderFile>(),
      kinds: [],
      onFile: async (...step) => void steps.push(step),
      current: () => true,
    });
    expect(sent[0]).toEqual([{ path: "Loose.pro", sha256: "", kinds: [], lines: [{ boxIndex: 0, lineIndex: 0, before: "a ", after: "a" }] }]);
    expect(steps).toEqual([["Loose.pro", 0, 1]]);
  });

  it("says a run with nothing chosen starts at nothing", async () => {
    const { bridge } = fakeBridge();
    const steps: [string, number, number][] = [];
    await bridgeSource(bridge).save({ chosen: [], files: new Map(), kinds: [], onFile: async (...step) => void steps.push(step), current: () => true });
    expect(steps).toEqual([["", 0, 0]]);
  });

  it("passes the shell's other calls straight through", async () => {
    const { bridge } = fakeBridge();
    const source = bridgeSource(bridge);
    await source.shell!.showBackups("/backups/1");
    expect(bridge.showBackups).toHaveBeenCalledWith("/backups/1");
    await source.shell!.workspaces();
    expect(bridge.workspaces).toHaveBeenCalled();
    await source.forget();
    expect(bridge.forgetLast).toHaveBeenCalled();
    await source.history!.history("Libraries/A.pro");
    await source.history!.revision("Libraries/A.pro", "r1");
    await source.history!.compareRevisions("Libraries/A.pro", "r1", "r2");
    expect(bridge.history).toHaveBeenCalledWith("Libraries/A.pro");
    expect(bridge.revision).toHaveBeenCalledWith("Libraries/A.pro", "r1");
    expect(bridge.compareRevisions).toHaveBeenCalledWith("Libraries/A.pro", "r1", "r2");
  });

  it("takes no backup of its own: the shell backs up what it writes", async () => {
    const { bridge } = fakeBridge();
    await expect(bridgeSource(bridge).backUp([], new Map(), async () => {})).rejects.toThrow(/not offered/);
  });
});

describe("bridgeSource served by the MCP server", () => {
  it("reads, and writes nothing", async () => {
    const { bridge } = fakeBridge(true);
    vi.mocked(bridge.reopenLast).mockResolvedValueOnce(folder);
    const source = bridgeSource(bridge);
    expect(source.access).toBe("served");
    expect(source.writes).toBe("none");
    expect((await source.reopen())!.name).toBe("ProPresenter");
    vi.mocked(bridge.pickFolder).mockResolvedValueOnce(null);
    expect(await source.open()).toBeNull();
  });
});
