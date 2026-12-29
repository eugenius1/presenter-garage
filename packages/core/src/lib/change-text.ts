import type { ChangesShown, ShownChange, ShownSlide } from "./change-view";
import { LINE_MARK, saidAsText, type ChangeWords } from "./change-words";
import { shownGroupName } from "./slide-context";

/**
 * A plan's changes as plain text, for wherever a person reads them with no
 * page to draw on: the MCP server's confirmation form, and a command line.
 * Each change gets a title for its tick box and a description, its
 * summary then its details, and under
 * the first change of each run of slides, the slides around it, one slide
 * to a line, each change marked where it falls. A client can show those
 * lines as one, as the Claude desktop app does under a tick box, so each
 * starts with a bullet and nothing is told by a line break alone. The marks are ones lyrics
 * do not use: French sets its quotes in « », and a line can hold a slash,
 * or read "(blank)". Only the marks a request uses are explained, so a
 * plan that changes a line or two is not read a legend for everything.
 */

/** A mark plain text can use, each explained only where it is used. */
export type Mark = "line" | "box" | "blank" | "changed" | "added" | "head" | "macroAdded" | "note" | "holds" | "diff" | "space";

const BOX_MARK = "‖";
const BLANK_MARK = "∅";
const SPACE_MARK = "·";

/** Whether a change's words mark a space (`visibleWhitespace()`), for `marksExplained()`. */
export const marksSpace = (text: string): boolean => text.includes(SPACE_MARK);

/** One file of a plan, as the text is drawn from it. */
export interface TextFile {
  name: string;
  changes: readonly ShownChange[];
  shown: ChangesShown;
}

/**
 * Every change of `file` as a title and a description, keyed by its number;
 * each mark drawn is added to `used`.
 */
export function changesAsText(words: ChangeWords, file: TextFile, used: Set<Mark>): Map<number, { title: string; description: string }> {
  const { f, t } = words;
  const c = t.change;
  const byN = new Map(file.changes.map((change) => [change.n, change]));
  const under = new Map<number, string[]>();
  const add = (n: number, text: string) => under.set(n, [...(under.get(n) ?? []), text]);
  // A ">" column only where a slide is there only to read: with no slide around a change, every slide holds one.
  const marked = file.shown.runs.some((run) => run.some((slide) => !slide.holds));
  if (marked) used.add("holds");

  for (const run of file.shown.runs) {
    const ns = [...new Set(run.flatMap((slide) => [...slide.entries.flatMap((e) => ("n" in e ? [e.n] : [])), ...slide.marks.map((m) => m.n)]))].sort((a, b) => a - b);
    if (ns.length === 0) continue;
    const [from, to] = [run[0].slideIndex + 1, run.at(-1)!.slideIndex + 1];
    const span = from === to ? f(c.span, { n: from }) : f(c.spans, { from, to });
    add(ns[0], `${span}:\n${run.map((slide) => `• ${slideText(words, slide, byN, marked, used)}`).join("\n")}`);
    for (const n of ns.slice(1)) add(n, f(c.shownUnder, { span, n: ns[0] }));
  }

  const out = new Map<number, { title: string; description: string }>();
  for (const change of file.changes) {
    const where = change.kind === "line" ? words.lineWhere(change) : words.changeWhere(change);
    // Summary first, then any details, each on a line: nothing here can be opened, so nothing is folded away.
    const diff = change.kind === "line" ? words.lineDiffSaid(change) : undefined;
    if (diff !== undefined) used.add("diff");
    const said = change.kind === "line" ? words.lineSaid(change, diff) : saidAsText(words.describeChange(change));
    const slides = under.get(change.n) ?? [];
    // Ended as a sentence before the slides, which a client can run on from it; not a list of details, whose items end in none.
    const first = slides.length > 0 && !said.includes("\n") && !/[.!?…]$/.test(said) ? `${said}.` : said;
    out.set(change.n, { title: `${change.n}. ${file.name} (${where})`, description: [first, ...slides].join("\n\n") });
    // A space marked in a change's own words, not in the slides under it, which are shown as they read.
    if (marksSpace(said)) used.add("space");
  }
  // The marks that carry no number, found where they were drawn: in a slide's lines and in the change's own words.
  const all = [...out.values()].map((each) => each.description).join("\n");
  if (all.includes(LINE_MARK)) used.add("line");
  if (all.includes(BOX_MARK)) used.add("box");
  if (all.includes(BLANK_MARK)) used.add("blank");
  return out;
}

