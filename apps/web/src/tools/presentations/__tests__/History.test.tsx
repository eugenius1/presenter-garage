/** @vitest-environment jsdom */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { DesktopBridge, NativeFile, NativeRevision, NativeRevisionComparison } from "@presenter-garage/core/lib/desktop";
import type { Group } from "@presenter-garage/core/lib/song-view";
import type { StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import { createI18n, I18nProvider } from "../../../i18n";
import { HistoryCard } from "../History";
import { describeDifference } from "../history-words";

/**
 * The desktop app's revision history: a presentation picked by name, its
 * revisions newest first, what it said at one, and what changed between two.
 * The shell is faked: what it works out is tested in packages/node.
 */

const FILES: NativeFile[] = [
  { path: "/ws/Libraries/Default/Gloire.pro", relative: "Libraries/Default/Gloire.pro", name: "Gloire.pro" },
  { path: "/ws/Libraries/Default/Paix.pro", relative: "Libraries/Default/Paix.pro", name: "Paix.pro" },
];

const REVISIONS: NativeRevision[] = [
  { id: "1@10", by: "upgrade", peer: "1", changes: 1, openedOnly: false },
  {
    id: "77@0",
    from: "2026-11-07T16:50:47Z",
    to: "2026-11-07T16:50:47Z",
    by: "propresenter",
    peer: "77",
    message: "ProCore media identity migration",
    changes: 1,
    openedOnly: false,
  },
  { id: "1531970598674994332@5", from: "2026-11-10T12:00:00Z", to: "2026-11-10T12:01:00Z", by: "otherComputer", peer: "1531970598674994332", changes: 2, openedOnly: false },
  { id: "1531970598674994332@6", from: "2026-11-12T09:00:00Z", to: "2026-11-12T09:00:00Z", by: "otherComputer", peer: "1531970598674994332", changes: 1, openedOnly: true },
  { id: "8605992135545059269@1", from: "2026-11-20T18:00:00Z", to: "2026-11-20T18:00:00Z", by: "thisComputer", peer: "8605992135545059269", changes: 1, openedOnly: false },
];

const SLIDES: Group[] = [
  { name: "Couplet", slides: [{ lines: ["Gloire à Dieu"], macros: ["Fondu"] }] },
  { name: "", slides: [{ lines: [""], macros: [] }] },
];

const COMPARISON: NativeRevisionComparison = {
  rows: [
    {
      a: { name: "Couplet", slides: [{ macros: ["Fondu"], lines: [["Gloire à ", ["Dieu"]]] }] },
      b: { name: ["Verset"], slides: [{ macros: [["Noir"]], lines: [["Gloire à ", ["notre Dieu"], ["\n"]]], split: true }] },
    },
    { b: { name: "Refrain", slides: [{ macros: [], lines: [[["Alléluia"]], []] }] } },
  ],
  structure: [{ kind: "groupRenamed", from: "Couplet", to: "Verset" }],
};

function fakeBridge(calls: string[]): DesktopBridge {
  return {
    history: async (path) => {
      calls.push(`history ${path}`);
      return { revisions: REVISIONS };
    },
    revision: async (_path, id) => {
      calls.push(`revision ${id}`);
      return { groups: SLIDES };
    },
    compareRevisions: async (_path, from, to) => {
      calls.push(`compare ${from} ${to}`);
      return COMPARISON;
    },
  } as Partial<DesktopBridge> as DesktopBridge;
}

function renderCard(bridge: DesktopBridge, files = FILES) {
  return render(
    <I18nProvider>
      <HistoryCard bridge={bridge} files={files} />
    </I18nProvider>
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, relative = FILES[0].relative) {
  const input = screen.getByRole("combobox", { name: "Type to find a presentation" });
  await user.clear(input);
  await user.type(input, relative);
}

describe("the revision history", () => {
  it("lists a presentation's revisions newest first, and leaves out those that only opened it until asked", async () => {
    const calls: string[] = [];
    const user = userEvent.setup();
    renderCard(fakeBridge(calls));
    await pick(user);
    expect(await screen.findByText("5 revisions")).toBeInTheDocument();
    expect(calls).toEqual([`history ${FILES[0].path}`]);

    const rows = () => within(screen.getAllByRole("list")[0]).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(rows()).toHaveLength(4);
    expect(rows()[0]).toContain("This computer");
    expect(rows()[1]).toContain("Another computer (…4332)");
    expect(rows()[1]).toContain("2 saves");
    expect(rows()[2]).toContain("ProCore media identity migration");
    expect(rows()[3]).toContain("at the upgrade");
    expect(rows()[3]).toContain("Upgrade to ProPresenter 22");

    await user.click(screen.getByRole("checkbox", { name: "Show the revisions that only opened the song" }));
    expect(rows()).toHaveLength(5);
    expect(rows()[1]).toContain("opened only");
  });

  it("shows what the slides said at a revision, and compares it with any other", async () => {
    const calls: string[] = [];
    const user = userEvent.setup();
    renderCard(fakeBridge(calls));
    await pick(user);
    await screen.findByText("5 revisions");

    // The upgrade, last in the list: nothing before it to compare with.
    const upgrade = within(screen.getAllByRole("list")[0]).getAllByRole("listitem").at(-1)!;
    expect(within(upgrade).queryByRole("button", { name: "Changes" })).toBeNull();
    await user.click(within(upgrade).getByRole("button", { name: "Show" }));
    expect(await screen.findByRole("heading", { name: "The slides, at the upgrade" })).toBeInTheDocument();
    expect(screen.getByText("Gloire à Dieu")).toBeInTheDocument();
    expect(screen.getByText("(no group)")).toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: /Compare with/ }), REVISIONS[4].id);
    await waitFor(() => expect(calls).toContain(`compare 1@10 ${REVISIONS[4].id}`));
    expect(await screen.findByText("Group renamed: Couplet → Verset")).toBeInTheDocument();
    expect(screen.getByText("notre Dieu").tagName).toBe("MARK");
    expect(screen.getAllByText("the slide ends here on this side only")).not.toHaveLength(0);
  });

  it("compares a revision with the one before it, always earlier against later", async () => {
    const calls: string[] = [];
    const user = userEvent.setup();
    renderCard(fakeBridge(calls));
    await pick(user);
    await screen.findByText("5 revisions");
    const newest = within(screen.getAllByRole("list")[0]).getAllByRole("listitem")[0];
    await user.click(within(newest).getByRole("button", { name: "Changes" }));
    // The one before it is the opened-only revision, hidden or not.
    await waitFor(() => expect(calls).toContain(`compare ${REVISIONS[3].id} ${REVISIONS[4].id}`));
    expect(await screen.findByText("Groups, slides and arrangements")).toBeInTheDocument();
  });

  it("reads the history again on Refresh, after a revision it showed has gone by another id", async () => {
    const calls: string[] = [];
    const user = userEvent.setup();
    let stale = false;
    const bridge = {
      ...fakeBridge(calls),
      revision: async (_path: string, id: string) => {
        if (stale) throw new Error(`no revision ${id}`);
        return { groups: SLIDES };
      },
    } as DesktopBridge;
    renderCard(bridge);
    await pick(user);
    await screen.findByText("5 revisions");
    stale = true;
    const newest = within(screen.getAllByRole("list")[0]).getAllByRole("listitem")[0];
    await user.click(within(newest).getByRole("button", { name: "Show" }));
    expect(await screen.findByText(/no revision/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls.filter((c) => c.startsWith("history"))).toHaveLength(2));
    expect(screen.queryByText(/no revision/)).toBeNull();
  });

  it("does not call the macros unchanged when one of two of the same was taken away", async () => {
    const user = userEvent.setup();
    const sameNames: NativeRevisionComparison = {
      rows: [{ a: { name: "R", slides: [{ macros: ["Fondu", "Fondu"], lines: [["Amen"]] }] }, b: { name: "R", slides: [{ macros: ["Fondu"], lines: [["Amen"]] }] } }],
      structure: [{ kind: "macroRemoved", at: { slide: 1, group: "R" }, macro: "Fondu" }],
    };
    renderCard({ ...fakeBridge([]), compareRevisions: async () => sameNames } as DesktopBridge);
    await pick(user);
    await screen.findByText("5 revisions");
    const newest = within(screen.getAllByRole("list")[0]).getAllByRole("listitem")[0];
    await user.click(within(newest).getByRole("button", { name: "Changes" }));
    expect(await screen.findByText("Macro Fondu removed from slide 1 (R)")).toBeInTheDocument();
    expect(screen.queryByText("The words and macros on every slide are the same.")).toBeNull();
  });

  it("says when the history could not be read", async () => {
    const user = userEvent.setup();
    const failing = { ...fakeBridge([]), history: async () => Promise.reject(new Error("gone")) } as DesktopBridge;
    renderCard(failing);
    await pick(user);
    expect(await screen.findByText("Its history could not be read: gone")).toBeInTheDocument();
  });

  it("drops an answer that comes back after another presentation was picked", async () => {
    const user = userEvent.setup();
    let answerFirst: () => void = () => {};
    const bridge = {
      ...fakeBridge([]),
      history: (path: string) =>
        path === FILES[0].path
          ? new Promise<{ revisions: NativeRevision[] }>((resolve) => (answerFirst = () => resolve({ revisions: REVISIONS })))
          : Promise.resolve({ revisions: REVISIONS.slice(0, 1) }),
    } as DesktopBridge;
    renderCard(bridge);
    await pick(user, FILES[0].relative);
    await pick(user, FILES[1].relative);
    expect(await screen.findByText("1 revision")).toBeInTheDocument();
    answerFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("1 revision")).toBeInTheDocument();
  });

  it("asks nothing for a name that is not one of the presentations", async () => {
    const calls: string[] = [];
    const user = userEvent.setup();
    renderCard(fakeBridge(calls));
    await pick(user, "Libraries/Default/Glo");
    expect(calls).toEqual([]);
  });
});

