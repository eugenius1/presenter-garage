import { beforeEach, describe, expect, it, vi } from "vitest";
import { FolderReadError, type FolderFile } from "@presenter-garage/core/lib/folder";
import { examine } from "@presenter-garage/core/lib/examine";
import { planFixes } from "@presenter-garage/core/lib/fixes";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { browserSource, fromInput } from "../browser-source";
import { PermissionNeeded, PickerUnavailable, type Chosen, type Opened, type Pending, type SaveRequest } from "../source";

/**
 * The browser's own write path, guard 2 above all: whatever the button
 * says, the source writes nothing the last backup it handed over does not
 * hold exactly as it is now.
 */

const downloaded: { name: string; bytes: Uint8Array }[] = [];
let permission: PermissionState = "granted";

/** The picker, the remembered handle and what the last visit kept, as each test sets them. */
const picker = vi.hoisted(() => ({
  pick: async (): Promise<unknown> => null,
  readHandle: async (_handle: unknown): Promise<unknown> => null,
  readPermission: "granted" as PermissionState,
  kept: new Map<string, unknown>(),
}));

vi.mock("@presenter-garage/core/lib/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@presenter-garage/core/lib/folder")>()),
  pickFolder: () => picker.pick(),
  readFolderHandle: (handle: unknown) => picker.readHandle(handle),
  readFolderFromInput: () => ({ name: "Copies", files: [] }),
}));

vi.mock("@presenter-garage/core/lib/download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@presenter-garage/core/lib/download")>()),
  download: (name: string, bytes: Uint8Array) => {
    downloaded.push({ name, bytes });
    return name;
  },
}));

vi.mock("../../../lib/persistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/persistence")>()),
  requestHandlePermission: async (_handle: unknown, mode: string) => (mode === "read" ? picker.readPermission : permission),
  handlePermission: async () => picker.readPermission,
  keep: async (key: string, value: unknown) => void picker.kept.set(key, value),
  remember: async (key: string) => picker.kept.get(key) ?? null,
  forget: async (key: string) => void picker.kept.delete(key),
}));

/** A folder held in memory, each file writable. */
function folder(...names: string[]) {
  const store = new Map(names.map((name) => [name, syntheticTextPresentation(name)]));
  const files = new Map<string, FolderFile>(
    names.map((path) => [
      path,
      { path, name: path, size: 0, read: async () => store.get(path)!, write: async (bytes: Uint8Array) => void store.set(path, bytes) },
    ])
  );
  return { store, files };
}

/** Every fix a file has, ticked. */
function chosen(path: string, bytes: Uint8Array): Chosen {
  const { report, fixable } = examine(path, bytes);
  return { path, fixes: planFixes(fixable, report.issues), macros: [] };
}

const request = (picked: Chosen[], files: ReadonlyMap<string, FolderFile>, current = () => true): SaveRequest => ({
  chosen: picked,
  files,
  kinds: [],
  onFile: async () => {},
  current,
});

beforeEach(() => {
  downloaded.length = 0;
  permission = "granted";
  picker.pick = async () => null;
  picker.readHandle = async () => null;
  picker.readPermission = "granted";
  picker.kept.clear();
});

