import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_NOTE, type ReviewData } from "@presenter-garage/core/lib/review-data";
import { I18nProvider } from "../../i18n";
import { ReviewView, type ReviewConnection } from "../ReviewView";
import { ReviewPage } from "../page";
import { SAVE_DELAY_MS } from "../saving";

/** Two presentations, three changes, as `reviewData()` would build them. */
function data(overrides: Partial<ReviewData> = {}): ReviewData {
  return {
    writing: { to: [{ name: "Library", database: false, cloud: false }], cloud: false, database: false },
    files: [
      {
        name: "Song",
        changes: [
          { n: 1, kind: "line", slideIndex: 0, group: "Verse", boxIndex: 0, lineIndex: 0, before: "A tidy line", after: "A tidier line" },
          {
            n: 2,
            kind: "line",
            slideIndex: 0,
            group: "Verse",
            boxIndex: 0,
            lineIndex: 1,
            insert: "after",
            before: "And another",
            after: "<img src=x onerror=alert(1)>",
            styling: [{ kind: "likeBeside", attribute: "All Caps" }],
          },
        ],
        runs: [
          [
            {
              slideIndex: 0,
              group: "Verse",
              macros: [{ name: "Lights", enabled: false }],
              holds: true,
              entries: [{ n: 1 }, { text: "And another", boxIndex: 0 }, { n: 2 }],
              marks: [],
            },
            { slideIndex: 1, group: "Chorus", macros: [], holds: false, entries: [{ text: "<b>Sing</b>", boxIndex: 0 }], marks: [] },
          ],
        ],
        stray: [],
      },
      {
        name: "Other",
        changes: [
          {
            n: 3,
            kind: "renameGroup",
            groupIndex: 0,
            slides: [0],
            before: { name: "Verse", color: "none" },
            after: { name: "Verse 1", color: "none" },
          },
        ],
        runs: [],
        stray: [3],
      },
    ],
    choices: { 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } },
    written: [],
    needNewPlan: [],
    runs: [],
    ...overrides,
  };
}

let saves: unknown[];
let failSaves: string | undefined;
let snapshots: number;
const connection: ReviewConnection = {
  async saveChoices(body) {
    saves.push(JSON.parse(body));
    if (failSaves) throw new Error(failSaves);
  },
  async saveSnapshot() {
    snapshots++;
    return "/out/review/review.html";
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  saves = [];
  failSaves = undefined;
  snapshots = 0;
});
afterEach(() => vi.useRealTimers());

const served = (review = data()) =>
  render(
    <I18nProvider lang="en">
      <ReviewView data={review} connection={connection} />
    </I18nProvider>
  );
