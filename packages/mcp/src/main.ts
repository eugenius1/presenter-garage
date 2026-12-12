import path from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { defaultRulesDir, findRules, rulesSearchDirs } from "@presenter-garage/node/rules";
import { parseArgs } from "./args";
import { createServer } from "./server";

/**
 * Start the server on stdio.
 *
 *   node packages/mcp/dist/presenter-garage-mcp.mjs [--workspace-read-only] [--backup-dir=<folder>] [--rules-dir=<folder>]
 *
 * No workspace is named here. The client's roots name it, when one of them
 * is a ProPresenter workspace; otherwise it is the one ProPresenter 22 has
 * open, `~/Documents/ProPresenter`, or the one workspace ProPresenter 20 or
 * 21 made elsewhere (`defaultWorkspace` has the order). Any other is opened
 * through `switch_workspace`, once the person approves.
 *
 * The team's rules are looked for in the rules folder (`--rules-dir`,
 * `~/Documents/PresenterGarage` by default), then in the folder the server
 * is started in, which is the one the agent works in.
 */

async function main() {
  const { workspaceReadOnly, backupDir, rulesDir: given } = parseArgs(process.argv.slice(2));
  const rulesDir = path.resolve(given ?? defaultRulesDir());
  const rulesDirs = rulesSearchDirs(process.cwd(), undefined, rulesDir);
  const session = new WorkspaceSession({ workspaceReadOnly, backupDir });
  // Where there is none, not a reason to stop: the client's roots or `switch_workspace` can still name one, and every
  // tool says why it cannot read until then.
  const start = await session.openDefault();
  // stdout is the protocol channel; anything for a person goes to stderr.
  if ("root" in start) for (const note of start.notes) console.error(note);
  // A place that cannot be read is no reason not to start: read_rules and read_workspace say why.
  const rules = await findRules(undefined, rulesDirs).catch((e: unknown) => {
    console.error(`The team's rules could not be looked for: ${e instanceof Error ? e.message : e}`);
    return undefined;
  });
  await createServer(session, { rulesDirs, rulesDir, rules }).connect(new StdioServerTransport());
  console.error(
    "root" in start
      ? `presenter-garage MCP ${start.backupDir ? `reading and editing ${start.root}, backing up to ${start.backupDir}` : `reading ${start.root}`}`
      : `presenter-garage MCP with no workspace open yet: ${start.problem}`
  );
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
