import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { FORM_CONTEXT_SLIDES, type AppliedFile, type Plan } from "@presenter-garage/node/edits";
import { isLine } from "@presenter-garage/core/lib/edit";
import { showChanges } from "@presenter-garage/core/lib/change-view";
import { changesAsText, marksExplained, marksSpace, type Mark } from "@presenter-garage/core/lib/change-text";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import { UserError } from "@presenter-garage/node/workspace";
import { sayRefusals } from "@presenter-garage/node/operations/review-ops";
import { lean } from "@presenter-garage/node/operations/lean";
import { CONFIRM_TIMEOUT_MS } from "./answer";
import { refuseUnlessOpen, type KeptIn, type WorkspaceSession } from "@presenter-garage/node/session";
import type { ReviewApplyResult, ReviewSurface } from "./review-tools";
import { beforeWriting, changesAsked, osLanguage, shownChanges, writtenFiles } from "./wording";
import { paragraphs } from "@presenter-garage/core/lib/paragraphs";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { playlistWords } from "@presenter-garage/core/lib/playlist-words";
import { recoverFirst, type RecoveryResult } from "./recovery";

export { MAX_PLAN_LINES, planSlideEdits, PlanStore, type Plan } from "@presenter-garage/node/edits";

/**
 * The MCP server's half of editing slide text: `apply_edits`, the
 * confirmation it asks the person through elicitation, and the outcome in a
 * model's words. Planning is the catalogue's
 * (`packages/node/src/operations/plan-ops.ts`) and applying is
 * `packages/node/src/apply.ts`, shared with the desktop app, so there is one
 * write path. See AGENTS.md for the four guards and where each is kept on
 * this surface.
 */

/**
 * A confirmation form: what it writes into, then one tick box per change,
 * all ticked, each saying what it changes and showing the slides around
 * it, in the person's language. How many slides, and the language, change
 * only how each change reads: every change of the plan is offered, as it
 * is and as it would be.
 */
export function confirmationRequest(plan: Plan, made: KeptIn) {
  const lang = plan.shown?.lang ?? osLanguage();
  const words = wordsFor(lang);
  const c = words.t.change;
  const radius = plan.shown?.contextSlides ?? FORM_CONTEXT_SLIDES;
  const used = new Set<Mark>();
  let shownAny = false;
  const properties: Record<string, { type: "boolean"; title: string; description: string; default: boolean }> = {};
  const said = playlistWords(lang);
  // The playlist entries following a song renamed or moved, said under that change's own tick box: chosen with it, never apart.
  const following = new Map<number, { playlist: string; view: PlaylistChangeView }[]>();
  for (const { change, view, follows } of plan.playlists?.changes ?? []) {
    if (follows === undefined || change.kind !== "followSong") continue;
    following.set(follows, [...(following.get(follows) ?? []), { playlist: change.playlist, view }]);
  }
  for (const file of plan.files) {
    const changes = shownChanges(file);
    const shown = showChanges(changes, file.context ?? [], radius);
    shownAny ||= shown.runs.length > 0;
    const text = changesAsText(words, { name: file.name, changes: changes.map(({ change }) => change), shown }, used);
    // Lines first, then structural changes, as the person has always been asked them.
    for (const { n, edit } of [...file.edits.filter(({ edit }) => isLine(edit)), ...file.edits.filter(({ edit }) => !isLine(edit))]) {
      const { title, description } = text.get(n)!;
      const followed = said.followedIn(following.get(n) ?? []);
      if (followed.some(marksSpace)) used.add("space");
      const full = [description, ...followed].join("\n");
      properties[`${isLine(edit) ? "line" : "change"}${n}`] = { type: "boolean", title, description: full, default: true };
    }
  }
  // The playlists' changes after the presentations', each said as every surface says it.
  for (const { n, view, follows } of plan.playlists?.changes ?? []) {
    if (follows !== undefined) continue;
    const { summary, details } = said.said(view);
    if ([said.where(view), summary, ...(details ?? [])].some(marksSpace)) used.add("space");
    properties[`playlist${n}`] = { type: "boolean", title: `${said.where(view)}: ${summary}`, description: (details ?? []).join("\n"), default: true };
  }
  const { to, cloud, closed } = beforeWriting(writtenFiles(plan), made, lang, plan.playlists !== undefined);
  const around = radius === 0 ? c.aroundNone : words.plural(c.around, radius, { n: radius });
  return {
    message: paragraphs(
      [...to, changesAsked(plan, lang)],
      [closed, c.backedUp, Object.keys(properties).length > 1 && c.untick],
      [cloud],
      // Only where some change has slides under it to read it by.
      [shownAny && around, marksExplained(words, used)]
    ),
    requestedSchema: { type: "object" as const, properties },
  };
}

