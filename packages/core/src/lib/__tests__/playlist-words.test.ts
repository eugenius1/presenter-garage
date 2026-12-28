import { describe, expect, it } from "vitest";
import { playlistWords } from "../playlist-words";
import type { PlaylistChangeView } from "../playlist-view";

/** An entry following its song renamed, and renamed with it, as the plan's own view holds it. */
const FOLLOW: PlaylistChangeView = {
  n: 2,
  kind: "followSong",
  where: "Mariage",
  entry: "Majeste",
  place: 2,
  named: "Majésté Élan",
  songWas: { library: "Chants", name: "Majeste" },
  song: { library: "Chants", name: "Majésté Élan" },
  follows: 1,
  before: ["Majeste"],
  after: ["Majésté Élan"],
};

describe("an entry following its song, in words", () => {
  it("says it whole, as it is and as it would be, where nothing shows it beside the words, in either language", () => {
    expect(playlistWords("en").said(FOLLOW)).toEqual({
      summary: "“Majeste” (entry 2) now plays “Majésté Élan” instead of “Majeste”, and is renamed “Majésté Élan”",
    });
    expect(playlistWords("fr").said(FOLLOW).summary).toMatch(
      /^«.Majeste.» \(entrée 2\) joue désormais «.Majésté Élan.» au lieu de «.Majeste.», et est renommée «.Majésté Élan.»$/
    );
    // Moved, its library is what changes, so each is said with its own.
    const moved = { ...FOLLOW, named: undefined, songWas: { library: "Chants", name: "Majeste" }, song: { library: "Archive", name: "Majeste" } };
    expect(playlistWords("en").said(moved).summary).toBe("“Majeste” (entry 2) now plays “Majeste” from library “Archive” instead of “Majeste” from library “Chants”");
  });

  it("says in a line only which entry follows, and its new name, where the song is shown beside it as it is and as it would be", () => {
    expect(playlistWords("en").followedShort(FOLLOW)).toBe("“Majeste” (entry 2) follows its song, and is renamed “Majésté Élan”");
    expect(playlistWords("en").followedShort({ ...FOLLOW, named: undefined })).toBe("“Majeste” (entry 2) follows its song");
    // An entry without a place, or a name, is still said: unnamed, where it is.
    expect(playlistWords("en").followedShort({ ...FOLLOW, place: undefined, entry: "", named: undefined })).toBe("“(no name)” follows its song");
    expect(playlistWords("fr").followedShort(FOLLOW)).toMatch(/^«.Majeste.» \(entrée 2\) suit son chant, et est renommée «.Majésté Élan.»$/);
  });

  it("shows the whitespace a rename puts in or takes out, as the rename's own line does", () => {
    // "Move me" renamed "Move  me": a doubled space, which would read as no change unmarked.
    const doubled: PlaylistChangeView = {
      ...FOLLOW,
      entry: "Move me",
      named: "Move  me",
      songWas: { library: "Chants", name: "Move me" },
      song: { library: "Chants", name: "Move  me" },
      before: ["Move me"],
      after: ["Move  me"],
    };
    expect(playlistWords("en").said(doubled)).toEqual({
      summary: "“Move me” (entry 2) now plays “Move··me” instead of “Move me”, and is renamed “Move··me”",
    });
    expect(playlistWords("fr").said(doubled).summary).toMatch(/joue désormais «.Move··me.» au lieu de «.Move me.», et est renommée «.Move··me.»$/);
    expect(playlistWords("en").followedShort({ ...doubled, entry: " Move  me", named: "Move me" })).toBe("“·Move··me” (entry 2) follows its song, and is renamed “Move me”");
  });

  it("says an entry, a song or a library that has no name, unnamed, and an entry keeping its name without a new one", () => {
    const bare: PlaylistChangeView = { ...FOLLOW, entry: undefined, place: undefined, named: undefined, songWas: { name: "" }, song: undefined };
    expect(playlistWords("en").said(bare).summary).toBe("“(no name)” now plays “(no name)” instead of “(no name)”");
    expect(playlistWords("en").followedShort(bare)).toBe("“(no name)” follows its song");
  });
});

