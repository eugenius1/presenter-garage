import { describe, expect, it } from "vitest";
import { entryNamed, followedLocal, followedPath } from "../playlist-kinds/follow-song";
import { marked } from "../playlist-kinds/replace-entry";
import { DOUBLE } from "../database-structure";

/**
 * A playlist entry's path following its song renamed or moved (#176): only
 * the segments the change makes differ, each in the spelling the entry
 * already uses, and nothing where the entry does not name the song by
 * that path.
 */

const mac = (local: string, absolute: string) => ({ platform: "PLATFORM_MACOS", local: { root: "ROOT_SHOW", path: local }, absolute_string: absolute });
const windows = (local: string, absolute: string) => ({ platform: "PLATFORM_WIN32", local: { root: "ROOT_SHOW", path: local }, absolute_string: absolute });

describe("followedPath", () => {
  it("changes only the name on a Mac, escaping it as ProPresenter does, and keeps every other field", () => {
    const url = { ...mac("Libraries/Default/Other.pro", "file:///Users/me/Documents/ProPresenter/Libraries/Default/Other.pro"), extra: 1 };
    expect(followedPath(url, "Libraries/Default/Other.pro", "Libraries/Default/Ask? #1 100%.pro")).toEqual({
      ...url,
      local: { root: "ROOT_SHOW", path: "Libraries/Default/Ask? #1 100%.pro" },
      absolute_string: "file:///Users/me/Documents/ProPresenter/Libraries/Default/Ask%3F%20%231%20100%25.pro",
    });
  });

  it("changes the library of a move, and leaves the rest of an absolute path recorded on another computer as it is", () => {
    const url = mac("Libraries/Default/Other.pro", "file:///Volumes/Old%20Disk/ProPresenter/Libraries/Default/Other.pro");
    expect(followedPath(url, "Libraries/Default/Other.pro", "Libraries/Archive/Other.pro")).toMatchObject({
      local: { path: "Libraries/Archive/Other.pro" },
      absolute_string: "file:///Volumes/Old%20Disk/ProPresenter/Libraries/Archive/Other.pro",
    });
  });

  it("matches a segment however it is cased or composed, and writes the new one in the form the old one shows", () => {
    const nfc = "Chants/Église.pro".normalize("NFC");
    const nfd = "Chants/Église.pro".normalize("NFD");
    // The entry decomposed, the song asked for composed: found, and the new name decomposed as the entry is.
    const decomposed = followedPath(mac(`Libraries/${nfd}`, `file:///P/Libraries/${encodeURI(nfd)}`), `Libraries/${nfc}`, "Libraries/Chants/Été.pro");
    expect(decomposed.local.path).toBe("Libraries/Chants/" + "Été.pro".normalize("NFD"));
    expect(decodeURI(decomposed.absolute_string)).toBe("file:///P/Libraries/Chants/" + "Été.pro".normalize("NFD"));
    // Composed in the entry: composed in what follows, though a Mac would otherwise decompose.
    const composed = followedPath(mac(`libraries/${nfc.toLowerCase()}`, ""), `Libraries/${nfc}`, "Libraries/Chants/Été.pro");
    expect(composed.local.path).toBe("libraries/chants/" + "Été.pro".normalize("NFC"));
    expect(composed.absolute_string).toBe("");
  });

  it("writes a Windows entry's new name exactly as the file is named, NTFS telling the forms apart", () => {
    const nfc = "Libraries\\Chants\\Église.pro".normalize("NFC");
    const given = "Libraries/Chants/Été.pro".normalize("NFD");
    const url = windows(nfc, `C:\\P\\${nfc}`);
    expect(followedPath(url, "Libraries/Chants/Église.pro", given)).toMatchObject({
      local: { path: "Libraries\\Chants\\" + "Été.pro".normalize("NFD") },
      absolute_string: "C:\\P\\Libraries\\Chants\\" + "Été.pro".normalize("NFD"),
    });
  });

  it("follows a Windows entry by its backslashes, and a backslash in a Mac name is part of the name", () => {
    const url = windows("Libraries\\Default\\Other.pro", "C:\\Users\\me\\Documents\\ProPresenter\\Libraries\\Default\\Other.pro");
    expect(followedPath(url, "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")).toMatchObject({
      local: { path: "Libraries\\Default\\Grace.pro" },
      absolute_string: "C:\\Users\\me\\Documents\\ProPresenter\\Libraries\\Default\\Grace.pro",
    });
    // On a Mac, `a\b.pro` is one name, not two segments.
    expect(followedPath(mac("Libraries/Default/a\\b.pro", ""), "Libraries/Default/a\\b.pro", "Libraries/Default/c.pro")).toMatchObject({ local: { path: "Libraries/Default/c.pro" } });
  });

  it("follows nothing where a part the entry holds does not end in the song's path", () => {
    // The relative path names another song, though the absolute one matches.
    expect(followedPath(mac("Libraries/Default/Else.pro", "file:///P/Libraries/Default/Other.pro"), "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")).toBeUndefined();
    // A path shorter than the song's, one with no path at all, a URL that does not decode, and a change of depth.
    expect(followedPath(mac("Other.pro", ""), "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")).toBeUndefined();
    expect(followedPath({ platform: "PLATFORM_MACOS" }, "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")).toBeUndefined();
    expect(followedPath(mac("", "file:///P/Libraries/Default/%E0%A4%A.pro"), "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")).toBeUndefined();
    expect(followedPath(mac("Libraries/Default/Other.pro", ""), "Libraries/Default/Other.pro", "Libraries/Other.pro")).toBeUndefined();
    // On Windows too: an absolute path naming another song, though the relative one matches.
    expect(
      followedPath(windows("Libraries\\Default\\Other.pro", "C:\\P\\Libraries\\Default\\Else.pro"), "Libraries/Default/Other.pro", "Libraries/Default/Grace.pro")
    ).toBeUndefined();
  });
});