/** Change `n`'s tick box, found whether or not its presentation is folded away. */
const box = (n: number) => screen.getByRole("checkbox", { name: new RegExp(`^Change ${n}:`), hidden: true }) as HTMLInputElement;
/** A button that only folds songs away or opens them. */
const isFold = (button: HTMLElement) => button.hasAttribute("aria-expanded") || /^(Collapse|Expand) all$/.test(button.textContent ?? "");
const wait = (ms = SAVE_DELAY_MS) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the review page", () => {
  it("marks what changes within a line, the whole of both lines still there, and draws no marks that do not spell the line", () => {
    const marked = data();
    const [line] = marked.files[0].changes;
    // As `reviewData()` sends it: each side in pieces, marked where it differs.
    Object.assign(line, {
      marks: {
        before: [{ text: "A tid", changed: false }, { text: "y", changed: true }, { text: " line", changed: false }],
        after: [{ text: "A tid", changed: false }, { text: "ier", changed: true }, { text: " line", changed: false }],
      },
    });
    const { container, unmount } = served(marked);
    const row = container.querySelector(".line-change")!;
    expect([...row.querySelectorAll("del")].map((el) => el.textContent)).toEqual(["removed: y"]);
    expect([...row.querySelectorAll("ins")].map((el) => el.textContent)).toEqual(["added: ier"]);
    expect([...row.querySelectorAll(".path")].map((el) => el.textContent)).toEqual(["A tidremoved: y line", "A tidadded: ier line"]);
    expect(within(row as HTMLElement).getByText("now")).toBeInTheDocument();
    unmount();

    // Marks that would spell another line are not trusted: the line is drawn as it is, unmarked.
    Object.assign(line, { marks: { before: [{ text: "Another line", changed: true }], after: [{ text: "A tidier line", changed: false }] } });
    const plain = served(marked).container.querySelector(".line-change")!;
    expect(plain.querySelector("del, ins")).toBeNull();
    expect([...plain.querySelectorAll(".path")].map((el) => el.textContent)).toEqual(["A tidy line", "A tidier line"]);
  });

  it("shows every change among the slides around it, as text, with the warnings, every box ticked to start", () => {
    const { container } = served();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Choose the slide edits to make");
    expect(screen.getByText(/close it first/)).toBeInTheDocument();
    expect(screen.getByText("A tidy line")).toBeInTheDocument();
    expect(screen.getByText(/^Group renamed: “Verse” → “Verse 1”\./)).toBeInTheDocument();
    expect(screen.getByText("slide 1 · Verse · Lights (off)")).toBeInTheDocument();
    expect(screen.getByText("1. slide 1, Verse, text box 1, line 1")).toBeInTheDocument();
    expect(screen.getByText("Styling: All Caps on the whole line, taken from the line beside it")).toBeInTheDocument();
    // Lyrics and notes are text, never markup.
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(screen.getByText("<b>Sing</b>")).toBeInTheDocument();
    expect(container.querySelector("img, b")).toBeNull();
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([true, true, true]);
    // What it writes into, and how much, at the top; what is chosen counted the same way.
    expect(screen.getByText("Updating Library (folder of .pro files)")).toBeInTheDocument();
    expect(screen.getByText("3 changes in 2 presentations")).toBeInTheDocument();
    expect(screen.getByText("Chosen: 3 of 3 changes in 2 of 2 presentations")).toBeInTheDocument();
    expect(document.title).toBe("Review: 2 presentations");
  });

  it("saves a tick half a second after the last change, only what changed", async () => {
    served();
    fireEvent.click(box(1));
    fireEvent.click(box(2));
    expect(screen.getByText("Chosen: 1 of 3 changes in 1 of 2 presentations")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");
    await wait(SAVE_DELAY_MS - 1);
    expect(saves).toEqual([]);
    await wait(1);
    expect(saves).toEqual([{ changes: { 1: { ticked: false }, 2: { ticked: false } } }]);
    expect(screen.getByRole("status")).toHaveTextContent("All choices saved");
  });

  it("selects and deselects all, on the whole page and in one presentation", async () => {
    served();
    fireEvent.click(screen.getByRole("button", { name: "Deselect all" }));
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([false, false, false]);
    const song = screen.getByRole("heading", { name: "Song" }).closest("section")!;
    fireEvent.click(within(song).getByRole("button", { name: "Select all in this presentation" }));
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([true, true, false]);
    fireEvent.click(within(song).getByRole("button", { name: "Deselect all in this presentation" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([true, true, true]);
    await wait();
    expect(saves).toEqual([{ changes: { 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } } }]);
  });

  it("takes a one-line note on every change, up to the longest kept, and saves it", async () => {
    served();
    const note = screen.getByRole("textbox", { name: "Note on change 3" }) as HTMLInputElement;
    expect(note.maxLength).toBe(MAX_NOTE);
    fireEvent.change(note, { target: { value: "Keep Verse" } });
    await wait();
    expect(saves).toEqual([{ changes: { 3: { note: "Keep Verse" } } }]);
  });

  it("saves at once when the page loses the focus, as switching to the chat does", async () => {
    served();
    fireEvent.click(box(1));
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(saves).toEqual([{ changes: { 1: { ticked: false } } }]);
  });

  it("saves at once when the tab is hidden, and asks before the tab closes only while a save is pending", async () => {
    served();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    fireEvent.click(box(1));
    expect(leave()).toBe(true);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    // Shown again first: only hiding the tab saves.
    visibility.mockReturnValue("visible");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(saves).toEqual([]);
    visibility.mockReturnValue("hidden");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(saves).toEqual([{ changes: { 1: { ticked: false } } }]);
    expect(leave()).toBe(false);
    visibility.mockRestore();
  });

  it("stops taking choices when a save fails, and says so", async () => {
    failSaves = "This review's folder is gone.";
    served();
    fireEvent.click(box(1));
    await wait();
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved: ask Claude to reopen this review. This review's folder is gone.");
    expect(box(2)).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Note on change 2" })).toBeDisabled();
    // Folding chooses nothing, so it stays on.
    for (const button of screen.getAllByRole("button").filter((b) => !isFold(b))) expect(button).toBeDisabled();
    expect(screen.getByRole("button", { name: "Collapse all" })).toBeEnabled();
  });

  it("saves the choices before a read-only copy, and makes none of choices that did not save", async () => {
    served();
    fireEvent.click(box(1));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save a read-only copy" }));
    });
    expect([saves.length, snapshots]).toEqual([1, 1]);
    expect(screen.getByRole("status")).toHaveTextContent("Saved a read-only copy as /out/review/review.html");
  });

  it("keeps saying a save failed when a copy finishes after it, and keeps taking no choices", async () => {
    let finishCopy: (file: string) => void = () => {};
    render(
      <I18nProvider lang="en">
        <ReviewView
          data={data()}
          connection={{ ...connection, saveSnapshot: () => new Promise<string>((resolve) => (finishCopy = resolve)) }}
        />
      </I18nProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save a read-only copy" }));
    });
    failSaves = "This review's folder is gone.";
    fireEvent.click(box(1));
    await wait();
    await act(async () => finishCopy("/out/review/review.html"));
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved: ask Claude to reopen this review. This review's folder is gone.");
    expect(screen.getByRole("status")).not.toHaveTextContent("read-only copy");
    expect(box(2)).toBeDisabled();
  });

  it("says when a read-only copy could not be saved, in the server's words", async () => {
    render(
      <I18nProvider lang="en">
        <ReviewView data={data()} connection={{ ...connection, saveSnapshot: () => Promise.reject(new Error("The disk is full.")) }} />
      </I18nProvider>
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save a read-only copy" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("No copy was saved: The disk is full.");
  });

  it("says what each earlier apply did, a file written but not read back as promised included", () => {
    served(
      data({
        written: [1, 2],
        runs: [
          {
            at: "2026-12-09T22:00:00Z",
            files: [
              { name: "Song", written: true },
              { name: "Other", written: true, reason: "readBackFailed" },
              { name: "Third", written: false, reason: "stale", detail: "It changed since." },
              { name: "Fourth", written: true, reason: "notFlushed", entriesBroken: true },
              { name: "Fifth", written: true, entriesBroken: true },
            ],
          },
        ],
      })
    );
    expect(screen.getByText(/4 of 5 presentations written/)).toBeInTheDocument();
    // A rename not flushed whose playlist entries could not follow it: both said, neither over the other.
    expect(screen.getByText(/^Fourth: written, but .*; its playlist entries could not be made to follow it, so they still name its old path/)).toBeInTheDocument();
    expect(screen.getByText(/^Fifth: written, but its playlist entries could not be made to follow it/)).toBeInTheDocument();
    expect(screen.getByText("Other: written, but the file on disk does not hold what was written; restore it from the backup")).toBeInTheDocument();
    expect(screen.getByText("Third: not written (this file changed since it was scanned, so the fix no longer fits it: It changed since.)")).toBeInTheDocument();
    // Written as promised: counted, not listed.
    expect(screen.queryByText(/^Song:/)).not.toBeInTheDocument();
  });

  it("says an apply under way, or one whose outcome was not saved, as such rather than as a run that wrote nothing", () => {
    served(data({ runs: [{ at: "2026-12-09T22:00:00Z", files: [], pending: "unsaved" }] }));
    expect(screen.getByRole("alert")).toHaveTextContent(/an apply's outcome was not saved\. It may have written some of its presentations.*nothing more can be applied from this review/);
    expect(screen.queryByText(/presentations? written/)).not.toBeInTheDocument();
    cleanup();
    served(data({ runs: [{ at: "2026-12-09T22:00:00Z", files: [], pending: "unsaved", writes: "playlists" }] }));
    expect(screen.getByRole("alert")).toHaveTextContent(/It may have written the playlist library, any of the changes it chose, so look at the playlists in ProPresenter/);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/presentation/);
    cleanup();
    served(data({ runs: [{ at: "2026-12-09T22:00:00Z", files: [], pending: "unsaved", writes: "both" }] }));
    expect(screen.getByRole("alert")).toHaveTextContent(/some of its presentations, and the playlist library.*look at both in ProPresenter/);
    cleanup();
    served(data({ runs: [{ at: "2026-12-09T22:00:00Z", files: [], pending: "running" }] }));
    expect(screen.getByRole("alert")).toHaveTextContent(/an apply is under way/);    cleanup();
    // Another server's lock in the folder: possibly under way there, said with its process.
    served(data({ runs: [{ at: "2026-12-09T22:00:00Z", files: [], pending: "elsewhere", lock: { pid: 4242, at: "2026-12-09T21:59:00Z" } }] }));
    expect(screen.getByRole("alert")).toHaveTextContent(/an apply may be under way in another server: its lock was taken at .* by process 4242\..*If none is running, ask Claude to plan again/);
  });

  it("offers no tick on a change already written, or in a presentation written since, and counts neither", () => {
    served(data({ written: [3], needNewPlan: [1] }));
    expect(box(3)).toBeDisabled();
    expect(box(1)).toBeDisabled();
    expect(screen.getByText(/3\. group 1 “Verse”, slide 1 · written/)).toBeInTheDocument();
    expect(screen.getByText(/plan it again to make it/)).toBeInTheDocument();
    expect(screen.getByRole("status").parentElement).toHaveTextContent("Chosen: 1 of 1 change in 1 of 1 presentation");
    // The plan's whole size stays said at the top.
    expect(screen.getByText("3 changes in 2 presentations")).toBeInTheDocument();
    // Each presentation counts its every tick box as it shows, a written change's too.
    expect(screen.getByText("2 of 2 changes chosen")).toBeInTheDocument();
    expect(screen.getByText("1 of 1 change chosen", { selector: ".song-counts" })).toBeInTheDocument();
  });
});

