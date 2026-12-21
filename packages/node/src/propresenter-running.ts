import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * Whether ProPresenter is running on this computer, from the system's own
 * list of processes: `ps` on a Mac or Linux, `tasklist` on Windows. A list
 * that cannot be had throws, and the caller refuses rather than guess.
 *
 * Only a folder of `.pro` files' playlists ask: ProPresenter 7 keeps them
 * open and writes them back when it quits, over whatever was written
 * meanwhile. A ProPresenter 22 workspace is refused by its store's lock
 * instead, which is more than a process check (AGENTS.md).
 */

const run = promisify(execFile);

/** A process name, as either list gives it, that is ProPresenter's: its app's binary, whatever its version says. */
export const isProPresenter = (name: string): boolean => /(^|[\\/])ProPresenter( \d+)?(\.exe)?$/i.test(name.trim().replace(/^"|"$/g, ""));

export async function propresenterRunning(): Promise<boolean> {
  if (process.platform === "win32") {
    const { stdout } = await run("tasklist", ["/FO", "CSV", "/NH"], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    return stdout.split(/\r?\n/).some((line) => isProPresenter(line.split(",")[0] ?? ""));
  }
  const { stdout } = await run("ps", ["-A", "-o", "comm="], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.split("\n").some(isProPresenter);
}