describe("browserSource with a folder it can write to", () => {
  it("writes the files its last backup holds as they are now, after handing that backup over", async () => {
    const { store, files } = folder("A.pro");
    const original = store.get("A.pro")!;
    const source = browserSource({ name: "Libraries" });
    expect(source.writes).toBe("page");
    const picked = [chosen("A.pro", original)];

    const backup = await source.backUp(picked, files, async () => {});
    expect(backup.paths).toEqual(new Set(["A.pro"]));
    expect(downloaded.map(({ name }) => name)).toEqual([backup.name]);

    const saved = await source.save(request(picked, files));
    expect(saved!.files).toEqual([expect.objectContaining({ path: "A.pro", written: true })]);
    expect(saved!.files[0].reason).toBeUndefined();
    expect(store.get("A.pro")).not.toBe(original);
  });

  it("refuses every file when no backup was taken, whatever asked it to save", async () => {
    const { store, files } = folder("A.pro");
    const original = store.get("A.pro")!;
    const saved = await browserSource({ name: "Libraries" }).save(request([chosen("A.pro", original)], files));
    expect(saved!.files).toEqual([expect.objectContaining({ path: "A.pro", written: false, reason: "notBackedUp" })]);
    expect(store.get("A.pro")).toBe(original);
  });

  it("refuses a file the backup does not hold, and writes the one it does", async () => {
    const { store, files } = folder("A.pro", "B.pro");
    const source = browserSource({ name: "Libraries" });
    const a = chosen("A.pro", store.get("A.pro")!);
    const b = chosen("B.pro", store.get("B.pro")!);
    const untouched = store.get("B.pro")!;
    await source.backUp([a], files, async () => {});

    const saved = await source.save(request([a, b], files));
    expect(saved!.files.map(({ path, reason }) => [path, reason])).toEqual([
      ["A.pro", undefined],
      ["B.pro", "notBackedUp"],
    ]);
    expect(store.get("B.pro")).toBe(untouched);
  });

  it("refuses a file that changed since the backup was taken", async () => {
    const { store, files } = folder("A.pro");
    const source = browserSource({ name: "Libraries" });
    const picked = [chosen("A.pro", store.get("A.pro")!)];
    await source.backUp(picked, files, async () => {});
    // Saved by something else in between: the backup no longer holds what is there.
    const changed = syntheticTextPresentation("Changed elsewhere");
    store.set("A.pro", changed);

    const saved = await source.save(request(picked, files));
    expect(saved!.files[0].reason).toBe("notBackedUp");
    expect(store.get("A.pro")).toBe(changed);
  });

  it("goes by the last backup alone", async () => {
    const { store, files } = folder("A.pro", "B.pro");
    const source = browserSource({ name: "Libraries" });
    const a = chosen("A.pro", store.get("A.pro")!);
    const b = chosen("B.pro", store.get("B.pro")!);
    await source.backUp([a], files, async () => {});
    await source.backUp([b], files, async () => {});

    const saved = await source.save(request([a, b], files));
    expect(saved!.files.map(({ path, reason }) => [path, reason])).toEqual([
      ["A.pro", "notBackedUp"],
      ["B.pro", undefined],
    ]);
  });

  it("starts each folder with no backup", async () => {
    const { store, files } = folder("A.pro");
    const picked = [chosen("A.pro", store.get("A.pro")!)];
    await browserSource({ name: "Libraries" }).backUp(picked, files, async () => {});
    const saved = await browserSource({ name: "Libraries" }).save(request(picked, files));
    expect(saved!.files[0].reason).toBe("notBackedUp");
  });

  it("writes nothing without the person's leave, nor once another folder is on screen", async () => {
    const { store, files } = folder("A.pro");
    const original = store.get("A.pro")!;
    const source = browserSource({ name: "Libraries" });
    const picked = [chosen("A.pro", original)];
    await source.backUp(picked, files, async () => {});

    permission = "denied";
    await expect(source.save(request(picked, files))).rejects.toBeInstanceOf(PermissionNeeded);
    permission = "granted";
    expect(await source.save(request(picked, files, () => false))).toBeNull();
    expect(store.get("A.pro")).toBe(original);
  });
  it("counts a backup for the bytes it holds only: once a file is written, the next save of it needs a new one", async () => {
    const { store, files } = folder("A.pro");
    const source = browserSource({ name: "Libraries" });
    const picked = [chosen("A.pro", store.get("A.pro")!)];
    await source.backUp(picked, files, async () => {});
    expect((await source.save(request(picked, files)))!.files[0].written).toBe(true);
    const written = store.get("A.pro")!;

    const again = await source.save(request(picked, files));
    expect(again!.files[0]).toEqual(expect.objectContaining({ written: false, reason: "notBackedUp" }));
    expect(store.get("A.pro")).toBe(written);
  });

  it("backs up only the files the folder lists", async () => {
    const { store, files } = folder("A.pro");
    const source = browserSource({ name: "Libraries" });
    const a = chosen("A.pro", store.get("A.pro")!);
    const backup = await source.backUp([a, { ...a, path: "Gone.pro" }], files, async () => {});
    expect(backup.paths).toEqual(new Set(["A.pro"]));
  });

  it("writes nothing to a file it was handed no way to write", async () => {
    const { store, files } = folder("A.pro");
    const original = store.get("A.pro")!;
    const readOnly = new Map([["A.pro", { ...files.get("A.pro")!, write: undefined }]]);
    const source = browserSource({ name: "Libraries" });
    const picked = [chosen("A.pro", original)];
    await source.backUp(picked, readOnly, async () => {});

    const saved = await source.save(request(picked, readOnly));
    expect(saved!.files[0].written).toBe(false);
    expect(saved!.files[0].reason).toBeDefined();
    expect(store.get("A.pro")).toBe(original);
  });
});

