import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { supportDir } from "./database";
import { type Registry } from "./registry";

/**
 * Which workspace ProPresenter 20 or 21 has open, as it records it itself.
 *
 * Without this, a computer on 20 or 21 is read by guessing: `Documents/ProPresenter`
 * if it is there, which may be an abandoned library, or the one workspace made
 * elsewhere, which fails as soon as there are two. ProPresenter knows, and
 * writes it down:
 *
 * - on Windows, in `PathSettings.proPaths` beside the workspaces: one line,
 *   `Workspaces=["…"];`, each entry a JSON object escaped as a string twice
 *   over, so its quotes read `\\u0022` in the file, with `Name`, `Active` and
 *   `Path`;
 * - on macOS, in the `userWorkspaces` preference of
 *   `com.renewedvision.propresenter`: a data value holding a JSON array of
 *   `{ "isActive", "name", "url" }`, the url a `file://` one. Seen on 20.0.1.
 *
 * Both go stale at the upgrade to 22, which reads the Windows file once as its
 * "legacy Windows preferences" and leaves both naming the old folder. So the
 * record is only asked when ProPresenter 22 has registered no workspace
 * (`defaultWorkspace`), and not when its registry cannot be read to say so.
 *
 * Read only. The preferences are read through `defaults export`, which asks
 * the preferences daemon rather than a property list on disk that may not have
 * been flushed yet, and never `defaults write`.
 */

export interface RecordedWorkspace {
  name: string;
  /** As recorded: ProPresenter writes a trailing separator, and nothing says the folder is still there. */
  path: string;
  active: boolean;
}

/** `PathSettings.proPaths`, beside ProPresenter's workspaces on Windows. */
export function proPathsFile(): string {
  return path.join(supportDir(), "PathSettings.proPaths");
}

const PREFERENCES_DOMAIN = "com.renewedvision.propresenter";

/**
 * A string decoded until it is no longer one: the file escapes each entry as
 * a string inside a string, and nothing says that will not change to one
 * level, so each level is undone until an object comes out. A level that is
 * not JSON on its own is still a string's contents, its escapes undone by
 * quoting it.
 */
function unwrap(value: unknown): unknown {
  for (let level = 0; level < 4 && typeof value === "string"; level++) {
    try {
      value = JSON.parse(value);
    } catch {
      value = JSON.parse(`"${value}"`);
    }
  }
  return value;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Each entry a reader makes of one, skipping any it cannot make sense of rather than losing the rest with it. */
function eachEntry(entries: unknown, read: (entry: unknown) => RecordedWorkspace | undefined): RecordedWorkspace[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    try {
      const found = read(entry);
      return found ? [found] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The workspaces `PathSettings.proPaths` lists. Empty for anything that does
 * not read as one. The `Workspaces` line is found wherever it is, in case
 * the file keeps other settings beside it.
 */
export function parseProPaths(text: string): RecordedWorkspace[] {
  const list = /^\s*Workspaces\s*=\s*(\[.*\])\s*;?\s*$/m.exec(text.replace(/^\uFEFF/, ""));
  if (!list) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(list[1]);
  } catch {
    return [];
  }
  return eachEntry(entries, (raw) => {
    const entry = unwrap(raw);
    if (!isObject(entry) || typeof entry.Path !== "string" || entry.Path === "") return undefined;
    return { name: typeof entry.Name === "string" ? entry.Name : "", path: entry.Path, active: entry.Active === true };
  });
}

/**
 * The workspaces the `userWorkspaces` preference lists, from the preferences
 * as `defaults export` prints them: an XML property list, the value a
 * `<data>` element of base64. Empty for anything that does not read as one;
 * an entry whose url is not a local file's is left out.
 */
export function parseUserWorkspaces(plist: string): RecordedWorkspace[] {
  const data = /<key>userWorkspaces<\/key>\s*<data>([^<]*)<\/data>/.exec(plist);
  if (!data) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(Buffer.from(data[1].replace(/\s+/g, ""), "base64").toString("utf8"));
  } catch {
    return [];
  }
  return eachEntry(entries, (entry) => {
    if (!isObject(entry) || typeof entry.url !== "string" || !entry.url.startsWith("file:")) return undefined;
    // Throws for a url no local path can be made of (another host's, on macOS), which is left out.
    return { name: typeof entry.name === "string" ? entry.name : "", path: fileURLToPath(entry.url), active: entry.isActive === true };
  });
}

/**
 * ProPresenter's preferences as `defaults export` prints them, or nothing
 * where it cannot: not macOS, no such domain, or a command that hangs.
 */
export function exportPreferences(command = "/usr/bin/defaults"): Promise<string> {
  return new Promise((resolve) => {
    execFile(command, ["export", PREFERENCES_DOMAIN, "-"], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      resolve(error ? "" : stdout)
    );
  });
}

/** Where to read each system's record; a test gives its own. */
export interface RecordReaders {
  proPaths: () => Promise<string>;
  preferences: () => Promise<string>;
}

const systemReaders: RecordReaders = {
  proPaths: () => fs.readFile(proPathsFile(), "utf8"),
  preferences: () => exportPreferences(),
};

/** The workspaces ProPresenter 20 or 21 records on this system. Empty where it has none, or it does not read. */
export async function recordedWorkspaces(
  platform: NodeJS.Platform = process.platform,
  readers: RecordReaders = systemReaders
): Promise<RecordedWorkspace[]> {
  if (platform === "win32") return parseProPaths(await readers.proPaths().catch(() => ""));
  if (platform === "darwin") return parseUserWorkspaces(await readers.preferences().catch(() => ""));
  return [];
}

/**
 * The folder of the one workspace the record marks active, if it is still a
 * folder: a record naming one that was moved or deleted is no answer, and
 * neither is one marking two, which leaves the order without it. Nor is a
 * relative path, which would name whatever folder this process runs in.
 */
export async function recordedActive(recorded: readonly RecordedWorkspace[]): Promise<string | undefined> {
  const active = recorded.filter((w) => w.active);
  if (active.length !== 1 || !path.isAbsolute(active[0].path)) return undefined;
  const folder = path.resolve(active[0].path);
  return (await fs.stat(folder).catch(() => undefined))?.isDirectory() ? folder : undefined;
}

/**
 * The workspace ProPresenter 20 or 21 has open, asked only where
 * ProPresenter 22 has registered no workspace at all, one whose folder has
 * gone included: the upgrade leaves the older record naming the folder it
 * upgraded from. A registry that could not be read may hold one, so the
 * record is not asked then either. One rule for every place that asks which workspace is open
 * (the default, the command line's `active`, `find_workspaces`), so they
 * never disagree. `recorded` is this system's own record unless given.
 */
export async function olderActive(
  registry: { workspaces: readonly unknown[] } & Pick<Registry, "problem">,
  recorded?: readonly RecordedWorkspace[]
): Promise<string | undefined> {
  if (registry.workspaces.length > 0 || registry.problem !== undefined) return undefined;
  return recordedActive(recorded ?? (await recordedWorkspaces()));
}
