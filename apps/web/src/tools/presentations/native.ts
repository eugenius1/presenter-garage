import type { FolderFile } from "@presenter-garage/core/lib/folder";
import type { DesktopBridge, NativeFolder } from "@presenter-garage/core/lib/desktop";

/**
 * A folder the desktop shell opened, as the files the scan reads. Each is
 * read through the shell, which hands back the hash it was read at; that is
 * kept on the file, for a save to send back.
 */
export function nativeFiles(bridge: DesktopBridge, folder: NativeFolder): FolderFile[] {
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
