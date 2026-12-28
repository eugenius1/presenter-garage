import path from "node:path";
import { z } from "zod";
import { UserError, librariesIn, resolveInRoots } from "../workspace";
import { inRoot } from "./lean";
import { thisComputerPeer } from "../database-peer";
import { revisionHistory } from "../database-revisions";
import { defineOperation, type OperationContext } from "./operation";
import { listPresentations, readPresentationFile, searchText } from "./presentations";
import { readConfiguration } from "./configuration";
import { listThemes } from "./styles";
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
  "No creation date is given: files keep none that a copy, sync or restore does not reset.";

export const listPresentationsOp = defineOperation({
  name: "list_presentations",
  title: "List or search presentations",
  description:
    "List the workspace's presentations (.pro), or only those whose file name holds `query` (ignoring case and " +
    "accents): `root` once, then `folders`, each a folder relative to it with its presentations' file names; folder " +
    "and name joined with `/` are the path read_presentation takes. `details` gives each its `file`, size and " +
    "`fileModified` (the file system's time). Filtering or sorting by when each was last shown (`notUsedSince`, " +
    "`usedSince`, `sort: \"lastUsed\"`) gives ProPresenter's own `lastUsed` (absent if never shown) and " +
    "`lastModified`, but every file `query` leaves is read and decoded: about a second per 500 on a local disk, far longer on " +
    "a synced one. A ProPresenter 22 workspace keeps no date of use, so these are refused there. With `text` instead, " +
    "finds a phrase in the slides' text (of `folder`, or everywhere), ignoring case and accents: `matches` gives each " +
    "presentation's `path` and its matching lines, each with the slide, group, box and line plan_edits takes. " +
    CREATION_DATE_NOTE,
  input: {
    query: z.string().optional().describe("Part of the presentation's name, e.g. 'amazing grace'."),
    details: z.boolean().optional().describe("Give each presentation's size and file system date beside its name."),
    text: z.string().optional().describe("Instead of listing: a phrase to find in the slides' text, e.g. a lyric."),
    folder: z.string().optional().describe("With `text`: search only this folder, e.g. one library inside `Libraries`."),
    notUsedSince: z
      .string()
      .optional()
      .describe("ISO date, e.g. '2025-10-24'. Only presentations not shown since then, including never shown. Reads every file."),
    usedSince: z.string().optional().describe("ISO date. Only presentations shown on or after it. Reads every file."),
    sort: z
      .enum(["name", "lastUsed"])
      .optional()
      .describe("'lastUsed' lists the most recently shown first. Reads every file."),
  },
  touches: "reads",
  grows: { keys: ["folders", "matches"], items: { folders: "presentations", matches: "lines" } },
  async run({ text, folder, ...listing }, ctx) {
    const root = await rootOf(ctx);
    if (text === undefined) {
      if (folder !== undefined) throw new UserError("`folder` narrows a search: give it with `text`.");
      return listPresentations(root, listing);
    }
    if (Object.values(listing).some((value) => value !== undefined)) {
      throw new UserError("`text` searches the slides' words: give it without `query`, `details`, `notUsedSince`, `usedSince` or `sort`.");
    }
    return searchText(root, { query: text, folder });
  },
});

export const listLibrariesOp = defineOperation({
  name: "list_libraries",
  title: "List the libraries",
  description:
    "List the workspace's libraries: `root` once, then each library's `name` (what plan_edits' `movePresentations` " +
    "takes), its folder's `path` relative to `root`, and how many `presentations` are in it, an empty one included; no `libraries` when there are none.",
  input: {},
  touches: "reads",
  async run(_args, ctx) {
    const root = await rootOf(ctx);
    const libraries = (await librariesIn(root)).map(({ folder, presentations }) => ({
      name: path.basename(folder),
      path: inRoot(root, folder),
      ...(presentations !== undefined && { presentations }),
    }));
    // None is said by leaving `libraries` out, as every answer says nothing (docs/adr/0004-mcp-payloads.md).
    return { root, ...(libraries.length > 0 && { libraries }) };
  },
});

export const readPresentationOp = defineOperation({
  name: "read_presentation",
  title: "Read a presentation",
  description:
    "Read a presentation: each slide's label, macros (by `name`, as an edit names them; `disabled` if switched off; " +
    "its `uuid`) and the text of every text box, line by line; every group in stored order, " +
    "with the `groupIndex` a rename names it by and its slides. Names and text are exact, an invisible character as " +
    "its escape (`\\u00a0`). Also `fidelity` (whether the file would survive being written back; always 'lossy' in a " +
    "ProPresenter 22 workspace, whose text plan_edits still edits) and what the file records: `lastModified`, " +
    "`lastUsed` (absent if never shown), category, notes, CCLI details, key, arrangements and the version that saved " +
    "it. Prefer `lastModified` for when it was last edited: it is kept inside the file, while `fileModified`, the " +
    "file system's, is reset by a copy or download. A path may leave out `Libraries/`. With `revisions`, a " +
    "ProPresenter 22 presentation's revisions instead, as plan_revert describes. " +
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
      revisions: history.revisions.map(({ id, from, to, by, message, changes, openedOnly }) => ({
        id,
        ...(from && { from: from.toISOString(), to: to!.toISOString() }),
        by,
        ...(message && { message }),
        changes,
        ...(openedOnly && { openedOnly }),
      })),
    };
  },
});

export const readConfigurationOp = defineOperation({
  name: "read_configuration",
  title: "Read the configured groups and macros",
  description:
    "Read ProPresenter's configured groups (name, uuid, colour) and macros (name, uuid, the collections listing it), " +
    "in its order. A presentation's group matches a configured one by name alone, so names are exact: a non-breaking " +
    "space is written `\\u00a0`, so `Couplet\\u00a01` and `Couplet 1` differ. A slide's macro matches by uuid, " +
    "ignoring case; the name a slide records is the macro's when the slide was given it. `unreadable` says why a list is empty.",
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
    "Read ProPresenter's playlists. By default (`kind: \"services\"`) the presentation playlists, the services built " +
    "from songs, headers and media: each with its `uuid` (two can share a name) and its entries in order. An entry's " +
    "`file` is a path where one can be worked out, relative to `root` inside the workspace; a presentation's goes to " +
    "read_presentation, and `arrangement` is the one it plays (with `unknownArrangement`, a uuid its song lacks or a song not read). " +
    "An entry marked `missing` plays nothing: its " +
    "presentation is gone, and `lastKnownName` is only the name it still carries. With `kind: \"media\"`, the media " +
    "bin instead: each playlist's media items, with any mirroring, rotation, crop or effects.",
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
