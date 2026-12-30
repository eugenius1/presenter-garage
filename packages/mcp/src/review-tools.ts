import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UserError } from "@presenter-garage/node/workspace";
import { changeNumbers, chosenNow, claimApply, claimRecovery, releaseRecovery, defaultReviewsDir, finishRun, needNewPlan, readReview, startRun, unsettled, unsettledRefusal, writeSnapshot, writtenIn, type Review } from "@presenter-garage/node/review";
import type { PageShown } from "@presenter-garage/node/operations/catalogue";
import { reviewNotes, sayRefusals } from "@presenter-garage/node/operations/review-ops";
import { CONFIRM_TIMEOUT_MS } from "./answer";
import type { ApplyResult } from "./edits";
import { refuseUnlessOpen, type WorkspaceSession } from "@presenter-garage/node/session";
import { snapshotHtml } from "./review-page";
import { openInBrowser } from "./loopback";
import { reviewHost } from "./review-server";
import { nextAfter, showPage } from "./show-page";
import { paragraphs } from "@presenter-garage/core/lib/paragraphs";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import { beforeWriting, osLanguage, presentationsNamed, writtenFiles } from "./wording";
import { everyChange, ownPlaylistChanges, playlistChangesChosen } from "@presenter-garage/node/edits";
import { tickedPlaylistChanges } from "@presenter-garage/node/playlist-write";
import { recoverFirst, type RecoveryResult } from "./recovery";

/**
 * Choosing slide edits on a review page rather than in a form: the page
 * served on loopback for a review folder `plan_edits` made, and an apply
 * that writes what the person left ticked there. Planning is the
 * catalogue's (`packages/node/src/operations/plan-ops.ts`) and applying goes
 * through `packages/node` as the form's does, so there is still one write
 * path. See docs/design/guard3-review-file.md, and AGENTS.md for the four
 * guards.
 */

export interface ReviewOptions {
  /** Where plans' hashes are recorded. Defaults to the app's own `Reviews` folder; a test names its own. */
  reviewsDir?: string;
  /** Open the page in the system's browser. A test records the URL instead. */
  openUrl?: (url: string) => Promise<boolean>;
}

/** What applying a review answers: `ApplyResult`, and the person's notes, which say why they unticked what they did. */
export interface ReviewApplyResult extends Omit<ApplyResult, "answer"> {
  /** `notAsked` where the client cannot ask: the saved choices were taken as the person's. */
  answer: ApplyResult["answer"] | "notAsked" | "nothingChosen";
  /** The changes the person left a note on; the review folder asked about is not said back. */
  notes?: ReturnType<typeof reviewNotes>;
  /** Why the outcome is missing from `runs.json`, when it is. */
  unrecorded?: string;
}

/**
 * The one question asked before a review is applied, where the client can
 * ask: what it writes into, and the chosen set, counted as the page counts
 * it, the libraries it is in, and the presentations it writes by name --
 * only the first and the last, in the page's order, where there are more
 * than two, since the page itself showed every one -- each with its
 * library where there are several, in the plan's language or this
 * computer's, as the confirmation form asks.
 */
