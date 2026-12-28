import path from "node:path";
import { describe, expect, it } from "vitest";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { Lang } from "@presenter-garage/core/i18n/core";
import type { Review } from "@presenter-garage/node/review";
import type { PlannedFile } from "@presenter-garage/node/edits";
import { summaryRequest } from "../review-tools";
import { beforeWriting, librariesNamed, libraryNamed, presentationsNamed, writtenFiles } from "../wording";

/**
 * The one question asked before a review is written, said short enough to
 * read in a client's form: where it writes, a Cloud workspace's warning
 * once, the counts, the libraries, and the presentations by name -- only
 * the first and the last where there are more than two, each with its
 * library only where there are several -- then the backup folder and to
 * close ProPresenter. The page showed every change; this says which set.
 */

const root = path.resolve("/Users/me/ProPresenter");
const backupDir = path.resolve("/Users/me/Backups");

/** A presentation in a library, with `changes` changes of `kind` numbered on from `first`. */
const song = (library: string, name: string, first: number, changes = 1, cloud = false, kind = "line"): PlannedFile => ({
  path: path.join(root, "Libraries", library, `${name}.pro`),
  name,
  sha256: "",
  ...(cloud && { database: { root, documentId: new Uint8Array(), cloud: true as const } }),
  edits: Array.from({ length: changes }, (_, k) => ({ n: first + k, edit: { kind } }) as PlannedFile["edits"][number]),
});

function review(files: PlannedFile[], lang?: Lang): Review {
  return {
    folder: "",
    hash: "",
    root,
    name: "Sunday",
    backupDir,
    plan: { files, ...(lang && { shown: { lang } }) } as unknown as Review["plan"],
    choices: {} as Review["choices"],
    runs: [],
  };
}

/** Every change of these files chosen. */
const all = (files: PlannedFile[]) => new Set(files.flatMap((f) => f.edits.map(({ n }) => n)));
const ask = (files: PlannedFile[], lang?: Lang, chosen = all(files)) => summaryRequest(review(files, lang), chosen).message;