describe("a playlist before and after a change", () => {
  const view = (more: Partial<PlaylistChangeView> & Pick<PlaylistChangeView, "kind">): PlaylistChangeView => ({ n: 1, where: "Sunday", before: [], after: [], ...more });
  const details = (v: PlaylistChangeView, lang: "en" | "fr" = "en") => playlistWords(lang).said(v).details;

  it("reads apart where only an arrangement changes, on the entry changed and no other of its name", () => {
    const names = ["Welcome", "Grace", "Grace"];
    const change = view({ kind: "setArrangement", entry: "Grace", place: 3, was: "Arr1", becomes: "Arr2", before: names, after: names, at: { before: 2, after: 2 } });
    expect(details(change)).toEqual(["Before: “Welcome”, “Grace”, “Grace” (Arr1).", "After: “Welcome”, “Grace”, “Grace” (Arr2)."]);
    expect(details(change, "fr")![1]).toMatch(/^Après.: .*«.Grace.» \(Arr2\)\.$/);
    expect(details({ ...change, becomes: undefined })![1]).toContain("“Grace” (the song's own arrangement).");
    // Two names that differ in a space alone still read apart.
    const spaced = playlistWords("en").said({ ...change, becomes: "Arr1 " });
    expect(spaced.summary).toBe("“Grace” (entry 3), arrangement “Arr1” → “Arr1·”");
    expect(spaced.details![0]).not.toBe(spaced.details![1].replace("After", "Before"));
  });

  it("says a missing entry as missing, then the song it points at", () => {
    const change = view({ kind: "pointEntry", entry: "Old", place: 1, song: { library: "Songs", name: "Grace" }, before: ["Old"], after: ["Old"], at: { before: 0, after: 0 } });
    expect(details(change)).toEqual(["Before: “Old” (missing).", "After: “Old” (“Grace” from library “Songs”)."]);
  });

  it("marks an entry moved among others of its name by its place, and one with a name of its own by nothing", () => {
    const change = view({ kind: "moveEntry", entry: "Grace", place: 2, before: ["Grace", "Grace", "End"], after: ["Grace", "Grace", "End"], at: { before: 1, after: 0 } });
    expect(details(change)).toEqual(["Before: “Grace”, “Grace” (entry 2), “End”.", "After: “Grace” (entry 2), “Grace”, “End”."]);
    expect(details({ ...change, before: ["A", "Grace"], after: ["Grace", "A"] })).toEqual(["Before: “A”, “Grace”.", "After: “Grace”, “A”."]);
  });

  it("leaves both out where they read the same, as in a plan made without an entry's place, and for a playlist renamed", () => {
    expect(details(view({ kind: "setArrangement", entry: "A", was: "x", before: ["A"], after: ["A"] }))).toBeUndefined();
    expect(details(view({ kind: "renamePlaylist", name: "Next", before: ["A"], after: ["A"] }))).toBeUndefined();
  });

  it("shows only what is around the change in a long playlist, both ends of a move among it, and a short one whole", () => {
    const names = Array.from({ length: 12 }, (_, i) => `${i + 1}`);
    const without = names.filter((name) => name !== "6");
    expect(details(view({ kind: "removeEntry", entry: "6", place: 6, before: names, after: without, at: { before: 5 } }))).toEqual([
      "Before: …, “4”, “5”, “6”, “7”, “8”, …",
      "After: …, “4”, “5”, “7”, “8”, …",
    ]);
    const moved = ["1", "11", ...names.slice(1, 10), "12"];
    expect(details(view({ kind: "moveEntry", entry: "11", place: 11, before: names, after: moved, at: { before: 10, after: 1 } }))).toEqual([
      "Before: “1”, “2”, “3”, “4”, …, “9”, “10”, “11”, “12”.",
      "After: “1”, “11”, “2”, “3”, …, “8”, “9”, “10”, “12”.",
    ]);
    const eight = names.slice(0, 8);
    expect(details(view({ kind: "removeEntry", entry: "8", before: eight, after: eight.slice(0, 7) }))![0]).toBe("Before: “1”, “2”, “3”, “4”, “5”, “6”, “7”, “8”.");
  });

  it("marks the space a playlist's rename puts in, and names the folder a playlist is made in", () => {
    const words = playlistWords("en");
    const renamed = view({ kind: "renamePlaylist", name: "Sunday  AM", where: "Sunday AM" });
    expect(`${words.where(renamed)}: ${words.said(renamed).summary}`).toBe("Playlist “Sunday AM”: renamed “Sunday··AM”");
    const made = view({ kind: "createPlaylist", name: "Evening", where: "Services" });
    expect(`${words.where(made)}: ${words.said(made).summary}`).toBe("Folder “Services”: new playlist “Evening”");
  });
});