export function summaryRequest(review: Review, chosen: ReadonlySet<number>) {
  const lang = review.plan.shown?.lang ?? osLanguage();
  const words = wordsFor(lang);
  const { f, plural, t } = words;
  const c = t.change;
  const written = writtenIn(review);
  // Counted as the page counts them: of the changes still open -- none in a presentation a run wrote -- in the presentations that hold any.
  const shut = new Set([...written, ...needNewPlan(review)]);
  const open = changeNumbers(review.plan).filter((n) => !shut.has(n)).length;
  const openFiles = review.plan.files.filter((file) => file.edits.some(({ n }) => !shut.has(n)));
  const touched = review.plan.files.filter((f) => f.edits.some(({ n }) => chosen.has(n)));
  const { libraries, names: named } = presentationsNamed(review.root, touched);
  // The playlists' changes chosen, said after the presentations': the playlist document is no presentation to name.
  const playlists = review.plan.playlists;
  // Counted by their own tick boxes; written, as well, where only entries following a song renamed or moved are chosen with it.
  const own = ownPlaylistChanges(playlists);
  const playlistsChosen = own.filter(({ n }) => chosen.has(n)).length;
  const playlistsWritten = playlistChangesChosen(playlists, chosen).length > 0;
  const writtenTo = writtenFiles({ files: touched, playlists: playlistsWritten ? playlists : undefined });
  const { to, cloud, closed } = beforeWriting(writtenTo, review, lang, playlistsWritten);
  const counted = words.chosenIn({ chosen: chosen.size - playlistsChosen, changes: open - own.filter(({ n }) => !shut.has(n)).length, chosenPresentations: touched.length, presentations: openFiles.length });
  const toPlaylists = plural(t.playlistChange.playlistChanges, playlistsChosen);
  const what = playlistsChosen === 0 ? counted : touched.length === 0 ? toPlaylists : f(t.playlistChange.withPlaylists, { changes: counted, playlists: toPlaylists });
  const where = libraries.length > 0 ? f(c.inLibraries, { libraries: words.list(libraries) }) : "";
  const write =
    named.length === 0
      ? what
      : named.length > 2
      ? f(c.writeChosenSome, { what, libraries: where, first: named[0], last: named[named.length - 1] })
      : f(c.writeChosen, { what, libraries: where, names: words.list(named) });
  return {
    message: paragraphs(
      [...to, write, written.size > 0 && plural(c.writtenBefore, written.size, { n: written.size })],
      [closed, c.backedUp],
      [cloud]
    ),
    requestedSchema: { type: "object" as const, properties: {} },
  };
}

export interface ReviewSurface {
  /** Where plans' hashes are recorded. */
  reviewsDir: string;
  /** Put a review in front of the person on its page, with its read-only copy written beside it. */
  present(review: Review, signal: AbortSignal): Promise<PageShown & { snapshot?: string }>;
  apply(folder: string, signal: AbortSignal): Promise<ReviewApplyResult | RecoveryResult>;
}

