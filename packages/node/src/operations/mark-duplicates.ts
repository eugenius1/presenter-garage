import path from "node:path";
import { z } from "zod";
import { looseName, type RuleSet } from "@presenter-garage/core/lib/rules";
import type { RequestedChange } from "../edits";
import type { MarkedCopy, MarkedSet } from "@presenter-garage/core/lib/marked-set";
import { againstKept, findDuplicates, markersOf, MIN_SIMILARITY, type Copy } from "../commands/duplicates";
import { playlistUsesByShow, showsToRead } from "../renames";
import { songPath, type Source } from "../commands/source";
import { findRules, libraryOf, loadRules } from "../rules";
import { resolveInRoots, UserError } from "../workspace";
import { readWhole, type OperationContext } from "./operation";
import { readWithHash } from "../planning";

/**
 * Renaming presentations as `plan_edits` takes it: one new name to a file,
 * or every copy of a song but the one kept, marked so a person can find and
 * delete them together in ProPresenter. Each comes out as one
 * `renamePresentation` request a file, planned and guarded as any other,
 * with the team's rules whose exceptions name the song by the name it has
 * now, which the person is told of.
 */

export const MARK_DUPLICATES = z
  .object({
    keep: z
      .array(z.string().describe("The .pro file."))
      .min(1)
      .describe("One copy of each set, as the person chose."),
    prefix: z.string().min(1).optional().describe("Before each other copy's name."),
    suffix: z.string().min(1).optional().describe("After it."),
    minSimilarity: z.number().gt(0).max(1).optional().describe(`As find_duplicates had it (default ${MIN_SIMILARITY}).`),
  })
  .optional();

/**
 * What marking duplicates found, said beside the plan: how many sets and
 * copies; which copies were left because their name already carries the
 * mark, so one merely named that way is seen, and which playlists play, by
 * path in the workspace (a copy already marked among them, so the person
 * does not delete it unaware); and how many sets were left with no
 * copy to rename, which the plan does not show.
 */
export interface MarkedDuplicates {
  sets: number;
  renamed: number;
  alreadyMarked?: string[];
  inPlaylists?: { path: string; playlists: string[] }[];
  setsLeft?: number;
}

/**
 * Every other copy of each set a kept file is in, renamed with the mark:
 * the sets found again, as find_duplicates finds them, from the workspace as
 * it reads now. A kept file in no set, or two kept files of one set, refuse
 * the lot; a set no kept file is in is left alone. A copy whose name already
 * carries the mark is left, and so is one a playlist plays (a rename asked
 * for by name is refused for it instead, `checkRenames()`); a set with no
 * copy left to rename is dropped, and counted, and with none left in any the
 * lot is refused, naming each copy a playlist plays. Each rename carries its set
 * (`MarkedSet`): every copy, by name and library, against the kept one as
 * find_duplicates compares copies (`againstKept()`), for the person to see.
 */
