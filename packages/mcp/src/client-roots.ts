import { fileURLToPath } from "node:url";
import { isProPresenterWorkspace, workspaceInside, type OpenedWorkspace, type WorkspaceSession } from "@presenter-garage/node/session";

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

  /** Read the roots and open what they name. `get()` waits for it, as for any open. */
  use(list: () => Promise<{ uri: string; name?: string }[]>): Promise<void> {
    // Taken before the client is asked: a switch the person approves while it answers is the later choice.
    const ticket = this.session.begin();
    return this.session.changeUnderWay(this.read(list, ticket));
  }

  private async read(list: () => Promise<{ uri: string; name?: string }[]>, ticket: number): Promise<void> {
    let roots: { uri: string }[];
    try {
      roots = await list();
    } catch (e) {
      this.note = `The client's folders could not be read (${(e as Error).message}), so they are not used.`;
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
    if (chosen === undefined) {
      const fallback = await this.reopenDefault();
      // A folder holding a workspace is not opened as one, but the workspace inside it can be, once the person approves.
      const parents: string[] = [];
      for (const folder of folders) {
        const inside = await workspaceInside(folder);
        if (inside) {
          parents.push(
            `${folder} holds the ProPresenter workspace ${inside} but is not one itself, so it is not read: ` +
              `use_library with ${inside} opens it once the person approves.`
          );
        }
      }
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
    let opened: OpenedWorkspace;
    try {
      opened = await (await this.session.prepare(chosen, "client", ticket)).commit();
    } catch (e) {
      this.note = `The client's folder ${chosen} could not be opened (${(e as Error).message}), so it is not read.`;
      return;
    }
    this.note =
      folders.length > 1
        ? `The client offered ${folders.length} folders; ${opened.root} is the first that is a ProPresenter workspace, and the only one read.`
        : undefined;
  }

  /**
   * The default workspace, opened again: left as it is if it is the one
   * open, so a person's approved switch is not undone by roots that name no
   * workspace.
   */
  private async reopenDefault(): Promise<OpenedWorkspace | undefined> {
    const current = this.session.peek();
    if (current && current.source !== "client") return current;
    const opened = await this.session.openDefault();
    if ("root" in opened) return opened;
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