describe("a structural change in words", () => {
  const i18n = createI18n("en");
  const at = { slide: 2, group: "Refrain" };
  it.each([
    [{ kind: "groupAdded", name: "Pont" }, "Group added: Pont"],
    // A group with no name, as the slide view shows one.
    [{ kind: "groupRenamed", from: "", to: "Bridge" }, "Group renamed: (no group) → Bridge"],
    [{ kind: "groupRemoved", name: "" }, "Group removed: (no group)"],
    [{ kind: "groupRecoloured", name: "", from: "none", to: "rgb(0,0,255)" }, "Group (no group) recoloured: none → rgb(0,0,255)"],
    [{ kind: "groupsReordered", from: ["", "B"], to: ["B", ""] }, "Groups reordered: (no group), B → B, (no group)"],
    [{ kind: "arrangementChanged", name: "A", from: [""], to: ["?"] }, "Arrangement A: (no group) → ?"],
    [{ kind: "groupRemoved", name: "Pont" }, "Group removed: Pont"],
    [{ kind: "groupRecoloured", name: "Pont", from: "none", to: "rgb(0,0,255)" }, "Group Pont recoloured: none → rgb(0,0,255)"],
    [{ kind: "slideAdded", at }, "Slide added: slide 2 (Refrain)"],
    [{ kind: "slideRemoved", at: { slide: 1, group: "" } }, "Slide removed: slide 1"],
    [{ kind: "slideMoved", from: at, to: { slide: 4, group: "Refrain" } }, "Slide moved: slide 2 (Refrain) → slide 4 (Refrain)"],
    [{ kind: "macroAdded", at, macro: "Noir" }, "Macro Noir added to slide 2 (Refrain)"],
    [{ kind: "macroRemoved", at, macro: "Noir" }, "Macro Noir removed from slide 2 (Refrain)"],
    [{ kind: "macroSwitched", at, macro: "Noir", on: true }, "Macro Noir switched on at slide 2 (Refrain)"],
    [{ kind: "macroSwitched", at, macro: "Noir", on: false }, "Macro Noir switched off at slide 2 (Refrain)"],
    [{ kind: "groupRelinked", name: "Pont", from: "", to: "Bridge" }, "Group Pont tied to another configured group: none → Bridge"],
    [{ kind: "groupsReordered", from: ["A", "B"], to: ["B", "A"] }, "Groups reordered: A, B → B, A"],
    [{ kind: "macrosReordered", at, from: ["Fondu", "Noir"], to: ["Noir", "Fondu"] }, "Macros reordered on slide 2 (Refrain): Fondu, Noir → Noir, Fondu"],
    [{ kind: "arrangementAdded", name: "Court" }, "Arrangement added: Court"],
    [{ kind: "arrangementRemoved", name: "Court" }, "Arrangement removed: Court"],
    [{ kind: "arrangementRenamed", from: "A", to: "B" }, "Arrangement renamed: A → B"],
    [{ kind: "arrangementChanged", name: "A", from: ["Couplet", "Refrain"], to: ["Refrain"] }, "Arrangement A: Couplet, Refrain → Refrain"],
  ] as [StructureDifference, string][])("%j", (difference, words) => {
    expect(describeDifference(difference, i18n)).toBe(words);
  });
});