describe("the confirmation before a review is written", () => {
  it("tells them to quit ProPresenter, not only to close the song, where a presentation is renamed or moved", () => {
    for (const lang of ["en", "fr"] as const) {
      const c = createI18n(lang).t.change;
      for (const kind of ["renamePresentation", "movePresentation"]) {
        const message = ask([song("Chants", "44", 1), song("Chants", "Abba pere", 2, 1, false, kind)], lang);
        expect(message.endsWith(`\n\n${c.quitBeforePathChange}\n${c.backedUp}`), `${lang} ${kind}: ${message}`).toBe(true);
        expect(message).not.toContain(c.closeFirst);
      }
      // Text alone: closing the song is enough.
      expect(ask([song("Chants", "44", 1, 2)], lang).endsWith(`\n\n${c.closeFirst}\n${c.backedUp}`)).toBe(true);
    }
  });

  it("names one presentation, and its library", () => {
    const files = [song("Chants", "44", 1, 2)];
    const { closeFirst, backedUp } = createI18n("en").t.change;
    expect(ask(files)).toBe(`Updating a folder of .pro files:\n${root}\n2 of 2 changes in 1 of 1 presentation in Chants: 44\n\n${closeFirst}\n${backedUp}`);
  });

  it("names two presentations, and the changes left unticked only by count", () => {
    const files = [song("Chants", "44", 1, 2), song("Chants", "Abba pere", 3)];
    expect(ask(files, undefined, new Set([1, 3]))).toMatch(/\n2 of 3 changes in 2 of 2 presentations in Chants: 44 and Abba pere\n/);
  });

  it("names only the first and the last of more than two, in the page's order", () => {
    const files = [song("Chants", "44", 1), song("Chants", "Abba pere", 2), song("Chants", "Abondance", 3, 10), song("Chants", "Aux Quatres coins du Monde", 13, 2)];
    const message = ask(files);
    expect(message).toMatch(/\n14 of 14 changes in 4 of 4 presentations in Chants, including 44 and Aux Quatres coins du Monde\n/);
    expect(message).not.toMatch(/Abba pere|Abondance|of 1\b|; /);
  });

  it("names every library, and each presentation's own only where there are several", () => {
    const files = [song("Chants", "44", 1), song("Concert", "Abba pere", 2), song("Chants", "Abondance", 3), song("Concert", "Rien que toi", 4)];
    expect(ask(files)).toMatch(/in 4 of 4 presentations in Chants and Concert, including Chants\/44 and Concert\/Rien que toi\n/);
    expect(ask(files.slice(0, 2))).toMatch(/in 2 of 2 presentations in Chants and Concert: Chants\/44 and Concert\/Abba pere\n/);
  });

  it("says a Cloud workspace once, in its heading, with the warning about changes made elsewhere", () => {
    const { t } = createI18n("en");
    const message = ask([song("Chants", "44", 1, 1, true)]);
    expect(message.startsWith("Updating Sunday (Cloud workspace)\n1 of 1 change in 1 of 1 presentation in Chants: 44\n\n")).toBe(true);
    expect(message.endsWith(`\n\n${t.tools.presentations.cloudWrite}`)).toBe(true);
    expect(message).not.toContain(t.tools.presentations.cloudIntro);
    expect(message.match(/Cloud/g)).toHaveLength(1);
  });

  it("speaks the plan's language", () => {
    const { t } = createI18n("fr");
    const files = [song("Chants", "44", 1, 1, true), song("Concert", "Abba pere", 2, 1, true), song("Chants", "Abondance", 3, 1, true)];
    const message = ask(files, "fr");
    expect(message).toMatch(/^Mise à jour de Sunday \(espace de travail Cloud\)\n/);
    expect(message.endsWith(`\n\n${t.tools.presentations.cloudWrite}`)).toBe(true);
    expect(message).not.toContain(t.tools.presentations.cloudIntro);
    expect(message).toMatch(/\n3 sur 3 modifications dans 3 sur 3 présentations dans Chants et Concert, dont Chants\/44 et Chants\/Abondance\n/);
  });

  it("names no presentation where only the playlists are written", () => {
    const playlists = { path: path.join(root, "Playlists", "Library"), sha256: "", changes: [{ n: 1 }, { n: 2 }], seen: {} };
    const plan = review([]);
    const message = summaryRequest({ ...plan, plan: { ...plan.plan, playlists } as Review["plan"] }, new Set([1, 2])).message;
    expect(message).toMatch(/\n2 changes to the playlists\n/);
    expect(message).not.toContain("()");
    // With nothing else to write, a running ProPresenter keeps everything back; beside a song, only the playlists.
    const c = createI18n("en").t.playlistChange;
    expect(message).toContain(c.quitFirst);
    const files = [song("Chants", "44", 3)];
    const both = summaryRequest({ ...plan, plan: { files, playlists } as unknown as Review["plan"] }, new Set([1, 2, 3])).message;
    expect(both).toContain(c.quitFirstBoth);
    expect(both).not.toContain("nothing will be updated");
  });

  it("tells a Cloud workspace what the check before a write cannot see of its playlists, once for songs and playlists together", () => {
    const database = { root, documentId: new Uint8Array(), cloud: true as const };
    const playlists = { path: path.join(root, "Playlists"), sha256: "", database, changes: [{ n: 9 }], seen: {} };
    for (const lang of ["en", "fr"] as const) {
      const { t } = createI18n(lang);
      const withPlaylists = (files: PlannedFile[]) => {
        const plan = review(files, lang);
        return summaryRequest({ ...plan, plan: { ...plan.plan, playlists } as Review["plan"] }, new Set([...all(files), 9])).message;
      };
      const alone = withPlaylists([]);
      expect(alone).toContain(`\n\n${t.playlistChange.cloudWrite}`);
      expect(alone).not.toContain(t.tools.presentations.cloudWrite);
      const both = withPlaylists([song("Chants", "44", 1, 1, true)]);
      expect(both).toContain(`\n\n${t.playlistChange.cloudWriteBoth}`);
      expect(both).not.toContain(t.playlistChange.cloudWrite);
      expect(both).not.toContain(t.tools.presentations.cloudWrite);
      // Songs alone keep the warning about text boxes, though the plan has playlists none of which is chosen.
      const plan = review([song("Chants", "44", 1, 1, true)], lang);
      expect(summaryRequest({ ...plan, plan: { ...plan.plan, playlists } as Review["plan"] }, new Set([1])).message).toContain(`\n\n${t.tools.presentations.cloudWrite}`);
      // The form before a plan is applied says it as the confirmation does.
      const form = beforeWriting(writtenFiles({ files: [song("Chants", "44", 1, 1, true)], playlists } as Pick<Review["plan"], "files" | "playlists">), { root, name: "Sunday" }, lang, true);
      expect(form.cloud).toBe(t.playlistChange.cloudWriteBoth);
    }
    expect(createI18n("en").t.playlistChange.cloudWriteBoth.match(/sync this workspace first/g)).toHaveLength(1);
  });
});

