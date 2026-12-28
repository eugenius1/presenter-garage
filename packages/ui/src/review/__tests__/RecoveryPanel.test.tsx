import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecoveryView, ReviewData } from "@presenter-garage/core/lib/review-data";
import { I18nProvider } from "../../i18n";
import { ReviewView, type ReviewConnection } from "../ReviewView";
import { SAVE_DELAY_MS } from "../saving";

/** A run stopped half done (#189) above a review's own changes, as `reviewData()` adds it. */
const OPEN: RecoveryView = {
  kind: "open",
  journal: "a".repeat(64),
  songs: [
    {
      n: 1,
      from: "Libraries/Default/Other.pro",
      to: "Libraries/Default/Grace.pro",
      entries: [{ n: 2, kind: "followSong", follows: 1, where: "Sunday", entry: "Other", song: { library: "Default", name: "Grace" }, songWas: { library: "Default", name: "Other" }, before: [], after: [] }],
    },
    { n: 3, from: "Libraries/Default/Song.pro", to: "Libraries/Default/Tune.pro", entries: [] },
  ],
  chosen: {},
};

function data(recovery: RecoveryView): ReviewData {
  return {
    writing: { to: [{ name: "Sunday", database: false, cloud: false }], cloud: false, database: false },
    files: [],
    recovery,
    choices: {},
    written: [],
    needNewPlan: [],
    runs: [],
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

const served = (recovery: RecoveryView, lang: "en" | "fr" = "en") =>
  render(
    <I18nProvider lang={lang}>
      <ReviewView data={data(recovery)} connection={connection} />
    </I18nProvider>
  );
const radio = (n: number, name: string) => screen.getByRole("group", { name: new RegExp(n === 1 ? "Other.pro" : "Song.pro") }).querySelector(`input[value="${name}"]`) as HTMLInputElement;

describe("a run stopped half done on the review page", () => {
  it("offers each song both choices, neither chosen, and says what finishing writes", () => {
    served(OPEN);
    expect(screen.getByRole("heading", { name: "A run stopped half done" })).toBeInTheDocument();
    expect(screen.getByText(/renamed or moved 2 songs/)).toBeInTheDocument();
    expect(screen.getByText("Libraries/Default/Other.pro → Libraries/Default/Grace.pro")).toBeInTheDocument();
    expect([radio(1, "finish"), radio(1, "putBack"), radio(3, "finish"), radio(3, "putBack")].map((r) => r.checked)).toEqual([false, false, false, false]);
    expect(screen.getByText("Finish writes:")).toBeInTheDocument();
    expect(screen.getByText(/Choose for every song/)).toBeInTheDocument();
  });

  it("saves each choice beside the changes, for the run it showed, and stops asking once every song has one", async () => {
    served(OPEN);
    fireEvent.click(radio(1, "putBack"));
    fireEvent.click(radio(3, "finish"));
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(saves).toEqual([{ changes: {}, recovery: { journal: OPEN.journal, songs: { 1: "putBack", 3: "finish" } } }]);
    expect(radio(1, "putBack").checked).toBe(true);
    expect(screen.queryByText(/Choose for every song/)).toBeNull();
  });

  it("shows what was chosen before", () => {
    served({ ...OPEN, chosen: { 1: "finish" } });
    expect(radio(1, "finish").checked).toBe(true);
    expect(radio(3, "finish").checked).toBe(false);
  });

  it("offers nothing once its files have changed, saying which", () => {
    const mismatch: RecoveryView = { kind: "mismatch", journal: "b".repeat(64), backup: "/Backups/2026-12-28", why: [{ path: "Playlists/Library", how: "changed" }] };
    served(mismatch);
    expect(screen.getByRole("alert")).toHaveTextContent(/can no longer be finished or put back here, because its files have changed since: Playlists\/Library, changed\. Its backups are in \/Backups\/2026-12-28\./);
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });
});
