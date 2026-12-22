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
      summary:
        "“Majeste” (entry 2) in “Mariage” follows its song: “Majeste” from library “Chants” becomes “Majésté Élan” from library “Chants”, and the entry is renamed “Majésté Élan”",
      details: ["As it is: “Majeste”", "As it would be: “Majésté Élan”"],
    });
    expect(playlistWords("fr").said(FOLLOW).summary).toMatch(
      /^«.Majeste.» \(entrée 2\) dans «.Mariage.» suit son chant : «.Majeste.» de la bibliothèque «.Chants.» devient «.Majésté Élan.» de la bibliothèque «.Chants.», et l’entrée est renommée «.Majésté Élan.»$/
    );
  });

  it("says in a line only which entry follows, and its new name, where the song is shown beside it as it is and as it would be", () => {
    expect(playlistWords("en").followedShort(FOLLOW)).toBe("“Majeste” (entry 2) in “Mariage” follows its song, and is renamed “Majésté Élan”");
    expect(playlistWords("en").followedShort({ ...FOLLOW, named: undefined })).toBe("“Majeste” (entry 2) in “Mariage” follows its song");
    // An entry without a place, or a name, is still said: unnamed, where it is.
    expect(playlistWords("en").followedShort({ ...FOLLOW, place: undefined, entry: "", named: undefined })).toBe("“(no name)” in “Mariage” follows its song");
    expect(playlistWords("fr").followedShort(FOLLOW)).toMatch(/^«.Majeste.» \(entrée 2\) dans «.Mariage.» suit son chant, et est renommée «.Majésté Élan.»$/);
  });
});
