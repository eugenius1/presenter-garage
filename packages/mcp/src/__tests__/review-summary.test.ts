import path from "node:path";
import { describe, expect, it } from "vitest";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { Lang } from "@presenter-garage/core/i18n/core";
import type { Review } from "@presenter-garage/node/review";
import type { PlannedFile } from "@presenter-garage/node/edits";
import { summaryRequest } from "../review-tools";
import { librariesNamed, libraryNamed } from "../wording";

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

/** A presentation in a library, with `changes` changes numbered on from `first`. */
const song = (library: string, name: string, first: number, changes = 1, cloud = false): PlannedFile => ({
  path: path.join(root, "Libraries", library, `${name}.pro`),
  name,
  sha256: "",
  ...(cloud && { database: { root, documentId: new Uint8Array(), cloud: true as const } }),
  edits: Array.from({ length: changes }, (_, k) => ({ n: first + k }) as PlannedFile["edits"][number]),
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
  it("names one presentation, and its library", () => {
    const files = [song("Chants", "44", 1, 2)];
    expect(ask(files)).toBe(
      `Writing to ${root} (folder of .pro files). Write 2 of 2 changes in 1 of 1 presentation in Chants (44)? ` +
        `${createI18n("en").f(createI18n("en").t.change.backedUp, { dir: backupDir })} ${createI18n("en").t.change.closeFirst}`,
    );
  });

  it("names two presentations, and the changes left unticked only by count", () => {
    const files = [song("Chants", "44", 1, 2), song("Chants", "Abba pere", 3)];
    expect(ask(files, undefined, new Set([1, 3]))).toMatch(/Write 2 of 3 changes in 2 of 2 presentations in Chants \(44 and Abba pere\)\? /);
  });

  it("names only the first and the last of more than two, in the page's order", () => {
    const files = [song("Chants", "44", 1), song("Chants", "Abba pere", 2), song("Chants", "Abondance", 3, 10), song("Chants", "Aux Quatres coins du Monde", 13, 2)];
    const message = ask(files);
    expect(message).toMatch(/Write 14 of 14 changes in 4 of 4 presentations in Chants, including 44 and Aux Quatres coins du Monde\? /);
    expect(message).not.toMatch(/Abba pere|Abondance|of 1\b|; /);
  });

  it("names every library, and each presentation's own only where there are several", () => {
    const files = [song("Chants", "44", 1), song("Concert", "Abba pere", 2), song("Chants", "Abondance", 3), song("Concert", "Rien que toi", 4)];
    expect(ask(files)).toMatch(/in 4 of 4 presentations in Chants and Concert, including Chants\/44 and Concert\/Rien que toi\? /);
    expect(ask(files.slice(0, 2))).toMatch(/in 2 of 2 presentations in Chants and Concert \(Chants\/44 and Concert\/Abba pere\)\? /);
  });

  it("says a Cloud workspace once, in its heading, with the warning about changes made elsewhere", () => {
    const { t } = createI18n("en");
    const message = ask([song("Chants", "44", 1, 1, true)]);
    expect(message.startsWith(`Writing to Sunday (Cloud workspace). ${t.tools.presentations.cloudWrite} Write 1 of 1 change in 1 of 1 presentation in Chants (44)? `)).toBe(true);
    expect(message).not.toContain(t.tools.presentations.cloudIntro);
    expect(message.match(/Cloud/g)).toHaveLength(1);
  });

  it("speaks the plan's language", () => {
    const { t } = createI18n("fr");
    const files = [song("Chants", "44", 1, 1, true), song("Concert", "Abba pere", 2, 1, true), song("Chants", "Abondance", 3, 1, true)];
    const message = ask(files, "fr");
    expect(message).toContain(`(espace de travail Cloud). ${t.tools.presentations.cloudWrite} `);
    expect(message).not.toContain(t.tools.presentations.cloudIntro);
    expect(message).toMatch(/Écrire 3 sur 3 modifications dans 3 sur 3 présentations dans Chants et Concert, dont Chants\/44 et Chants\/Abondance \? /);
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

  it("never says two libraries, or two presentations, by one name", () => {
    expect(librariesNamed(root, [path.join(root, "Libraries", "Chants", "Song.pro"), path.join(root, "Chants", "Song.pro"), path.join(root, "Libraries", "Concert", "Song.pro")])).toEqual([
      "Libraries/Chants",
      "Chants",
      "Concert",
    ]);
    const files = [
      { ...song("Chants", "Song", 1), path: path.join(root, "Libraries", "Chants", "Advent", "Song.pro") },
      { ...song("Chants", "Song", 2), path: path.join(root, "Libraries", "Chants", "Noël", "Song.pro") },
    ];
    expect(summaryRequest(review(files), new Set([1, 2])).message).toContain(
      "in Chants (Libraries/Chants/Advent/Song and Libraries/Chants/Noël/Song)?"
    );
  });
});
