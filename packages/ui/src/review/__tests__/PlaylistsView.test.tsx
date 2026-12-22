import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewData } from "@presenter-garage/core/lib/review-data";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { I18nProvider } from "../../i18n";
import { ReviewView, type ReviewConnection } from "../ReviewView";
import { Spelled } from "../PlaylistsView";
import { SAVE_DELAY_MS } from "../saving";

/** A review of playlist changes alone, as `reviewData()` builds one. */
const CHANGES: PlaylistChangeView[] = [
  { n: 1, kind: "createPlaylist", where: "", name: "Evening", before: ["Later"], after: ["Later", "Evening"] },
  { n: 2, kind: "moveEntry", where: "Services / Sunday", entry: "Welcome", to: "Later", before: ["Welcome", "Amazing Grace"], after: ["Amazing Grace"], toBefore: [], toAfter: ["Welcome"] },
];

function data(overrides: Partial<ReviewData> = {}): ReviewData {
  return {
    writing: { to: [{ name: "Sunday", database: false, cloud: false }], cloud: false, database: false, playlists: true },
    files: [],
    playlists: { changes: CHANGES },
    choices: { 1: { ticked: true }, 2: { ticked: true } },
    written: [],
    needNewPlan: [],
    runs: [],
    ...overrides,
  };
}

let saves: any[];
const connection: ReviewConnection = {
  async saveChoices(body) {
    saves.push(JSON.parse(body));
  },
  async saveSnapshot() {
    return "/out/review/review.html";
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  saves = [];
});
afterEach(() => vi.useRealTimers());

const served = (review = data(), lang: "en" | "fr" = "en") =>
  render(
    <I18nProvider lang={lang}>
      <ReviewView data={review} connection={connection} />
    </I18nProvider>
  );
const box = (n: number) => screen.getByRole("checkbox", { name: new RegExp(`^Change ${n}:`), hidden: true }) as HTMLInputElement;
const wait = () => act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));

