import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderFile } from "@presenter-garage/core/lib/folder";
import { examine } from "@presenter-garage/core/lib/examine";
import { planFixes } from "@presenter-garage/core/lib/fixes";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { browserSource } from "../browser-source";
import { PermissionNeeded, type Chosen, type SaveRequest } from "../source";

/**
 * The browser's own write path, guard 2 above all: whatever the button
 * says, the source writes nothing the last backup it handed over does not
 * hold exactly as it is now.
 */

const downloaded: { name: string; bytes: Uint8Array }[] = [];
let permission: PermissionState = "granted";

vi.mock("@presenter-garage/core/lib/download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@presenter-garage/core/lib/download")>()),
  download: (name: string, bytes: Uint8Array) => {
    downloaded.push({ name, bytes });
    return name;
  },
}));

vi.mock("../../../lib/persistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/persistence")>()),
  requestHandlePermission: async () => permission,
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
});