export async function duplicatesMarked(
  ctx: Pick<OperationContext, "reading" | "rulesDirs">,
  root: string,
  entry: NonNullable<z.infer<typeof MARK_DUPLICATES>>
): Promise<{ requests: RequestedChange[]; report: MarkedDuplicates }> {
  const { prefix, suffix } = entry;
  if ((prefix === undefined) === (suffix === undefined)) throw new UserError("Mark the copies with `prefix` or `suffix`, one of the two.");
  const kept = await Promise.all(entry.keep.map((p) => resolveInRoots([root], p)));
  // Composed alike, as a disk reads names: a mark typed composed still finds one stored decomposed.
  const nfc = (text: string) => text.normalize("NFC");
  const marked = (name: string) =>
    (prefix !== undefined && nfc(name).startsWith(nfc(prefix))) || (suffix !== undefined && nfc(name).endsWith(nfc(suffix)));
  const source = await readWhole(ctx, root, { hashes: true });
  const rules = await loadRules(await findRules(undefined, ctx.rulesDirs));
  // Which folders are ProPresenter's, asked once for the whole plan (`libraryPlace()`): the playlists read for each copy, whether
  // they can be read, and its library are then one answer, even if a folder appears or goes meanwhile.
  const shows = new Map<string, Promise<boolean>>();
  const options = { minSimilarity: entry.minSimilarity, markers: markersOf(rules.set), uses: await playedBy(root, source, shows) };
  const { sets } = findDuplicates(source.songs, options);
  const setOf = new Map(sets.flatMap((set, i) => set.copies.map((copy) => [songPath(source, copy), i] as const)));

  const keptIn = new Map<number, string>();
  for (const [i, file] of kept.entries()) {
    const set = setOf.get(file);
    if (set === undefined) throw new UserError(`${entry.keep[i]} is a copy of no other song, as find_duplicates finds them now. Nothing was planned.`);
    // A run again, choosing a copy marked before, would mark the last unmarked one.
    if (marked(path.basename(file, path.extname(file)))) {
      throw new UserError(`${entry.keep[i]} already carries the mark, so keeping it would leave its set with every copy marked: keep one without it. Nothing was planned.`);
    }
    const other = keptIn.get(set);
    if (other !== undefined && other !== file) {
      throw new UserError(`${entry.keep[i]} and ${path.relative(root, other)} are copies of the same song: keep one copy of each set. Nothing was planned.`);
    }
    keptIn.set(set, file);
  }

  const requests: RequestedChange[] = [];
  const alreadyMarked: string[] = [];
  const inPlaylists: { path: string; playlists: string[] }[] = [];
  let setsLeft = 0;
  const inRoot = (file: string) => path.relative(root, file).split(path.sep).join("/");
  // Empty where a song has none, which no file's hash is, so it is refused rather than taken as unchanged.
  const hashOf = (song: string) => source.hashes?.get(song) ?? "";
  const changedWhileCompared = (file: string) =>
    new UserError(`${inRoot(file)} changed while its duplicates were compared, so what they would show is not what it holds. Mark them again. Nothing was planned.`);
  for (const [set, keep] of keptIn) {
    const keepFile = sets[set].copies.find((copy) => songPath(source, copy) === keep)!.file;
    const copies = await Promise.all(
      againstKept(sets[set], source.songs, keepFile, options).map(async (copy) => {
        const file = songPath(source, copy);
        const name = path.basename(file, path.extname(file));
        const playlists = [...new Set(copy.playlists.map((use) => use.playlist))];
        const role = file === keep ? "kept" : marked(name) ? "marked" : playlists.length > 0 ? "played" : "renamed";
        // A copy already marked keeps its playlists in sight too: the person deletes marked copies in ProPresenter.
        const shownPlaylists = role === "played" || role === "marked" ? playlists : [];
        return { file, song: copy.file, name, role, shown: markedCopy(copy, name, await libraryOf(root, file, shows), shownPlaylists, role === "marked") };
      })
    );
    for (const copy of copies) {
      if (copy.role === "marked") alreadyMarked.push(inRoot(copy.file));
      if (copy.shown.playlists && copy.role !== "kept") inPlaylists.push({ path: inRoot(copy.file), playlists: copy.shown.playlists });
    }
    const renamed = copies.filter((copy) => copy.role === "renamed");
    // As for a rename asked for by name: a copy whose playlists cannot be read is never taken as unplayed. A copy already
    // marked neither, since shown with no playlists it reads as safe to delete.
    for (const copy of copies.filter((copy) => copy.role === "renamed" || copy.role === "marked")) {
      try {
        await showsToRead(root, copy.file, shows);
      } catch (e) {
        throw new UserError(`The playlists could not be read (${(e as Error).message}), so which copies they play cannot be told. Nothing was planned.`);
      }
    }
    if (renamed.length === 0) {
      setsLeft++;
      continue;
    }
    // Each by the bytes it was compared from: the copy kept, checked now and again before any rename is written, and each
    // copy marked, checked as it is planned (`seen`), so a save since the comparison marks nothing.
    const keepAs = { path: keep, sha256: hashOf(keepFile) };
    if ((await readWithHash(keep)).sha256 !== keepAs.sha256) throw changedWhileCompared(keep);
    for (const copy of renamed) {
      const set: MarkedSet = { copies: copies.map((other) => (other === copy ? { ...other.shown, self: true as const } : other.shown)) };
      requests.push({ path: copy.file, kind: "renamePresentation", name: `${prefix ?? ""}${copy.name}${suffix ?? ""}`, set, keep: keepAs, seen: hashOf(copy.song) });
    }
  }
  if (requests.length === 0) {
    // With no plan, no report goes beside it: the copies a playlist plays are named here instead, the marked ones above all,
    // so the person does not delete them in ProPresenter unaware.
    const played = inPlaylists.map(
      (use) => `${use.path} (${use.playlists.map((p) => `“${p}”`).join(", ")})${alreadyMarked.includes(use.path) ? ", already marked" : ""}`
    );
    throw new UserError(
      "Every other copy of those sets already carries the mark or is played by a playlist, so there is nothing to rename." +
        (played.length === 1 ? ` Don't delete this copy while a playlist plays it: ${played[0]}.` : "") +
        (played.length > 1 ? ` Don't delete these copies while a playlist plays them: ${played.join("; ")}.` : "") +
        " Nothing was planned."
    );
  }
  return {
    requests,
    report: {
      sets: keptIn.size - setsLeft,
      renamed: requests.length,
      ...(alreadyMarked.length > 0 && { alreadyMarked }),
      ...(inPlaylists.length > 0 && { inPlaylists }),
      ...(setsLeft > 0 && { setsLeft }),
    },
  };
}