describe("playlist changes on the review page", () => {
  it("shows each change with its tick box, counted beside the presentations', and to quit ProPresenter", () => {
    served();
    expect(screen.getByText("New playlist “Evening” at the top level")).toBeInTheDocument();
    expect(screen.getByText("Move “Welcome” from “Services / Sunday” to “Later”")).toBeInTheDocument();
    expect(screen.getByText("2 changes to the playlists")).toBeInTheDocument();
    expect(screen.getByText(/Quit ProPresenter first/)).toBeInTheDocument();
    expect([1, 2].map((n) => box(n).checked)).toEqual([true, true]);
  });

  it("ticks and unticks them all at once, and saves the choice", async () => {
    served();
    fireEvent.click(screen.getByRole("button", { name: "Deselect every change to the playlists" }));
    expect([1, 2].map((n) => box(n).checked)).toEqual([false, false]);
    // None chosen is still counted, never said as if the review held no change.
    expect(screen.getByText("Chosen: 0 of 2 changes to the playlists")).toBeInTheDocument();
    await wait();
    expect(saves.at(-1).changes).toMatchObject({ 1: { ticked: false }, 2: { ticked: false } });
    fireEvent.click(screen.getByRole("button", { name: "Select every change to the playlists" }));
    expect([1, 2].map((n) => box(n).checked)).toEqual([true, true]);
    expect(screen.getByText("Chosen: 2 of 2 changes to the playlists")).toBeInTheDocument();
  });

  it("folds them away, still saying how many are chosen, and says them in French", () => {
    served(data({ choices: { 1: { ticked: true }, 2: { ticked: false } } }), "fr");
    expect(screen.getByText("Nouvelle liste de lecture « Evening » au premier niveau")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Décocher toutes les modifications des listes de lecture" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { expanded: true })[0]);
    expect(document.querySelector(".song-counts")?.textContent).toMatch(/^1 .* sur 2$/);
    expect(screen.getByText("Choix : 1 sur 2 modifications des listes de lecture")).toBeInTheDocument();
    expect(screen.getByText("Nouvelle liste de lecture « Evening » au premier niveau")).not.toBeVisible();
  });

  it("marks a change already written, and shows them all read-only beside a presentation's", () => {
    const withFile = data({
      files: [{ name: "Song", changes: [{ n: 3, kind: "line", slideIndex: 0, group: "Verse", boxIndex: 0, lineIndex: 0, before: "a", after: "b" }], runs: [], stray: [3] }],
      choices: { 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } },
      written: [1],
    });
    served(withFile);
    expect(screen.getByText(/1 change in 1 presentation, and 2 changes to the playlists/)).toBeInTheDocument();
    expect(box(1).disabled).toBe(true);
  });

  it("tells a Cloud workspace what the check before a write cannot see of its playlists, once for songs and playlists together", () => {
    const cloud = { to: [{ name: "Sunday", database: true, cloud: true }], cloud: true, database: true, playlists: true as const };
    const song = { name: "Song", changes: [{ n: 3, kind: "line" as const, slideIndex: 0, group: "Verse", boxIndex: 0, lineIndex: 0, before: "a", after: "b" }], runs: [], stray: [3] };
    for (const lang of ["en", "fr"] as const) {
      const { t } = createI18n(lang);
      const page = served(data({ writing: cloud }), lang);
      expect(document.body.textContent).toContain(`${t.tools.presentations.cloudIntro} ${t.playlistChange.cloudWrite}`);
      expect(document.body.textContent).not.toContain(t.tools.presentations.cloudWrite);
      page.unmount();
      const both = served(data({ writing: cloud, files: [song], choices: { 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } } }), lang);
      expect(document.body.textContent).toContain(`${t.tools.presentations.cloudIntro} ${t.playlistChange.cloudWriteBoth}`);
      expect(document.body.textContent).not.toContain(t.playlistChange.cloudWrite);
      both.unmount();
    }
  });

  it("shows an entry following a song renamed with that rename's choice, locked, with no note and no tick box of its own", () => {
    const rename = { n: 1, kind: "renamePresentation" as const, before: "Other", after: "Grace" };
    const follow: PlaylistChangeView = {
      n: 2,
      kind: "followSong",
      where: "Sunday",
      entry: "Other",
      place: 1,
      songWas: { library: "Default", name: "Other" },
      song: { library: "Default", name: "Grace" },
      follows: 1,
      before: ["Other"],
      after: ["Other"],
    };
    const followed = (ticked: boolean) =>
      data({ files: [{ name: "Other", changes: [rename], runs: [], stray: [1] }], playlists: { changes: [follow] }, choices: { 1: { ticked } } });
    const page = served(followed(true));
    expect(screen.getByText("“Other” (entry 1) in “Sunday” follows its song")).toBeInTheDocument();
    expect(screen.getByText(/written with change 1/)).toBeInTheDocument();
    expect([box(2).checked, box(2).disabled]).toEqual([true, true]);
    // Nothing to select apart from the rename, nor a note to leave on it; counted as the rename is chosen.
    expect(screen.queryByRole("button", { name: "Select every change to the playlists" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("textbox", { hidden: true })).toHaveLength(1);
    expect(screen.getByText(/1 change in 1 presentation\b/)).toBeInTheDocument();
    page.unmount();
    const unticked = served(followed(false));
    expect([box(2).checked, box(2).disabled]).toEqual([false, true]);
    unticked.unmount();
    // Its rename written without it: said by its own outcome, never as written with the rename.
    const unplanned = served({ ...followed(true), written: [1], needNewPlan: [2] });
    expect(screen.getByText(/its presentation was written since: plan it again to make it · written with change 1/)).toBeInTheDocument();
    unplanned.unmount();
    // Its rename committed but not read back as written: said so beside it, closed, never as plainly written.
    served({ ...followed(true), written: [1, 2], unread: [1, 2] });
    expect(screen.getAllByText(/written, but it did not read back as written: see the run below, and restore from the backup/)).toHaveLength(2);
    expect(screen.queryByText(/\. Other · written(?!,)/)).not.toBeInTheDocument();
    expect(box(2).disabled).toBe(true);
  });

  /** The follow's table: each row's cells as read, and each cell's marked parts, as a screen reader and the eye get them. */
  const table = () => {
    const rows = [...document.querySelectorAll("table.follow-change tr")].map((tr) => [...tr.children].map((cell) => cell.textContent));
    const marked = [...document.querySelectorAll("table.follow-change del, table.follow-change ins")].map((m) => `${m.tagName.toLowerCase()}:${m.textContent}`);
    return { rows, marked };
  };
  const followOf = (overrides: Partial<PlaylistChangeView>): PlaylistChangeView => ({
    n: 2,
    kind: "followSong",
    where: "Mariage",
    entry: "Majésté Élan",
    place: 2,
    songWas: { library: "Chants", name: "Majésté Élan" },
    song: { library: "Default", name: "Majésté Élan" },
    follows: 1,
    before: ["Entrée", "Majésté Élan", "Sortie"],
    after: ["Entrée", "Majésté Élan", "Sortie"],
    ...overrides,
  });
  const withFollow = (change: { n: number; kind: "renamePresentation" | "movePresentation"; before: string; after: string; name?: string }, follow: PlaylistChangeView) =>
    data({ files: [{ name: "Majésté Élan", changes: [change as never], runs: [], stray: [1] }], playlists: { changes: [follow] }, choices: { 1: { ticked: true } } });

  it("shows an entry following its song moved as it is over as it would be, by library and song, only the library marked, in either language", () => {
    const move = { n: 1, kind: "movePresentation" as const, name: "Majésté Élan", before: "Chants", after: "Default" };
    for (const lang of ["en", "fr"] as const) {
      const { t } = createI18n(lang);
      const page = served(withFollow(move, followOf({})), lang);
      const [now, becomes] = [t.tools.presentations.now, t.tools.presentations.becomes];
      const { library, name } = t.playlistChange.followColumns;
      const said = t.tools.presentations.marked;
      expect(table().rows).toEqual([
        ["", library, name],
        [now, `${said.removed} Chants`, "Majésté Élan"],
        [becomes, `${said.added} Default`, "Majésté Élan"],
      ]);
      expect(table().marked).toEqual([`del:${said.removed} Chants`, `ins:${said.added} Default`]);
      // Still in words, with the tick box it goes with: the entry, its playlist, and the playlist as it is and as it would be behind the "?".
      const follows = [...document.querySelectorAll<HTMLInputElement>("li.finding-row input[type=checkbox]")].at(-1)!;
      expect([follows.checked, follows.disabled]).toEqual([true, true]);
      expect(document.body.textContent).toMatch(lang === "en" ? /“Majésté Élan” \(entry 2\) in “Mariage” follows its song/ : /«.Majésté Élan.» \(entrée 2\) dans «.Mariage.» suit son chant/);
      expect(document.body.textContent).toContain(lang === "en" ? "As it is: “Entrée”, “Majésté Élan”, and “Sortie”" : "Telle qu'elle est");
      page.unmount();
    }
  });

  it("shows an entry renamed with its song with its own name beside the song's, each change marked, and an entry left alone nowhere", () => {
    const rename = { n: 1, kind: "renamePresentation" as const, before: "Majeste", after: "Majésté Élan" };
    const follow = followOf({
      entry: "Majeste",
      named: "Majésté Élan",
      songWas: { library: "Chants", name: "Majeste" },
      song: { library: "Chants", name: "Majésté Élan" },
      before: ["Entrée", "Majeste", "Sortie"],
      after: ["Entrée", "Majésté Élan", "Sortie"],
    });
    served(withFollow(rename, follow));
    expect(screen.getByText("“Majeste” (entry 2) in “Mariage” follows its song, and is renamed “Majésté Élan”")).toBeInTheDocument();
    const { rows, marked } = table();
    expect(rows[0]).toEqual(["", "Entry", "Library", "Song"]);
    // Every cell whole, the library unchanged and unmarked.
    expect(rows.slice(1).map((row) => row.map((cell) => cell!.replace(/(removed|added): /g, "")))).toEqual([
      ["now", "Majeste", "Chants", "Majeste"],
      ["becomes", "Majésté Élan", "Chants", "Majésté Élan"],
    ]);
    expect(marked.some((m) => m.includes("Chants"))).toBe(false);
    expect(marked.filter((m) => m.startsWith("ins:")).length).toBeGreaterThan(0);
    // The rename's own row: its name as it is over as it would be, marked as a line's words are.
    const renamed = [...document.querySelectorAll(".line-change")].map((line) => line.textContent);
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatch(/^now.*Majeste.*becomes.*Majésté.*Élan/);
    // "Entrée" and "Sortie" are left alone: no row of their own, read only in the playlist as it is and as it would be.
    expect(document.querySelectorAll("table.follow-change")).toHaveLength(1);
    expect(screen.queryByText(/“Entrée”.*follows its song/)).not.toBeInTheDocument();
  });

  it("shows a presentation moved by its library as it is over as it would be, never naming the presentation again under its own name", () => {
    const move = { n: 1, kind: "movePresentation" as const, name: "Majésté Élan", before: "Chants", after: "Default" };
    for (const lang of ["en", "fr"] as const) {
      const { t } = createI18n(lang);
      const page = served(data({ files: [{ name: "Majésté Élan", changes: [move as never], runs: [], stray: [1] }], playlists: undefined, choices: { 1: { ticked: true } } }), lang);
      const said = t.tools.presentations.marked;
      const line = document.querySelector(".line-change")!;
      expect([...line.querySelectorAll("del, ins")].map((m) => m.textContent)).toEqual([`${said.removed} Chants`, `${said.added} Default`]);
      const summary = document.querySelector(".change-said")!.firstChild!.textContent!;
      expect(summary).toMatch(lang === "en" ? /^Presentation moved: from library “Chants” to library “Default”\./ : /^Présentation déplacée : de la bibliothèque «.Chants.» vers la bibliothèque «.Default.»\./);
      expect(summary).not.toContain("Majésté");
      page.unmount();
    }
  });

  it("marks a doubled space taken out of a name, in the follow's cells and the rename's own row, never showing it as no change", () => {
    const rename = { n: 1, kind: "renamePresentation" as const, before: "Amazing  Grace", after: "Amazing Grace" };
    const follow = followOf({
      entry: "Amazing  Grace",
      songWas: { library: "Chants", name: "Amazing  Grace" },
      song: { library: "Chants", name: "Amazing Grace" },
      before: ["Amazing  Grace"],
      after: ["Amazing  Grace"],
    });
    served(withFollow(rename, follow));
    // The space taken out, struck through and said, in the table and in the rename's lines alike.
    const struck = (within: string) => [...document.querySelectorAll(`${within} del`)].map((m) => m.textContent);
    // A doubled space is shown as two dots, the run marked whole, as a line's spaces are.
    expect(struck("table.follow-change")).toEqual(["removed: ··"]);
    expect(struck(".line-change")).toEqual(["removed: ··"]);
    const [now, becomes] = [...document.querySelectorAll("table.follow-change tbody tr")].map((tr) => tr.children[2]!.textContent);
    expect([now, becomes]).toEqual(["Amazingremoved: ··Grace", "Amazingadded:  Grace"]);
  });

  it("shows a cell's text as it is where marks spell other text, and an empty one as a dash", () => {
    const { container } = render(
      <I18nProvider lang="en">
        <Spelled text="Grace" pieces={[{ text: "Other", changed: true }]} kind="added" />|<Spelled text="" pieces={[{ text: "x", changed: true }]} kind="removed" />
      </I18nProvider>
    );
    expect(container.textContent).toBe("Grace|—");
    expect(container.querySelector("ins, del")).toBeNull();
  });
});