describe("the read-only snapshot", () => {
  it("shows the choices, notes and outcomes as they stood, and changes nothing", () => {
    render(
      <I18nProvider lang="en">
        <ReviewView
          data={data({
            choices: { 1: { ticked: false, note: "Not </script> this" }, 2: { ticked: true }, 3: { ticked: true } },
            runs: [{ at: "2026-12-09T22:00:00Z", files: [{ name: "Other", written: false, reason: "stale", detail: "It changed since." }] }],
          })}
          snapshotAt="2026-12-09T22:30:00Z"
        />
      </I18nProvider>
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Slide edits reviewed");
    expect(screen.getByText("Updating Library (folder of .pro files)")).toBeInTheDocument();
    expect(screen.getByText("Chosen: 2 of 3 changes in 2 of 2 presentations")).toBeInTheDocument();
    // Only folding, which chooses nothing.
    expect(screen.queryAllByRole("button").filter((b) => !isFold(b))).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(box(1)).toBeDisabled();
    expect(box(1).checked).toBe(false);
    expect(screen.getByText("Not </script> this")).toBeInTheDocument();
    expect(screen.getByText(/Other: not written \(.*: It changed since\.\)/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 1 presentation written/)).toBeInTheDocument();
    expect(screen.getByText(/^Choices as of .*To change them, ask Claude to open this review\.$/)).toBeInTheDocument();
  });
});

/** The review with a third presentation holding one restyled slide, whose details are behind a "?". */
const restyled = () => {
  const review = data();
  review.files.push({
    name: "Styled",
    changes: [
      {
        n: 4,
        kind: "applyStyle",
        slideIndex: 1,
        group: "Chorus",
        style: "Centered Lyrics",
        theme: "Golden Ticket",
        lines: ["The sun is bright today."],
        look: [
          { property: "text.shadow.angle", was: "315", now: "314" },
          { property: "text.attributes.ligature_style", was: "1", now: "—", codes: { was: [["LIGATURE_STYLE_NONE"]], now: [["LIGATURE_STYLE_DEFAULT"]] } },
        ],
      },
    ],
    runs: [],
    stray: [4],
  });
  review.choices[4] = { ticked: true };
  return review;
};

describe("a change with details", () => {
  it("says it in a line, its details behind a closed “?” beside it, each property by its name", () => {
    served(restyled());
    const line = screen.getByText(/^Slide given the style “Centered Lyrics” of theme “Golden Ticket”\.$/);
    const details = line.querySelector("details")!;
    expect(details.open).toBe(false);
    // Named for what it opens, though it shows a "?".
    const opener = within(line).getByText("?");
    expect(opener).toHaveAccessibleName("Details");
    fireEvent.click(opener);
    expect(details.open).toBe(true);
    expect(within(details).getByText("Text shadow angle: 315 → 314")).toBeInTheDocument();
    expect(within(details).getByText("Ligatures: none → as the font has them")).toBeInTheDocument();
    expect(within(details).getByText(/^Every element on it is replaced by the style's/)).toBeInTheDocument();
    // A change said in full in a line has no "?".
    expect(screen.getAllByText("?")).toHaveLength(1);
  });

  it("says it in French", () => {
    render(
      <I18nProvider lang="fr">
        <ReviewView data={restyled()} connection={connection} />
      </I18nProvider>
    );
    const line = screen.getByText(/^Diapositive mise au style « Centered Lyrics » du thème « Golden Ticket »\.$/);
    expect(within(line).getByText("?")).toHaveAccessibleName("Détails");
    expect(within(line).getByText("L’angle de l’ombre du texte : 315 → 314")).toBeInTheDocument();
    expect(within(line).getByText("Les ligatures : aucune → celles de la police")).toBeInTheDocument();
  });
});

describe("folding presentations away", () => {
  const song = (name: string) => screen.getByRole("button", { name });
  const visible = (n: number) => !box(n).closest("[hidden]");

  it("starts with every presentation open, and folds and opens each on its own", () => {
    served();
    expect(song("Song")).toHaveAttribute("aria-expanded", "true");
    expect([1, 2, 3].map(visible)).toEqual([true, true, true]);
    fireEvent.click(song("Song"));
    expect(song("Song")).toHaveAttribute("aria-expanded", "false");
    expect([1, 2, 3].map(visible)).toEqual([false, false, true]);
    // Folded, it still says how many changes it holds and how many are chosen.
    expect(screen.getByText("2 of 2 changes chosen")).toBeVisible();
    fireEvent.click(song("Song"));
    expect([1, 2, 3].map(visible)).toEqual([true, true, true]);
  });

  it("folds and opens them all at once, beside select and deselect all", () => {
    served();
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect([1, 2, 3].map(visible)).toEqual([false, false, false]);
    expect(song("Other")).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(song("Other"));
    expect([1, 2, 3].map(visible)).toEqual([false, false, true]);
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect([1, 2, 3].map(visible)).toEqual([true, true, true]);
  });

  it("changes no tick or note, and a change folded away is still chosen and saved", async () => {
    served();
    fireEvent.change(screen.getByRole("textbox", { name: "Note on change 1" }), { target: { value: "keep" } });
    fireEvent.click(box(2));
    await wait();
    saves = [];
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    await wait();
    // Folding saves nothing: it is not a choice.
    expect(saves).toEqual([]);
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([true, false, true]);
    expect(screen.getByRole("textbox", { name: "Note on change 1" })).toHaveValue("keep");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    // Ticked while folded, by select all: still sent.
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText("Chosen: 3 of 3 changes in 2 of 2 presentations")).toBeInTheDocument();
    await wait();
    expect(saves).toEqual([{ changes: { 1: { ticked: true }, 2: { ticked: true }, 3: { ticked: true } } }]);
  });

  it("folds in a read-only copy too, which chooses nothing", () => {
    render(
      <I18nProvider lang="en">
        <ReviewView data={data()} snapshotAt="2026-12-09T22:30:00Z" />
      </I18nProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect([1, 2, 3].map(visible)).toEqual([false, false, false]);
  });

  it("says so in French", () => {
    render(
      <I18nProvider lang="fr">
        <ReviewView data={data()} connection={connection} />
      </I18nProvider>
    );
    const shown = (n: number) => !screen.getByRole("checkbox", { name: new RegExp(`^Modification ${n}`), hidden: true }).closest("[hidden]");
    fireEvent.click(screen.getByRole("button", { name: "Tout replier" }));
    expect([1, 2, 3].map(shown)).toEqual([false, false, false]);
    expect(screen.getByText("2 modifications choisies sur 2")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Tout déplier" }));
    expect([1, 2, 3].map(shown)).toEqual([true, true, true]);
  });
});

describe("what is said before a write", () => {
  const pathChanged = (change: ReviewData["files"][number]["changes"][number]): ReviewData =>
    data({ files: [{ name: "Song", changes: [change], runs: [], stray: [1] }], choices: { 1: { ticked: true } } });

  it("is to quit ProPresenter for a presentation renamed or moved, and to close the song for anything else", () => {
    for (const change of [
      { n: 1, kind: "renamePresentation", before: "Song", after: "Song (copy)" },
      { n: 1, kind: "movePresentation", name: "Song", before: "Default", after: "Archive" },
    ] as const) {
      const { unmount } = render(
        <I18nProvider lang="en">
          <ReviewView data={pathChanged(change)} connection={connection} />
        </I18nProvider>
      );
      expect(screen.getByText(/^Quit ProPresenter first, otherwise it may save a renamed or moved presentation again/)).toBeInTheDocument();
      expect(screen.queryByText(/close it first/)).not.toBeInTheDocument();
      unmount();
    }
    render(
      <I18nProvider lang="fr">
        <ReviewView data={pathChanged({ n: 1, kind: "movePresentation", name: "Song", before: "Default", after: "Archive" })} connection={connection} />
      </I18nProvider>
    );
    expect(screen.getByText(/^Quittez d'abord ProPresenter, sinon il pourrait enregistrer de nouveau une présentation renommée ou déplacée/)).toBeInTheDocument();
  });

  it("is to close the song where only its words and groups change", () => {
    render(
      <I18nProvider lang="en">
        <ReviewView data={data()} connection={connection} />
      </I18nProvider>
    );
    expect(screen.getByText(/^If one of these is open in ProPresenter, close it first/)).toBeInTheDocument();
  });
});

describe("in French", () => {
  it("says every change, its place and what is said before a write in the page's language", () => {
    render(
      <I18nProvider lang="fr">
        <ReviewView data={data({ writing: { to: [{ name: "Culte du dimanche", database: true, cloud: false }], cloud: false, database: true } })} connection={connection} />
      </I18nProvider>
    );
    // The narrow spaces French sets before a colon and inside « » are whitespace to the matcher, which makes them plain spaces.
    expect(screen.getByText(/^Groupe renommé : « Verse » → « Verse 1 »\./)).toBeInTheDocument();
    expect(screen.getByText("1. diapositive 1, Verse, zone de texte 1, ligne 1")).toBeInTheDocument();
    expect(screen.getByText("diapositive 1 · Verse · Lights (désactivée)")).toBeInTheDocument();
    expect(screen.getByText(/^Quittez d'abord ProPresenter/)).toBeInTheDocument();
    expect(screen.getByText("Mise à jour de Culte du dimanche (espace de travail local)")).toBeInTheDocument();
    expect(screen.getByText("3 modifications dans 2 présentations")).toBeInTheDocument();
    expect(document.title).toBe("Revue\u202f: 2 présentations");
  });
});

describe("loading the served page", () => {
  it("fetches the review from beside itself, which is what records it was shown", async () => {
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(JSON.stringify(data()), { status: 200 });
    });
    render(
      <I18nProvider lang="en">
        <ReviewPage base="/r/token/" />
      </I18nProvider>
    );
    expect(screen.getByText("Loading the review…")).toBeInTheDocument();
    await wait(0);
    expect(fetched).toEqual(["/r/token/review.json"]);
    expect(box(1)).toBeEnabled();
    vi.unstubAllGlobals();
  });

  it("shows the snapshot it was given, asking no server", () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    render(
      <I18nProvider lang="en">
        <ReviewPage base="/r/token/" snapshot={{ review: data(), at: "2026-12-09T22:30:00Z" }} />
      </I18nProvider>
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Slide edits reviewed");
    expect(fetched).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("says why a review cannot be shown when the server cannot be reached at all", async () => {
    vi.stubGlobal("fetch", () => Promise.reject("offline"));
    render(
      <I18nProvider lang="en">
        <ReviewPage base="/r/token/" />
      </I18nProvider>
    );
    await wait(0);
    expect(screen.getByRole("alert")).toHaveTextContent("This review cannot be shown: offline");
    vi.unstubAllGlobals();
  });

  it("says why a review cannot be shown, in the server's words", async () => {
    vi.stubGlobal("fetch", async () => new Response("The plan is not one this server wrote into this folder.", { status: 409 }));
    render(
      <I18nProvider lang="en">
        <ReviewPage base="/r/token/" />
      </I18nProvider>
    );
    await wait(0);
    expect(screen.getByRole("alert")).toHaveTextContent("This review cannot be shown: The plan is not one this server wrote into this folder.");
    vi.unstubAllGlobals();
  });
});

describe("the page's source", () => {
  it("never sets markup from a string: the data is lyrics", () => {
    const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
    const files = [...fs.readdirSync(dir).map((name) => path.join(dir, name)), path.join(dir, "..", "slides.tsx")].filter((file) => /\.tsx?$/.test(file));
    for (const file of files) expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML/);
  });
});
