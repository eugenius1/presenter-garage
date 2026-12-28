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

  it("says every entry following one song in a line, by playlist, an entry's name only where it is not the song's", () => {
    const at = (where: string, place: number, over: Partial<PlaylistChangeView> = {}, playlist = where) => ({ playlist, view: { ...FOLLOW, named: undefined, where, place, ...over } });
    const { followedIn } = playlistWords("en");
    expect(followedIn([])).toEqual([]);
    expect(followedIn([at("Sunday", 3)])).toEqual(["Updated in playlist “Sunday” (entry 3)."]);
    // The same name in another Unicode form is the same name.
    const several = [at("Sunday", 1), at("Evening", 2, { entry: "Opening  song" }), at("Sunday", 5, { entry: "Majeste".normalize("NFD") })];
    expect(followedIn(several)).toEqual(["Updated in playlists “Sunday” (entries 1 and 5) and “Evening” (entry 2, named “Opening··song”)."]);
    expect(playlistWords("fr").followedIn(several)[0]).toMatch(
      /^Mise à jour dans les listes de lecture «.Sunday.» \(entrées 1 et 5\) et «.Evening.» \(entrée 2, nommée «.Opening··song.»\)\.$/
    );
    // Those whose own name changes with the song are said apart.
    expect(followedIn([at("Sunday", 1), at("Sunday", 2, { named: "Majésté Élan" })])).toEqual([
      "Updated in playlist “Sunday” (entry 1).",
      "Updated in playlist “Sunday” (entry 2), name included.",
    ]);
    // Two playlists of one path are two, whether their entries are at the same place or not; an entry without a place is said by its name.
    for (const place of [1, 2]) {
      expect(followedIn([at("Sunday", 1, {}, "A"), at("Sunday", place, {}, "B")])).toEqual([`Updated in playlists “Sunday” (entry 1) and “Sunday” (entry ${place}).`]);
    }
    expect(followedIn([at("Sunday", 1, { place: undefined, entry: "" })])).toEqual(["Updated in playlist “Sunday” (entry “(no name)”)."]);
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
      "Before: … (3 more), “4”, “5”, “6”, “7”, “8”, … (4 more).",
      "After: … (3 more), “4”, “5”, “7”, “8”, … (4 more).",
    ]);
    const moved = ["1", "11", ...names.slice(1, 10), "12"];
    expect(details(view({ kind: "moveEntry", entry: "11", place: 11, before: names, after: moved, at: { before: 10, after: 1 } }))).toEqual([
      "Before: “1”, “2”, “3”, “4”, … (4 more), “9”, “10”, “11”, “12”.",
      "After: “1”, “11”, “2”, “3”, … (4 more), “8”, “9”, “10”, “12”.",
    ]);
    const eight = names.slice(0, 8);
    expect(details(view({ kind: "removeEntry", entry: "8", before: eight, after: eight.slice(0, 7) }))![0]).toBe("Before: “1”, “2”, “3”, “4”, “5”, “6”, “7”, “8”.");
  });

  it("tells two places apart in a long playlist whose entries around them have the same names", () => {
    // "Song", "Prayer" five times over: put after the second or the third "Prayer", the entry has the same neighbours.
    const names = Array.from({ length: 10 }, (_, i) => (i % 2 ? "Prayer" : "Song"));
    const moved = (to: number, more: Partial<PlaylistChangeView> = {}) => {
      const before = [...names, "Grace"];
      return view({ kind: "moveEntry", entry: "Grace", place: 11, before, after: [...names.slice(0, to), "Grace", ...names.slice(to)], at: { before: 10, after: to }, goesBefore: { entry: names[to], place: to + 1 }, ...more });
    };
    const words = playlistWords("en");
    expect(words.said(moved(4)).summary).toBe("“Grace” (entry 11) moved before “Song” (entry 5)");
    expect(words.said(moved(6)).summary).toBe("“Grace” (entry 11) moved before “Song” (entry 7)");
    expect(playlistWords("fr").said(moved(4)).summary).toMatch(/^déplacement de «.Grace.» \(entrée 11\) avant «.Song.» \(entrée 5\)$/);
    const added = (to: number) => {
      const { after, at, goesBefore } = moved(to);
      return view({ kind: "addEntry", entry: "Grace", before: names, after, at: { after: at!.after }, goesBefore });
    };
    expect(words.said(added(4))).toEqual({
      summary: "“Grace” (before “Song”, entry 5) added",
      details: ["Before: … (2 more), “Song”, “Prayer”, “Song”, “Prayer”, … (4 more).", "After: … (2 more), “Song”, “Prayer”, “Grace”, “Song”, “Prayer”, … (4 more)."],
    });
    // The names said are the same two places on: only how many are left out tells the lists apart.
    expect(details(added(6))![1]).toBe("After: … (4 more), “Song”, “Prayer”, “Grace”, “Song”, “Prayer”, … (2 more).");
    expect(details(added(6), "fr")![1]).toMatch(/… \(4 autres\), .*, … \(2 autres\)\.$/);
    // Into another long playlist, its place there; one shown whole needs none.
    const into = view({ kind: "moveEntry", entry: "Grace", place: 1, to: "Evening", before: ["Grace"], after: [], toBefore: names, toAfter: moved(4).after, at: { before: 0, after: 4 }, goesBefore: { entry: "Song", place: 5 } });
    expect(words.said(into).summary).toBe("“Grace” (entry 1) moved to playlist “Evening”, before “Song” (entry 5)");
    expect(words.said({ ...into, toBefore: ["A"], toAfter: ["A", "Grace"], at: { before: 0, after: 1 }, goesBefore: undefined }).summary).toBe("“Grace” (entry 1) moved to playlist “Evening”");
    // At the end, it goes before no entry; a view that says neither, from a plan saved before it could, claims no place.
    const last = { goesBefore: undefined, after: [...names, "Grace"], at: { before: 3, after: 10 } };
    expect(words.said(moved(4, last)).summary).toBe("“Grace” (entry 11) moved to the end");
    expect(words.said({ ...added(4), ...last }).summary).toBe("“Grace” (at the end) added");
    expect(words.said({ ...into, goesBefore: undefined, toAfter: last.after, at: { before: 0, after: 10 } }).summary).toBe("“Grace” (entry 1) moved to the end of playlist “Evening”");
    expect(words.said(moved(4, { goesBefore: undefined })).summary).toBe("“Grace” (entry 11) moved");
  });

  it("marks the space a playlist's rename puts in, and names the folder a playlist is made in", () => {
    const words = playlistWords("en");
    const renamed = view({ kind: "renamePlaylist", name: "Sunday  AM", where: "Sunday AM" });
    expect(`${words.where(renamed)}: ${words.said(renamed).summary}`).toBe("Playlist “Sunday AM”: renamed “Sunday··AM”");
    const made = view({ kind: "createPlaylist", name: "Evening", where: "Services" });
    expect(`${words.where(made)}: ${words.said(made).summary}`).toBe("Folder “Services”: new playlist “Evening”");
  });
});
