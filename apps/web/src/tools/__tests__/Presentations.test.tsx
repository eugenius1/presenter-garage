/** @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Presentations } from "../Presentations";
import { I18nProvider } from "../../i18n";
import {
  checkPresentation,
  decodePresentation,
  encodePresentation,
  openPresentation,
  readPresentation,
  writeTextBoxes,
} from "@presenter-garage/core/lib/presentation";
import { readStructure } from "@presenter-garage/core/lib/structure";
import { MACROS, rtfWithHeader, syntheticMacroSong, syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { examine } from "@presenter-garage/core/lib/examine";
import { applyFixes, fixKey, planFixes } from "@presenter-garage/core/lib/fixes";
import { DEFAULT_RULES, parseRules } from "@presenter-garage/core/lib/rules";
import type { FolderAccess, PickedFolder } from "@presenter-garage/core/lib/folder";
import {
  BRIDGE_GLOBAL,
  type ChosenFile,
  type DesktopBridge,
  type NativeFolder,
  type NativeConfiguration,
  type NativeRules,
  type NativeStoppedRun,
} from "@presenter-garage/core/lib/desktop";
import type { RunOutcome } from "@presenter-garage/core/lib/outcomes";

/**
 * A folder held in memory, standing in for one on disk.
 *
 * The interesting behaviour is the gating -- what is offered, when, and what
 * finally reaches the folder -- and none of it needs a real directory handle.
 */
const store = new Map<string, Uint8Array>();
let access: FolderAccess = "readwrite";
let writable = true;
/** Set by a test that wants to watch a run part-way through. */
let beforeRead: ((path: string) => Promise<void>) | null = null;
/** The name of the folder a person chooses. */
let folderName = "Libraries";
/** Set by a test that wants to hold the reread of a remembered folder. */
let beforeReopen: (() => Promise<void>) | null = null;
/** Values kept by a previous visit, standing in for IndexedDB. */
const remembered = new Map<string, unknown>();
/** Set by a test whose folder picker refuses to open. */
let pickerFails = false;
/** Set by a test that wants to hold the folder a picker hands over. */
let beforePick: (() => Promise<void>) | null = null;
/** What the person answers when a save asks to write to the folder. */
let writePermission: PermissionState = "granted";

function fakeFolder(): PickedFolder {
  return {
    name: folderName,
    handle: writable ? { name: folderName } : undefined,
    files: [...store.keys()].map((path) => ({
      path,
      name: path.split("/").pop()!,
      size: 0,
      read: async () => {
        await beforeRead?.(path);
        return store.get(path)!;
      },
      write: writable ? async (bytes: Uint8Array) => void store.set(path, bytes) : undefined,
    })),
  };
}

vi.mock("@presenter-garage/core/lib/folder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@presenter-garage/core/lib/folder")>()),
  folderAccess: () => access,
  pickFolder: async () => {
    if (pickerFails) throw new DOMException("Not allowed in a frame", "SecurityError");
    const folder = fakeFolder();
    await beforePick?.();
    return folder;
  },
  // The directory input hands over copies, with no handle to write back through.
  readFolderFromInput: () => ({ ...fakeFolder(), handle: undefined }),
  readFolderHandle: async () => {
    await beforeReopen?.();
    return fakeFolder();
  },
}));

vi.mock("../../lib/persistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/persistence")>()),
  requestHandlePermission: async (_handle: unknown, mode: string) => (mode === "readwrite" ? writePermission : "granted") as PermissionState,
  // What the last visit left behind; nothing, unless a test says otherwise.
  remember: async (key: string) => remembered.get(key) ?? null,
  keep: async (key: string, value: unknown) => void remembered.set(key, value),
}));

/** Capture what a download hands the browser, instead of downloading it. */
function captureDownloads() {
  const captured: { name: string; blob: Blob }[] = [];
  let pending: Blob | undefined;

  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: (blob: Blob) => {
      pending = blob;
      return "blob:captured";
    },
    revokeObjectURL: () => {},
  });

  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      captured.push({ name: this.download, blob: pending! });
    });

  return { captured, restore: () => click.mockRestore() };
}

const issuesIn = (bytes: Uint8Array) =>
  checkPresentation("x", readPresentation(decodePresentation(bytes))).issues;

function renderTool() {
  return render(
    <I18nProvider>
      <Presentations />
    </I18nProvider>
  );
}

/** Choose the folder and wait for the scan to settle. */
async function openFolder(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));
  await screen.findByRole("heading", { name: "Fix these" });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  access = "readwrite";
  writable = true;
  beforeRead = null;
  folderName = "Libraries";
  remembered.clear();
  pickerFails = false;
  beforePick = null;
  writePermission = "granted";
  beforeReopen = null;
  store.clear();
  store.set("Chants/Checked Song.pro", syntheticTextPresentation());
});

afterEach(() => vi.restoreAllMocks());

/** Each changed line as drawn, as it reads now and as it would read, without what is said only to a screen reader. */
function shownLines(): (string | null)[] {
  return [...document.querySelectorAll(".line-change .path")].map((line) => {
    const drawn = line.cloneNode(true) as Element;
    for (const said of drawn.querySelectorAll(".sr-only")) said.remove();
    return drawn.textContent;
  });
}

describe("reopening the last folder", () => {
  it("rereads a folder whose permission is still granted, without asking", async () => {
    remembered.set("presentations.folder", { name: "Libraries", queryPermission: async () => "granted" });
    renderTool();
    // Read straight away: nothing to click, and no offer to grant access again.
    expect(await screen.findByRole("heading", { name: "Fix these" })).toBeInTheDocument();
    expect(shownLines()).toContain("leading space");
  });

  it("reads nothing once the tool is closed while the folder was still being reopened", async () => {
    remembered.set("presentations.folder", { name: "Libraries", queryPermission: async () => "granted" });
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((resolve) => (reached = resolve));
    beforeReopen = () => {
      reached();
      return new Promise<void>((resolve) => (release = resolve));
    };
    const read: string[] = [];
    beforeRead = async (path) => void read.push(path);

    const { unmount } = renderTool();
    await held;
    unmount();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(read).toEqual([]);
  });

  it("offers a folder whose permission lapsed as a button, and reads it from the person's click", async () => {
    const user = userEvent.setup();
    remembered.set("presentations.folder", { name: "Libraries", queryPermission: async () => "prompt" });
    renderTool();
    expect(await screen.findByText("Libraries was open last time.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Fix these" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reopen Libraries" }));
    expect(await screen.findByRole("heading", { name: "Fix these" })).toBeInTheDocument();
    expect(screen.queryByText("Libraries was open last time.")).not.toBeInTheDocument();
  });

  it("says why a lapsed folder would not reopen, and lets it be forgotten", async () => {
    const user = userEvent.setup();
    remembered.set("presentations.folder", { name: "Libraries", queryPermission: async () => "prompt" });
    beforeReopen = async () => {
      throw new Error("Libraries is gone");
    };
    renderTool();
    await user.click(await screen.findByRole("button", { name: "Reopen Libraries" }));
    expect(await screen.findByText("Libraries is gone")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reopen Libraries" })).not.toBeInTheDocument();
  });

  it("forgets a lapsed folder when asked", async () => {
    const user = userEvent.setup();
    remembered.set("presentations.folder", { name: "Libraries", queryPermission: async () => "prompt" });
    renderTool();
    await user.click(await screen.findByRole("button", { name: "Forget this folder" }));
    expect(screen.queryByText("Libraries was open last time.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Choose a folder/ })).toBeInTheDocument();
  });
});

describe("a folder opened while another was still opening", () => {
  it("shows and remembers the later one, whichever finishes first", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    folderName = "First";
    beforePick = () => {
      beforePick = null;
      return held;
    };
    renderTool();
    await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));

    folderName = "Second";
    await user.click(screen.getByRole("button", { name: /Choose a folder/ }));
    await screen.findByRole("heading", { name: "Fix these" });
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((remembered.get("presentations.folder") as { name: string }).name).toBe("Second");
  });
});

describe("a folder picker that will not open", () => {
  it("reads the folder through the directory input instead, and says fixes come as copies", async () => {
    const user = userEvent.setup();
    pickerFails = true;
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    const { container } = renderTool();

    await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));
    expect(await screen.findByText(/folder picker was unavailable/)).toBeInTheDocument();
    expect(clicked).toHaveBeenCalled();

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File([], "Checked Song.pro")] } });
    expect(await screen.findByRole("heading", { name: "Fix these" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download the fixed files" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download a backup/ })).not.toBeInTheDocument();
  });
});