/**
 * Which playlists play each song, by its `file`, each read from every
 * ProPresenter folder that could play it (`playlistUsesByShow()`); refused,
 * as a rename is, when they cannot be read. A song one of whose ProPresenter
 * folders is not read is left out here, and refused if it is to be renamed.
 */
async function playedBy(root: string, source: Source, shows: Map<string, Promise<boolean>>) {
  const readable: { song: string; file: string }[] = [];
  for (const song of source.songs) {
    const file = songPath(source, song);
    try {
      await showsToRead(root, file, shows);
      readable.push({ song: song.file, file });
    } catch {
      // Left out: refused if it is to be renamed.
    }
  }
  let uses;
  try {
    uses = await playlistUsesByShow(root, readable.map(({ file }) => file), shows);
  } catch (e) {
    // As `checkRenames()` refuses a rename: unread, no copy can be told unplayed.
    throw new UserError(`The playlists could not be read (${(e as Error).message}), so which copies they play cannot be told. Nothing was planned.`);
  }
  return new Map(readable.flatMap(({ song, file }) => (uses.has(file) ? [[song, uses.get(file)!] as const] : [])));
}

/** A copy as its set is shown beside each rename: by name and library, against the kept copy, and why it is left where it is. */
function markedCopy(copy: Copy, name: string, library: string | undefined, playlists: string[], alreadyMarked: boolean): MarkedCopy {
  return {
    name,
    ...(library !== undefined && { library }),
    likeness: copy.likeness === "reference" ? "kept" : copy.likeness,
    ...((copy.likeness === "reordered" || copy.likeness === "variant") && { similarity: copy.similarity }),
    ...(copy.differs && { differs: copy.differs }),
    ...(copy.groupDifferences && { groups: copy.groupDifferences }),
    ...(copy.lines?.extra.length && { onlyHere: copy.lines.extra }),
    ...(playlists.length > 0 && { playlists }),
    ...(alreadyMarked && { alreadyMarked: true as const }),
  };
}

/** The rules whose exceptions name a song by the name it has, in its library or in any, each once. */
export function exceptionsNaming(set: RuleSet, song: string, library: string | undefined): string[] {
  const named = set.exceptions.filter(
    (e) =>
      e.song !== undefined &&
      looseName(e.song) === looseName(song) &&
      (e.library === undefined || (library !== undefined && looseName(e.library) === looseName(library)))
  );
  return [...new Set(named.map((e) => e.rule))];
}

/** The rules whose exceptions name a song in one library by name, each once: those a move into or out of it starts or stops matching. */
export function exceptionsIn(set: RuleSet, song: string, library: string | undefined): string[] {
  if (library === undefined) return [];
  const named = set.exceptions.filter(
    (e) => e.song !== undefined && e.library !== undefined && looseName(e.song) === looseName(song) && looseName(e.library) === looseName(library)
  );
  return [...new Set(named.map((e) => e.rule))];
}

/**
 * Each rename given the team's rules whose exceptions name its song by the
 * name it has now (`exceptionsNaming()`), for the person to be told: a
 * rename leaves such an exception matching nothing. Each move given those
 * naming it in the library it leaves, which stop matching it, and in the
 * one it goes to, which start (`exceptionsIn()`): an exception naming no
 * library follows it. The rules are read once, and only for a plan renaming
 * or moving.
 */
export async function withExceptions(ctx: Pick<OperationContext, "rulesDirs">, root: string, requests: RequestedChange[]): Promise<RequestedChange[]> {
  if (!requests.some((r) => r.kind === "renamePresentation" || r.kind === "movePresentation")) return requests;
  const { set } = await loadRules(await findRules(undefined, ctx.rulesDirs));
  if (set.exceptions.length === 0) return requests;
  return Promise.all(
    requests.map(async (request) => {
      if (request.kind !== "renamePresentation" && request.kind !== "movePresentation") return request;
      const file = await resolveInRoots([root], request.path);
      const song = path.basename(file, path.extname(file));
      if (request.kind === "movePresentation") {
        const exceptions = exceptionsIn(set, song, await libraryOf(root, file));
        const exceptionsThere = exceptionsIn(set, song, request.library);
        return { ...request, ...(exceptions.length > 0 && { exceptions }), ...(exceptionsThere.length > 0 && { exceptionsThere }) };
      }
      const exceptions = exceptionsNaming(set, song, await libraryOf(root, file));
      return exceptions.length > 0 ? { ...request, exceptions } : request;
    })
  );
}
