import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { findRules, rulesSearchDirs } from "@presenter-garage/node/rules";
import { parseArgs } from "./args";
import { createServer } from "./server";

/**
 * Start the server on stdio.
 *
 *   node packages/mcp/dist/presenter-garage-mcp.mjs [--read-only] [--backup-dir=<folder>]
 *
 * No workspace is named here. The client's roots name it, when one of them
 * is a ProPresenter workspace; otherwise it is the one ProPresenter 22 has
 * open, `~/Documents/ProPresenter`, or the one workspace ProPresenter 20 or
 * 21 made elsewhere (`defaultWorkspace` has the order). Any other is opened
 * through `use_library`, once the person approves.
 */

async function main() {
  const { readOnly, backupDir } = parseArgs(process.argv.slice(2));
  // The folder the server is started in is the one the agent works in, which is where a team keeps its rules.
  const rulesDirs = rulesSearchDirs();
  const session = new WorkspaceSession({ readOnly, backupDir });
  // Where there is none, not a reason to stop: the client's roots or `use_library` can still name one, and every
  // tool says why it cannot read until then.
  const start = await session.openDefault();
  // stdout is the protocol channel; anything for a person goes to stderr.
  if ("root" in start) for (const note of start.notes) console.error(note);
  const rules = await findRules(undefined, rulesDirs);
  await createServer(session, { readOnly, rulesDirs, rules }).connect(new StdioServerTransport());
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