describe("finding and showing fixes", () => {
  it("shows each line as it is and as it would read", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // A leading space, shown as a dot, and the line without it: the dot alone marked as what goes.
    expect(shownLines()).toEqual(expect.arrayContaining(["·leading space", "leading space"]));
    expect([...document.querySelectorAll(".line-change del")].map((el) => el.textContent)).toContain("removed: ·");
    // A blank line is removed rather than rewritten.
    expect(screen.getByText("the line is removed")).toBeInTheDocument();
  });

  it("gathers several findings on one line into one decision", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // Four findings in the fixture, on four separate lines.
    expect(screen.getByRole("button", { name: "Make 4 fixes" })).toBeInTheDocument();
  });

  it("follows the filters", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /^Leading space/ }));
    await user.click(screen.getByRole("button", { name: /^Trailing space/ }));
    await user.click(screen.getByRole("button", { name: /^Double space/ }));

    // Only the blank line is left showing, so only it is offered.
    expect(await screen.findByRole("button", { name: "Make 1 fix" })).toBeInTheDocument();
  });
});

describe("showing each fix among the slides around it", () => {
  /** The context run's slides, each as its heading and the lines only there to read. */
  const slidesShown = () =>
    [...document.querySelectorAll(".context-slide")].map((slide) => [
      slide.querySelector(".context-head")!.textContent,
      [...slide.querySelectorAll(".context-line")].map((line) => line.textContent),
    ]);

  it("shows two slides either side, each with its group, the lines around set apart and nothing in them to tick", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // The four findings sit on slides 2 to 5: one run, from slide 1 to slide 7.
    expect(slidesShown()).toEqual([
      ["slide 1 · Verse", ["A tidy line", "And another"]],
      ["slide 2 · Verse", ["Fine here"]],
      ["slide 3 · Chorus", ["Fine"]],
      ["slide 4 · Chorus", ["Above", "Below"]],
      ["slide 5 · Chorus", []],
      ["slide 6 · Chorus", ["no text on this slide"]],
      ["slide 7 · Chorus", ["Que ton nom,", "pour toujours ,", "sois glorifie"]],
    ]);
    expect(document.querySelectorAll(".context-slide.holds-row")).toHaveLength(4);
    // A tick box for each line a fix is offered for, and none anywhere else.
    expect(document.querySelectorAll(".context-line input")).toHaveLength(0);
    expect(screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(4);
    // Each row still shows its line as it is and as it would read, in place among the others.
    const gap = [...document.querySelectorAll(".context-slide")][3];
    expect([...gap.querySelectorAll(".rows > li")].map((li) => li.className)).toEqual(["context-line", "finding-row", "context-line"]);
  });

  it("names each slide's macros, a switched-off one said so", async () => {
    store.set("Chants/Checked Song.pro", syntheticMacroSong());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    const heads = slidesShown().map(([head]) => head);
    expect(heads).toContain(`slide 1 · Couplet\u00a01 · ${MACROS.bienvenue.name}`);
    expect(heads).toContain(`slide 4 · Chorus · ${MACROS.louange.name}, ${MACROS.lumieres.name} (off)`);
  });

  it("gives each file its own run, with its own tick boxes", async () => {
    store.set("Chants/Other Song.pro", syntheticTextPresentation("Other Song"));
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    expect(document.querySelectorAll(".context-run")).toHaveLength(2);
    expect(screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(8);
  });
});

describe("folding files away", () => {
  /** Whether a file's lines are in sight, or folded away under its heading. */
  const shown = (name: string) => !screen.getByRole("button", { name }).closest(".finding")!.querySelector("[hidden]");

  it("starts with every file open, folds each on its own, and says how many of its fixes are ticked", async () => {
    store.set("Chants/Other Song.pro", syntheticTextPresentation("Other Song"));
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect([shown("Checked Song"), shown("Other Song")]).toEqual([true, true]);

    await user.click(screen.getAllByRole("checkbox", { name: "slide 2 line 2" })[0]);
    await user.click(screen.getByRole("button", { name: "Checked Song" }));
    expect(screen.getByRole("button", { name: "Checked Song" })).toHaveAttribute("aria-expanded", "false");
    expect([shown("Checked Song"), shown("Other Song")]).toEqual([false, true]);
    // Folded, its heading still says how many lines it has and how many are ticked.
    expect(screen.getByText("3 of 4 fixes ticked")).toBeVisible();
    expect(screen.getByText("4 of 4 fixes ticked")).toBeVisible();
  });

  it("folds and opens every file at once, unticking nothing, and a line folded away is still written", async () => {
    store.set("Chants/Other Song.pro", syntheticTextPresentation("Other Song"));
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(screen.getAllByRole("checkbox", { name: "slide 2 line 2" })[0]);

    await user.click(screen.getByRole("button", { name: "Collapse all" }));
    expect([shown("Checked Song"), shown("Other Song")]).toEqual([false, false]);
    // Folded, every ticked line still counts towards the run.
    expect(screen.getByRole("button", { name: "Make 7 fixes" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Expand all" }));
    expect([shown("Checked Song"), shown("Other Song")]).toEqual([true, true]);
    expect(screen.getAllByRole("checkbox", { name: "slide 2 line 2" }).map((box) => (box as HTMLInputElement).checked)).toEqual([false, true]);
  });

  it("says so in French", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider lang="fr">
        <Presentations />
      </I18nProvider>
    );
    await user.click(await screen.findByRole("button", { name: /Choisir un dossier/ }));
    await user.click(await screen.findByRole("button", { name: "Tout replier" }));
    expect(shown("Checked Song")).toBe(false);
    expect(screen.getByText("4 sur 4 corrections cochées")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Tout déplier" }));
    expect(shown("Checked Song")).toBe(true);
  });
});

describe("the opt-in checks", () => {
  it("offers one switch per mark, all off to begin with", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    for (const label of [
      "Also look for trailing commas",
      "Also look for trailing semicolons",
      "Also look for trailing full stops",
    ]) {
      expect(screen.getByRole("checkbox", { name: label })).not.toBeChecked();
    }
    // Nothing punctuation-related is reported until one is asked for.
    expect(screen.queryByRole("button", { name: /^Trailing full stop/ })).not.toBeInTheDocument();
  });

  it("shows only the mark that was switched on", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("checkbox", { name: "Also look for trailing full stops" }));

    expect(await screen.findByRole("button", { name: "Trailing full stop 1" })).toBeInTheDocument();
    // The comma check is a separate decision and stays off.
    expect(screen.queryByRole("button", { name: /^Trailing comma/ })).not.toBeInTheDocument();
    // One more line to fix than before, and it is the full stop.
    expect(screen.getByRole("button", { name: "Make 5 fixes" })).toBeInTheDocument();
    expect(shownLines()).toContain("je te loue");
  });

  it("leaves a line ending in an ellipsis alone", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("checkbox", { name: "Also look for trailing full stops" }));
    await screen.findByRole("button", { name: "Trailing full stop 1" });

    // Both spellings are in the fixture and neither is a finding: each is
    // on screen only as a line around the full stop that is.
    const asFinding = (text: string | RegExp) => screen.queryAllByText(text).filter((el) => el.closest(".finding-row"));
    expect(asFinding(/chanterai/)).toEqual([]);
    expect(asFinding("Gloire...")).toEqual([]);
    expect(screen.getByText("Gloire...")).toHaveClass("context-line");
  });
});

