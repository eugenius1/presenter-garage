/** @vitest-environment jsdom */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { NativeRecovered, NativeStoppedRun } from "@presenter-garage/core/lib/desktop";
import { I18nProvider } from "../../../i18n";
import { StoppedRunCard } from "../StoppedRun";
import type { StoppedRuns } from "../source";

/**
 * A run stopped between renaming songs and updating their playlist entries,
 * as the desktop app offers it above the presentations: song by song,
 * nothing chosen to start, written only once every song has a choice, and a
 * choice never carried over to another run. The shell is faked: what it
 * checks and writes is tested in apps/desktop and packages/node.
 */

const OPEN: NativeStoppedRun = {
  kind: "open",
  journal: "abc",
  songs: [
    { n: 3, from: "Libraries/Default/Other.pro", to: "Libraries/Default/Grace.pro", entries: [] },
    { n: 5, from: "Libraries/Default/Alone.pro", to: "Libraries/Default/Lonely.pro", entries: [] },
  ],
  chosen: {},
};
const MISMATCH: NativeStoppedRun = { kind: "mismatch", journal: "abc", backup: "/backups/run", why: [{ path: "Libraries/Default/Grace.pro", how: "changed" }] };

function fake(answers: (NativeStoppedRun | null | Error)[], recovered: NativeRecovered = { recovered: true, backupFolder: "/backups/next", files: [{ path: "/ws/Playlists/Library", lines: 0, written: true }] }) {
  const calls: unknown[][] = [];
  const stopped: StoppedRuns = {
    stoppedRun: async () => {
      const next = answers.length > 1 ? answers.shift()! : answers[0];
      if (next instanceof Error) throw next;
      return next;
    },
    recover: async (...args) => {
      calls.push(["recover", ...args]);
      return recovered;
    },
    closeStoppedRun: async (...args) => void calls.push(["close", ...args]),
  };
  const showBackups = vi.fn(async (_dir: string) => undefined);
  return { stopped, calls, shell: { showBackups } };
}

function show(props: Parameters<typeof StoppedRunCard>[0]) {
  return render(
    <I18nProvider lang="en">
      <StoppedRunCard {...props} />
    </I18nProvider>
  );
}

const radios = () => screen.getAllByRole("radio") as HTMLInputElement[];
const recoverButton = () => screen.getByRole("button", { name: "Finish or put back as chosen" });

