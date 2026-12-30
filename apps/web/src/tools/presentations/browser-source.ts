import { download, stamp } from "@presenter-garage/core/lib/download";
import {
  folderAccess,
  FolderReadError,
  isPresentationFile,
  pickFolder,
  readFolderFromInput,
  readFolderHandle,
  type PickedFolder,
} from "@presenter-garage/core/lib/folder";
import { fixFiles, type FixOutcome } from "@presenter-garage/core/lib/fixes";
import type { FileOutcome } from "@presenter-garage/core/lib/outcomes";
import { zip } from "@presenter-garage/core/lib/zip";
import { forget, handlePermission, keep, KEYS, remember, requestHandlePermission } from "../../lib/persistence";
import { asEdits, PermissionNeeded, PickerUnavailable, type FolderSource, type Opened } from "./source";

/**
 * A folder the browser opened itself: through the picker, which hands over
 * a handle the page can write back through (`page`), or through the
 * directory input, whose files are copies with no way back to the folder
 * (`download`: corrected copies handed over instead).
 *
 * Guard 2 is kept here, not only by the button that stays disabled until a
 * backup is taken: `backUp()` records the path and SHA-256 of every file it
 * put in the archive, and `save()` refuses, as `notBackedUp`, any file that
 * archive does not hold or whose bytes have changed since. A save that
 * reached this page some other way than the button still writes nothing
 * that was not backed up first. Each file goes through `fixFiles()`, its
 * lines and macros together in one `applyFixes()`, so it is checked against
 * the schema and read back before it reaches the folder (guards 1 and 4).
 *
 * One source to a folder: a folder opened afresh starts with no backup.
 */
export function browserSource(handle: unknown): FolderSource {
  const access = folderAccess();
  /** What the last `backUp()` put in its archive: each file's path, and the SHA-256 of the bytes it held. */
  let zipped = new Map<string, string>();

  return {
    access,
    writes: handle ? "page" : "download",
    shell: null,
    history: null,
    stopped: null,
    async open() {
      let folder;
      try {
        folder = await pickFolder(isPresentationFile);
      } catch (e) {
        if (e instanceof FolderReadError) throw e;
        // The picker can be unavailable for reasons the reader cannot act on --
        // an embedded frame, a policy, a browser that claims the API and then
        // refuses. The directory input gets them a result instead of an error,
        // at the cost of not being able to write back. Only the picker: a
        // folder that was picked and then failed to read is not a picker that
        // is missing.
        throw new PickerUnavailable();
      }
      if (!folder) return null;
      // Only a real handle is worth keeping; the input fallback hands over
      // copies with no path back to the folder.
      const kept = folder.handle;
      return kept ? { ...opened(folder), remember: () => void keep(KEYS.presentationsFolder, kept) } : opened(folder);
    },
    /**
     * A directory handle survives in IndexedDB, but permission may not: it
     * can lapse once the last tab for the origin closes. Where it is still
     * granted the folder is simply read again; where it is not, asking again
     * needs a user gesture, so the folder is offered as a button rather than
     * asked for on load.
     */
    async reopen() {
      const saved = await remember<unknown>(KEYS.presentationsFolder);
      if (!saved) return null;
      if ((await handlePermission(saved, "read")) !== "granted") {
        return {
          pending: true,
          name: (saved as { name?: string }).name ?? "",
          resume: async () => {
            if ((await requestHandlePermission(saved, "read")) !== "granted") return null;
            return opened(await readFolderHandle(saved, isPresentationFile));
          },
        };
      }
      try {
        return opened(await readFolderHandle(saved, isPresentationFile));
      } catch {
        // The folder may have moved or been removed since.
        await forget(KEYS.presentationsFolder);
        return null;
      }
    },
    forget: () => forget(KEYS.presentationsFolder),
    async backUp(chosen, files, onFile) {
      const entries: { path: string; bytes: Uint8Array }[] = [];
      for (const [index, plan] of chosen.entries()) {
        await onFile(plan.path, index, chosen.length);
        const file = files.get(plan.path);
        if (file) entries.push({ path: plan.path, bytes: await file.read() });
      }
      // Compressing the lot gets no step of its own: a whole workspace is 37 MB
      // of presentations and deflates in under three hundred milliseconds.
      const name = `propresenter-backup-${stamp()}.zip`;
      const archive = await zip(entries);
      const hashes = new Map(await Promise.all(entries.map(async ({ path, bytes }) => [path, await sha256(bytes)] as const)));
      download(name, archive, "application/zip");
      zipped = hashes;
      return { name, paths: new Set(hashes.keys()) };
    },
    async save({ chosen, files, onFile, current }) {
      const read = async (path: string) => {
        const file = files.get(path);
        if (!file) throw new Error(path);
        return file.read();
      };
      if (!handle) {
        // Nothing can be written: hand over corrected copies.
        const result = await fixFiles(asEdits(chosen), { read, onFile });
        const entries = result.filter((outcome) => outcome.bytes).map((outcome) => ({ path: outcome.path, bytes: outcome.bytes! }));
        const copies = `propresenter-fixed-${stamp()}.zip`;
        download(copies, await zip(entries), "application/zip");
        return { files: result.map((outcome) => fileOutcome(outcome, false)), copies };
      }
      // Scanning only ever asked to read. Writing is a separate promise, made
      // here where the reader has just asked for it and a gesture is in hand.
      if ((await requestHandlePermission(handle, "readwrite")) !== "granted") throw new PermissionNeeded();
      // A folder opened while the prompt was up is the one on screen now.
      if (!current()) return null;
      const unbacked = new Set<string>();
      const result = await fixFiles(asEdits(chosen), {
        // Guard 2: the bytes about to be fixed are the bytes the last backup holds, or the file is left alone.
        read: async (path) => {
          const bytes = await read(path);
          if (zipped.get(path) !== (await sha256(bytes))) {
            unbacked.add(path);
            throw new Error(path);
          }
          return bytes;
        },
        write: async (path, bytes) => {
          const file = files.get(path);
          if (!file?.write) throw new Error(path);
          await file.write(bytes);
        },
        onFile,
      });
      return {
        files: result.map((outcome) =>
          unbacked.has(outcome.path) ? { ...fileOutcome(outcome, false), reason: "notBackedUp" } : fileOutcome(outcome, !outcome.reason)
        ),
      };
    },
  };
}

/** A folder read through the directory input: copies, so corrected copies are all that can be handed back. */
export function fromInput(picked: FileList): Opened {
  // It supersedes the remembered folder, as one chosen through the picker
  // does, and has no handle to keep in its place: forget the old one rather
  // than bring it back on the next visit.
  void forget(KEYS.presentationsFolder);
  return opened(readFolderFromInput(picked, isPresentationFile));
}

const opened = (folder: PickedFolder): Opened => ({ name: folder.name, files: folder.files, source: browserSource(folder.handle ?? null) });

const fileOutcome = ({ path, lines, structural, reason }: FixOutcome, written: boolean): FileOutcome => ({
  path,
  lines,
  ...(structural ? { structural } : {}),
  written,
  ...(reason ? { reason } : {}),
});

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
