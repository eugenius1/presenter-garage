import { markRecoveryShown, markShown, readReview, saveChoices, writeSnapshot } from "@presenter-garage/node/review";
import { shownAs, type FoundJournal } from "@presenter-garage/node/journal";
import { UserError } from "@presenter-garage/node/workspace";
import { loopback, newToken, readJson, servePage } from "./loopback";
import { reviewPage, snapshotHtml } from "./review-page";
import { reviewData } from "./review-view";

/**
 * The loopback server a review page is served from (`loopback.ts`): one per
 * MCP server, started when the first review is opened, each review at
 * `/r/<token>/`.
 *
 * Every request reads the review from disk afresh, so the page always shows
 * what an apply would use, and a `plan.json` changed since is refused here
 * as it is there. Whenever the page is shown or its choices are saved, the
 * read-only copy beside the review, `review.html`, is written again, so it
 * always says what the page does.
 */

/** A review's choices, sent whole: room for 2,000 changes with a note on each. */
const MAX_BODY = 4 * 1024 * 1024;

export interface ReviewHost {
  /** Serve the review in `folder`, answering the URL its page is at. */
  serve(folder: string): Promise<string>;
  close(): Promise<void>;
}

/**
 * `unfinished` finds a run stopped half done in a review's workspace
 * (#189), which the page offers the person to finish or put back, and
 * records it showed them.
 */
export function reviewHost(reviewsDir: string, unfinished?: (root: string) => Promise<FoundJournal | undefined>): ReviewHost {
  const tokens = new Map<string, string>();
  /** The read-only copy, written again; one that cannot be written costs nothing but itself. */
  const snapshot = (folder: string) => writeSnapshot(folder, reviewsDir, snapshotHtml).catch(() => undefined);

  const server = loopback(async ({ request, send, segments, fromPage }) => {
    const [r, token, rest = "", ...more] = segments;
    const folder = r === "r" && more.length === 0 ? tokens.get(token) : undefined;
    if (!folder) return send(404, "No such review.");

    if (request.method === "GET" && rest === "") return servePage(send, reviewPage);
    if (request.method === "GET" && rest === "review.json") {
      // A run stopped half done in its workspace, looked for first: a page that cannot say whether there is one shows nothing to choose, and is not taken as shown.
      const { root } = await readReview(folder, reviewsDir);
      const found = await unfinished?.(root).catch((e: unknown) => {
        throw new UserError(
          `Whether a run stopped half done in this workspace waits to be finished could not be checked (${(e as Error).message}), so nothing can be chosen or applied from this page yet, and nothing was written. Load the page again.`
        );
      });
      // The page has the review in front of the person: until it has, nothing is applied from it.
      let review = await markShown(folder, reviewsDir);
      // The run recorded as shown before the page has it: only then is what the person chooses for it taken.
      const offered = found && found.state.kind !== "inProgress" ? found : undefined;
      if (offered) review = await markRecoveryShown(folder, reviewsDir, offered.hash, offered.state.kind === "mismatch" ? "mismatch" : "open", shownAs(offered.state));
      await snapshot(folder);
      return send(200, JSON.stringify(reviewData(review, { recovery: offered })), "application/json");
    }
    if (request.method === "POST" && rest === "snapshot") {
      if (!fromPage()) return;
      const file = await writeSnapshot(folder, reviewsDir, snapshotHtml);
      return send(200, JSON.stringify({ file }), "application/json");
    }
    if (request.method === "PUT" && rest === "choices") {
      if (!fromPage()) return;
      const sent = await readJson(request, send, MAX_BODY);
      if (!sent) return;
      await saveChoices(folder, reviewsDir, sent.value);
      await snapshot(folder);
      return send(200, JSON.stringify({ saved: true }), "application/json");
    }
    return send(405, "Not something this page does.");
  }, "The review could not be read or saved.");

  return {
    async serve(given) {
      // Read first: a folder that is not a review, or whose plan has changed, is refused before it is served.
      const review = await readReview(given, reviewsDir);
      const origin = await server.origin();
      let token = [...tokens].find(([, folder]) => folder === review.folder)?.[0];
      if (!token) tokens.set((token = newToken()), review.folder);
      return `${origin}/r/${token}/`;
    },
    close: server.close,
  };
}
