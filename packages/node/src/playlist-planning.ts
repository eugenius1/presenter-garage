import path from "node:path";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { checkFidelity, type RawDoc } from "@presenter-garage/core/lib/decode";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { decodeMediaDocument, rawItems, stripImportPrefix } from "@presenter-garage/core/lib/model";
import { decodePresentation } from "@presenter-garage/core/lib/presentation";
import { PlaylistError, type PlaylistRequest, type SongRef } from "@presenter-garage/core/lib/playlist-change";
import { playlistModel } from "@presenter-garage/core/lib/playlist-model";
import { entryNamed, entryNames, findPlaylist, planPlaylistChanges, playlistNeeds, seenOf } from "@presenter-garage/core/lib/playlist-plan";
import { viewPlaylistChanges } from "@presenter-garage/core/lib/playlist-view";
import { playlistWords } from "@presenter-garage/core/lib/playlist-words";
import type { ShowLocation } from "@presenter-garage/core/lib/playlists";
import { documentAt } from "./database";
import { readRowForPlanning } from "./database-write";
import { sha256 } from "./hash";
import { LossyFile } from "./paths";
import { mediaBinEntries, mediaWanted, rehearsePlaylists, withMediaHashes, withTemplateHashes, type MediaBin } from "./playlist-loro";
import type { Plan, PlannedFile, PlannedPlaylists } from "./plans";
import { pathAfter } from "./path-change";
import { entryRule, entrySaid, type ClassedEntry } from "./entry-rule";
import { entriesPlaying, playlistNodes, readPresentationPlaylists, type Playlist } from "./playlists";
import { presentationName } from "./presentations";
import { quoted } from "./renames";
import { findMediaBin, readFoundFile, readWorkspaceFile, resolveInRoots, UserError } from "./workspace";

/**
 * Playlist changes planned from what `plan_edits` is given: each song,
 * arrangement and media entry found in the workspace, the playlists read
 * where ProPresenter keeps them, and every change planned by its kind
 * (`planPlaylistChanges()` in core), numbered after the presentations'
 * changes. In a ProPresenter 22 workspace the changes are also made in
 * memory, and checked as the write will check them, so one the document
 * cannot take is refused before anybody is asked. Writes nothing.
 * docs/adr/0006-playlist-edits.md.
 */

/** Where an entry for a new one comes from in the media bin: its playlist's path, its place there, and its name. */
export interface MediaAsk {
  playlist: string;
  at: number;
  name: string;
}

/** The changes asked for, as `plan_edits` takes them, each list one kind. */
export interface PlaylistAsks {
  create?: { playlist: string }[];
  rename?: { playlist: string; name: string }[];
  add?: { playlist: string; at?: number; song?: string; arrangement?: string; header?: string; media?: MediaAsk }[];
  remove?: { playlist: string; at: number; name: string }[];
  move?: { playlist: string; at: number; name: string; to: string; toAt?: number }[];
  arrange?: { playlist: string; at: number; name: string; arrangement: string | null }[];
  point?: { playlist: string; at: number; name: string; song: string; arrangement?: string }[];
}

/**
 * A song the plan renames or moves (`pathAfter()`): its path now and the
 * path it would have, as real paths inside the workspace, and the number of
 * the change doing it, which each entry following it is written with.
 */
export interface FollowAsk {
  n: number;
  file: string;
  to: string;
}

/** Every song `files` rename or move, with the change doing it, as `planPlaylists()` makes its entries follow it. */
export function pathsChanged(files: readonly PlannedFile[]): FollowAsk[] {
  return files.flatMap((file) => {
    const change = file.edits.find(({ edit }) => edit.kind === "renamePresentation" || edit.kind === "movePresentation");
    const to = change && pathAfter(file.path, [change.edit]);
    return change && to !== undefined ? [{ n: change.n, file: file.path, to }] : [];
  });
}

/** How many changes the asks hold. */
export const askedCount = (asks: PlaylistAsks | undefined): number => Object.values(asks ?? {}).reduce((n, list) => n + (list?.length ?? 0), 0);

