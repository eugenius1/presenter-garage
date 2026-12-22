import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeLibrary, writePlaylists } from "./songs";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { AppliedFile } from "../apply";
import type { PlannedPlaylists } from "../plans";
import { astrayAfter } from "../entry-rule";
import { brokenEntries, notFollowed, playlistsAfter, type PlaylistWrite } from "../playlist-follow";
import { sayRefusals } from "../operations/review-ops";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { outcomeWhy } from "@presenter-garage/core/lib/outcomes";

/** Two follows, of changes 1 and 2, and one change of the playlists' own: their bytes never read where none is made again. */
const write = (original = new Uint8Array([1, 2, 3])): PlaylistWrite => ({
  replacement: { path: "/Show/Playlists/Library", original, updated: original },
  changes: [{ kind: "followSong" }, { kind: "followSong" }, { kind: "renamePlaylist" }] as unknown as PlaylistChange[],
  follows: [1, 2, undefined],
});
const planned = { path: "Playlists/Library", seen: {}, changes: [] } as unknown as PlannedPlaylists;
const pathChangeOf = new Map([
  ["/Show/Libraries/Default/A.pro", 1],
  ["/Show/Libraries/Default/B.pro", 2],
]);
const renamed = (p: string, written = true) => ({ path: p, written, ...(written && { renamedTo: `${p}.new` }) });
const playlistsOutcome = (): AppliedFile => ({ path: "Playlists/Library", name: "Library", lines: 0, structural: 3, written: false }) as AppliedFile;

describe("the playlists as written once the presentations are", () => {
  it("are as planned where every song they follow was renamed", () => {
    const w = write();
    expect(playlistsAfter(w, [renamed("/Show/Libraries/Default/A.pro"), renamed("/Show/Libraries/Default/B.pro")], pathChangeOf, planned, playlistsOutcome())).toBe(w.replacement);
  });

  it("are not written, and say so in their own reason, where no song they follow was", () => {
    const outcome = playlistsOutcome();
    const w = { ...write(), changes: write().changes.slice(0, 2), follows: [1, 2] };
    expect(playlistsAfter(w, [renamed("/Show/Libraries/Default/A.pro", false), renamed("/Show/Libraries/Default/B.pro", false)], pathChangeOf, planned, outcome)).toBeUndefined();
    expect(outcome).toMatchObject({ reason: "noneFollowed" });
    expect(outcome.structural).toBeUndefined();
    expect(outcome.detail).toBeUndefined();
  });

  it("are made again with only the follows of the songs renamed, and nothing written from bytes that cannot be read", () => {
    const outcome = playlistsOutcome();
    expect(() => playlistsAfter(write(), [renamed("/Show/Libraries/Default/A.pro"), renamed("/Show/Libraries/Default/B.pro", false)], pathChangeOf, planned, outcome)).toThrow();
    // Two of the three changes left: the follow of the rename written, and the playlists' own.
    expect(outcome.structural).toBe(2);
  });
});