describe("a presentation's library", () => {
  it("is the folder under Libraries, else its folder in the workspace, else the workspace's own", () => {
    expect(libraryNamed(root, path.join(root, "Libraries", "Chants", "Advent", "Song.pro"))).toBe("Chants");
    expect(libraryNamed(root, "Libraries/Chants/Song.pro")).toBe("Chants");
    // A folder named Libraries inside a library is still that library's.
    expect(libraryNamed(root, path.join(root, "Libraries", "Chants", "Libraries", "Advent", "Song.pro"))).toBe("Chants");
    expect(libraryNamed(root, path.join(root, "Songs", "Advent", "Song.pro"))).toBe("Songs/Advent");
    expect(libraryNamed(root, path.join(root, "Songs", "Libraries", "Chants", "Song.pro"))).toBe("Songs/Libraries/Chants");
    expect(libraryNamed(root, path.join(root, "Song.pro"))).toBe("ProPresenter");
  });

  it("never says two libraries alike", () => {
    expect(librariesNamed(root, [path.join(root, "Libraries", "Chants", "Song.pro"), path.join(root, "Chants", "Song.pro"), path.join(root, "Libraries", "Concert", "Song.pro")])).toEqual([
      "Libraries/Chants",
      "Chants",
      "Concert",
    ]);
  });
});

describe("the presentations a confirmation names", () => {
  /** Each presentation as its path in the workspace and the name it holds. */
  type Layout = [file: string, name: string][];
  const cases: [layout: string, files: Layout, libraries: string[], names: string[]][] = [
    ["one library", [["Libraries/Chants/44.pro", "44"], ["Libraries/Chants/Abba.pro", "Abba"]], ["Chants"], ["44", "Abba"]],
    ["several libraries", [["Libraries/Chants/44.pro", "44"], ["Libraries/Concert/44.pro", "44"]], ["Chants", "Concert"], ["Chants/44", "Concert/44"]],
    [
      "a library holding a folder named Libraries",
      [["Libraries/Chants/Libraries/Advent/Song.pro", "Song"], ["Libraries/Chants/Song.pro", "Song"]],
      ["Chants"],
      ["Libraries/Chants/Libraries/Advent/Song", "Libraries/Chants/Song"],
    ],
    ["a folder named as a library", [["Libraries/Chants/A.pro", "A"], ["Chants/B.pro", "B"]], ["Libraries/Chants", "Chants"], ["Libraries/Chants/A", "Chants/B"]],
    ["a folder named as a library, case aside", [["Libraries/Chants/A.pro", "A"], ["chants/B.pro", "B"]], ["Libraries/Chants", "chants"], ["Libraries/Chants/A", "chants/B"]],
    [
      "one name held in two folders of a library",
      [["Libraries/Chants/Advent/Song.pro", "Song"], ["Libraries/Chants/Noël/Hymn.pro", "Song"]],
      ["Chants"],
      ["Libraries/Chants/Advent/Song", "Libraries/Chants/Noël/Hymn"],
    ],
    ["one name held twice, case aside", [["Libraries/Chants/a.pro", "Amen"], ["Libraries/Chants/b.pro", "amen"]], ["Chants"], ["Libraries/Chants/a", "Libraries/Chants/b"]],
    ["one name held twice, composed and not", [["Libraries/Chants/a.pro", "Noël"], ["Libraries/Chants/b.pro", "Noe\u0308l"]], ["Chants"], ["Libraries/Chants/a", "Libraries/Chants/b"]],
    [
      "a presentation renamed as another's path",
      [["Libraries/Chants/A.pro", "Song"], ["Libraries/Chants/B.pro", "Song"], ["Chants/D.pro", "D"], ["Libraries/Chants/C.pro", "A"]],
      ["Libraries/Chants", "Chants"],
      ["Libraries/Chants/A", "Libraries/Chants/B", "Chants/D", "Libraries/Chants/C"],
    ],
  ];

  it.each(cases)("in %s", (_, layout, libraries, names) => {
    const said = presentationsNamed(
      root,
      layout.map(([file, name]) => ({ path: path.join(root, ...file.split("/")), name }))
    );
    expect(said).toEqual({ libraries, names });
    const read = (labels: string[]) => new Set(labels.map((label) => label.normalize("NFC").toLowerCase())).size;
    expect(read(said.names)).toBe(said.names.length);
    expect(read(said.libraries)).toBe(said.libraries.length);
  });

  it("are said so in the confirmation", () => {
    const files = [
      { ...song("Chants", "Song", 1), path: path.join(root, "Libraries", "Chants", "Advent", "Song.pro") },
      { ...song("Chants", "Song", 2), path: path.join(root, "Libraries", "Chants", "Noël", "Song.pro") },
    ];
    expect(ask(files)).toContain("in Chants: Libraries/Chants/Advent/Song and Libraries/Chants/Noël/Song\n");
  });
});