describe("the order files are listed in", () => {
  /**
   * The file headings, in the order they appear on screen.
   *
   * The count badge lives inside the heading, so it is dropped by element
   * rather than by stripping trailing digits -- which would also eat the 9 in
   * "Psaume 9".
   */
  const headings = () =>
    screen.getAllByRole("heading", { level: 3 }).map((h) =>
      [...h.childNodes]
        .filter((n) => !(n instanceof Element && n.classList.contains("count-badge")))
        .map((n) => n.textContent)
        .join("")
    );

  /** A file whose presentation name differs from its path, as real ones do. */
  const put = (path: string, name: string) => store.set(path, syntheticTextPresentation(name));

  it("sorts by the name on screen, not by whatever the folder handed back", async () => {
    store.clear();
    put("Chants/zzz-01.pro", "Zacharie");
    put("Chants/aaa-02.pro", "Merveilleux");
    put("Chants/mmm-03.pro", "Acclamons");

    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // Alphabetical by the heading, which is the presentation's own name --
    // sorting by the filename would have produced exactly the reverse.
    expect(headings()).toEqual(["Acclamons", "Merveilleux", "Zacharie"]);
  });

  it("ignores accents when sorting, and counts numbers as numbers", async () => {
    // A French workspace sorts "Élever" beside "Elever", not after "Z", and
    // "Psaume 9" comes before "Psaume 10" rather than after it.
    store.clear();
    for (const name of ["Psaume 10", "Zacharie", "Psaume 9", "Élever"]) {
      put(`Chants/${name}.pro`, name);
    }

    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    expect(headings()).toEqual(["Élever", "Psaume 9", "Psaume 10", "Zacharie"]);
  });

  it("puts two songs of the same name in a settled order", async () => {
    store.clear();
    put("Noël/Acclamons.pro", "Acclamons");
    put("Chants/Acclamons.pro", "Acclamons");

    const user = userEvent.setup();
    const view = renderTool();
    await openFolder(user);

    // The names tie, so the path decides -- and the path is what tells them
    // apart on screen.
    expect([...view.container.querySelectorAll(".finding-folder")].map((e) => e.textContent)).toEqual([
      "Libraries/Chants",
      "Libraries/Noël",
    ]);
  });

  it("names the folder only when the files are not all in one", async () => {
    store.clear();
    put("Chants/Acclamons.pro", "Acclamons");
    put("Chants/Zacharie.pro", "Zacharie");

    const user = userEvent.setup();
    const view = renderTool();
    await openFolder(user);
    expect(view.container.querySelector(".finding-folder")).toBeNull();

    put("Noël/Merveilleux.pro", "Merveilleux");
    await user.click(screen.getByRole("button", { name: "Change" }));
    await waitFor(() =>
      expect(
        [...view.container.querySelectorAll(".finding-folder")].map((e) => e.textContent)
      ).toEqual(["Libraries/Chants", "Libraries/Noël", "Libraries/Chants"])
    );
  });

  it("names an unreadable file by its own name, not its whole path", async () => {
    store.clear();
    store.set("Chants/Broken.pro", new Uint8Array([0x3c, 0xff, 0xfe]));
    put("Noël/Zacharie.pro", "Zacharie");

    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // The folder is named once, beside the heading -- not again inside it.
    expect(headings()[0]).toBe("Libraries/ChantsBroken.pro");
  });
});

describe("the guard before anything is written", () => {
  it("will not save until a backup has been taken", async () => {
    const user = userEvent.setup();
    const original = store.get("Chants/Checked Song.pro")!;
    renderTool();
    await openFolder(user);

    expect(screen.getByRole("button", { name: "Make 4 fixes" })).toBeDisabled();
    expect(store.get("Chants/Checked Song.pro")).toBe(original);
  });

  it("backs up the files as they stand, then saves", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    const original = store.get("Chants/Checked Song.pro")!;
    expect(issuesIn(original)).not.toHaveLength(0);

    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    expect(downloads.captured[0].name).toMatch(/^propresenter-backup-\d{8}-\d{4}\.zip$/);
    // The archive holds the file as it was, before anything was written.
    expect(downloads.captured[0].blob.size).toBeGreaterThan(0);
    expect(store.get("Chants/Checked Song.pro")).toBe(original);

    const save = await screen.findByRole("button", { name: "Make 4 fixes" });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await screen.findByText("1 file fixed");
    const written = store.get("Chants/Checked Song.pro")!;
    expect(written).not.toBe(original);
    // Everything the reader was shown is gone. The trailing punctuation
    // remains because those checks are off by default, which is the point of
    // them being off: nothing is fixed that was never reported.
    expect(issuesIn(written).map((i) => i.kind)).toEqual([
      "trailingComma",
      "trailingComma",
      "trailingSemicolon",
      "trailingFullStop",
    ]);

    downloads.restore();
  });

  it("asks for the backup again once the selection outgrows it", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    store.set("Chants/Second.pro", syntheticTextPresentation());

    renderTool();
    await openFolder(user);

    // Back up with one file deselected, then put it back in.
    const perFile = screen.getAllByRole("checkbox", { name: /Select every fix/ });
    await user.click(perFile[1]);
    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));

    await user.click(perFile[1]);
    expect(await screen.findByRole("button", { name: /^Make 8 fixes/ })).toBeDisabled();
    expect(
      screen.getByText(/selection now covers files the backup does not/)
    ).toBeInTheDocument();

    downloads.restore();
  });

  it("writes nothing over a file that changed after its backup was taken, and says so", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    // Saved by something else in between: the backup no longer holds what is there.
    const changed = syntheticTextPresentation("Changed elsewhere");
    store.set("Chants/Checked Song.pro", changed);

    const save = await screen.findByRole("button", { name: "Make 4 fixes" });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    expect(await screen.findByText(/this file is not in the last backup, or has changed since it was taken/)).toBeInTheDocument();
    expect(store.get("Chants/Checked Song.pro")).toBe(changed);
    downloads.restore();
  });

  it("writes nothing when the person does not let the page write to the folder, and says how to", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    const original = store.get("Chants/Checked Song.pro")!;
    writePermission = "denied";
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    const save = await screen.findByRole("button", { name: "Make 4 fixes" });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    expect(await screen.findByText(/Saving needs permission to write to the folder/)).toBeInTheDocument();
    expect(store.get("Chants/Checked Song.pro")).toBe(original);
    downloads.restore();
  });

  it("writes only the lines left ticked", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    // Leave one line out of the run.
    await user.click(screen.getByRole("checkbox", { name: "slide 2 line 2" }));
    expect(await screen.findByRole("button", { name: "Make 3 fixes" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await user.click(await screen.findByRole("button", { name: "Make 3 fixes" }));

    await screen.findByText("1 file fixed");
    const kinds = issuesIn(store.get("Chants/Checked Song.pro")!).map((i) => i.kind);
    // The line left unticked is untouched; so is the punctuation nobody asked
    // for.
    expect(kinds).toEqual([
      "leadingSpace",
      "trailingComma",
      "trailingComma",
      "trailingSemicolon",
      "trailingFullStop",
    ]);

    downloads.restore();
  });
});

describe("showing how far a run has got", () => {
  const bar = () => screen.queryByRole("progressbar");

  /**
   * Reads that do not resolve until they are let go, one at a time.
   *
   * The whole point of a progress bar is the state part-way through, and fakes
   * that resolve straight away would only ever show it finished.
   */
  function holdReads() {
    const waiting: (() => void)[] = [];
    beforeRead = () => new Promise<void>((resolve) => waiting.push(resolve));
    return {
      /** Let the file currently being read through. */
      next: async () => {
        await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
        waiting.shift()!();
      },
      release: () => {
        beforeRead = null;
        for (const resolve of waiting.splice(0)) resolve();
      },
    };
  }

  beforeEach(() => {
    store.clear();
    // Named so they sort Deux, Trois, Un -- the order the run works through.
    for (const name of ["Un", "Deux", "Trois"]) {
      store.set(`Chants/${name}.pro`, syntheticTextPresentation(name));
    }
  });

  it("shows nothing until a run starts", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(bar()).not.toBeInTheDocument();
  });

  it("counts files finished, naming the one it is on", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    const held = holdReads();
    await user.click(screen.getByRole("button", { name: /Download a backup/ }));

    // Nothing finished yet, and the caption names the file being read.
    await waitFor(() => expect(bar()).toBeInTheDocument());
    expect(bar()).toHaveAttribute("aria-valuenow", "0");
    expect(bar()).toHaveAttribute("aria-valuemax", "3");
    expect(bar()).toHaveAttribute("aria-valuetext", "0 of 3");
    expect(screen.getByText("Backing up Chants/Deux.pro…")).toBeInTheDocument();

    await held.next();
    await waitFor(() => expect(bar()).toHaveAttribute("aria-valuenow", "1"));
    expect(screen.getByText("Backing up Chants/Trois.pro…")).toBeInTheDocument();
    expect(screen.getByText("1 of 3")).toBeInTheDocument();

    await held.next();
    await waitFor(() => expect(bar()).toHaveAttribute("aria-valuenow", "2"));

    held.release();
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    // Gone once there is nothing left to report.
    await waitFor(() => expect(bar()).not.toBeInTheDocument());

    downloads.restore();
  });

  it("never runs ahead of the work", async () => {
    // The bar counts files finished, not files started: a bar that reached the
    // end while the last file was still being written would be a lie at
    // exactly the moment it matters.
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    const held = holdReads();
    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(bar()).toBeInTheDocument());

    for (const expected of ["0", "1", "2"]) {
      await waitFor(() => expect(bar()).toHaveAttribute("aria-valuenow", expected));
      const fill = document.querySelector(".progress-fill") as HTMLElement;
      expect(fill.style.width).not.toBe("100%");
      await held.next();
    }

    held.release();
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    downloads.restore();
  });

  it("says what it is doing, which is not the same in every phase", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));

    const held = holdReads();
    await user.click(await screen.findByRole("button", { name: /^Make \d/ }));

    // Writing back into the folder is a different phase from backing up, and
    // says so.
    await waitFor(() => expect(screen.getByText(/^Saving /)).toBeInTheDocument());
    expect(screen.queryByText(/^Backing up /)).not.toBeInTheDocument();

    held.release();
    await screen.findByText("3 files fixed");
    expect(bar()).not.toBeInTheDocument();

    downloads.restore();
  });

  it("reports the run that hands over a zip instead", async () => {
    writable = false;
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);

    const held = holdReads();
    await user.click(screen.getByRole("button", { name: "Download the fixed files" }));

    await waitFor(() => expect(screen.getByText(/^Fixing /)).toBeInTheDocument());
    expect(bar()).toHaveAttribute("aria-valuemax", "3");

    held.release();
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    await waitFor(() => expect(bar()).not.toBeInTheDocument());

    downloads.restore();
  });
});

