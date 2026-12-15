import path from "node:path";

/**
 * What every answer is held to, so it carries only what the reader needs
 * (docs/adr/0004-mcp-payloads.md): a path inside the workspace said
 * relative to it, beside a `root` said once, and nothing that holds nothing.
 */

/**
 * A path inside `root`, as an answer says it: relative to the root, with
 * `/` between its parts, which every tool takes back; the root itself is
 * `.`. One outside it -- a backup, a review folder, another workspace --
 * stays as it is.
 */
export function inRoot(root: string, file: string): string {
  const relative = path.relative(root, file);
  if (relative === "") return ".";
  // `..` alone or as the first part leads out; a name that only starts with it (`..Songs`) is inside.
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return file;
  return relative.split(path.sep).join("/");
}

/**
 * `value` without a property that holds nothing -- undefined, null or an
 * empty list -- in any object, at any depth. An empty string is left: an
 * empty line of a slide is a line, so whether `""` means nothing is the
 * caller's to say. A list's own items are kept as they are.
 */
export function lean<T>(value: T): T {
  if (Array.isArray(value)) return value.map(lean) as T;
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const kept: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined || item === null || (Array.isArray(item) && item.length === 0)) continue;
    kept[key] = lean(item);
  }
  return kept as T;
}
