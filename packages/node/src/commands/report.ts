import { baseOf, DATE_SOURCES, decidedByText, offered, type Pair } from "./compare";
import type { Summary } from "./compare-summary";
import { onItsOwn, sideBySide } from "./diff";
import { CLIENT } from "./report-client";
import type { GroupWords } from "./word-changes";
import { songMeta } from "./song";
import { sourceMeta, type Source } from "./source";

/**
 * `report.html`: the comparison as a person reviews it, one song to a page.
 *
 * One file with everything inline -- data, style, script -- so it opens from
 * the disk with no server and nothing fetched, and can be copied to another
 * computer as it is. It cannot write to the disk, so the person's picks
 * leave it as a `decisions.json` they download; they are kept in the
 * browser's storage meanwhile, and a downloaded file can be loaded back.
 * A pick is made per item of a difference (`items.ts`): a group's name, a
 * slide, a run of lines, a slide's macros, each from one side or skipped,
 * with the whole group and the whole song as shortcuts that fill them.
 * `plan-sync` and `plan_sync` turn the file into a plan to review;
 * the page itself never plans or writes anything.
 *
 * It opens on its words-only view unless asked otherwise: only the songs
 * and groups whose words differ once line and slide breaks, spacing, end
 * punctuation and line markers are set aside (`word-changes.ts`), small
 * changes first, case counting unless "Ignore case" is ticked. That view
 * only reads: each change leads to its place in "All differences", where
 * its items are picked.
 *
 * Each song can be folded to its name and how many differences it has,
 * and every song at once, which changes no pick; every song starts open,
 * and nothing of it is kept across a reload.
 *
 * The page builds its elements from the data with `textContent`, never
 * `innerHTML`: the data is lyrics, and a line holding `<b>` is a line
 * holding `<b>`.
 */

export interface ReportInput {
  created: string;
  a: Source;
  b: Source;
  pairs: readonly Pair[];
  summary: Summary;
  /** The main workspace, which a plan from the decisions writes into. */
  prefer: string;
  /** Open on the songs the other workspace has something to offer in. */
  offers?: boolean;
  /** The view it opens on: the words alone (the default), or every difference. */
  view?: "words" | "all";
  /** Each pair's words compared on their own, for the words view; a pair absent has no words to compare. */
  words?: ReadonlyMap<Pair, readonly GroupWords[]>;
}