const { t } = createI18n("en");
const words = playlistWords("en");
const hashed = (text: string) => sha256(new TextEncoder().encode(text));

/** A song inside the workspace's libraries, as an entry names it, with its arrangements. Refused for anything else. */
async function songAt(roots: readonly string[], root: string, show: string, given: string): Promise<SongRef> {
  const real = await resolveInRoots(roots, given);
  const relative = path.relative(show, real).split(path.sep).join("/");
  const parts = relative.split("/");
  if (parts.length !== 3 || parts[0] !== "Libraries" || !/\.pro$/i.test(parts[2])) {
    throw new UserError(`${given}: not a presentation in one of the workspace's libraries, so no playlist entry can play it. Nothing was planned.`);
  }
  const { bytes } = await readFoundFile(real);
  const doc: any = decodePresentation(bytes);
  const arrangements = (doc.arrangements ?? [])
    .filter((a: any) => typeof a.uuid?.string === "string")
    .map((a: any) => ({ uuid: String(a.uuid.string), name: String(a.name ?? "") }));
  // Every presentation ProPresenter writes holds one; two without could not be told apart at apply time.
  if (!doc.uuid?.string) {
    throw new UserError(`${given} has no uuid, so a playlist entry for it could not be checked at apply as the same song. Nothing was planned.`);
  }
  const uuid = String(doc.uuid.string);
  return {
    path: relative,
    file: path.relative(root, real).split(path.sep).join("/"),
    name: String(doc.name || parts[2].replace(/\.pro$/i, "")),
    arrangements,
    at: real,
    uuid,
  };
}

/** A media bin entry, copied whole by the plan (`mediaEntry()`). */
async function mediaAt(roots: readonly string[], ask: MediaAsk): Promise<unknown> {
  const target = await findMediaBin(roots);
  if (!target) throw new UserError("No media bin found, so no media entry can be added. Nothing was planned.");
  const { bytes } = await readWorkspaceFile(roots, target);
  const doc: any = decodeMediaDocument(bytes);
  // Two media playlists can share a path: the entry is taken only from the one the request can name.
  const found = playlistNodes(doc).filter(({ path: p }) => p === ask.playlist);
  if (found.length > 1) {
    throw new UserError(`Media bin ${ask.playlist}: ${found.length} media playlists have that path, so which one the entry is in cannot be told. Rename one in ProPresenter first. Nothing was planned.`);
  }
  const item = found[0]?.node && rawItems(found[0].node)[ask.at];
  // A media bin labels a file without the prefix ProPresenter gives an imported one, as read_media shows it: either is taken, in either Unicode form.
  const unprefixed = (name: string) => entryNames(item).some((n) => stripImportPrefix(n).normalize("NFC") === name.normalize("NFC"));
  if (!item || !(entryNamed(item, ask.name) || unprefixed(ask.name))) {
    throw new UserError(`Media bin ${ask.playlist}, entry ${ask.at}: no entry ${JSON.stringify(ask.name)} there. Nothing was planned.`);
  }
  return item;
}


/** The entries whose song is gone, by uuid upper-cased: `read_playlists`' own reading, matched entry by entry. */
function missingIn(doc: RawDoc, playlists: readonly Playlist[]): Set<string> {
  const out = new Set<string>();
  playlistNodes(doc).forEach(({ node }, i) => {
    rawItems(node).forEach((item: any, j: number) => {
      if (playlists[i]?.items[j]?.missing && typeof item.uuid?.string === "string") out.add(item.uuid.string.toUpperCase());
    });
  });
  return out;
}

/** The song an entry plays, by the playlist (found as every request finds one) and its place, as `read_playlists` read it. */
function entryFile(doc: RawDoc, playlists: readonly Playlist[], request: PlaylistRequest, at: number): string | undefined {
  const model = playlistModel(doc);
  const found = findPlaylist(model, model, request.playlist, request);
  const i = playlistNodes(doc).findIndex(({ node }) => node.uuid?.string?.toUpperCase() === found.uuid);
  const entry = playlists[i]?.items[at];
  return entry?.kind === "presentation" && !entry.missing ? entry.file : undefined;
}