describe("a stopped run, as the app offers it", () => {
  it("shows nothing where the shell finds none", async () => {
    const { stopped, shell } = fake([null]);
    const { container } = show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("chooses nothing for the person, and recovers only once every song has a choice", async () => {
    const { stopped, shell, calls } = fake([OPEN]);
    const onRecovered = vi.fn();
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered });
    expect(await screen.findByText("Libraries/Default/Other.pro")).toBeInTheDocument();
    expect(radios().every((radio) => !radio.checked)).toBe(true);
    expect(recoverButton()).toBeDisabled();
    await user.click(screen.getAllByRole("radio", { name: "Finish" })[0]);
    expect(recoverButton()).toBeDisabled();
    await user.click(screen.getAllByRole("radio", { name: "Put back" })[1]);
    await user.click(recoverButton());
    // By each song's own number in the run, as the shell checks it against what it showed.
    expect(calls).toEqual([["recover", "abc", { 3: "finish", 5: "putBack" }]]);
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    expect(onRecovered).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Show backups" }));
    expect(shell.showBackups).toHaveBeenCalledWith("/backups/next");
  });

  it("drops every choice once the shell answers another run", async () => {
    const other: NativeStoppedRun = { ...OPEN, journal: "def" } as NativeStoppedRun;
    const { stopped, shell } = fake([OPEN, other]);
    const user = userEvent.setup();
    const { rerender } = show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    await user.click((await screen.findAllByRole("radio", { name: "Finish" }))[0]);
    await user.click(screen.getAllByRole("radio", { name: "Finish" })[1]);
    expect(recoverButton()).toBeEnabled();
    rerender(
      <I18nProvider lang="en">
        <StoppedRunCard stopped={stopped} shell={shell} root="/ws" folder={0} saved={1} disabled={false} onRecovered={() => {}} />
      </I18nProvider>
    );
    await waitFor(() => expect(radios().every((radio) => !radio.checked)).toBe(true));
    expect(recoverButton()).toBeDisabled();
  });

  it("says why a recovery was refused before anything was written", async () => {
    const { stopped, shell } = fake([OPEN], { files: [], refused: { code: "failed", detail: "The files no longer match." } });
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    for (const radio of await screen.findAllByRole("radio", { name: "Put back" })) await user.click(radio);
    await user.click(recoverButton());
    expect(await screen.findByText(/The files no longer match\./)).toBeInTheDocument();
  });

  it("says why the shell could not be asked to recover, and still offers the run", async () => {
    const { stopped, shell } = fake([OPEN]);
    stopped.recover = async () => {
      throw new Error("The shell is gone.");
    };
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    for (const radio of await screen.findAllByRole("radio", { name: "Finish" })) await user.click(radio);
    await user.click(recoverButton());
    expect(await screen.findByText("The shell is gone.")).toBeInTheDocument();
    // The same run shown again, still to be recovered.
    expect(recoverButton()).toBeInTheDocument();
  });

  it("says how many of the run's other playlist changes were never made", async () => {
    const { stopped, shell } = fake([OPEN, null], { recovered: true, unwritten: 2, files: [{ path: "/ws/Playlists/Library", lines: 0, written: true }] });
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    for (const radio of await screen.findAllByRole("radio", { name: "Finish" })) await user.click(radio);
    await user.click(recoverButton());
    expect(await screen.findByText("2 other changes of that run to the playlists were never made: plan them again.")).toBeInTheDocument();
  });

  it("says when a run whose files changed could not be stopped being shown, or its backups opened", async () => {
    const { stopped, shell } = fake([MISMATCH]);
    stopped.closeStoppedRun = async () => {
      throw new Error("It reads differently now.");
    };
    shell.showBackups.mockRejectedValueOnce(new Error("gone"));
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    await user.click(await screen.findByRole("button", { name: "Show backups" }));
    expect(await screen.findByText(/The backup folder could not be opened\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stop showing this" }));
    expect(await screen.findByText("It reads differently now.")).toBeInTheDocument();
    expect(screen.getByText("Libraries/Default/Grace.pro (changed)")).toBeInTheDocument();
  });

  it("offers nothing for a run whose files changed, shows its backups, and stops showing it once asked", async () => {
    const { stopped, shell, calls } = fake([MISMATCH, null]);
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    expect(await screen.findByText("Libraries/Default/Grace.pro (changed)")).toBeInTheDocument();
    expect(screen.getByText("/backups/run")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show backups" }));
    expect(shell.showBackups).toHaveBeenCalledWith("/backups/run");
    await user.click(screen.getByRole("button", { name: "Stop showing this" }));
    expect(calls).toEqual([["close", "abc"]]);
    await waitFor(() => expect(screen.queryByText("Libraries/Default/Grace.pro (changed)")).not.toBeInTheDocument());
  });

  it("says a run under way elsewhere is left alone, with nothing to choose", async () => {
    const { stopped, shell } = fake([{ kind: "inProgress" }]);
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    expect(await screen.findByText(/under way in another Presenter Garage/)).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("drops a choice for a song no longer shown, once part of the run is recovered", async () => {
    const left: NativeStoppedRun = { ...OPEN, songs: [OPEN.kind === "open" ? OPEN.songs[1] : never()] } as NativeStoppedRun;
    const { stopped, shell, calls } = fake([OPEN, left], { recovered: false, files: [{ path: "/ws/Lonely.pro", lines: 0, written: false, reason: "nameTaken" }] });
    const user = userEvent.setup();
    show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    for (const radio of await screen.findAllByRole("radio", { name: "Finish" })) await user.click(radio);
    await user.click(recoverButton());
    await waitFor(() => expect(radios()).toHaveLength(2));
    expect(radios().every((radio) => !radio.checked)).toBe(true);
    await user.click(screen.getByRole("radio", { name: "Put back" }));
    await user.click(recoverButton());
    expect(calls.at(-1)).toEqual(["recover", "abc", { 5: "putBack" }]);
  });

  it("says nothing more of a look that failed once a later one answers", async () => {
    const { stopped, shell } = fake([new Error("The shell went away"), null]);
    const { rerender, container } = show({ stopped, shell, root: "/ws", folder: 0, saved: null, disabled: false, onRecovered: () => {} });
    expect(await screen.findByText("The shell went away")).toBeInTheDocument();
    rerender(
      <I18nProvider lang="en">
        <StoppedRunCard stopped={stopped} shell={shell} root="/ws" folder={1} saved={null} disabled={false} onRecovered={() => {}} />
      </I18nProvider>
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("keeps what a recovery did while its folder is read again, and lets it go once another folder is open", async () => {
    const { stopped, shell } = fake([OPEN, null]);
    const user = userEvent.setup();
    const card = (root: string, folder: number) => (
      <I18nProvider lang="en">
        <StoppedRunCard stopped={stopped} shell={shell} root={root} folder={folder} saved={null} disabled={false} onRecovered={() => {}} />
      </I18nProvider>
    );
    const { rerender, container } = render(card("/ws", 0));
    for (const radio of await screen.findAllByRole("radio", { name: "Finish" })) await user.click(radio);
    await user.click(recoverButton());
    expect(await screen.findByText("The run is recovered as you chose.")).toBeInTheDocument();
    rerender(card("/ws", 1));
    await waitFor(() => expect(screen.queryByRole("radio")).not.toBeInTheDocument());
    expect(screen.getByText("The run is recovered as you chose.")).toBeInTheDocument();
    rerender(card("/other", 2));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});

function never(): never {
  throw new Error("unreachable");
}
