import path from "node:path";
import { detectLanguage, type Lang } from "@presenter-garage/core/i18n/core";
import { editSlides, isLine } from "@presenter-garage/core/lib/edit";
import { changesPath, wordsFor, type Destination } from "@presenter-garage/core/lib/change-words";
import type { ChangeOnSlides, LineChange } from "@presenter-garage/core/lib/change-view";
import { ownPlaylistChanges, plannedChange, type Plan, type PlannedFile } from "@presenter-garage/node/edits";
import { inRoot } from "@presenter-garage/node/operations/lean";

/**
 * What the MCP server's form and page share about saying a change: each
 * edit of a plan as a person is shown it, what they are told before a
 * write, and the language a form speaks where the plan names none. The
 * words themselves are core's (`change-words.ts`), in the person's
 * language; what the model reads stays English.
 */

/** Each edit of a file as a person is shown it, with the slides it is on. */
export function shownChanges(file: PlannedFile): ChangeOnSlides[] {
  return file.edits.map(({ n, edit, styling }) => {
    if (!isLine(edit)) return { change: plannedChange(n, edit), slides: editSlides(edit) };
    const line: LineChange = {
      n,
      kind: "line",
      slideIndex: edit.slideIndex,
      ...(edit.groupName !== undefined && { group: edit.groupName }),
      boxIndex: edit.boxIndex,
      lineIndex: edit.lineIndex,
      ...(edit.insert && { insert: edit.insert }),
      before: edit.before,
      after: edit.after,
      ...(styling && { styling }),
    };
    return { change: line, slides: [edit.slideIndex] };
  });
}

/**
 * Every document a plan writes, as a write's destination and warnings see
 * them: its presentations, and its playlist document as one more, with no
 * edits of its own here (its changes are said by `playlistWords()`).
 */
export const writtenFiles = (plan: Pick<Plan, "files" | "playlists">): PlannedFile[] => [
  ...plan.files,
  ...(plan.playlists
    ? [{ path: plan.playlists.path, name: "Playlists", sha256: plan.playlists.sha256, ...(plan.playlists.database && { database: plan.playlists.database }), edits: [] }]
    : []),
];

/** What a plan's changes come to, in the reader's words: in its presentations, and to the playlists. */
export function changesAsked(plan: Pick<Plan, "files" | "playlists">, lang: Lang): string {
  const words = wordsFor(lang);
  const p = words.t.playlistChange;
  const fileChanges = plan.files.reduce((sum, f) => sum + f.edits.length, 0);
  // An entry following a song renamed or moved is said with that change, never counted apart.
  const playlistChanges = ownPlaylistChanges(plan.playlists).length;
  const inFiles = words.changesIn(fileChanges, plan.files.length);
  const toPlaylists = words.plural(p.playlistChanges, playlistChanges);
  if (playlistChanges === 0) return inFiles;
  return fileChanges === 0 ? toPlaylists : words.f(p.withPlaylists, { changes: inFiles, playlists: toPlaylists });
}

/** Whether anything in these files is in a Cloud workspace, and in a database at all: what a person is told before a write. */
export const writingTo = (files: readonly PlannedFile[]) => ({
  cloud: files.some((file) => file.database?.cloud === true),
  database: files.some((file) => file.database !== undefined),
});

/**
 * The library a presentation is in, as a person is told it: the folder
 * directly under the workspace's `Libraries` that holds it, which in a ProPresenter 22
 * workspace is its library; elsewhere its folder relative to the workspace,
 * or the workspace's own folder's name for a file straight inside it.
 */
export function libraryNamed(root: string, file: string): string {
  return libraryOf(root, file).name;
}

/** The library a file is in: the folder that is it, relative to the workspace, and its name as a person is told it. */
function libraryOf(root: string, file: string): { folder: string; name: string } {
  const parts = path.relative(root, path.resolve(root, file)).split(path.sep);
  // Only the workspace's own `Libraries`: a folder of that name elsewhere, or inside a library, is just a folder.
  if (parts[0] === "Libraries" && parts.length > 2) return { folder: `Libraries/${parts[1]}`, name: parts[1] };
  const folder = parts.slice(0, -1).join("/");
  return { folder, name: folder || path.basename(root) };
}

/** How a label reads to a person: case and Unicode normalisation aside, as macOS keeps a file's name decomposed and a stored name may not be. */
const asRead = (label: string) => label.normalize("NFC").toLowerCase();

/** Which of these labels read as another does. */
function alike(labels: readonly string[]): boolean[] {
  const count = new Map<string, number>();
  for (const label of labels) count.set(asRead(label), (count.get(asRead(label)) ?? 0) + 1);
  return labels.map((label) => count.get(asRead(label))! > 1);
}

/**
 * Each label as given where no other reads the same; each that does, by
 * its fallback instead; and every one by its fallback where even that
 * leaves two alike (a fallback reading as another's label). Fallbacks
 * that are distinct, as paths in one workspace are, make the result so.
 */
export function readApart(labels: readonly string[], fallbacks: readonly string[]): string[] {
  const clash = alike(labels);
  const once = labels.map((label, i) => (clash[i] ? fallbacks[i] : label));
  return alike(once).some(Boolean) ? [...fallbacks] : once;
}

