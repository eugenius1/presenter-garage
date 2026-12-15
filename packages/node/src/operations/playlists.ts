import path from "node:path";
import { checkMediaBin as findMediaBinProblems } from "@presenter-garage/core/lib/audit";
import { checkFidelity, DecodeError } from "@presenter-garage/core/lib/decode";
import { loadMediaBytes } from "@presenter-garage/core/lib/loadFile";
import { applicationInfo, itemLabel, itemPath, type MediaItem } from "@presenter-garage/core/lib/model";
import { findMediaBin, UserError, readWorkspaceFile } from "../workspace";
import { readPresentationPlaylists } from "../playlists";
import { fidelityOf } from "./fidelity";
import { inRoot, lean } from "./lean";

/**
 * ProPresenter's playlists, which `read_playlists` reads: the presentation
 * playlists, and with `kind: "media"` the media bin, which
 * `check_media_bin` checks.
 */

/**
 * The media bin, found where ProPresenter keeps it unless the caller names
 * a file, and decoded.
 */
async function loadMediaBin(root: string, file: string | undefined) {
  const target = file ?? (await findMediaBin([root]));
  if (!target) throw new UserError("No media bin found. Pass the path of the `Media` file inside ProPresenter's `Playlists` folder.");
  const { path: real, bytes, converted } = await readWorkspaceFile([root], target);
  try {
    return { path: real, converted, loaded: loadMediaBytes(path.basename(real), bytes) };
  } catch (e) {
    if (e instanceof DecodeError) throw new UserError(`${target}: not a ProPresenter media bin (${e.code}).`);
    throw e;
  }
}

function compactItem(item: MediaItem) {
  return {
    name: itemLabel(item),
    file: itemPath(item),
    kind: item.kind,
    hidden: item.hidden || undefined,
    modifications: item.modifications.descriptors.length ? item.modifications.descriptors : undefined,
  };
}

/**
 * Which ProPresenter last saved the document, when it says: a ProPresenter 22
 * workspace's documents carry no `application_info`, and an empty version
 * with platform `unknown` read as though something were wrong with this one.
 */
function savedBy({ appVersion, platform }: { appVersion: string; platform: string }) {
  return appVersion ? { appVersion, platform } : {};
}

export async function readMediaBin(root: string, file?: string) {
  const { path: real, converted, loaded } = await loadMediaBin(root, file);
  const { mediaBin } = loaded;
  return lean({
    // The file asked for is not said back; the one found is, relative to the workspace's `root`.
    root,
    ...(file === undefined && { path: inRoot(root, real) }),
    ...savedBy(mediaBin),
    fidelity: fidelityOf(converted, loaded.fidelity),
    itemCount: mediaBin.items.length,
    playlists: mediaBin.playlists.map((playlist) => ({
      path: playlist.path,
      items: playlist.items.map(compactItem),
    })),
  });
}

/**
 * The Media Bin tool's audit, with each item cut down to what identifies it.
 *
 * The full `MediaItem` carries playback settings, fingerprints and both paths;
 * a model asking "what is duplicated" needs the name, the file and where it is.
 */
export async function checkMediaBin(root: string, file?: string) {
  const { path: real, loaded } = await loadMediaBin(root, file);
  const audit = findMediaBinProblems(loaded.mediaBin);
  const located = (item: MediaItem) => ({ ...compactItem(item), playlist: item.playlistPath });

  return lean({
    root,
    ...(file === undefined && { path: inRoot(root, real) }),
    totals: audit.totals,
    withinPlaylistDuplicates: audit.withinPlaylistDuplicates.map((g) => ({
      file: g.filename,
      copies: g.items.length,
      repeatedWithin: g.repeatedWithin,
      labels: g.labels,
    })),
    crossPlaylistDuplicates: audit.crossPlaylistDuplicates.map((g) => ({
      file: g.filename,
      copies: g.items.length,
      playlists: g.playlists,
      layoutDiffers: g.layoutDiffers || undefined,
    })),
    variantGroups: audit.variantGroups,
    emptyPlaylists: audit.emptyPlaylists,
    externalVolumeItems: audit.externalVolumeItems.map(located),
    absolutePathRoots: audit.absolutePathRoots,
    hiddenItems: audit.hiddenItems.map(located),
    nameMismatches: audit.nameMismatches.map((m) => ({ ...located(m.item), filename: m.filename })),
  });
}

/**
 * ProPresenter's presentation playlists: the services built from songs,
 * headers and media, as opposed to the media bin. Each presentation entry's
 * file is a path `read_presentation` takes back (see
 * `readPresentationPlaylists()` in `packages/node`).
 */
export async function readPlaylists(root: string, file?: string) {
  const read = await readPresentationPlaylists(root, file);
  if (!read) {
    throw new UserError("No presentation playlists found. Pass the path of the `Library` file inside ProPresenter's `Playlists` folder.");
  }
  return lean({
    root,
    ...(file === undefined && { path: inRoot(root, read.path) }),
    ...savedBy(applicationInfo(read.decoded.application_info)),
    fidelity: fidelityOf(read.converted, checkFidelity(read.bytes).fidelity),
    // A presentation's file inside the workspace said relative to it, as read_presentation takes it back.
    playlists: read.playlists.map((playlist) => ({
      ...playlist,
      items: playlist.items.map((entry) => (entry.file && path.isAbsolute(entry.file) ? { ...entry, file: inRoot(root, entry.file) } : entry)),
    })),
  });
}
