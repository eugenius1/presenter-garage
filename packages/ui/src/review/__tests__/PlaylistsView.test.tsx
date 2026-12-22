import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewData } from "@presenter-garage/core/lib/review-data";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { I18nProvider } from "../../i18n";
import { ReviewView, type ReviewConnection } from "../ReviewView";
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
    expect(screen.getByText(/“Other” \(entry 1\) in “Sunday” follows its song: “Other” from library “Default” becomes “Grace” from library “Default”/)).toBeInTheDocument();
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
});