describe("a browser that cannot write", () => {
  // The folder came back without a handle, which is what the picker fallback
  // and the directory input both leave behind: files that can be read and no
  // way back to the originals.
  beforeEach(() => {
    writable = false;
  });

  it("hands over fixed copies and leaves the workspace alone", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    const original = store.get("Chants/Checked Song.pro")!;

    renderTool();
    await openFolder(user);

    // No backup is asked for, because nothing is about to be overwritten.
    expect(screen.queryByRole("button", { name: /Download a backup/ })).not.toBeInTheDocument();
    expect(screen.getByText(/cannot write to the folder/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Download the fixed files" }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));

    expect(downloads.captured[0].name).toMatch(/^propresenter-fixed-\d{8}-\d{4}\.zip$/);
    expect(downloads.captured[0].blob.size).toBeGreaterThan(0);
    expect(await screen.findByText(/has not been touched/)).toBeInTheDocument();

    // The workspace is exactly as it was: the findings are all still there.
    expect(store.get("Chants/Checked Song.pro")).toBe(original);
    expect(issuesIn(original)).not.toHaveLength(0);

    downloads.restore();
  });
});

describe("the desktop app", () => {
  const ROOT = "/Users/someone/ProPresenter";
  let applied: ChosenFile[][];
  let result: RunOutcome;
  let shown: string[];
  let teamRules: () => Promise<NativeRules>;
  let configuration: NativeConfiguration;
  /** What the shell says of a run stopped half done in the folder, and each time the page asked. */
  let stopped: NativeStoppedRun | null;
  let asked: string[];

  function fakeBridge(folder: Partial<NativeFolder> = {}): DesktopBridge {
    const opened = (): NativeFolder => ({
      root: ROOT,
      name: "ProPresenter",
      files: [...store.keys()].map((path) => ({ path: `${ROOT}/${path}`, relative: path, name: path.split("/").pop()! })),
      truncated: false,
      ...folder,
    });
    return {
      pickFolder: async () => opened(),
      reopenLast: async () => null,
      forgetLast: async () => {},
      workspaces: async () => [{ root: "/ws/1", name: "Church", active: true, cloud: false }],
      openWorkspace: async () => opened(),
      read: async (path) => ({ bytes: store.get(path.slice(ROOT.length + 1))!, sha256: `sha of ${path}` }),
      applyFixes: async (files) => {
        applied.push(files);
        return result;
      },
      showBackups: async (dir) => void shown.push(dir),
      loadTeamRules: async () => teamRules(),
      readConfiguration: async () => configuration,
      history: async () => ({ revisions: [] }),
      revision: async () => ({ groups: [] }),
      compareRevisions: async () => ({ rows: [], structure: [] }),
      stoppedRun: async () => {
        asked.push("stoppedRun");
        return stopped;
      },
      recover: async () => ({ files: [] }),
      closeStoppedRun: async () => {},
    };
  }

  beforeEach(() => {
    access = "native";
    stopped = null;
    asked = [];
    configuration = { problems: [] };
    applied = [];
    shown = [];
    result = { backupFolder: "/backups/run", files: [] };
    teamRules = async () => {
      throw new Error("not set up");
    };
  });

  it("reopens the folder the shell remembers, on start", async () => {
    const bridge = fakeBridge();
    const last = await bridge.pickFolder();
    vi.stubGlobal(BRIDGE_GLOBAL, { ...bridge, reopenLast: async () => last });
    renderTool();
    expect(await screen.findByRole("heading", { name: "Fix these" })).toBeInTheDocument();
    expect(screen.getByText(ROOT)).toBeInTheDocument();
  });

  it("unticks every line with Select none, leaving nothing to fix, and ticks them all again with Select all", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    const boxes = () => screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ }) as HTMLInputElement[];
    expect(boxes().every((b) => b.checked)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Select none" }));
    expect(boxes().some((b) => b.checked)).toBe(false);
    expect(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Select all" }));
    expect(boxes().every((b) => b.checked)).toBe(true);
  });

  it("served by the MCP server, offers nothing that writes, and says how changes are made instead", async () => {
    access = "served";
    const bridge = { ...fakeBridge(), readOnly: true };
    vi.stubGlobal(BRIDGE_GLOBAL, { ...bridge, reopenLast: () => bridge.pickFolder() });
    renderTool();
    expect(await screen.findByRole("heading", { name: "Fix these" })).toBeInTheDocument();
    expect(screen.getByText(/This is the workspace Claude has open/)).toBeInTheDocument();
    expect(screen.getByText(/Served by Claude's MCP server, and read-only/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is written from this page/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read again" })).toBeInTheDocument();
    for (const name of [/^Make \d+ fix(es)?$/, /Download/, /^Select (all|none)$/]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(applied).toEqual([]);
  });

  it("shows the folder's real path and ProPresenter's workspaces", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    renderTool();
    expect(await screen.findByText("Church")).toBeInTheDocument();
    await openFolder(user);
    expect(screen.getByText(ROOT)).toBeInTheDocument();
  });

  it("offers a run stopped half done above the presentations, nothing chosen, and asks again after each save", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Libraries/Default/Other.pro", to: "Libraries/Default/Grace.pro", entries: [] }], chosen: {} };
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(await screen.findByRole("heading", { name: "A run stopped half done" })).toBeInTheDocument();
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).every((radio) => !radio.checked)).toBe(true);
    expect(screen.getByRole("button", { name: "Finish or put back as chosen" })).toBeDisabled();
    const before = asked.length;
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    await waitFor(() => expect(asked.length).toBeGreaterThan(before));
  });

  it("keeps every line left unticked when a recovery reads the folder again, a song put back under its old name included", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    bridge.recover = async () => {
      // Put back: the song is at its old name again, and the shell lists the folder as it is now.
      store.set("Chants/Back.pro", store.get("Chants/Checked Song.pro")!);
      store.delete("Chants/Checked Song.pro");
      stopped = null;
      return {
        recovered: true,
        files: [{ path: `${ROOT}/Chants/Checked Song.pro`, lines: 0, written: true, renamedTo: `${ROOT}/Chants/Back.pro` }],
        folder: (await bridge.pickFolder())!,
      };
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    const boxes = screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ });
    await user.click(boxes[0]);
    await user.click(await screen.findByRole("radio", { name: "Put back" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    await waitFor(() => expect((screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })[0] as HTMLInputElement).checked).toBe(false));
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    expect(applied[0].map((file) => file.path)).toEqual([`${ROOT}/Chants/Back.pro`]);
    expect(applied[0][0].lines).toHaveLength(boxes.length - 1);
  });

  it("keeps the hash each song it did not move was read at, so the next save of one is not refused as stale", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Elsewhere.pro", to: "Chants/Gone.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    bridge.recover = async () => {
      // Finish: no song moves, only the playlists are written; the shell lists the folder as it is now.
      stopped = null;
      return { recovered: true, files: [{ path: `${ROOT}/Playlists/Library`, lines: 0, written: true }], folder: (await bridge.pickFolder())! };
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(await screen.findByRole("radio", { name: "Finish" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    expect(applied[0].length).toBeGreaterThan(0);
    for (const file of applied[0]) expect(file.sha256).toBe(`sha of ${file.path}`);
  });

  it("keeps the hash a song the recovery refused was read at, so its next save is not refused as stale", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Elsewhere.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    bridge.recover = async () => ({
      recovered: false,
      // The song refused, nothing of it written; the playlists written for another.
      files: [
        { path: `${ROOT}/Chants/Checked Song.pro`, lines: 0, written: false, refused: { code: "stale" } },
        { path: `${ROOT}/Playlists/Library`, lines: 0, written: true },
      ],
      folder: (await bridge.pickFolder())!,
    });
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(await screen.findByRole("radio", { name: "Put back" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Finish or put back as chosen" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    expect(applied[0].map((file) => file.path)).toContain(`${ROOT}/Chants/Checked Song.pro`);
    for (const file of applied[0]) expect(file.sha256).toBe(`sha of ${file.path}`);
  });

  it("keeps a line unticked when a read of its song failed before a recovery put the song back", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    bridge.read = async (path) => {
      const bytes = store.get(path.slice(ROOT.length + 1));
      if (!bytes) throw new Error("gone");
      return { bytes, sha256: `sha of ${path}` };
    };
    bridge.applyFixes = async (files) => {
      applied.push(files);
      // The song moves back before the save's own read of it: that read finds nothing.
      store.set("Chants/Back.pro", store.get("Chants/Checked Song.pro")!);
      store.delete("Chants/Checked Song.pro");
      return result;
    };
    bridge.recover = async () => {
      stopped = null;
      return {
        recovered: true,
        files: [{ path: `${ROOT}/Chants/Checked Song.pro`, lines: 0, written: true, renamedTo: `${ROOT}/Chants/Back.pro` }],
        folder: (await bridge.pickFolder())!,
      };
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    const boxes = screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ });
    await user.click(boxes[0]);
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    await waitFor(() => expect(screen.queryAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(0));
    await user.click(await screen.findByRole("radio", { name: "Put back" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(boxes.length));
    expect((screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })[0] as HTMLInputElement).checked).toBe(false);
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(2));
    expect(applied[1].map((file) => file.path)).toEqual([`${ROOT}/Chants/Back.pro`]);
    expect(applied[1][0].lines).toHaveLength(boxes.length - 1);
  });

  it("stops showing a run whose files changed through the shell, once the person asks", async () => {
    stopped = { kind: "mismatch", journal: "abc", backup: "/backups/run", why: [{ path: "Chants/Checked Song.pro", how: "changed" }] };
    const bridge = fakeBridge();
    const closed: string[] = [];
    bridge.closeStoppedRun = async (journal) => {
      closed.push(journal);
      stopped = null;
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(await screen.findByRole("button", { name: "Stop showing this" }));
    expect(closed).toEqual(["abc"]);
    await waitFor(() => expect(screen.queryByText("Chants/Checked Song.pro (changed)")).not.toBeInTheDocument());
  });

  it("keeps the folder on screen as it was read when the shell lists nothing after a recovery", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    bridge.recover = async () => {
      stopped = null;
      // Written, but the folder was not listed again (another opened meanwhile, or the listing failed).
      return { recovered: true, files: [{ path: `${ROOT}/Playlists/Library`, lines: 0, written: true }] };
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(await screen.findByRole("radio", { name: "Finish" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    for (const file of applied[0]) expect(file.sha256).toBe(`sha of ${file.path}`);
  });

  it("lets no other folder be opened while a recovery runs, so none is overtaken by it", async () => {
    stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
    const bridge = fakeBridge();
    let finish!: () => void;
    bridge.recover = () => new Promise((resolve) => (finish = () => resolve({ files: [] })));
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(await screen.findByRole("radio", { name: "Finish" }));
    await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
    expect(screen.getByRole("button", { name: "Change" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    // Nor saved: a save's rescan racing the recovery's could tick again a line left unticked.
    expect(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: "Change" })).toBeEnabled());
  });

  it("offers no stopped run where the MCP server serves the page", async () => {
    stopped = { kind: "inProgress" };
    const bridge = { ...fakeBridge(), readOnly: true };
    vi.stubGlobal(BRIDGE_GLOBAL, { ...bridge, reopenLast: () => bridge.pickFolder() });
    renderTool();
    expect(await screen.findByText(ROOT)).toBeInTheDocument();
    expect(asked).toEqual([]);
  });

  it("sends the shell only the lines left ticked, as they were shown, and asks for no backup itself", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // The shell makes the backup; there is nothing to download first.
    expect(screen.queryByRole("button", { name: /Download a backup/ })).not.toBeInTheDocument();
    const boxes = screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ });
    await user.click(boxes[0]);
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));

    const [file] = applied[0];
    expect(file.path).toBe(`${ROOT}/Chants/Checked Song.pro`);
    expect(file.sha256).toBe(`sha of ${ROOT}/Chants/Checked Song.pro`);
    expect(file.kinds).toEqual(["leadingSpace", "trailingSpace", "blankLine", "paddingLine", "repeatedSpace"]);
    expect(file.lines).toHaveLength(boxes.length - 1);
    // What was shown, never bytes: the shell works the fix out again itself.
    for (const line of file.lines) expect(Object.keys(line).sort()).toEqual(["after", "before", "boxIndex", "lineIndex"]);
    // Every line as shown but the one unticked, which is the first.
    const { report, fixable } = examine("Checked Song.pro", store.get("Chants/Checked Song.pro")!);
    const every = planFixes(fixable, report.issues.filter((issue) => file.kinds.includes(issue.kind))).map(
      ({ boxIndex, lineIndex, before, after }) => ({ boxIndex, lineIndex, before, after })
    );
    expect(every).toHaveLength(boxes.length);
    expect(file.lines).toEqual(every.slice(1));

    await user.click(await screen.findByRole("button", { name: "Show backups" }));
    expect(shown).toEqual(["/backups/run"]);
  });

  it("says why when the shell fails part-way, and changes nothing on screen", async () => {
    const bridge = fakeBridge();
    bridge.applyFixes = async () => {
      throw new Error("The shell went away");
    };
    vi.stubGlobal(BRIDGE_GLOBAL, bridge);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    expect(await screen.findByText(/The shell went away/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show backups" })).not.toBeInTheDocument();
  });

  it("says so when the backup folder will not open, and keeps its path in view", async () => {
    const shell = fakeBridge();
    shell.showBackups = async () => {
      throw new Error("not found");
    };
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await user.click(await screen.findByRole("button", { name: "Show backups" }));

    expect(await screen.findByText(/The backup folder could not be opened/)).toBeInTheDocument();
    expect(screen.getByText(/\/backups\/run/)).toBeInTheDocument();
  });

  it("keeps lines unticked in a file the save did not touch", async () => {
    store.set("Chants/Other Song.pro", syntheticTextPresentation("Other Song"));
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    result = { backupFolder: "/backups/run", files: [{ path: `${ROOT}/Chants/Other Song.pro`, lines: 1, written: true }] };
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    // Leave out the whole of the first song; save the second.
    await user.click(screen.getAllByRole("checkbox", { name: "Select every fix in this file" })[0]);
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    expect(applied[0].map((file) => file.path)).toEqual([`${ROOT}/Chants/Other Song.pro`]);
    await screen.findByRole("button", { name: "Show backups" });

    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(2));
    expect(applied[1].map((file) => file.path)).toEqual([`${ROOT}/Chants/Other Song.pro`]);
  });

  it.each([
    ["shown", false],
    ["hidden by a filter while the file was saved", true],
  ])("keeps a line unticked in a file the save changed, though the save moved it: %s", async (_, hide) => {
    // A blank line, then a line ending in a space, in one box: removing the
    // first moves the second up.
    const doc = decodePresentation(syntheticTextPresentation());
    writeTextBoxes(doc, new Map([[3, rtfWithHeader("\\cb3 Above\\par\\pard\\li0\\qc\\fs200\\par\\pard\\cb3 Below ")]]));
    store.set("Chants/Checked Song.pro", encodePresentation(doc));
    const shell = fakeBridge();
    // Writes what it was sent, so the rescan reads the file as saved.
    shell.applyFixes = async (files) => {
      applied.push(files);
      for (const file of files) {
        const name = file.path.slice(ROOT.length + 1);
        const bytes = store.get(name)!;
        const { report, fixable } = examine(name, bytes);
        const sent = new Set(file.lines.map(fixKey));
        const fixes = planFixes(fixable, report.issues.filter((issue) => file.kinds.includes(issue.kind)));
        store.set(name, applyFixes(bytes, fixes.filter((fix) => sent.has(fixKey(fix)))));
      }
      return { backupFolder: "/backups/run", files: files.map((file) => ({ path: file.path, lines: file.lines.length, written: true })) };
    };
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    const kept = screen.getByRole("checkbox", { name: "slide 4 line 3" });
    await user.click(kept);
    if (hide) await user.click(screen.getByRole("button", { name: /^Trailing space/ }));
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await screen.findByRole("button", { name: "Show backups" });
    if (hide) await user.click(screen.getByRole("button", { name: /^Trailing space/ }));

    // Moved up a line by the blank one's removal, and still unticked.
    expect(screen.queryByRole("checkbox", { name: "slide 4 line 3" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "slide 4 line 2" })).not.toBeChecked();
  });

  // Copies of one line cannot be told apart once the file may have changed:
  // neither their number nor their order says which was which.
  it.each([
    ["a save that wrote nothing", "\\cb3 Same \\par\\pard\\cb3 Same ", "slide 4 line 2", "\\cb3 Same \\par\\pard\\cb3 Same "],
    ["a copy removed elsewhere", "\\cb3 Same \\par\\pard\\cb3 Same \\par\\pard\\cb3 Same ", "slide 4 line 3", "\\cb3 Same \\par\\pard\\cb3 Same "],
    ["the copies moved elsewhere", "\\cb3 Same \\par\\pard\\cb3 Same \\par\\pard\\cb3 Other", "slide 4 line 2", "\\cb3 Same \\par\\pard\\cb3 Other\\par\\pard\\cb3 Same "],
  ])("unticks every copy of a line when one was unticked, after %s", async (_, lines, untick, after) => {
    const withBox = (rtf: string) => {
      const doc = decodePresentation(syntheticTextPresentation());
      writeTextBoxes(doc, new Map([[3, rtfWithHeader(rtf)]]));
      return encodePresentation(doc);
    };
    store.set("Chants/Checked Song.pro", withBox(lines));
    result = { files: [{ path: `${ROOT}/Chants/Checked Song.pro`, lines: 1, written: false, reason: "stale" }] };
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("checkbox", { name: untick }));
    // Whatever changed the file before the save, the save is refused as stale.
    store.set("Chants/Checked Song.pro", withBox(after));
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    await waitFor(() => expect(applied).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());

    // Slide 4's only fixable lines are the copies, and every one waits for a new choice.
    const copies = screen.getAllByRole("checkbox", { name: /^slide 4 line \d+$/ });
    expect(copies).toHaveLength(2);
    for (const copy of copies) expect(copy).not.toBeChecked();
  });

  it("shows nothing that was still opening when the folder was cleared", async () => {
    let finishOpen: () => void = () => {};
    const shell = fakeBridge();
    const workspace = (): NativeFolder => ({
      root: "/ws/1",
      name: "Church",
      files: [...store.keys()].map((path) => ({ path: `/ws/1/${path}`, relative: path, name: path.split("/").pop()! })),
      truncated: false,
    });
    shell.openWorkspace = () => new Promise<NativeFolder>((resolve) => (finishOpen = () => resolve(workspace())));
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    finishOpen();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.queryByText("/ws/1")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Fix these" })).not.toBeInTheDocument();
  });

  it("says nothing of an open a later one overtook", async () => {
    let failFirst: () => void = () => {};
    const shell = fakeBridge();
    shell.pickFolder = () => new Promise<NativeFolder>((_, reject) => (failFirst = () => reject(new Error("overtaken"))));
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByRole("heading", { name: "Fix these" });

    failFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("overtaken")).not.toBeInTheDocument();
  });

  it("offers a presentation's revision history in a ProPresenter 22 workspace, and only there", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
    const user = userEvent.setup();
    const { unmount } = renderTool();
    await openFolder(user);
    expect(screen.queryByRole("heading", { name: "Revision history" })).not.toBeInTheDocument();
    unmount();

    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge({ database: { name: "Church", cloud: false } }));
    renderTool();
    await openFolder(user);
    expect(screen.getByRole("heading", { name: "Revision history" })).toBeInTheDocument();
  });

  it("says why a run wrote nothing, in the reader's language", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge({ database: { name: "Church", cloud: false } }));
    result = { files: [], refused: { code: "propresenterOpen", detail: "English from the shell" } };
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(screen.getByText(/Quit ProPresenter before saving/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    expect(await screen.findByText(/ProPresenter has this workspace open, so nothing was written/)).toBeInTheDocument();
    expect(screen.queryByText("English from the shell")).not.toBeInTheDocument();
  });

  it("keeps the folder opened last when an earlier one finishes opening after it", async () => {
    let finishFirst: (folder: NativeFolder) => void = () => {};
    const shell = fakeBridge();
    // The dialog's folder takes its time; the workspace opened meanwhile does not.
    shell.pickFolder = () => new Promise<NativeFolder>((resolve) => (finishFirst = resolve));
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByRole("heading", { name: "Fix these" });

    finishFirst({ root: "/Users/someone/Slow", name: "Slow", files: [], truncated: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByText(ROOT)).toBeInTheDocument();
    expect(screen.queryByText("/Users/someone/Slow")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Fix these" })).toBeInTheDocument();
  });

  it("leaves a folder opened during a save to itself when the save finishes", async () => {
    const WORKSPACE = "/ws/1";
    let finishOpen: () => void = () => {};
    let finishSave: () => void = () => {};
    let saved = false;
    const shell = fakeBridge();
    const workspace = (): NativeFolder => ({
      root: WORKSPACE,
      name: "Church",
      files: [...store.keys()].map((path) => ({ path: `${WORKSPACE}/${path}`, relative: path, name: path.split("/").pop()! })),
      truncated: false,
    });
    shell.openWorkspace = () => new Promise<NativeFolder>((resolve) => (finishOpen = () => resolve(workspace())));
    // Once saved, the first folder's copy can no longer be read: a rescan of it would say so.
    shell.read = async (path) => {
      if (saved && path.startsWith(ROOT)) throw new Error("moved away");
      return { bytes: store.get(path.replace(/^\/(Users\/someone\/ProPresenter|ws\/1)\//, ""))!, sha256: `sha of ${path}` };
    };
    shell.applyFixes = () =>
      new Promise<RunOutcome>((resolve) => (finishSave = () => ((saved = true), resolve(result))));
    result = { backupFolder: "/backups/run", files: [{ path: `${ROOT}/Chants/Checked Song.pro`, lines: 1, written: true }] };
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
    finishOpen();
    expect(await screen.findByText(WORKSPACE)).toBeInTheDocument();
    // Hidden while a run is in progress, so counted once it is over.
    finishSave();
    await waitFor(() => expect(screen.queryByRole("progressbar")).not.toBeInTheDocument());

    expect(screen.getByText(WORKSPACE)).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(4);
    expect(screen.queryByText(/Could not be read/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show backups" })).not.toBeInTheDocument();
  });

  it("offers nothing to save from the last folder while the next one is read", async () => {
    let finishRead: () => void = () => {};
    const shell = fakeBridge();
    const plain = shell.read;
    shell.openWorkspace = async () => ({
      root: "/ws/1",
      name: "Church",
      files: [...store.keys()].map((path) => ({ path: `/ws/1/${path}`, relative: path, name: path.split("/").pop()! })),
      truncated: false,
    });
    shell.read = async (path) => {
      if (!path.startsWith("/ws/1/")) return plain(path);
      await new Promise<void>((resolve) => (finishRead = resolve));
      return plain(`${ROOT}/${path.slice("/ws/1/".length)}`);
    };
    vi.stubGlobal(BRIDGE_GLOBAL, shell);
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByText("/ws/1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Make \d+ fix(es)?$/ })).not.toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(0);

    finishRead();
    expect(await screen.findByRole("button", { name: /^Make \d+ fix(es)?$/ })).toBeInTheDocument();
  });

  it("writes to a Cloud workspace, with the Cloud warning beside the button", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge({ database: { name: "Church", cloud: true } }));
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(screen.getByText(/^This is a ProPresenter Cloud workspace\. If the same text box was changed on another computer/)).toBeInTheDocument();
    const fix = screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ });
    expect(fix).toBeEnabled();
    await user.click(fix);
    expect(applied).toHaveLength(1);
  });

  it("gives no Cloud warning for a workspace kept on this computer", async () => {
    vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge({ database: { name: "Church", cloud: false } }));
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(screen.queryByText(/ProPresenter Cloud workspace/)).not.toBeInTheDocument();
  });

  describe("the team's rules", () => {
    const RULES_PATH = "/Users/someone/Documents/ProPresenter/rules.json";
    const groupRules = { version: 1, rules: [{ id: "groups", check: "group-names", tier: 2, names: ["Refrain"] }], exceptions: [] };

    it("offers the team's rules, and checks with them", async () => {
      store.clear();
      store.set("Chants/Macro Song.pro", syntheticMacroSong());
      teamRules = async () => ({ set: parseRules(groupRules), stale: false, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      expect((await screen.findAllByText(/is not in the group list/)).length).toBeGreaterThan(0);
      expect(screen.getByText(`The team's rules, from ${RULES_PATH}`)).toBeInTheDocument();
      expect(screen.queryByText(/has changed since/)).not.toBeInTheDocument();
    });

    it("matches a renamed macro by its uuid through the folder's own list", async () => {
      store.clear();
      store.set("Chants/Macro Song.pro", syntheticMacroSong());
      // ProPresenter's list calls the slides' "Louange" macro "Praise" now.
      configuration = { macros: [{ name: "Praise", uuid: MACROS.louange.uuid, collections: [] }], problems: [] };
      const rules = { version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Praise"] }], exceptions: [] };
      teamRules = async () => ({ set: parseRules(rules), stale: false, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      // Only the slides with no macro at all, not the ones carrying it under its old name: each listed, and each offered to add.
      expect(await screen.findAllByText(/Missing "Praise"/)).toHaveLength(3);
      expect(screen.getAllByText("Missing macro")).toHaveLength(3);
    });

    it("sends each macro left ticked as asked and as shown, and keeps one unticked unticked after the save", async () => {
      store.clear();
      store.set("Chants/Macro Song.pro", syntheticMacroSong());
      configuration = { macros: [{ name: "Louange", uuid: MACROS.louange.uuid, collections: [] }], problems: [] };
      const rules = { version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }], exceptions: [] };
      teamRules = async () => ({ set: parseRules(rules), stale: false, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      const [first] = await screen.findAllByRole("checkbox", { name: /add macro Louange$/ });
      await user.click(first);
      await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
      await waitFor(() => expect(applied).toHaveLength(1));

      const [file] = applied[0];
      expect(file.changes?.map(({ request }) => request)).toEqual([
        { kind: "addMacro", slideIndex: 5, macro: "Louange" },
        { kind: "addMacro", slideIndex: 7, macro: "Louange" },
      ]);
      expect(file.changes?.map(({ shown }) => (shown.kind === "addMacro" ? [shown.kind, shown.slideIndex, shown.macro] : shown.kind))).toEqual([
        ["addMacro", 5, "Louange"],
        ["addMacro", 7, "Louange"],
      ]);
      await waitFor(() => expect(screen.getByRole("checkbox", { name: "slide 1 add macro Louange" })).not.toBeChecked());
      expect(screen.getByRole("checkbox", { name: "slide 6 add macro Louange" })).toBeChecked();
    });

    it("keeps a missing macro unticked when its song's read failed after a recovery put it back, and a later read finds it", async () => {
      store.clear();
      store.set("Chants/Macro Song.pro", syntheticMacroSong());
      configuration = { macros: [{ name: "Louange", uuid: MACROS.louange.uuid, collections: [] }], problems: [] };
      const rules = { version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }], exceptions: [] };
      teamRules = async () => ({ set: parseRules(rules), stale: false, defaulted: false, json: RULES_PATH });
      stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Macro Song.pro", entries: [] }], chosen: {} };
      const bridge = fakeBridge();
      let failOnce = true;
      bridge.read = async (path) => {
        if (path.endsWith("/Back.pro") && failOnce) {
          failOnce = false;
          throw new Error("locked");
        }
        return { bytes: store.get(path.slice(ROOT.length + 1))!, sha256: `sha of ${path}` };
      };
      bridge.recover = async () => {
        store.set("Chants/Back.pro", store.get("Chants/Macro Song.pro")!);
        store.delete("Chants/Macro Song.pro");
        stopped = null;
        return {
          recovered: true,
          files: [{ path: `${ROOT}/Chants/Macro Song.pro`, lines: 0, written: true, renamedTo: `${ROOT}/Chants/Back.pro` }],
          folder: (await bridge.pickFolder())!,
        };
      };
      vi.stubGlobal(BRIDGE_GLOBAL, bridge);
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);
      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      await user.click((await screen.findAllByRole("checkbox", { name: /add macro Louange$/ }))[0]);
      await user.click(await screen.findByRole("radio", { name: "Put back" }));
      await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
      expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
      // The recovery's read of the song failed; the rules read it again, and it opens now.
      await waitFor(() => expect(screen.getByRole("button", { name: "Use the team's rules" })).toBeEnabled());
      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      await waitFor(() => expect(screen.getByRole("checkbox", { name: "slide 1 add macro Louange" })).not.toBeChecked());
      await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
      await waitFor(() => expect(applied).toHaveLength(1));
      expect(applied[0][0].changes?.map(({ request }) => request)).toEqual([
        { kind: "addMacro", slideIndex: 5, macro: "Louange" },
        { kind: "addMacro", slideIndex: 7, macro: "Louange" },
      ]);
    });

    it("reads a song a recovery put back under its new name when the team's rules land while the recovery still reads", async () => {
      stopped = { kind: "open", journal: "abc", songs: [{ n: 3, from: "Chants/Back.pro", to: "Chants/Checked Song.pro", entries: [] }], chosen: {} };
      let rulesLand!: () => void;
      teamRules = () => new Promise((resolve) => (rulesLand = () => resolve({ set: parseRules(groupRules), stale: false, defaulted: false, json: RULES_PATH })));
      const bridge = fakeBridge();
      let readBack!: () => void;
      const backRead = new Promise<void>((resolve) => (readBack = resolve));
      bridge.read = async (path) => {
        if (path.endsWith("/Back.pro")) await backRead;
        return { bytes: store.get(path.slice(ROOT.length + 1))!, sha256: `sha of ${path}` };
      };
      bridge.recover = async () => {
        store.set("Chants/Back.pro", store.get("Chants/Checked Song.pro")!);
        store.delete("Chants/Checked Song.pro");
        stopped = null;
        return {
          recovered: true,
          files: [{ path: `${ROOT}/Chants/Checked Song.pro`, lines: 0, written: true, renamedTo: `${ROOT}/Chants/Back.pro` }],
          folder: (await bridge.pickFolder())!,
        };
      };
      vi.stubGlobal(BRIDGE_GLOBAL, bridge);
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);
      const boxes = screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ });
      await user.click(boxes[0]);
      // The rules are asked for before the recovery starts, and land while it reads the song at its old name.
      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      await user.click(await screen.findByRole("radio", { name: "Put back" }));
      await user.click(screen.getByRole("button", { name: "Finish or put back as chosen" }));
      expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
      rulesLand();
      await new Promise((resolve) => setTimeout(resolve, 0));
      readBack();
      await waitFor(() => expect(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ })).toBeEnabled());
      await waitFor(() => expect(screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })).toHaveLength(boxes.length));
      expect((screen.getAllByRole("checkbox", { name: /^slide \d+ line \d+$/ })[0] as HTMLInputElement).checked).toBe(false);
      await user.click(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }));
      await waitFor(() => expect(applied).toHaveLength(1));
      expect(applied[0].map((file) => [file.path, file.sha256])).toEqual([[`${ROOT}/Chants/Back.pro`, `sha of ${ROOT}/Chants/Back.pro`]]);
      expect(applied[0][0].lines).toHaveLength(boxes.length - 1);
    });

    it("falls back to the names slides recorded when the folder's lists cannot be read", async () => {
      store.clear();
      store.set("Chants/Macro Song.pro", syntheticMacroSong());
      const rules = { version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Praise"] }], exceptions: [] };
      teamRules = async () => ({ set: parseRules(rules), stale: false, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, { ...fakeBridge(), readConfiguration: async () => Promise.reject(new Error("no lists")) });
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      // Nothing maps "Praise" to the slides' "Louange", so every slide lacks it.
      expect((await screen.findAllByText(/Missing/)).length).toBeGreaterThan(3);
    });

    it("says when ProPresenter's lists were not there to check against", async () => {
      configuration = { problems: ["No configured groups found."] };
      teamRules = async () => ({ set: parseRules(groupRules), stale: false, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      expect(await screen.findByText("No configured groups found.")).toBeInTheDocument();
      expect(screen.getByText(/were not all there/)).toBeInTheDocument();
    });

    it("says when RULES.md has changed since rules.json was compiled", async () => {
      teamRules = async () => ({ set: parseRules(groupRules), stale: true, defaulted: false, json: RULES_PATH });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      expect(await screen.findByText(/RULES.md has changed since rules.json was compiled/)).toBeInTheDocument();
    });

    it("says when none were found, and keeps checking as before", async () => {
      teamRules = async () => ({ set: DEFAULT_RULES, stale: false, defaulted: true });
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      expect(await screen.findByText(/No RULES.md or rules.json was found/)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Stop using rules" })).not.toBeInTheDocument();
    });

    it("shows what the shell could not read", async () => {
      vi.stubGlobal(BRIDGE_GLOBAL, fakeBridge());
      const user = userEvent.setup();
      renderTool();
      await openFolder(user);

      await user.click(screen.getByRole("button", { name: "Use the team's rules" }));
      expect(await screen.findByText(/could not be loaded: not set up/)).toBeInTheDocument();
    });

    it("is not offered in a browser", async () => {
      access = "readwrite";
      renderTool();
      await screen.findByRole("button", { name: "Load rules.json…" });
      expect(screen.queryByRole("button", { name: "Use the team's rules" })).not.toBeInTheDocument();
    });
  });
});

describe("the team's rules", () => {
  const rulesFile = (value: unknown, text = JSON.stringify(value)) => new File([text], "rules.json", { type: "application/json" });
  const load = (user: ReturnType<typeof userEvent.setup>, file: File) => user.upload(screen.getByLabelText("Load rules.json…"), file);
  const groupRules = { version: 1, rules: [{ id: "groups", check: "group-names", tier: 2, names: ["Refrain"] }], exceptions: [] };

  beforeEach(() => {
    // Alone, so each finding is on the one song.
    store.clear();
    store.set("Chants/Macro Song.pro", syntheticMacroSong());
  });

  it("runs rules kept to a library on a library chosen on its own, rules loaded first", async () => {
    store.clear();
    store.set("Macro Song.pro", syntheticMacroSong());
    folderName = "Chants";
    const user = userEvent.setup();
    renderTool();
    await load(user, rulesFile({ ...groupRules, rules: [{ ...groupRules.rules[0], libraries: ["Chants"] }] }));
    await openFolder(user);
    expect((await screen.findAllByText(/is not in the group list/)).length).toBeGreaterThan(0);
  });

  it("reads the folder in full when rules arrive before its first read is done", async () => {
    let let_go: () => void = () => {};
    beforeRead = () => new Promise<void>((resolve) => (let_go = resolve));
    const user = userEvent.setup();
    renderTool();
    await user.click(await screen.findByRole("button", { name: /Choose a folder/ }));
    // The folder is part-way through its first read when the rules come in.
    await load(user, rulesFile(groupRules));
    beforeRead = null;
    let_go();
    await screen.findByRole("heading", { name: "Fix these" });
    expect((await screen.findAllByText(/is not in the group list/)).length).toBeGreaterThan(0);
  });

  it("offers each macro a slide lacks, ticked, and adds only the ones left ticked, with the lines, after the backup", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);
    const lines = Number(/\d+/.exec(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }).textContent!)![0]);

    await load(user, rulesFile({ version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }], exceptions: [] }));
    // Slides 1, 6 and 8 have no Louange; a browser adds it as the song's other slides store it.
    const offered = await screen.findAllByRole("checkbox", { name: /add macro Louange$/ });
    expect(offered.map((box) => box.getAttribute("aria-label"))).toEqual(["slide 1 add macro Louange", "slide 6 add macro Louange", "slide 8 add macro Louange"]);
    for (const box of offered) expect(box).toBeChecked();
    expect(screen.getAllByText(/^Macro added: “Louange”/)).toHaveLength(3);
    expect(screen.getByRole("button", { name: `Make ${lines + 3} fixes` })).toBeInTheDocument();

    await user.click(offered[0]);
    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    const save = screen.getByRole("button", { name: `Make ${lines + 2} fixes` });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await screen.findByText("1 file fixed");
    const written = store.get("Chants/Macro Song.pro")!;
    const opened = openPresentation(written);
    if (opened.problem) throw new Error(opened.problem);
    const macros = readStructure(opened.raw).slides.map((slide) => slide.macros.map((m) => m.name));
    expect([macros[0], macros[5], macros[7]]).toEqual([["Bienvenue"], ["Louange"], ["Louange"]]);
    // The lines went in the same write.
    expect(issuesIn(written).filter((issue) => issue.kind === "leadingSpace")).toEqual([]);
    // The one left unticked is still missing, offered again once the folder is read again, and still unticked.
    const left = await screen.findAllByRole("checkbox", { name: /add macro Louange$/ });
    expect(left).toHaveLength(1);
    expect(left[0]).not.toBeChecked();
    downloads.restore();
  });

  it("writes nothing for a macro whose action to copy changed after it was offered", async () => {
    const user = userEvent.setup();
    const downloads = captureDownloads();
    renderTool();
    await openFolder(user);
    await load(user, rulesFile({ version: 1, rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }], exceptions: [] }));
    await screen.findAllByRole("checkbox", { name: /add macro Louange$/ });
    // Offered as a copy of the song's Louange; that action now waits ten seconds.
    const doc = decodePresentation(store.get("Chants/Macro Song.pro")!) as any;
    for (const cue of doc.cues) for (const action of cue.actions ?? []) if (action.macro) action.delay_time = 10;
    const delayed = encodePresentation(doc);
    store.set("Chants/Macro Song.pro", delayed);

    await user.click(screen.getByRole("button", { name: /Download a backup/ }));
    await waitFor(() => expect(downloads.captured).toHaveLength(1));
    const save = screen.getByRole("button", { name: /^Make \d+ fixes$/ });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await screen.findByText(/1 file was left alone/);
    expect(screen.getByText(/changed since it was scanned/)).toBeInTheDocument();
    expect(store.get("Chants/Macro Song.pro")).toEqual(delayed);
    downloads.restore();
  });

  it("keeps a line the person unticked unticked when rules are loaded", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    const fix = () => screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }).textContent;
    const all = fix();
    await user.click(screen.getAllByRole("checkbox", { name: "Select every fix in this file" })[0]);
    const fewer = fix();
    expect(fewer).not.toBe(all);
    await load(user, rulesFile(groupRules));
    await screen.findAllByText(/is not in the group list/);
    expect(fix()).toBe(fewer);
  });

  it("names a song by its file, as the command line does, so an exception for it matches", async () => {
    store.clear();
    // A file renamed outside ProPresenter: the name stored inside it is still "Macro Song".
    store.set("Chants/Renamed.pro", syntheticMacroSong());
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await load(user, rulesFile({ ...groupRules, exceptions: [{ rule: "groups", song: "Renamed", reason: "ours" }] }));
    const rows = (await screen.findAllByText(/is not in the group list/)).map((found) => found.closest("li")!);
    for (const row of rows) expect(row.textContent).toContain("excepted: ours");
  });

  it("lists nothing of the kind until rules are loaded", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    expect(screen.queryByText(/by the rules/)).not.toBeInTheDocument();
    expect(screen.queryByText(/is not in the group list/)).not.toBeInTheDocument();
  });

  it("lists what a loaded rules.json finds, read-only, beside the slide and group", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    const before = screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }).textContent;

    await load(user, rulesFile(groupRules));
    expect((await screen.findAllByText(/is not in the group list/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText("(tier 2)").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^slide \d+ · \S/).length).toBeGreaterThan(0);
    expect(screen.getByText("Rules in use: rules.json")).toBeInTheDocument();
    // The text fixes are what they were, and the findings carry no tick boxes of their own.
    expect(screen.getByRole("button", { name: /^Make \d+ fix(es)?$/ }).textContent).toBe(before);
    for (const found of screen.getAllByText(/is not in the group list/)) {
      expect(found.closest("li")!.querySelector("input")).toBeNull();
    }
  });

  it("shows the line a finding is on, and dims one a person excepted", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await load(
      user,
      rulesFile({
        version: 1,
        rules: [{ id: "groups", check: "group-names", tier: 2, names: ["Refrain"] }],
        exceptions: [{ rule: "groups", value: "Chorus", reason: "ours" }],
      })
    );
    const rows = (await screen.findAllByText(/is not in the group list/)).map((found) => found.closest("li")!);
    const excepted = rows.filter((row) => row.textContent!.includes("tier 2, excepted: ours"));
    expect(excepted).toHaveLength(1);
    expect(excepted[0]).toHaveStyle({ opacity: "0.55" });
    // Only the group a person excepted is dimmed.
    for (const row of rows.filter((r) => r !== excepted[0])) expect(row).not.toHaveStyle({ opacity: "0.55" });
  });

  it("shows every problem of a rules.json that will not do, and keeps the page as it was", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await load(user, rulesFile({ version: 1, rules: [{ id: "x", check: "nope", tier: 9 }], exceptions: [] }));
    const problems = await screen.findByText("These rules cannot be used:");
    expect(problems.querySelectorAll("li").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Stop using rules" })).not.toBeInTheDocument();
    expect(screen.queryByText(/by the rules/)).not.toBeInTheDocument();
  });

  it("refuses a file that is not JSON", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await load(user, rulesFile(null, "{ not json"));
    expect(await screen.findByText(/This file is not JSON/)).toBeInTheDocument();
  });

  it("starts the optional punctuation checks from the rules, and leaves them the person's to flip", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);

    await load(
      user,
      rulesFile({
        version: 1,
        rules: [
          { id: "commas", check: "trailing-comma", tier: 2 },
          { id: "stops", check: "trailing-full-stop", tier: "off" },
        ],
        exceptions: [],
      })
    );
    const comma = screen.getByRole("checkbox", { name: "Also look for trailing commas" });
    await waitFor(() => expect(comma).toBeChecked());
    expect(screen.getByRole("checkbox", { name: "Also look for trailing full stops" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Also look for trailing semicolons" })).not.toBeChecked();

    await user.click(screen.getByRole("checkbox", { name: "Also look for trailing full stops" }));
    expect(screen.getByRole("checkbox", { name: "Also look for trailing full stops" })).toBeChecked();
  });

  it("goes back to checking as before when the rules are put away", async () => {
    const user = userEvent.setup();
    renderTool();
    await openFolder(user);
    await load(user, rulesFile(groupRules));
    await screen.findAllByText(/is not in the group list/);

    await user.click(screen.getByRole("button", { name: "Stop using rules" }));
    await waitFor(() => expect(screen.queryByText(/is not in the group list/)).not.toBeInTheDocument());
  });
});
