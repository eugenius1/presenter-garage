import page, { PAGE_NONCE } from "@presenter-garage/ui/review/built";
import type { ReviewSnapshot } from "@presenter-garage/core/lib/review-data";
import type { Review } from "@presenter-garage/node/review";
import { reviewData } from "./review-view";

/**
 * The review page: the React view in `packages/ui/src/review/`, which draws
 * a change as the web app draws a finding, built into one HTML file with
 * its style and script inside it, and carried in this server's bundle as a
 * string (`packages/ui/vite.page.ts`). Served by the loopback server, and
 * written into the review folder as a read-only snapshot.
 *
 * Served, it fetches the review from beside itself and saves the choices
 * it changed. As a snapshot, the data is inside it and nothing can be
 * changed.
 */

/**
 * The page. Served, its inline style and script are allowed by `nonce`
 * alone, as the server's Content-Security-Policy names it. With `snapshot`,
 * the review is inside it and it changes nothing: `review.html`.
 */
export function reviewPage(nonce: string, snapshot?: ReviewSnapshot): string {
  const html = page.replaceAll(PAGE_NONCE, nonce);
  if (!snapshot) return html;
  // `<` escaped so no lyric or note can close the script element it sits in. At the body's start: the page's
  // own code comes after it, so no `<body>` written inside that code is mistaken for the tag.
  const data = `<script type="application/json" id="data">${JSON.stringify(snapshot).replace(/</g, "\\u003c")}</script>\n`;
  const at = html.indexOf("<body>") + "<body>".length;
  return `${html.slice(0, at)}\n${data}${html.slice(at)}`;
}

/** The read-only snapshot of a review as it stands now: `review.html`. */
export const snapshotHtml = (review: Review) =>
  reviewPage("", { review: reviewData(review, { portable: true }), at: new Date().toISOString() });
