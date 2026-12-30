import type { DesktopBridge, NativeFolder } from "@presenter-garage/core/lib/desktop";
import type { FolderFile } from "@presenter-garage/core/lib/folder";
import { macroFixRequest, macroUuidOf, shownAs } from "@presenter-garage/core/lib/macro-fixes";
import type { FolderSource, Opened } from "./source";

/**
 * A folder the desktop shell opens, or the MCP server serving the page,
 * through `DesktopBridge`.
 *
 * The page never writes here: a save sends the shell the lines and macros
 * as they were shown, and the shell reads each file again, works each fix
 * out again from what it read, and backs up, writes and reads back only the
 * ones that come out as shown (`applyPlan()` in `packages/node`). So there
 * is no backup for the page to take. The served bridge only reads, and
 * writes `none`.
 */
export function bridgeSource(bridge: DesktopBridge): FolderSource {
  const opened = (folder: NativeFolder): Opened => ({ name: folder.name, files: nativeFiles(bridge, folder), native: folder, source });
  const source: FolderSource = {
    access: bridge.readOnly ? "served" : "native",
    writes: bridge.readOnly ? "none" : "shell",
    shell: {
      loadTeamRules: () => bridge.loadTeamRules(),
      readConfiguration: () => bridge.readConfiguration(),
      workspaces: () => bridge.workspaces(),
      showBackups: (folder) => bridge.showBackups(folder),
      openWorkspace: async (root) => opened(await bridge.openWorkspace(root)),
    },
    history: {
      history: (path) => bridge.history(path),
      revision: (path, id) => bridge.revision(path, id),
      compareRevisions: (path, from, to) => bridge.compareRevisions(path, from, to),
    },
    // Only where the shell writes: the served bridge refuses every one of these.
    stopped: bridge.readOnly
      ? null
      : {
          stoppedRun: () => bridge.stoppedRun(),
          recover: async (journal, choices) => {
            const { folder, ...done } = await bridge.recover(journal, choices);
            return { ...done, ...(folder && { listed: { native: folder, files: nativeFiles(bridge, folder) } }) };
          },
          closeStoppedRun: (journal) => bridge.closeStoppedRun(journal),
        },
    open: async () => {
      const folder = await bridge.pickFolder();
      return folder && opened(folder);
    },
    reopen: async () => {
      const folder = await bridge.reopenLast();
      return folder && opened(folder);
    },
    forget: () => bridge.forgetLast(),
    // Never offered: the page takes a backup only where a source writes `page`.
    backUp: () => Promise.reject(new Error("backUp is not offered where the shell writes")),
    async save({ chosen, files, kinds, onFile }) {
      await onFile(chosen[0]?.path ?? "", 0, chosen.length);
      const result = await bridge.applyFixes(
        chosen.map((plan) => {
          const native = files.get(plan.path)?.native;
          return {
            path: native?.path ?? plan.path,
            sha256: native?.sha256 ?? "",
            kinds,
            lines: plan.fixes.map(({ boxIndex, lineIndex, before, after }) => ({ boxIndex, lineIndex, before, after })),
            // Each macro as asked and as it was said, which the shell plans again and compares.
            ...(plan.macros.length > 0 && {
              changes: plan.macros.map((row) => ({ request: macroFixRequest(row), shown: shownAs(row.change!), uuid: macroUuidOf(row.change!) })),
            }),
          };
        })
      );
      // The shell answers by real path; the page lists each file by its path inside the folder.
      const listedAs = new Map([...files.values()].map((file) => [file.native?.path, file.path]));
      return { ...result, files: result.files.map((file) => ({ ...file, path: listedAs.get(file.path) ?? file.path })) };
    },
  };
  return source;
}

/**
 * A folder the shell opened, as the files the scan reads. Each is read
 * through the shell, which hands back the hash it was read at; that is kept
 * on the file, for a save to send back.
 */
function nativeFiles(bridge: DesktopBridge, folder: NativeFolder): FolderFile[] {
  return folder.files.map((file) => {
    const native: NonNullable<FolderFile["native"]> = { path: file.path };
    return {
      path: file.relative,
      name: file.name,
      size: 0,
      native,
      read: async () => {
        const { bytes, sha256 } = await bridge.read(file.path);
        native.sha256 = sha256;
        return bytes;
      },
    };
  });
}