export function reviewSurface(server: McpServer, session: WorkspaceSession, options: ReviewOptions = {}): ReviewSurface {
  const reviewsDir = options.reviewsDir ?? defaultReviewsDir();
  const host = reviewHost(reviewsDir, (root) => session.unfinished({ root }));
  const openUrl = options.openUrl ?? openInBrowser;
  const closed = server.server.onclose;
  server.server.onclose = () => {
    closed?.();
    void host.close();
  };

  /** The read-only snapshot, written beside the review; a snapshot that cannot be written costs nothing but itself. */
  const snapshot = (folder: string) => writeSnapshot(folder, reviewsDir, snapshotHtml).catch(() => undefined);

  async function applyReview(review: Review, signal: AbortSignal): Promise<ReviewApplyResult | RecoveryResult> {
    const made = { root: review.root, backupDir: review.backupDir };
    // Refused before the person is asked anything when another workspace is open already.
    refuseUnlessOpen(made, await session.get().catch(() => undefined));
    // A run stopped half done in the workspace comes first (#189): asked, or taken as the person chose it on this page.
    // Taken as saved now, and held while it recovers: a choice sent meanwhile is refused rather than said saved and not written.
    const claim = new Date().toISOString();
    const recovery = await claimRecovery(review.folder, reviewsDir, claim);
    // A hold that could not be let go of is said beside what the apply answers: it no longer holds once this apply ends.
    const letGo = async () =>
      recovery &&
      releaseRecovery(review.folder, reviewsDir, claim).then(
        () => undefined,
        (e: Error) =>
          `The hold on the page's choices for the run stopped half done could not be let go of (${e.message}); it no longer holds now that this apply has ended, and the next apply_edits lets go of it.`
      );
    let recovered;
    try {
      recovered = await recoverFirst(server, session, made, review.plan.shown?.lang ?? osLanguage(), { recovery }, signal);
    } catch (e) {
      const note = await letGo();
      throw note && e instanceof UserError ? new UserError(`${e.message} ${note}`) : e;
    }
    const note = await letGo();
    if (recovered && note) recovered = { ...recovered, next: `${recovered.next} ${note}` };
    if (recovered) return recovered;
    // Every change starts ticked: a review nobody has opened would otherwise be applied whole, unseen.
    if (!review.choices.shown) {
      throw new UserError(
        "The person has not opened this review's page yet, so nothing was written. Open it with open_review, " +
          "and apply once they say they are done."
      );
    }
    // What an apply whose outcome was lost wrote is unknown: nothing more is written from the review.
    if (unsettled(review)) throw new UserError(unsettledRefusal(review.plan));
    const shown = chosenNow(review);
    const notes = reviewNotes(review);
    // The root its notes' paths are relative to, said beside them.
    const noted = { ...(notes.length > 0 && { root: review.root }), notes };
    if (shown.size === 0) return { answer: "nothingChosen", ...noted };

    let asked = false;
    if (server.server.getClientCapabilities()?.elicitation?.form) {
      let reply;
      try {
        reply = await server.server.elicitInput(summaryRequest(review, shown), { timeout: CONFIRM_TIMEOUT_MS, signal });
      } catch (e) {
        throw new UserError(`No answer came back from the confirmation (${(e as Error).message}), so nothing was written.`);
      }
      if (reply.action !== "accept") {
        return { answer: reply.action, ...noted, next: "Nothing was written. The person's choices are as they left them: open_review shows them the page again." };
      }
      asked = true;
    }
    if (signal.aborted) throw new UserError("The call was cancelled before anything was written, so nothing was.");

    // Read again and saved as pending in one turn, just before the write: the choices and the presentations
    // written as they are now, and an outcome that cannot be saved afterwards still closes the review.
    const at = new Date().toISOString();
    let chosen = shown;
    await startRun(review.folder, reviewsDir, at, (now) => {
      chosen = chosenNow(now);
      // The page can still save while the question waits: the person confirmed the set they were shown, so
      // the set saved now must be that one, or what they unticked meanwhile would be written all the same.
      if (asked && (chosen.size !== shown.size || [...chosen].some((n) => !shown.has(n)))) {
        throw new UserError(
          "The choices on the review's page changed while the confirmation was open, so nothing was written. " +
            "Apply again to confirm them as they are now."
        );
      }
    });

    let run;
    try {
      run = await session.apply(made, review.plan, chosen, signal);
    } catch (e) {
      // A run throws only while nothing is written: the review is as it was, its pending run taken away.
      // One that cannot be taken away keeps the review closed, which costs a new plan and nothing else.
      await finishRun(review.folder, reviewsDir, at, undefined).catch(() => undefined);
      throw e;
    }
    // Each change of a file that was written, so a later apply never writes it again.
    const writtenPaths = new Set(run.files.filter((file) => file.written).map((file) => file.path));
    // A playlist change left out because the one it needs was unticked was not written with its document.
    const left = new Set(review.plan.playlists ? tickedPlaylistChanges(review.plan.playlists, chosen).dropped : []);
    const written = everyChange(review.plan)
      .filter(({ n, path: p }) => writtenPaths.has(p) && chosen.has(n) && !left.has(n))
      .map(({ n }) => n);
    let unrecorded: string | undefined;
    try {
      await finishRun(review.folder, reviewsDir, at, { at, written, files: run.files });
    } catch (e) {
      // Written all the same, and said so. The run stays pending, so nothing more is applied from this review.
      unrecorded =
        `The outcome could not be saved in the review (${(e as Error).message}), so nothing more can be applied ` +
        "from it, and its page says so. Make a new plan.";
    }
    return { answer: asked ? "accept" : "notAsked", ...sayRefusals(run, review.root), notes, ...(unrecorded && { unrecorded }) };
  }

  return {
    reviewsDir,

    async present(review, signal) {
      const file = await snapshot(review.folder);
      const url = await host.serve(review.folder);
      const opened = await showPage(
        server,
        url,
        "Open the page to choose which slide edits to make.\nYour choices are saved as you go.",
        openUrl,
        signal
      );
      const next = nextAfter(opened, "The page is open for the person. Tell them to choose there, and to tell you when they are done.");
      return { url, opened, next, ...(file && { snapshot: file }) };
    },

    async apply(folder, signal) {
      const review = await readReview(folder, reviewsDir);
      // One apply of a review at a time: two would read the same presentations as not yet written.
      const release = await claimApply(review.folder);
      let result;
      try {
        result = await applyReview(review, signal);
      } finally {
        await release();
      }
      // Once released, so a run whose outcome was not saved is drawn as that, not as one under way.
      if ("files" in result && result.files) await snapshot(review.folder);
      return result;
    },
  };
}
