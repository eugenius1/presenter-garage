import { z } from "zod";
import { UserError, resolveInRoots } from "../workspace";
import { thisComputerPeer } from "../database-peer";
import { revisionHistory } from "../database-revisions";
import { defineOperation, type OperationContext } from "./operation";
import { listPresentations, readPresentationFile, searchText } from "./presentations";
import { readConfiguration } from "./configuration";
import { listThemes, previewStyle } from "./styles";
import { checkMediaBin, readMediaBin, readPlaylists } from "./playlists";

/** The operations that read the workspace open, and write nothing. */

/** The root of the workspace open now, once any change under way is made. */
const rootOf = async (ctx: OperationContext) => (await ctx.session.get()).root;

/**
 * Said in the descriptions, not only here, so a model asked "when was this
 * song created?" answers that it cannot know rather than guessing from
 * whatever date it was given. See `PresentationDetails`.
 */
const CREATION_DATE_NOTE =
  "No creation date is given: presentations do not record one, and the file system's is reset " +
  "whenever a file is copied, synced or restored from backup, so it would mislead.";

export const listPresentationsOp = defineOperation({
  name: "list_presentations",
  title: "List or search presentations",
  description:
    "List ProPresenter presentation (.pro) files in the workspace, optionally filtered by a case- and accent-insensitive " +
    "substring of the file name (`query`). Each entry has the file's size and `fileModified` (the file system's time). " +
    "Filtering or sorting by when a presentation was last shown (`notUsedSince`, `usedSince`, `sort: \"lastUsed\"`) also " +
    "returns ProPresenter's own `lastUsed` and `lastModified`, but is much slower: that date is stored inside each file, so " +
    "every presentation the name filter leaves is read and decoded -- about a second per 500 files on a local disk, far " +
    "longer on a network or cloud-synced folder. A plain listing only reads file names and is near-instant. " +
    "With `text` instead, finds a phrase in the slide text of every presentation (or of `folder`), ignoring case and " +
    "accents, and answers `matches`: the file, slide, group, box and line of each, the addresses plan_edits takes. " +
    CREATION_DATE_NOTE,
  input: {
    query: z.string().optional().describe("Part of the presentation's name, e.g. 'amazing grace'."),
    text: z.string().optional().describe("Instead of listing: a phrase to find in the slides' text, e.g. a lyric."),
    folder: z.string().optional().describe("With `text`: search only this folder, e.g. one library inside `Libraries`."),
    notUsedSince: z
      .string()
      .optional()
      .describe("ISO date, e.g. '2025-10-24'. Only presentations not shown since then, including never shown. Reads every file: see the description."),
    usedSince: z.string().optional().describe("ISO date. Only presentations shown on or after it. Reads every file: see the description."),
    sort: z
      .enum(["name", "lastUsed"])
      .optional()
      .describe("'lastUsed' lists the most recently shown first. Reads every file: see the description."),
  },
  touches: "reads",
  grows: { keys: ["presentations", "matches"] },
  async run({ text, folder, ...listing }, ctx) {
    const root = await rootOf(ctx);
    if (text === undefined) {
      if (folder !== undefined) throw new UserError("`folder` narrows a search: give it with `text`.");
      return listPresentations(root, listing);
    }
    if (Object.values(listing).some((value) => value !== undefined)) {
      throw new UserError("`text` searches the slides' words: give it without `query`, `notUsedSince`, `usedSince` or `sort`.");
    }
    return searchText(root, { query: text, folder });
  },
});

export const readPresentationOp = defineOperation({
  name: "read_presentation",
  title: "Read a presentation",
  description:
    "Read a presentation's slides: label, arrangement group, the macros each triggers (`name` as the " +
    "slide records it, `uuid`, and `disabled` for one switched off) and the text of every text box, line " +
    "by line, and every group in stored order with the `groupIndex` a rename names it by. Names and text are exact; an invisible character such as a non-breaking space is written " +
    "as its escape, e.g. `\\u00a0`. Also reports `fidelity` (whether the file would survive being " +
    "written back; always 'lossy' in a ProPresenter 22 workspace, which has no files, though its slide " +
    "text can still be edited with plan_edits) and what the file records about itself: ProPresenter's `lastModified` and `lastUsed` (when it was last " +
    "shown; absent if never), category, notes, CCLI details, music key, arrangements, and the " +
    "ProPresenter version that saved it. Prefer `lastModified` for when it was last edited: it is " +
    "ProPresenter's own record, kept inside the file, so copies, syncs and backups keep it. " +
    "`fileModified` is the file system's time, which a copy or download resets. A path may leave out `Libraries/`. " +
    "With `revisions`, answers instead a ProPresenter 22 presentation's revisions, oldest first, read from the history " +
    "its workspace keeps: each with its `id`, when it was made (`from`, `to`, by the clock of the computer that made it), " +
    "who made it (`by`: thisComputer, otherComputer, propresenter for its own migrations, presenterGarage for a write " +
    "of ours, upgrade for the import from the .pro file), ProPresenter's `message` if any, how many changes it holds, " +
    "and `openedOnly`, true for one where the song was only opened. A revision is a sitting: one computer's changes a " +
    "few minutes apart at most. To put a presentation back as it read at the end of one, give its `id` to plan_revert. " +
    "No lyrics then. Only a ProPresenter 22 workspace keeps a history. " +
    CREATION_DATE_NOTE,
  input: {
    path: z.string().describe("Path of the presentation, as list_presentations gives it."),
    revisions: z.boolean().optional().describe("Answer the presentation's revisions instead of its slides."),
  },
  touches: "reads",
  async run({ path: file, revisions }, ctx) {
    const root = await rootOf(ctx);
    if (!revisions) return readPresentationFile(root, file);
    const real = await resolveInRoots([root], file);
    const history = await revisionHistory(real, await thisComputerPeer());
    return {
      path: real,
      revisions: history.revisions.map(({ id, from, to, by, message, changes, openedOnly }) => ({
        id,
        ...(from && { from: from.toISOString(), to: to!.toISOString() }),
        by,
        ...(message && { message }),
        changes,
        openedOnly,
      })),
    };
  },
});