/**
 * In a ProPresenter 22 workspace, the media bin entries the changes put in a
 * playlist, as the workspace's own `PlaylistMedia` document holds them, and
 * that document's id: where `prepare()` reads them again inside the lock.
 * Refused for a media bin of another workspace, since a playlist plays only
 * its own workspace's media.
 */
async function mediaBinFor(roots: readonly string[], workspace: string, changes: Parameters<typeof mediaWanted>[0]): Promise<{ documentId: Uint8Array; entries: MediaBin }> {
  const target = await findMediaBin(roots);
  const stored = target ? await documentAt(target) : undefined;
  if (!stored || stored.database.root !== workspace || stored.document.kind !== "PlaylistMedia") {
    throw new UserError("A media entry is added to a ProPresenter 22 playlist only from the same workspace's media bin, and none was found. Nothing was planned.");
  }
  const row = await readRowForPlanning(stored.database, stored.document, { onlyRead: true });
  return { documentId: stored.document.id, entries: mediaBinEntries(row.snapshot, mediaWanted(changes)) };
}

/** What a refused request is, for its sentence. */
const said = (request: PlaylistRequest) =>
  request.kind === "followSong"
    ? `${request.from.file}, its playlist entry ${request.at} in ${JSON.stringify(request.playlist)}`
    : `Playlist ${JSON.stringify(request.playlist)} (${request.kind})`;

/** A song's path as an entry holds it, from ProPresenter's folder, and inside the workspace. */
const followedPath = (show: string, root: string, file: string) => ({
  path: path.relative(show, file).split(path.sep).join("/"),
  file: path.relative(root, file).split(path.sep).join("/"),
});

/**
 * Of `follows`, the songs an entry of `read`, the workspace's playlists as
 * they read now, plays: a song no entry plays has none to follow it, so its
 * rename or move plans nothing in the playlists, and is never refused for
 * them (`planPlaylists()` gates the whole document). In a folder of `.pro`
 * files, a song any entry follows or refuses, by the rule (`entryRule()`),
 * so `planPlaylists()` refuses it; in a ProPresenter 22 workspace, one a
 * tail of whose path is the song's (`entriesPlaying()`).
 */
export async function followsPlayed(root: string, read: { path: string; decoded: RawDoc; playlists: readonly Playlist[] }, follows: readonly FollowAsk[]): Promise<FollowAsk[]> {
  const touched = await touching(root, read, !!(await documentAt(read.path)));
  const played: FollowAsk[] = [];
  for (const ask of follows) if ((await touched(ask)).length > 0) played.push(ask);
  return played;
}

/**
 * The entries of a playlists read a song's rename or move touches: in a
 * folder of `.pro` files, as the rule classes them (`entryRule()`); in a
 * ProPresenter 22 workspace (`stored`), every entry a tail of whose path
 * is the song's, each followed, and every one a tail of whose path is
 * already where the song goes, however cased or composed, refusing it: it
 * would come to play the song.
 */
function touching(root: string, read: { path: string; decoded: RawDoc; playlists: readonly Playlist[] }, stored: boolean): (ask: FollowAsk) => Promise<ClassedEntry[]> {
  const show = path.dirname(path.dirname(read.path));
  if (stored) {
    const relative = (file: string) => path.relative(show, file).split(path.sep).join("/");
    return async (ask) => [
      ...entriesPlaying(read.decoded, read.playlists, relative(ask.file)).map(({ file: _, loose: __, ...entry }) => ({
        ...entry,
        verdict: "follow" as const,
        rule: "2b" as const,
      })),
      ...entriesPlaying(read.decoded, read.playlists, relative(ask.to), true).map(({ file: _, loose: __, ...entry }) => ({
        ...entry,
        verdict: "refuse" as const,
        rule: "2a" as const,
      })),
    ];
  }
  const rule = entryRule(read, root);
  return (ask) => rule({ file: ask.file, to: ask.to });
}

/**
 * The playlist changes asked for, and an entry following each song a
 * change of the plan renames or moves (`follows`) for every entry of the
 * document playing it, planned against the workspace's playlists as they
 * read now and numbered from `first`; or a `UserError` saying which cannot
 * be, and why, with nothing planned. An entry following a song is written
 * with the change it follows, never by itself: its `follows` is that
 * change's number, and it has no tick box (docs/adr/0006-playlist-edits.md).
 */