describe("followedLocal", () => {
  it("follows nothing between paths of different depths, which no rename or move makes", () => {
    expect(followedLocal("Libraries/Songs/Vision.pro", "Libraries/Songs/Vision.pro", "Libraries/Vision.pro", false)).toBeUndefined();
  });
});

describe("marked", () => {
  it("finds a number marked a double at any depth, and nothing in plain values", () => {
    expect([marked(null), marked(1), marked("x"), marked({ a: 1, b: [2] })]).toEqual([false, false, false, false]);
    expect([marked({ [DOUBLE]: 1 }), marked({ a: { b: [{ [DOUBLE]: 2 }] } })]).toEqual([true, true]);
  });
});

describe("entryNamed", () => {
  const rename = { from: "Élan", to: "Über Alles" };
  it("renames an entry named as the song's old file name, in either form, in the form it shows on a Mac", () => {
    expect(entryNamed("Élan".normalize("NFD"), rename, true)).toBe("Über Alles".normalize("NFD"));
    expect(entryNamed("Élan".normalize("NFC"), rename, true)).toBe("Über Alles".normalize("NFC"));
    // An old name with no accents says nothing: decomposed, as ProPresenter writes it.
    expect(entryNamed("Plain", { from: "Plain", to: "Élan" }, true)).toBe("Élan".normalize("NFD"));
  });
  it("keeps a name a person gave, a move's, and the new name as given on Windows", () => {
    expect(entryNamed("Opening song", rename, true)).toBeUndefined();
    expect(entryNamed("élan", rename, true)).toBeUndefined();
    expect(entryNamed("Élan", undefined, true)).toBeUndefined();
    expect(entryNamed("Élan", { from: "Élan", to: "Élan".normalize("NFD") }, true)).toBeUndefined();
    expect(entryNamed("Plain", { from: "Plain", to: "Élan" }, false)).toBe("Élan");
  });
});
