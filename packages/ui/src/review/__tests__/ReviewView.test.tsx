import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_NOTE, type ReviewData } from "@presenter-garage/core/lib/review-data";
import { I18nProvider } from "../../i18n";
import { ReviewView, type ReviewConnection } from "../ReviewView";
import { ReviewPage } from "../page";
import { SAVE_DELAY_MS } from "../saving";

/** Two presentations, three changes, as `reviewData()` would build them. */
function data(overrides: Partial<ReviewData> = {}): ReviewData {
  return {
    title: "Review: 2 presentations",
    warning: "ProPresenter must be closed while this is written: close it first.",
    files: [
      {
        name: "Song",
        changes: [
          { n: 1, kind: "line", where: "slide 1 · Verse · line 1", before: "A tidy line", after: "A tidier line" },
          { n: 2, kind: "line", where: "slide 1 · Verse · line 2", before: null, after: "<img src=x onerror=alert(1)>", insert: "after", beside: "And another" },
        ],
        runs: [
          [
            { slideIndex: 0, group: "Verse", macros: ["Lights (off)"], holds: true, entries: [{ n: 1 }, { text: "And another" }, { n: 2 }] },
            { slideIndex: 1, group: "Chorus", macros: [], holds: false, entries: [{ text: "<b>Sing</b>" }] },
          ],
        ],
        stray: [],
      },
      {
        name: "Other",
        changes: [{ n: 3, kind: "structure", where: "group Verse", said: "Rename the group Verse to Verse 1" }],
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
const box = (n: number) => screen.getByRole("checkbox", { name: new RegExp(`^Change ${n}:`) }) as HTMLInputElement;
const wait = (ms = SAVE_DELAY_MS) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the review page", () => {
  it("shows every change among the slides around it, as text, with the warnings, every box ticked to start", () => {
    const { container } = served();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Choose the slide edits to make");
    expect(screen.getByText(/close it first/)).toBeInTheDocument();
    expect(screen.getByText("A tidy line")).toBeInTheDocument();
    expect(screen.getByText("Rename the group Verse to Verse 1")).toBeInTheDocument();
    expect(screen.getByText("slide 1 · Verse · Lights (off)")).toBeInTheDocument();
    // Lyrics and notes are text, never markup.
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(screen.getByText("<b>Sing</b>")).toBeInTheDocument();
    expect(container.querySelector("img, b")).toBeNull();
    expect([1, 2, 3].map((n) => box(n).checked)).toEqual([true, true, true]);
    expect(screen.getByText("3 of 3 changes chosen")).toBeInTheDocument();
    expect(document.title).toBe("Review: 2 presentations");
  });

  it("saves a tick half a second after the last change, only what changed", async () => {
    served();
    fireEvent.click(box(1));
    fireEvent.click(box(2));
    expect(screen.getByText("1 of 3 changes chosen")).toBeInTheDocument();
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
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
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
            ],
          },
        ],
      })
    );
    expect(screen.getByText(/2 of 3 presentations written/)).toBeInTheDocument();
    expect(screen.getByText("Other: written, but readBackFailed")).toBeInTheDocument();
    expect(screen.getByText("Third: not written (It changed since.)")).toBeInTheDocument();
    // Written as promised: counted, not listed.
    expect(screen.queryByText(/^Song:/)).not.toBeInTheDocument();
  });

  it("offers no tick on a change already written, or in a presentation written since, and counts neither", () => {
    served(data({ written: [3], needNewPlan: [1] }));
    expect(box(3)).toBeDisabled();
    expect(box(1)).toBeDisabled();
    expect(screen.getByText(/3\. group Verse · written/)).toBeInTheDocument();
    expect(screen.getByText(/plan it again to make it/)).toBeInTheDocument();
    expect(screen.getByText("1 of 1 change chosen")).toBeInTheDocument();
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
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(box(1)).toBeDisabled();
    expect(box(1).checked).toBe(false);
    expect(screen.getByText("Not </script> this")).toBeInTheDocument();
    expect(screen.getByText(/Other: not written \(It changed since\.\)/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 1 presentation written/)).toBeInTheDocument();
    expect(screen.getByText(/^Choices as of .*To change them, ask Claude to open this review\.$/)).toBeInTheDocument();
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