/**
 * The library each file is in, as `libraryNamed()` says it, but never two
 * alike: where two libraries would read the same (`Libraries/Chants` and a
 * folder `Chants`), each is said by its folder relative to the workspace.
 */
export function librariesNamed(root: string, files: readonly string[]): string[] {
  const of = files.map((file) => libraryOf(root, file));
  const folders = [...new Set(of.map(({ folder }) => folder))];
  const said = readApart(
    folders.map((folder) => of.find((library) => library.folder === folder)!.name),
    folders.map((folder) => folder || ".")
  );
  return of.map(({ folder }) => said[folders.indexOf(folder)]);
}

/**
 * The libraries these presentations are in and each presentation, as the
 * confirmation names them, never two alike: a presentation by the name it
 * holds, after its library where there are several, and by its path in
 * the workspace, its file's own name, wherever that would read as another.
 */
export function presentationsNamed(root: string, files: readonly { path: string; name: string }[]): { libraries: string[]; names: string[] } {
  const libraryOf = librariesNamed(
    root,
    files.map((file) => file.path)
  );
  const libraries = [...new Set(libraryOf)];
  const names = readApart(
    files.map((file, i) => (libraries.length > 1 ? `${libraryOf[i]}/${file.name}` : file.name)),
    files.map((file) => inRoot(root, file.path).replace(/\.pro$/i, ""))
  );
  return { libraries, names };
}

/** The workspace a plan was made in: its root, and its name as the session opened it. */
export interface PlannedIn {
  root: string;
  name: string;
}

/**
 * What these files are written into, one to each root, in the order the
 * plan first names it: a ProPresenter 22 workspace by its name, never its
 * folder, which ends in a UUID; a folder of `.pro` files by its path, or
 * where `portable`, for a page to send to someone, by its last segment
 * alone. Whether a workspace is a Cloud one is its files', as the warning's.
 *
 * Only the workspace a plan was made in has a name here, and every plan
 * today writes there alone; a database root of any other would be named by
 * its folder's last segment.
 */
export function destinations(files: readonly PlannedFile[], made: PlannedIn, { portable = false } = {}): Destination[] {
  const roots = new Map<string, Destination>();
  for (const file of files) {
    const root = file.database?.root ?? made.root;
    const to = roots.get(root) ?? { name: "", database: false, cloud: false };
    to.database ||= file.database !== undefined;
    to.cloud ||= file.database?.cloud === true;
    roots.set(root, to);
  }
  return [...roots].map(([root, to]) => ({
    ...to,
    name: to.database ? (root === made.root ? made.name : path.basename(root)) : portable ? path.basename(root) : root,
  }));
}

/**
 * What a person is told before anything in these files is written, in
 * `lang`: what it goes into, a Cloud workspace's warning, and to close
 * ProPresenter, or to quit it where a presentation is renamed or moved, or the
 * playlists changed (`playlists`). The warning without its opening sentence, which says only
 * that the workspace is a Cloud one: the heading before it, "Updating …
 * (Cloud workspace)", already has.
 */
export function beforeWriting(
  files: readonly PlannedFile[],
  made: PlannedIn,
  lang: Lang = "en",
  playlists = false
): { to: string[]; cloud: string; closed: string } {
  const words = wordsFor(lang);
  const { cloud, database } = writingTo(files);
  const paths = files.some((file) => file.edits.some(({ edit }) => changesPath(edit.kind)));
  // The playlist document is one more file, with no edits of its own (`writtenFiles()`): every presentation has some.
  const presentations = files.some((file) => file.edits.length > 0);
  const { closed } = words.beforeWriting({ cloud, database, paths, playlists, presentations });
  const to = destinations(files, made).map(words.writingTo);
  return { to, cloud: cloud ? words.cloudWarning(presentations, playlists) : "", closed };
}

/**
 * A confirmation's message: paragraphs with an empty line between them, each
 * of lines, those with nothing to say left out. A client shows the message
 * with its lines as they are, or as one text, so each line reads alone.
 */
export const paragraphs = (...parts: readonly (readonly (string | false)[])[]): string =>
  parts
    .map((lines) => lines.filter(Boolean).join("\n"))
    .filter(Boolean)
    .join("\n\n");

/**
 * The language of the person at this computer, for a form whose plan names
 * none: the locale the server was started in (the first of `LC_ALL`,
 * `LC_MESSAGES` and `LANG` set, else what `Intl` says), and English where
 * that is not French.
 */
export function osLanguage(env: NodeJS.ProcessEnv = process.env): Lang {
  // The first of these that is set decides, as it does for every program: LANG=fr_FR under LC_ALL=de_DE is German, so English here.
  const set = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(Boolean) ?? Intl.DateTimeFormat().resolvedOptions().locale;
  // fr_FR.UTF-8@euro as fr-FR; C and POSIX name no language.
  const tag = set.replace(/[.@].*$/, "").replace(/_/g, "-");
  return tag === "C" || tag === "POSIX" ? "en" : detectLanguage([tag]);
}