export interface ApplyResult {
  /** What the person answered. Nothing is written unless they accepted. */
  answer: "accept" | "decline" | "cancel";
  backupFolder?: string;
  /** The workspace every `path` below is relative to. */
  root?: string;
  /** Each file's outcome, its path relative to the workspace written; absent when nothing was. */
  files?: Omit<AppliedFile, "rangeReason">[];
  /** What to do next, when nothing was written. */
  next?: string;
}

/** What the model is told to do when the person did not take a form's changes. */
const NOT_TAKEN =
  "Nothing was written, and the plan is used. If the person would rather choose on a page of its own, where they can " +
  "come back later and leave notes, plan again with `review`.";

/**
 * `apply_edits`: a plan from the form's store, once the person confirms it
 * in a form, or a review folder, as the person left it on its page. The
 * person's answer is fetched here -- by the server, from the client -- where
 * the model cannot supply it.
 */
export function applyEdits(server: McpServer, session: WorkspaceSession, reviews: ReviewSurface) {
  /**
   * Each call's look for a stopped run and its taking of its plan, in the
   * order the calls came: two plans for one song still reach the write
   * queue as they were applied, and a second call waits behind a recovery
   * the first is asking about rather than asking the person again.
   */
  let inTurn: Promise<unknown> = Promise.resolve();
  return async ({ planId, review }: { planId?: string; review?: string }, signal: AbortSignal): Promise<ApplyResult | ReviewApplyResult | RecoveryResult> => {
    if ((planId === undefined) === (review === undefined)) throw new UserError("Give either planId or review.");
    if (review !== undefined) return lean(await reviews.apply(review, signal));
    // A run stopped half done in the workspace open comes first (#189), before the plan is taken, which stays for the next call.
    const turn = inTurn.then(async (): Promise<{ recovered: RecoveryResult } | { taken: ReturnType<WorkspaceSession["take"]> }> => {
      const open = await session.get().catch(() => undefined);
      if (open?.backupDir) {
        const recovered = await recoverFirst(server, session, { root: open.root, backupDir: open.backupDir }, osLanguage(), undefined, signal);
        if (recovered) return { recovered };
      }
      return { taken: session.take(planId!) };
    });
    inTurn = turn.catch(() => undefined);
    const step = await turn;
    if ("recovered" in step) return step.recovered;
    const { plan, made } = step.taken;
    // Refused before the person is asked anything when another workspace is open already.
    refuseUnlessOpen(made, await session.get().catch(() => undefined));

    // A form, specifically: a client offering only URL elicitation cannot show tick boxes.
    if (!server.server.getClientCapabilities()?.elicitation?.form) {
      throw new UserError(
        "This MCP client cannot ask its user to confirm a change, so nothing was written. Plan the edits again with " +
          "`review`, a folder to make a review in: the person chooses on a page of its own, and apply_edits with " +
          "`review` then writes what they chose."
      );
    }
    let reply;
    try {
      // The SDK's default is a minute, which is not long enough to read a song's worth of lines.
      // The call's own signal too: a client that gives up on the tool call
      // must not have the file changed behind it by a late answer.
      reply = await server.server.elicitInput(confirmationRequest(plan, made), {
        timeout: CONFIRM_TIMEOUT_MS,
        signal,
      });
    } catch (e) {
      throw new UserError(
        `No answer came back from the confirmation (${(e as Error).message}), so nothing was written. Plan the edits again.`
      );
    }
    if (reply.action !== "accept") return { answer: reply.action, next: NOT_TAKEN };
    if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was written.");

    // Only a line the person left ticked counts; one their client did not send back does not.
    const ticked = new Set(
      Object.entries(reply.content ?? {})
        .filter(([, value]) => value === true)
        .map(([key]) => Number(key.replace(/^(line|change|playlist)/, "")))
    );
    // Asked again once this apply's turn comes -- another workspace can have been opened while the person
    // read the lines, or while this waited behind another apply -- and no switch lands while it writes.
    return lean({ answer: "accept" as const, ...sayRefusals(await session.apply(made, plan, ticked, signal), made.root) });
  };
}
