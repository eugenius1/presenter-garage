/**
 * The command line: three options, and no workspace.
 *
 * No workspace, because the person names it where they work: as one of the
 * client's folders, or by approving `switch_workspace`. With neither, the server
 * opens ProPresenter's own (`defaultWorkspace`). A folder named here could
 * only ever be a guess at that one, as the extension's setting once forced
 * `~/Documents/ProPresenter` on a ProPresenter 22 user.
 *
 * `--workspace-read-only` never writes into a workspace: nothing that may
 * edit one is offered. What writes only outside every workspace -- `out`,
 * and the rules folder -- stays.
 *
 * It also takes `=true` or `=false`, because the Claude Desktop
 * extension can only pass a setting's value inside a fixed argument, and an
 * unticked box arrives as `--workspace-read-only=false`, and an empty folder setting
 * as `--rules-dir=`, which leaves the default, as does a value whose
 * `${...}` the host did not fill in.
 */
export interface Args {
  workspaceReadOnly: boolean;
  backupDir?: string;
  /** Where the team keeps its rules: `~/Documents/PresenterGarage` unless named. */
  rulesDir?: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = { workspaceReadOnly: false };
  for (const arg of argv) {
    if (!arg.startsWith("--")) {
      throw new Error(
        `The server is started on no workspace, so ${arg} is not taken. It reads the client's folder that is a ` +
          "ProPresenter workspace, or ProPresenter's own; switch_workspace opens another once the person approves."
      );
    }
    const eq = arg.indexOf("=");
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const value = eq < 0 ? undefined : arg.slice(eq + 1);
    if (flag === "--workspace-read-only") {
      if (value !== undefined && value !== "true" && value !== "false") {
        throw new Error(`--workspace-read-only takes true or false, not ${value}`);
      }
      args.workspaceReadOnly = value !== "false";
    } else if (flag === "--backup-dir") {
      if (!value) throw new Error("--backup-dir needs a folder: --backup-dir=<folder>");
      args.backupDir = value;
    } else if (flag === "--rules-dir") {
      if (value === undefined) throw new Error("--rules-dir needs a folder: --rules-dir=<folder>");
      // The extension's setting left empty, or a host that left its `${HOME}` unexpanded: the default folder.
      if (value && !value.includes("${")) args.rulesDir = value;
    } else {
      throw new Error(`Unknown option ${arg}`);
    }
  }
  return args;
}