describe("a song whose entries were to follow it and were not", () => {
  it("says so beside each song renamed, keeping its own reason, as a rename written but not flushed", () => {
    const files = ["/Show/Libraries/Default/A.pro", "/Show/Libraries/Default/B.pro", "/Show/Libraries/Default/C.pro"].map(
      (p) => ({ path: p, name: p, lines: 0, written: true }) as AppliedFile
    );
    files[0].reason = "notFlushed";
    const playlistFile = { ...playlistsOutcome(), reason: "verifyFailed", detail: "EIO" } as AppliedFile;
    const outcomes = [renamed("/Show/Libraries/Default/A.pro"), renamed("/Show/Libraries/Default/B.pro", false), { path: "/Show/Libraries/Default/C.pro", written: true }];
    brokenEntries(write(), outcomes, pathChangeOf, playlistFile, files);
    expect(files.map(({ reason, entriesBroken }) => [reason, entriesBroken])).toEqual([["notFlushed", true], [undefined, undefined], [undefined, undefined]]);
    // Both said, in the model's outcome as on the page, neither over the other.
    const said = sayRefusals({ files }).files[0].detail!;
    const words = createI18n("en").t.tools.presentations;
    expect(said).toBe(`${words.refusals.notFlushed}; ${words.entriesBroken}`);
    expect(outcomeWhy(createI18n("fr").t.tools.presentations, files[0])).toContain(createI18n("fr").t.tools.presentations.entriesBroken);
  });

  it("says nothing where the playlists were written", () => {
    const files = [{ path: "/Show/Libraries/Default/A.pro", name: "A", lines: 0, written: true } as AppliedFile];
    brokenEntries(write(), [renamed("/Show/Libraries/Default/A.pro")], pathChangeOf, { ...playlistsOutcome(), written: true }, files);
    expect(files[0].reason).toBeUndefined();
  });
});

describe("the entries a song's playlists hold that do not follow it", () => {
  it("cannot be told for a playlists document outside every root", async () => {
    await expect(notFollowed(["/Elsewhere"], { document: "/Show/Playlists/Library", entries: new Map() }, [])).rejects.toThrow(/could not be read/);
  });

  it("says which entries playing it are not following it, and which following it no longer play it", async () => {
    const show = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-follow-")));
    writeLibrary(show, { "Libraries/Default/A.pro": { name: "A", groups: [{ name: "Verse", slides: [["One"]] }] } });
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/A.pro", recordedAt: show }] });
    const document = path.join(show, "Playlists", "Library");
    const song = path.join(show, "Libraries", "Default", "A.pro");
    const uuid = String((decodePlaylistsDocument(fs.readFileSync(document)) as any).root_node.playlists.playlists[0].items.items[0].uuid.string).toUpperCase();
    const following = (...uuids: string[]) => ({ document, entries: new Map([[song, new Set(uuids)]]) });
    const renamed = [{ path: song, to: path.join(show, "Libraries", "Default", "B.pro") }];
    expect(await notFollowed([show], following(uuid), renamed)).toEqual({ unfollowed: new Map(), gone: new Map() });
    expect(await notFollowed([show], following("NOT-THERE"), renamed)).toEqual({ unfollowed: new Map([[song, ["Sunday"]]]), gone: new Map([[song, ["NOT-THERE"]]]) });
    // Still playing it, but followed into a folder that is not there: it would name nothing, so it is as gone.
    const astray = [{ path: song, to: path.join(show, "Libraries", "Gone", "A.pro") }];
    expect(await notFollowed([show], following(uuid), astray)).toEqual({ unfollowed: new Map(), gone: new Map([[song, ["Sunday: A (1)"]]]) });
    fs.rmSync(show, { recursive: true, force: true });
  });
});

describe("the follows of a song's own file, read back once it is written", () => {
  it("names each whose new path does not open the file written, and none of a song not written", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-astray-")));
    const written = path.join(dir, "Grace.pro");
    fs.writeFileSync(written, "x");
    fs.writeFileSync(path.join(dir, "Other.pro"), "y");
    const lands = new Map([
      [
        "/Show/A.pro",
        {
          to: written,
          entries: [
            { said: "Sunday: Opens (1)", lands: written },
            { said: "Sunday: Another (2)", lands: path.join(dir, "Other.pro") },
            { said: "Sunday: Nothing (3)", lands: path.join(dir, "Gone.pro") },
          ],
        },
      ],
      ["/Show/B.pro", { to: path.join(dir, "Never.pro"), entries: [{ said: "Later: B (1)", lands: path.join(dir, "Never.pro") }] }],
    ]);
    expect(await astrayAfter(lands, new Set(["/Show/A.pro"]))).toEqual(["Sunday: Another (2)", "Sunday: Nothing (3)"]);
    expect(await astrayAfter(lands, new Set())).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