describe("opening a folder in the browser", () => {
  const picked = (handle?: unknown) => ({ name: "Libraries", handle, files: [] });

  it("keeps the handle the picker hands over, and writes through it", async () => {
    const handle = { name: "Libraries" };
    picker.pick = async () => picked(handle);
    const opened = (await browserSource(null).open())!;
    expect(opened.name).toBe("Libraries");
    expect(opened.source.writes).toBe("page");
    // Kept only once the page takes the folder: an open overtaken by a later one is not.
    expect(picker.kept.size).toBe(0);
    opened.remember!();
    await vi.waitFor(() => expect(picker.kept.get("presentations.folder")).toBe(handle));
  });

  it("keeps nothing for a folder that came back as copies, which it can only hand corrected copies of", async () => {
    picker.pick = async () => picked();
    const opened = (await browserSource(null).open())!;
    expect(opened.source.writes).toBe("download");
    expect(opened.remember).toBeUndefined();
  });

  it("opens nothing when the person closes the picker", async () => {
    expect(await browserSource(null).open()).toBeNull();
  });

  it("says the picker is unavailable when it fails, and passes on a folder that would not read", async () => {
    picker.pick = async () => {
      throw new DOMException("Not allowed in a frame", "SecurityError");
    };
    await expect(browserSource(null).open()).rejects.toBeInstanceOf(PickerUnavailable);
    picker.pick = async () => {
      throw new FolderReadError(new Error("Libraries moved"));
    };
    await expect(browserSource(null).open()).rejects.toThrow("Libraries moved");
  });

  it("takes a folder read through the directory input as copies, and forgets the one remembered", async () => {
    picker.kept.set("presentations.folder", { name: "Old" });
    const opened = fromInput({} as FileList);
    expect(opened.name).toBe("Copies");
    expect(opened.source.writes).toBe("download");
    await vi.waitFor(() => expect(picker.kept.size).toBe(0));
  });

  it("forgets the folder remembered", async () => {
    picker.kept.set("presentations.folder", { name: "Libraries" });
    await browserSource(null).forget();
    expect(picker.kept.size).toBe(0);
  });
});

describe("reopening the folder open last time", () => {
  const handle = { name: "Libraries" };
  const read = { name: "Libraries", handle, files: [] };

  it("has nothing to reopen when nothing was remembered", async () => {
    expect(await browserSource(null).reopen()).toBeNull();
  });

  it("reads the folder again while its permission holds", async () => {
    picker.kept.set("presentations.folder", handle);
    picker.readHandle = async (saved) => (saved === handle ? read : null);
    const opened = (await browserSource(null).reopen()) as Opened;
    expect(opened.name).toBe("Libraries");
    expect(opened.source.writes).toBe("page");
  });

  it("forgets a folder that will no longer read", async () => {
    picker.kept.set("presentations.folder", handle);
    picker.readHandle = async () => {
      throw new Error("gone");
    };
    expect(await browserSource(null).reopen()).toBeNull();
    expect(picker.kept.size).toBe(0);
  });

  it("offers a folder whose permission lapsed by name, and reads it once the person gives it back", async () => {
    picker.kept.set("presentations.folder", handle);
    picker.readHandle = async () => read;
    picker.readPermission = "prompt";
    const pending = (await browserSource(null).reopen()) as Pending;
    expect(pending).toEqual(expect.objectContaining({ pending: true, name: "Libraries" }));

    expect(await pending.resume()).toBeNull();
    picker.readPermission = "granted";
    expect((await pending.resume())!.name).toBe("Libraries");
  });

  it("names a lapsed folder whose handle has no name as nothing", async () => {
    picker.kept.set("presentations.folder", {});
    picker.readPermission = "prompt";
    expect(((await browserSource(null).reopen()) as Pending).name).toBe("");
  });
});

describe("browserSource with copies it cannot write back", () => {
  it("hands over corrected copies and leaves the folder alone", async () => {
    const { store, files } = folder("A.pro");
    const original = store.get("A.pro")!;
    const source = browserSource(null);
    expect(source.writes).toBe("download");

    const saved = await source.save(request([chosen("A.pro", original)], files));
    expect(saved!.copies).toMatch(/^propresenter-fixed-\d{8}-\d{4}\.zip$/);
    expect(downloaded.map(({ name }) => name)).toEqual([saved!.copies]);
    expect(saved!.files).toEqual([expect.objectContaining({ path: "A.pro", written: false })]);
    expect(saved!.files[0].reason).toBeUndefined();
    expect(store.get("A.pro")).toBe(original);
  });

  it("hands over no copy of a file the folder no longer lists", async () => {
    const { store, files } = folder("A.pro");
    const a = chosen("A.pro", store.get("A.pro")!);
    const saved = await browserSource(null).save(request([{ ...a, path: "Gone.pro" }], files));
    expect(saved!.files).toEqual([expect.objectContaining({ path: "Gone.pro", written: false, reason: expect.any(String) })]);
  });
});
