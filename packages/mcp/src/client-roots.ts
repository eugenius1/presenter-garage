import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isProPresenterWorkspace, Overtaken, workspaceInside, type OpenedWorkspace, type WorkspaceSession } from "@presenter-garage/node/session";

/**
 * The MCP client's roots, as the session's way to name the workspace: the
 * first of them that is itself a ProPresenter workspace, folder or database
 * (never a folder above one, which no person chose). With none of them one,
 * the default workspace stays or comes back, and the notes say why.
 *
 * What the roots came to is kept for `read_workspace` to say, when it is
 * worth saying.
 */
export class ClientRoots {
  private note: string | undefined;
  /** Bumped by every read of the roots: one the client answered after a later was asked for says nothing. */
  private reads = 0;
  private readonly session: WorkspaceSession;

  constructor(session: WorkspaceSession) {
    this.session = session;
  }

  /** What the client's roots came to, when that is worth saying. */
  get rootsNote(): string | undefined {
    return this.note;
  }

  /** A switch the person approved: the roots no longer say anything about the workspace open. */
  forget(): void {
    this.note = undefined;
  }

  /**
   * Read the roots and open what they name. `get()` waits for it, as for any
   * open. An open or close begun before the client is asked settles first,
   * and one begun while it answers is the later choice, as is a later read
   * of the roots: either way, these roots say nothing about what is open.
   */
  use(list: () => Promise<{ uri: string; name?: string }[]>): Promise<void> {
    const read = { mine: ++this.reads, asked: this.session.latest(), before: this.session.underWay() };
    return this.session.changeUnderWay(this.read(list, read));
  }

  /** Whether nothing came after the read `mine`, begun when the session's latest open or close was `asked`. */
  private latest(mine: number, asked: number): boolean {
    return mine === this.reads && this.session.isCurrent(asked);
  }

  private async read(
    list: () => Promise<{ uri: string; name?: string }[]>,
    { mine, asked, before }: { mine: number; asked: number; before: Promise<void> }
  ): Promise<void> {
    let roots: { uri: string }[];
    try {
      roots = await list();
    } catch (e) {
      await before;
      if (this.latest(mine, asked)) this.note = `The client's folders could not be read (${(e as Error).message}), so they are not used.`;
      return;
    }
    const folders = roots.filter((r) => r.uri.startsWith("file:")).map((r) => fileFolder(r.uri)).filter((f) => f !== undefined);
    let chosen: string | undefined;
    for (const folder of folders) {
      if (await isProPresenterWorkspace(folder)) {
        chosen = folder;
        break;
      }
    }
    // A folder holding a workspace is not opened as one, but the workspace inside it can be, once the person approves.
    const parents: string[] = [];
    if (chosen === undefined) {
      for (const folder of folders) {
        const inside = await workspaceInside(folder);
        if (inside) {
          parents.push(
            `${folder} holds the ProPresenter workspace ${inside} but is not one itself, so it is not read: ` +
              `switch_workspace with ${inside} opens it once the person approves.`
          );
        }
      }
    }
    // As `openRoots` resolves it, to tell whether it is the one open already.
    const real = chosen === undefined ? undefined : await fs.realpath(chosen).catch(() => chosen);

    await before;
    // Opened or closed, or the roots asked again, since the client was asked:
    // that is the later choice. Checked with no wait before the open below
    // begins, so whatever begins later overtakes it in turn.
    if (!this.latest(mine, asked)) return;

    if (chosen === undefined) {
      const fallback = await this.reopenDefault();
      if (fallback === "overtaken") return;
      this.note =
        roots.length === 0
          ? undefined
          : [
              `None of the client's folders (${folders.join(", ") || roots.map((r) => r.uri).join(", ")}) is a ProPresenter workspace, so ` +
                (fallback ? `${fallback.root} is read instead.` : "no workspace is open."),
              ...parents,
            ].join(" ");
      return;
    }
    // Opened already, as when the client adds a folder beside it: opened again, a page showing it would be refused as showing another.
    if (this.session.peek()?.root !== real) {
      const ticket = this.session.begin();
      try {
        await (await this.session.prepare(chosen, "client", ticket)).commit();
      } catch (e) {
        if (e instanceof Overtaken || !this.session.isCurrent(ticket)) return;
        this.note = `The client's folder ${chosen} could not be opened (${(e as Error).message}), so it is not read.`;
        return;
      }
    }
    this.note =
      folders.length > 1
        ? `The client offered ${folders.length} folders; ${real} is the first that is a ProPresenter workspace, and the only one read.`
        : undefined;
  }

  /**
   * The default workspace, opened again: left as it is if it is the one
   * open, so a person's approved switch is not undone by roots that name no
   * workspace. "overtaken" when a later open or close came first, which
   * stands.
   */
  private async reopenDefault(): Promise<OpenedWorkspace | undefined | "overtaken"> {
    const current = this.session.peek();
    if (current && current.source !== "client") return current;
    const ticket = this.session.begin();
    let opened: OpenedWorkspace | { problem: string };
    try {
      opened = await this.session.openDefault(ticket);
    } catch (e) {
      if (e instanceof Overtaken) return "overtaken";
      throw e;
    }
    if ("root" in opened) return opened;
    if (!this.session.isCurrent(ticket)) return "overtaken";
    // The client's root is no longer one of its roots, and nothing stands in for it.
    if (this.session.peek()?.source === "client") this.session.close(opened.problem);
    return undefined;
  }
}

/** The folder a `file:` URI names, or nothing for one that does not parse. */
function fileFolder(uri: string): string | undefined {
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}
