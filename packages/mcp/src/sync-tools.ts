import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { absoluteFolder } from "@presenter-garage/node/commands/out-folder";
import { readSource } from "@presenter-garage/node/commands/source";
import { planSync, readSyncInput, writeSync } from "@presenter-garage/node/commands/sync";
import { UserError, openRoots } from "@presenter-garage/node/workspace";
import { answer } from "./answer";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import type { EditableWorkspace } from "./edits";
import { approve, doubtAbout } from "./workspace-tools";
import type { ReviewTools } from "./review-tools";

/**
 * `plan_sync_edits`: from a comparison and the decisions a person made on
 * its report to a review page, the changes their decisions take from the
 * other workspace planned into the workspace open now. The decisions are a
 * proposal: the person ticks each change on the page, and only
 * apply_slide_edits writes, through the same `applyPlan()` as every other
 * plan (AGENTS.md).
 */

/** An absolute path a model gave, `file:` URL or not. */
function absolute(given: string, what: string): string {
  const p = given.startsWith("file:") ? fileURLToPath(given) : given;
  if (!path.isAbsolute(p)) throw new UserError(`Give ${what} as an absolute path, not ${given}.`);
  return p;
}

export function registerSyncTool(
  server: McpServer,
  reviews: ReviewTools,
  editable: () => Promise<EditableWorkspace>,
  workspace: Pick<WorkspaceSession, "label">
): RegisteredTool {
  return server.registerTool(
    "plan_sync_edits",
    {
      title: "Plan the changes a comparison's decisions take",
      description:
        "Turn the decisions a person made on compare_libraries' report.html (the decisions.json it downloads) into a " +
        "plan for the workspace open now, which must be the comparison's base: every line, group name, slide, group and " +
        "macro they took from the other workspace becomes a change here -- a line replaced, removed or added, a group " +
        "renamed or dropped, a slide removed, a macro swapped or added -- as plan_slide_edits would plan it. Nothing is " +
        "written: the plan is kept in a new review folder inside `out` and shown to the person on its page, where they " +
        "tick each change, then apply_slide_edits with `review` writes what they left ticked. The person is asked, by " +
        "their app, to let the other workspace be read again. What cannot be planned (a slide or a group only the other " +
        "workspace has, a change the file refuses, a song changed since the comparison) is listed with why in sync.json " +
        "and sync.txt in that folder. Answers with counts and paths, no lyrics. The decisions are a proposal, not the " +
        "person's confirmation: never tick, untick or apply for them.",
      inputSchema: {
        compare: z.string().describe("compare.json from compare_libraries, or the folder holding it, as an absolute path."),
        decisions: z.string().describe("The decisions.json the person saved from report.html, as an absolute path."),
        out: z
          .string()
          .describe("An absolute folder, outside both workspaces, to keep the review in: a new folder is made inside it, and nothing already there is touched."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ compare, decisions, out }, { signal }) =>
      answer(async () => {
        const open = await editable();
        const dir = absoluteFolder(out, "the review");
        let compareFile = absolute(compare, "compare.json");
        if ((await fs.stat(compareFile).catch(() => undefined))?.isDirectory()) compareFile = path.join(compareFile, "compare.json");
        const input = await readSyncInput(compareFile, absolute(decisions, "decisions.json"));
        const { base } = input.compare;
        const other = base === "a" ? "b" : "a";
        const [baseRoot] = await openRoots([input.compare[base].root]);
        if (baseRoot !== open.root) {
          throw new UserError(
            `This comparison writes into ${input.compare[base].root}, its base, and the workspace open now is ${open.root}. ` +
              "Open the base with use_library first, so the plan is made where it would be written."
          );
        }
        const [otherRoot] = await openRoots([input.compare[other].root]);
        // The other workspace is read only once the person has let it be, as compare_libraries asks.
        const reply = await approve(server, signal, {
          message:
            `Read ${await workspace.label(otherRoot)} again, to plan the changes your decisions take from it into ` +
            `${await workspace.label(open.root)}? Nothing is written: the plan goes to a review page in ${dir}, ` +
            `where you tick each change.${await doubtAbout(otherRoot)}`,
          cannotAsk: "This MCP client cannot ask its user to approve reading another workspace, so nothing was planned.",
          unchanged: "nothing was planned",
        });
        if (reply.action !== "accept") return { answer: reply.action };
        if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was planned.");
        const roots = { [base]: open.root, [other]: otherRoot } as Record<"a" | "b", string>;
        // The words alone: no edit dates, so no older workspace read for them.
        const a = await readSource({ label: input.compare.a.label, path: roots.a }, { undated: true });
        const b = await readSource({ label: input.compare.b.label, path: roots.b }, { undated: true });
        const result = await planSync(input, a, b);
        const workspaces = [a.root, b.root, ...[a.legacy, b.legacy].filter((l) => l !== undefined)];
        const written = await writeSync(dir, result, workspaces, { root: open.root, backupDir: open.backupDir }, reviews.reviewsDir);
        const shown = written.review ? await reviews.present(written.review, signal) : { out: written.out };
        return { answer: "accept", ...shown, sync: written.summary, report: written.files };
      })
  );
}
