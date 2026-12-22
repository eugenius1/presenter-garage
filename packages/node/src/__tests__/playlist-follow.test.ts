import { describe, expect, it } from "vitest";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { AppliedFile } from "../apply";
import type { PlannedPlaylists } from "../plans";
import { brokenEntries, notFollowed, playlistsAfter, type PlaylistWrite } from "../playlist-follow";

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
  it("says so beside each song renamed, in its own reason, with only the playlists' system words", () => {
    const files = ["/Show/Libraries/Default/A.pro", "/Show/Libraries/Default/B.pro", "/Show/Libraries/Default/C.pro"].map(
      (p) => ({ path: p, name: p, lines: 0, written: true }) as AppliedFile
    );
    const playlistFile = { ...playlistsOutcome(), reason: "verifyFailed", detail: "EIO" } as AppliedFile;
    const outcomes = [renamed("/Show/Libraries/Default/A.pro"), renamed("/Show/Libraries/Default/B.pro", false), { path: "/Show/Libraries/Default/C.pro", written: true }];
    brokenEntries(write(), outcomes, pathChangeOf, playlistFile, files);
    expect(files.map(({ reason, detail }) => [reason, detail])).toEqual([["entriesBroken", "EIO"], [undefined, undefined], [undefined, undefined]]);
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
});