/** The marks used, explained in one sentence, or nothing. */
export function marksExplained(words: ChangeWords, used: ReadonlySet<Mark>): string {
  const c = words.t.change;
  const order: [Mark, string][] = [
    ["line", c.markLine],
    ["box", c.markBox],
    ["blank", c.markBlank],
    ["changed", c.markChanged],
    ["added", c.markAdded],
    ["head", c.markHead],
    ["macroAdded", c.markMacroAdded],
    ["note", c.markNote],
    ["holds", c.markHolds],
    ["diff", c.markDiff],
    ["space", c.markSpace],
  ];
  const said = order.filter(([mark]) => used.has(mark)).map(([, text]) => text);
  return [...(said.length ? [c.marks] : []), ...said.map((mark) => `• ${mark}`)].join("\n");
}

/** One slide on one line: number, group and macros, then its lines, each change on it marked where it falls. */
function slideText(words: ChangeWords, slide: ShownSlide, byN: ReadonlyMap<number, ShownChange>, marked: boolean, used: Set<Mark>): string {
  const { f, t } = words;
  const c = t.change;
  const mark = (n: number, text: string, kind: Mark) => {
    used.add(kind);
    return `⟦${n}: ${text}⟧`;
  };
  const shown = (text: string) => (text === "" ? BLANK_MARK : text);

  const boxes: string[][] = [];
  let box: number | undefined;
  for (const entry of slide.entries) {
    const change = "n" in entry ? byN.get(entry.n) : undefined;
    // A structural change stands at the top of its slide's entries; its marks say it on the heading.
    if ("n" in entry && change?.kind !== "line") continue;
    const at = "n" in entry ? (change as Extract<ShownChange, { kind: "line" }>).boxIndex : entry.boxIndex;
    if (at !== box) boxes.push([]);
    box = at;
    const text =
      "text" in entry
        ? shown(entry.text)
        : change!.kind === "line" && change!.insert
          ? mark(entry.n, c.added, "added")
          : mark(entry.n, shown((change as Extract<ShownChange, { kind: "line" }>).before), "changed");
    boxes.at(-1)!.push(text);
  }

  let group = shownGroupName(slide.group ?? "");
  const macros = words.macroNames(slide.macros);
  const notes: string[] = [];
  for (const m of slide.marks) {
    switch (m.kind) {
      case "group":
        group = mark(m.n, group, "head");
        break;
      case "macro":
        if (macros[m.index] !== undefined) macros[m.index] = mark(m.n, macros[m.index], "head");
        break;
      case "macroAdded":
        macros.push(mark(m.n, `+ ${m.name}`, "macroAdded"));
        break;
      case "moves":
        notes.push(mark(m.n, f(c.moves, { group: words.q(m.group) }), "note"));
        break;
      case "copied":
        notes.push(mark(m.n, c.copied, "note"));
        break;
      case "removed":
        notes.push(mark(m.n, c.removed, "note"));
        break;
      case "restyled":
        notes.push(mark(m.n, f(c.restyled, { style: words.q(m.style) }), "note"));
        break;
      case "groupDropped":
        notes.push(mark(m.n, c.itsGroupDropped, "note"));
        break;
      case "lands": {
        const what =
          m.what.kind === "new"
            ? f(c.newHere, { lines: m.what.lines.join(` ${LINE_MARK} `) })
            : f(m.what.kind === "moved" ? c.movedHere : c.copyHere, { n: m.what.slideIndex + 1 });
        const said = m.side === "before" ? f(c.landsBefore, { what }) : m.side === "after" ? f(c.landsAfter, { what }) : f(c.landsEnd, { what, group: words.q(m.group) });
        notes.push(mark(m.n, said, "note"));
        break;
      }
      default: {
        // A new kind of mark is a type error here, never a slide shown as if nothing touched it.
        const unsaid: never = m;
        throw new Error(`No text for mark ${JSON.stringify(unsaid)}`);
      }
    }
  }
  const head = `${marked && slide.holds ? "> " : ""}${slide.slideIndex + 1} [${group}]${macros.length ? ` (${macros.join(", ")})` : ""}`;
  const body = boxes.length ? boxes.map((lines) => lines.join(` ${LINE_MARK} `)).join(` ${BOX_MARK} `) : BLANK_MARK;
  return `${head}${notes.length ? ` ${notes.join(" ")}` : ""}: ${body}`;
}