export const readConfigurationOp = defineOperation({
  name: "read_configuration",
  title: "Read the configured groups and macros",
  description:
    "Read ProPresenter's own configured lists: the groups a slide can be put in (name, uuid, colour) and " +
    "the macros a slide can trigger (name, uuid, the collections listing it), each in ProPresenter's order. " +
    "A presentation's group matches a configured one by name alone, never by uuid, so names are given " +
    "exactly as stored: a non-breaking space is written `\\u00a0`, so `Couplet\\u00a01` and `Couplet 1` " +
    "are different names. A slide's macro matches by uuid, compared without regard to case; the name a " +
    "slide records is the macro's name when the slide was given it. `unreadable` says why a list is empty.",
  input: {},
  touches: "reads",
  run: async (_args, ctx) => readConfiguration(await rootOf(ctx)),
});

export const listThemesOp = defineOperation({
  name: "list_themes",
  title: "List themes",
  description:
    "List ProPresenter's themes and the slide styles each offers, in the theme's own order, with how " +
    "many text boxes each style has. A theme that cannot be read is listed under `unreadable` with why.",
  input: {},
  touches: "reads",
  run: async (_args, ctx) => listThemes(await rootOf(ctx)),
});

export const readPlaylistsOp = defineOperation({
  name: "read_playlists",
  title: "Read the playlists",
  description:
    "Read ProPresenter's playlists. By default (`kind: \"services\"`) the presentation playlists -- the services built " +
    "from songs, headers and media -- every playlist, with its `uuid` to tell apart two of the same name, and its " +
    "entries in order. A presentation or media entry's `file` is an absolute path wherever one can be worked " +
    "out, and a presentation's can be passed to read_presentation; `arrangement` is the arrangement it plays, " +
    "when it names one. A presentation entry marked `missing` plays nothing: its presentation is gone, and " +
    "`lastKnownName` is only the name the entry still carries. With `kind: \"media\"`, the media bin instead: every " +
    "playlist and the media items in it, with any mirroring, rotation, crop or effects applied to each.",
  input: {
    kind: z.enum(["services", "media"]).optional().describe("The presentation playlists (default), or the media bin."),
    path: z
      .string()
      .optional()
      .describe("The playlists file. Defaults to Playlists/Library, or Playlists/Media for the media bin, in the workspace folder."),
  },
  touches: "reads",
  grows: { keys: ["playlists"] },
  async run({ kind = "services", path: file }, ctx) {
    const root = await rootOf(ctx);
    return kind === "media" ? readMediaBin(root, file) : readPlaylists(root, file);
  },
});

export const checkMediaBinOp = defineOperation({
  name: "check_media_bin",
  title: "Check the media bin",
  description:
    "Check the media bin: duplicates within and across playlists, deliberate variants of one file, " +
    "empty playlists, hidden items, items on external volumes and names that do not match their file.",
  input: { path: z.string().optional().describe("The media bin file. Defaults to Playlists/Media in the workspace folder.") },
  touches: "reads",
  run: async ({ path: file }, ctx) => checkMediaBin(await rootOf(ctx), file),
});

export const previewStyleOp = defineOperation({
  name: "preview_style",
  title: "Preview applying a style",
  description:
    "Preview giving a presentation's slides the look of a theme's slide style or of another " +
    "presentation's slide, as ProPresenter's 'apply theme slide' does, without changing anything: " +
    "nothing is written. For each slide: whether it would be restyled, and the lines each text box would " +
    "carry afterwards; or `skip`, why it would be left alone. `listed`: in skipSlides. `macro`: " +
    "triggers a macro in skipMacros. `distinctMacro`: carries a different macro from most slides, " +
    "usually a title slide. `otherElements`: holds an image or shape restyling would remove (set " +
    "replaceOtherElements to include it). `moreTextThanStyle`: has more text boxes than the style. " +
    "`notASlide`: not a slide. `fidelity` 'lossy' means applying would be refused.",
  input: {
    path: z.string().describe("The presentation to restyle."),
    theme: z.string().optional().describe("Take the style from this theme, by name as list_themes gives it."),
    fromPresentation: z.string().optional().describe("Or take it from a slide of this presentation."),
    style: z
      .union([z.string(), z.number().int().min(0)])
      .optional()
      .describe(
        "With theme: the style's name or styleIndex (optional when the theme has one). With " +
          "fromPresentation: the slideIndex of the slide to copy, as read_presentation gives it."
      ),
    skipSlides: z.array(z.number().int().min(0)).optional().describe("slideIndexes to leave alone."),
    skipMacros: z.array(z.string()).optional().describe("Leave alone any slide triggering one of these macros."),
    skipDistinctMacro: z.boolean().optional().describe("Leave alone slides carrying a different macro from most (default true)."),
    replaceOtherElements: z.boolean().optional().describe("Restyle slides holding images or shapes too, which removes them (default false)."),
  },
  touches: "reads",
  run: async (args, ctx) => previewStyle(await rootOf(ctx), args),
});
