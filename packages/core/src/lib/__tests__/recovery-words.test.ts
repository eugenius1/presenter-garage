import { describe, expect, it } from "vitest";
import type { PlaylistChangeView } from "../playlist-view";
import { recoveryWords, type RecoverySong } from "../recovery-words";

const follow = (where: string, place: number, song: { library: string; name: string }, was: { library: string; name: string }): { playlist: string; view: PlaylistChangeView } => ({
  playlist: where,
  view: { n: place, kind: "followSong", where, entry: was.name, place, songWas: was, song, follows: 1, before: [was.name], after: [song.name] },
});

const renamed: RecoverySong = {
  n: 1,
  from: "Libraries/Default/Other.pro",
  to: "Libraries/Default/Grace.pro",
  entries: [follow("Sunday", 2, { library: "Default", name: "Grace" }, { library: "Default", name: "Other" })],
};
const moved: RecoverySong = {
  n: 2,
  from: "Libraries/Default/Tune.pro",
  to: "Libraries/Archive/Tune.pro",
  entries: [follow("Sunday", 4, { library: "Archive", name: "Tune" }, { library: "Default", name: "Tune" }), follow("Evening", 1, { library: "Archive", name: "Tune" }, { library: "Default", name: "Tune" })],
};

describe("a run stopped half done, in words", () => {
  it("says it in short lines: what stopped, then what each choice does, then any changes never made", () => {
    const { stopped } = recoveryWords("en");
    expect(stopped(1, 0)).toEqual([
      ["A run stopped after renaming or moving 1 song, before updating the playlists.", "Its playlist entries still point to where it was, so they play nothing."],
      ["Choose for each song:", "Finish: update its playlist entries so they follow it.", "Put back: move it back where it was, and leave the playlists as they are."],
    ]);
    expect(stopped(2, 3)[0][1]).toBe("Their playlist entries still point to where each was, so they play nothing.");
    expect(stopped(2, 3)[2]).toEqual(["3 other changes of that run to the playlists were never made: plan them again."]);
    expect(recoveryWords("fr").stopped(1, 1).flat().join("\n")).toMatch(/listes de lecture/);
  });

  it("names each song once, by its path as it is, and says only what it becomes: its new name, or its new library", () => {
    const [one, two] = recoveryWords("en").songs([renamed, moved]);
    expect(one).toEqual({
      title: "Libraries/Default/Other.pro",
      description: ["Renamed to “Grace”.", "If you finish it:", "Updated in playlist “Sunday” (entry 2)."],
    });
    expect(two).toEqual({
      title: "Libraries/Default/Tune.pro",
      description: ["Moved to library “Archive”.", "If you finish it:", "Updated in playlists “Sunday” (entry 4) and “Evening” (entry 1)."],
    });
    const fr = recoveryWords("fr").songs([renamed])[0];
    expect(fr.title).toBe("Libraries/Default/Other.pro");
    expect(fr.description[0]).toMatch(/^Renommée en «.Grace.»\.$/);
  });

  it("says a song whose name and folder both changed by both, a doubled space shown, and one with no entries by its change alone", () => {
    const both = { n: 4, from: "Libraries/A/Old.pro", to: "Libraries/B/New  one.pro", entries: [] };
    expect(recoveryWords("en").songs([both])[0]).toEqual({
      title: "Libraries/A/Old.pro",
      description: ["Renamed to “New··one”.", "Moved to library “B”."],
    });
  });

  it("puts each file that no longer matches, and the backup folder, on a line of its own", () => {
    const why = [
      { path: "Libraries/Default/Grace.pro", how: "changed" as const },
      { path: "Playlists/Library", how: "gone" as const },
      { path: "Libraries/Default/Tune.pro", how: "both" as const },
    ];
    expect(recoveryWords("en").mismatch(why, "/backups/run")).toEqual([
      [
        "A run stopped half done, and can no longer be finished or put back here: these files have changed since it stopped.",
        "Libraries/Default/Grace.pro (changed)",
        "Playlists/Library (gone)",
        "Libraries/Default/Tune.pro (at its old path and its new one)",
      ],
      ["Its backups are in:", "/backups/run"],
    ]);
  });
});