export async function planPlaylists(roots: readonly string[], root: string, asks: PlaylistAsks, first: number, follows: readonly FollowAsk[] = []): Promise<PlannedPlaylists> {
  // No change is planned from an arrangement's name as read: the songs a change plays are read on their own (`songAt()`).
  const read = await readPresentationPlaylists(root, undefined, { names: false });
  if (!read) throw new UserError("No presentation playlists found in this workspace, so none can be changed. Nothing was planned.");
  const stored = await documentAt(read.path);
  // ProPresenter's own folder: where `Playlists/Library` is, in a ProPresenter 22 workspace the workspace's own.
  const show = path.dirname(path.dirname(read.path));
  const location: ShowLocation = { root: show, platform: process.platform === "win32" ? "PLATFORM_WIN32" : "PLATFORM_MACOS" };
  const doc = read.decoded;

  let header: Pick<PlannedPlaylists, "sha256" | "database">;
  let snapshot: Uint8Array | undefined;
  let before: unknown;
  if (stored) {
    const row = await readRowForPlanning(stored.database, stored.document);
    header = { sha256: row.sha256, database: { root: stored.database.root, documentId: stored.document.id, ...(row.cloud && { cloud: true as const }) } };
    ({ snapshot, root: before } = row);
  } else {
    if (!checkFidelity(read.bytes).exportSafe) throw new LossyFile(`${read.path}: ${t.tools.presentations.refusals.lossy}. Nothing was planned.`);
    header = { sha256: sha256(read.bytes) };
  }

  const requests: PlaylistRequest[] = [];
  for (const { playlist } of asks.create ?? []) requests.push({ kind: "createPlaylist", playlist });
  for (const { playlist, name } of asks.rename ?? []) requests.push({ kind: "renamePlaylist", playlist, name });
  for (const ask of asks.add ?? []) {
    const sources = [ask.song, ask.header, ask.media].filter((s) => s !== undefined).length;
    if (sources !== 1) throw new UserError(`Playlist ${JSON.stringify(ask.playlist)}: an entry added is one of \`song\`, \`header\` or \`media\`. Nothing was planned.`);
    const source =
      ask.song !== undefined
        ? { song: await songAt(roots, root, show, ask.song), ...(ask.arrangement !== undefined && { arrangement: ask.arrangement }) }
        : ask.header !== undefined
          ? { header: ask.header }
          : { media: await mediaAt(roots, ask.media!), name: ask.media!.name };
    requests.push({ kind: "addEntry", playlist: ask.playlist, ...(ask.at !== undefined && { at: ask.at }), source });
  }
  for (const r of asks.remove ?? []) requests.push({ kind: "removeEntry", ...r });
  for (const r of asks.move ?? []) requests.push({ kind: "moveEntry", ...r });
  for (const r of asks.arrange ?? []) {
    const request = { kind: "setArrangement", ...r } as PlaylistRequest;
    let file: string | undefined;
    try {
      file = entryFile(doc, read.playlists, request, r.at);
    } catch (e) {
      if (e instanceof PlaylistError) throw new UserError(`${said(request)}: ${words.refusal(e.reason)}. Nothing was planned.`);
      throw e;
    }
    if (!file) throw new UserError(`${said(request)}: ${words.refusal("notASong")}. Nothing was planned.`);
    // Relative to a folder of the computer that recorded it, as `read_playlists` leaves it: the same path here may be another song.
    if (!path.isAbsolute(file)) {
      throw new UserError(`${said(request)}: the entry names its song by a path relative to a folder of another computer (${file}), so which song it plays here cannot be told. Point it at the song first. Nothing was planned.`);
    }
    requests.push({ kind: "setArrangement", ...r, song: await songAt(roots, root, show, file) });
  }
  for (const r of asks.point ?? []) {
    const { song, ...rest } = r;
    requests.push({ kind: "pointEntry", ...rest, song: await songAt(roots, root, show, song) });
  }

  // Each entry playing a song renamed or moved follows it, after the changes asked for (none, as `plan_edits` refuses both in one plan).
  const asked = requests.length;
  const followed: number[] = [];
  const touched = touching(root, read, !!stored);
  for (const ask of follows) {
    const from = followedPath(show, root, ask.file);
    const to = followedPath(show, root, ask.to);
    // ProPresenter 7 renames an entry named as its song's file with the song; 22 leaves every entry's name.
    const names = [presentationName(ask.file), presentationName(ask.to)];
    const entryName = !stored && names[0] !== names[1] ? { from: names[0], to: names[1] } : undefined;
    const classed = await touched(ask);
    // Any entry the rule refuses refuses the rename or move, with its follows: never written with one left naming nothing, or come to play it.
    const refused = classed.filter((entry) => entry.verdict === "refuse").map(entrySaid);
    if (refused.length > 0) {
      const one = refused.length === 1;
      throw new UserError(
        `${from.file}: its playlist ${one ? "entry" : "entries"} ${quoted(refused)} cannot follow it to its new path: ${one ? "it names" : "they name"} it by another path (a link, a copy of another name, another spelling), or from a path not on this computer, where its new path cannot be checked, cannot be looked up, or would come to play it once it is there. ` +
          `Point ${one ? "that entry" : "those entries"} at the song in its library in ProPresenter first, or leave its name and library as they are. Nothing was planned.`
      );
    }
    for (const entry of classed) {
      requests.push({ kind: "followSong", playlist: entry.playlist, at: entry.at, name: entry.name, from, to, ...(entryName && { entryName }) });
      followed.push(ask.n);
    }
  }

  let changes;
  try {
    changes = planPlaylistChanges(doc, requests, { location, missing: missingIn(doc, read.playlists), ...(stored && { workspace: true as const }) });
  } catch (e) {
    if (e instanceof PlaylistError) throw new UserError(`${said(e.request)}: ${words.refusal(e.reason)}. Nothing was planned.`);
    throw e;
  }
  let media: MediaBin | undefined;
  if (stored && mediaWanted(changes).length > 0) {
    const bin = await mediaBinFor(roots, stored.database.root, changes);
    media = bin.entries;
    changes = withMediaHashes(changes, media);
    header.database = { ...header.database!, media: bin.documentId };
  }
  if (snapshot) {
    changes = withTemplateHashes(changes, snapshot);
    rehearse(snapshot, before, changes, media);
  }

  const model = playlistModel(doc);
  const views = viewPlaylistChanges(model, changes, first);
  const needs = playlistNeeds(changes);
  return {
    path: read.path,
    ...header,
    changes: changes.map((change, i) => ({
      n: first + i,
      change,
      view: i >= asked ? { ...views[i], follows: followed[i - asked] } : views[i],
      ...(needs.has(i) && { needs: needs.get(i)!.map((j) => first + j) }),
      ...(i >= asked && { follows: followed[i - asked] }),
    })),
    seen: seenOf(model, changes, hashed),
  };
}

/** The changes made in memory and checked as the write checks them, or refused now, before anybody is asked. */
function rehearse(snapshot: Uint8Array, before: unknown, changes: Parameters<typeof rehearsePlaylists>[2], media?: MediaBin): void {
  try {
    rehearsePlaylists(snapshot, before, changes, media);
  } catch (e) {
    if (e instanceof FixError) throw new UserError(`Playlists: ${t.tools.presentations.refusals[e.reason]}. Nothing was planned.`);
    throw e;
  }
}

/** A plan's playlist changes as `plan_edits` answers them: each by number and kind, with a line saying where and what it does, in English. */
export function playlistsView(plan: Plan): { n: number; kind: string; summary: string; needs?: number[]; follows?: number }[] | undefined {
  // Its playlist in the line, as the form's title says it: never a field saying back the name the call sent.
  return plan.playlists?.changes.map(({ n, view, needs, follows }) => ({
    n,
    kind: view.kind,
    summary: `${words.where(view)}: ${words.said(view).summary}`,
    ...(needs !== undefined && { needs }),
    ...(follows !== undefined && { follows }),
  }));
}