export function reportHtml({ created, a, b, pairs, summary, prefer, offers, view = "words", words }: ReportInput): string {
  const labels = { a: a.label, b: b.label };
  const base = baseOf({ labels, prefer });
  const data = {
    format: "presenter-garage/compare-report",
    created,
    labels,
    base,
    offersOnly: offers === true,
    view,
    dateSources: DATE_SOURCES,
    sources: { a: sourceMeta(a), b: sourceMeta(b) },
    summary,
    pairs: pairs.map((pair) => ({
      id: pair.id,
      bucket: pair.bucket,
      matchedBy: pair.matchedBy,
      similarity: pair.similarity,
      copies: pair.copies,
      content: pair.content,
      later: pair.later,
      proposed: pair.proposed,
      differences: pair.differences?.map((d) => ({ ...d, decided: decidedByText(d.decidedBy, labels, base) })),
      offers: offered(pair, base).length,
      fingerprint: pair.fingerprint,
      a: pair.a && songMeta(pair.a),
      b: pair.b && songMeta(pair.b),
      words: words?.get(pair) ?? [],
      rows: pair.a && pair.b ? sideBySide(pair.a.groups, pair.b.groups) : onItsOwn((pair.a ?? pair.b)!.groups, pair.a ? "a" : "b"),
    })),
  };
  // `<` escaped so no lyric can close the script element it sits in.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const title = `${a.label} and ${b.label}: song comparison`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>
  <div class="title"><h1>${escapeHtml(a.label)} <span class="vs">and</span> ${escapeHtml(b.label)}</h1><span class="muted" id="created"></span><span class="muted" id="base"></span></div>
  <div class="filters">
    <span class="views" role="group" aria-label="View"><button id="v-words" type="button">Words only</button><button id="v-all" type="button">All differences</button></span>
    <label class="words-only">Size <select id="f-size"><option value="">small and large</option><option value="small">small</option><option value="large">large</option></select></label>
    <label class="words-only"><input id="f-case" type="checkbox"> Ignore case</label>
    <label>Bucket <select id="f-bucket"></select></label>
    <label>Edited later <select id="f-later"></select></label>
    <label>Offers <select id="f-offers"><option value="">any</option><option value="yes" id="f-offers-yes"></option></select></label>
    <label>Decided <select id="f-decided"><option value="">any</option><option value="no">not yet</option><option value="yes">decided</option></select></label>
    <label>Name <input id="f-name" type="search" placeholder="Search songs"></label>
  </div>
  <div class="actions">
    <span id="progress" class="muted"></span>
    <button id="accept-shown" type="button">Accept proposed for all shown</button>
    <button id="collapse-all" type="button">Collapse all</button>
    <button id="expand-all" type="button">Expand all</button>
    <label class="button">Load decisions… <input id="load" type="file" accept="application/json,.json" hidden></label>
    <button id="download" type="button" class="primary">Download decisions.json</button>
  </div>
</header>
<main>
  <nav>
    <button id="prev" type="button" title="Previous (←)">←</button>
    <select id="jump" aria-label="Song"></select>
    <button id="next" type="button" title="Next (→)">→</button>
    <span id="position" class="muted"></span>
  </nav>
  <section id="song"></section>
</main>
<script type="application/json" id="data">${json}</script>
<script>${CLIENT}</script>
</body>
</html>
`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const STYLE = `
:root { color-scheme: light dark; --bg: #fcfcfd; --fg: #1c2024; --muted: #60646c; --line: #d9d9e0; --panel: #f0f0f3;
  --accent: #3e63dd; --accent-fg: #fff; --mark: #ffe3a3; --mark-fg: #1c2024; --ok: #2b9a66; --chip: #e8e8ec;
  --del: #ffdbdc; --del-fg: #641723; --ins: #d6f1df; --ins-fg: #193b2d; }
@media (prefers-color-scheme: dark) { :root { --bg: #111113; --fg: #edeef0; --muted: #b0b4ba; --line: #363a3f; --panel: #18191b;
  --accent: #5472e4; --accent-fg: #fff; --mark: #6b4a00; --mark-fg: #ffefc7; --ok: #3dd68c; --chip: #272a2d;
  --del: #3b1219; --del-fg: #ffd1d9; --ins: #132d21; --ins-fg: #b1f1cb; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { position: sticky; top: 0; z-index: 1; background: var(--panel); border-bottom: 1px solid var(--line); padding: 10px 16px; display: grid; gap: 8px; }
.title { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
h1 { font-size: 18px; margin: 0; } .vs { color: var(--muted); font-weight: 400; }
h2 { font-size: 20px; margin: 0 0 4px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
button.song-toggle { font: inherit; font-weight: 600; border: none; background: none; padding: 0; display: inline-flex; gap: 6px; text-align: left; }
.caret { display: inline-block; width: 1em; color: var(--muted); }
.muted { color: var(--muted); font-size: 13px; }
.filters, .actions, nav { display: flex; gap: 8px 14px; flex-wrap: wrap; align-items: center; }
label { font-size: 13px; color: var(--muted); display: inline-flex; gap: 6px; align-items: center; }
select, input[type=search], button, .button { font: inherit; font-size: 14px; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; }
button, .button { cursor: pointer; } button:hover, .button:hover { border-color: var(--muted); }
button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
button.chosen { outline: 2px solid var(--accent); outline-offset: 1px; font-weight: 600; }
main { padding: 12px 16px 48px; max-width: 1400px; margin: 0 auto; }
nav { margin-bottom: 12px; } #jump { max-width: min(60vw, 520px); }
.badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 999px; background: var(--chip); margin-right: 6px; }
.meta { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 10px 0; }
.meta > div { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
.meta .side { font-weight: 600; font-size: 14px; }
.later { color: var(--ok); font-weight: 600; }
.sbs tr.difference td { padding: 4px 10px; border-left: 3px solid var(--accent); background: var(--panel); }
.proposal { margin: 8px 0; padding: 8px 10px; border-left: 3px solid var(--accent); background: var(--panel); }
.decide { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0 14px; }
.items { display: grid; gap: 4px; margin-top: 6px; }
.item { display: flex; gap: 6px 10px; flex-wrap: wrap; align-items: center; font-size: 13px; }
.item .what { min-width: 12em; }
.item button, .choices button { font-size: 12px; padding: 1px 8px; }
.choices { display: inline-flex; gap: 6px; margin-left: 8px; }
button.proposed:not(.chosen) { border-style: dashed; border-color: var(--accent); }
.cannot { color: var(--muted); font-style: italic; }
.badge.decided { margin-left: 8px; }
.badge.words, .copies { background: var(--mark); color: var(--mark-fg); }
.copies { border-radius: 4px; padding: 1px 6px; margin-top: 4px; }
table.sbs { width: 100%; border-collapse: collapse; table-layout: fixed; }
table.sbs th { text-align: left; font-size: 13px; color: var(--muted); padding: 4px 8px; border-bottom: 1px solid var(--line); }
table.sbs td { vertical-align: top; padding: 8px; border-bottom: 1px solid var(--line); }
.group { font-weight: 600; margin-bottom: 4px; }
.slide { border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; margin: 4px 0; }
.line { white-space: pre-wrap; overflow-wrap: anywhere; min-height: 1.45em; }
.macro { display: inline-block; font-size: 12px; background: var(--chip); border-radius: 4px; padding: 0 6px; margin: 0 4px 2px 0; }
mark { background: var(--mark); color: var(--mark-fg); border-radius: 2px; }
.slide.split { border-color: var(--mark); border-bottom-width: 3px; }
mark.break { padding: 0 3px; margin-left: 2px; }
.nbsp { text-decoration: underline dotted; background: rgba(127,127,127,.25); }
.none { color: var(--muted); font-style: italic; }
.views button { border-radius: 999px; }
/* label's display would otherwise outrank the hidden attribute. */
.words-only[hidden], #accept-shown[hidden] { display: none; }
.views button.chosen { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); outline: none; }
.view-note { margin: 4px 0 12px; }
.word-group { margin: 12px 0 4px; font-weight: 600; }
.word-change { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; margin: 2px 0 2px 16px; overflow-wrap: anywhere; }
.word-change .badge, .word-change a { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
.word-change a { font-size: 12px; margin-left: 6px; color: var(--accent); }
/* Taken out struck through, put in underlined: told apart by line as well as colour. */
del { background: var(--del); color: var(--del-fg); text-decoration: line-through; text-decoration-thickness: 2px; }
ins { background: var(--ins); color: var(--ins-fg); text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 3px; }
.badge.large { background: var(--mark); color: var(--mark-fg); }
.empty { padding: 40px; text-align: center; color: var(--muted); }
@media (max-width: 700px) { header { position: static; } .meta { grid-template-columns: 1fr; } main { padding: 8px 16px 40px; } }
`;
