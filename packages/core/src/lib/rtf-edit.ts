// Kept whole: one rule, how an edit to a line becomes a splice of its RTF,
// and the one place the pieces of a splice are joined; split, each half
// would have to know where the other decides delimiters and \ucN.
import type { RtfLine } from "./rtf";
import type { WorkspaceKind } from "./ranges";
import { isParagraphWord } from "./rtf-look";

/**
 * Putting a line back: every change to a text box's RTF, as a splice of the
 * source ranges `rtf.ts` recorded for its visible characters.
 *
 * The reader says where each character came from; this turns a change to a
 * line -- characters cut, the line rewritten, a line added beside it -- into
 * edits of exactly those ranges, and applies them, so everything outside them
 * reaches the file byte for byte. Kept apart from the reader because only the
 * writers call it: `fixes.ts` and `style.ts`, and through `lineSplice` the
 * attribute ranges in `ranges.ts`. The reader never imports it.
 */

/** A stretch of a line's visible text to remove, in the line's own coordinates. */
export interface TextCut {
  start: number;
  /** Exclusive. */
  end: number;
}

/** A stretch of the source document to remove. */
export interface SourceEdit {
  start: number;
  /** Exclusive. */
  end: number;
  /**
   * The new text of an insertion, which is a zero-width edit: content only.
   * Whether a delimiter space has to go before it, or before whatever a
   * removal leaves joined, is {@link applyEdits}' to decide, as it joins them.
   */
  insert?: string;
}

/**
 * Whether RTF starting with `text`, written straight after a control word,
 * would run into it: a letter or a digit would extend the word, a hyphen
 * could become its parameter, and a space would be taken as its delimiter.
 */
function extendsControlWord(text: string): boolean {
  return /^[a-zA-Z0-9 -]/.test(text);
}

/**
 * Whether the source immediately before `index` ends a control word that has
 * not been given its delimiter.
 *
 * The reason this matters is the module's own opening paragraph, in reverse.
 * A control word is terminated by one space that is syntax, so a document
 * reading `\cb2\u212 ? ce nom` shows " ce nom" with a leading space -- the
 * escape separates `\cb2` from the text. Delete the escape and the result is
 * `\cb2 ce nom`, where that same space is now the delimiter and the leading
 * space is gone. Worse, `\qc\u212 ?abc` would become `\qcabc`, an entirely
 * different control word.
 *
 * So where an edit leaves a control word exposed to what would extend it,
 * {@link applyEdits} puts a space between them to delimit it. That space is
 * syntax, never content, and only where the word does not already have one --
 * adding a second would be a leading space of its own.
 */
export function endsWithControlWord(rtf: string, index: number): boolean {
  let i = index - 1;

  let digits = 0;
  while (i >= 0 && rtf[i] >= "0" && rtf[i] <= "9") {
    digits++;
    i--;
  }
  if (digits > 0 && i >= 0 && rtf[i] === "-") i--;

  let letters = 0;
  while (i >= 0 && /[a-zA-Z]/.test(rtf[i])) {
    letters++;
    i--;
  }
  if (letters === 0 || i < 0 || rtf[i] !== "\\") return false;

  // An even run of backslashes means the last is an escaped one -- literal
  // content, not the start of a control word.
  let run = 0;
  while (i - run >= 0 && rtf[i - run] === "\\") run++;
  return run % 2 === 1;
}

/**
 * Map cuts on a line's visible text onto ranges of the source document.
 *
 * Returns null when a cut cannot be expressed -- it would take part of an
 * indivisible unit, such as half of the `\u233 ?` that stands for one "é".
 * The caller's answer to that is to offer no fix rather than a doubtful one:
 * no offsets, no fix.
 */
export function cutsToEdits(
  line: RtfLine,
  cuts: readonly TextCut[]
): SourceEdit[] | null {
  const edits: SourceEdit[] = [];
  // Named for what it does rather than what it is, since `cut` is taken by
  // the loop below.
  const take = (start: number, end: number) => edits.push({ start, end });

  for (const cut of cuts) {
    if (cut.end <= cut.start) continue;
    if (cut.start < 0 || cut.end > line.text.length) return null;

    for (const span of line.spans) {
      const from = Math.max(cut.start, span.textStart);
      const to = Math.min(cut.end, span.textEnd);
      if (to <= from) continue;

      if (span.plain) {
        take(
          span.sourceStart + (from - span.textStart),
          span.sourceStart + (to - span.textStart)
        );
        continue;
      }

      // Indivisible: take all of it, or none of it and give up.
      if (from !== span.textStart || to !== span.textEnd) return null;
      take(span.sourceStart, span.sourceEnd);
    }
  }

  return edits;
}

/**
 * Apply edits to a document, leaving everything else byte for byte.
 *
 * Overlapping and touching ranges are merged rather than rejected: two checks
 * can legitimately want the same characters gone -- a trailing comma and the
 * trailing space behind it -- and that is agreement, not conflict.
 *
 * A zero-width edit is an insertion, and is never merged: its text is new
 * content, which no other edit can stand in for. It lands at its own offset,
 * before any removal starting there, or just after a removal it falls inside.
 *
 * Delimiters are decided here and nowhere else, as the pieces are joined:
 * wherever what has been written so far ends in a control word with no
 * delimiter (see {@link endsWithControlWord}) and the next piece would run
 * into it, one space goes between. Deciding it per edit, against the source,
 * gave two spaces where two edits met -- a removed line's break ending
 * `\cf2`, then new text at the start of the next line -- and a leading space
 * on the line. Untouched source is never joined to anything, so it passes
 * through byte for byte.
 */
export function applyEdits(rtf: string, edits: readonly SourceEdit[]): string {
  const ordered = edits
    .filter((e) => e.end > e.start || (e.end === e.start && e.insert))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (ordered.length === 0) return rtf;

  let out = "";
  const write = (piece: string) => {
    if (out && endsWithControlWord(out, out.length) && extendsControlWord(piece)) out += " ";
    out += piece;
  };
  let cursor = 0;
  /** The removal being widened, not yet written out. */
  let open: SourceEdit | undefined;
  const flush = () => {
    if (!open) return;
    write(rtf.slice(cursor, open.start));
    cursor = open.end;
    open = undefined;
  };

  for (const edit of ordered) {
    if (edit.end === edit.start) {
      flush();
      const at = Math.max(cursor, edit.start);
      write(rtf.slice(cursor, at));
      write(edit.insert!);
      cursor = at;
    } else if (open && edit.start <= open.end) {
      open.end = Math.max(open.end, edit.end);
    } else if (edit.end > cursor) {
      // A removal partly behind the cursor -- inside one already written out,
      // with an insertion between -- takes only what is still ahead of it.
      flush();
      open = { ...edit, start: Math.max(edit.start, cursor) };
    }
  }

  flush();
  write(rtf.slice(cursor));
  return out;
}

/**
 * Remove a whole line: its visible characters and the break that ends it.
 *
 * The line's formatting stays. RTF character and paragraph state carries
 * forward across a break, so a `\cf2\fs60` sitting on a blank line is what
 * colours and sizes every line after it; cutting it along with the line would
 * restyle the rest of the box while the text -- the only thing verification
 * compares -- read exactly as promised. Leaving the instructions also keeps any
 * group the line opens or closes balanced. With the break gone they simply
 * join the start of the next paragraph, which they were going to govern anyway.
 *
 * Returns null for a line nothing terminated -- the last of a document, which
 * has no break to take with it -- and for one whose characters cannot be cut
 * whole. The last line of a box is removed by {@link lastLineEdit} instead.
 */
export function lineEdit(line: RtfLine): SourceEdit[] | null {
  if (line.breakStart === undefined || line.breakEnd === undefined) return null;
  const text = cutsToEdits(line, [{ start: 0, end: line.text.length }]);
  if (text === null) return null;
  return [...text, { start: line.breakStart, end: line.breakEnd }];
}

/** Breaks that end a line but not its paragraph, whose settings run on across them. */
const SOFT_BREAK = /^\\(?:line|page|column)(?![a-zA-Z])/;

/**
 * Remove the last line of a box: the break before it, the one that ends the
 * line above, and everything on it up to where its content ends, or to the
 * end of its own break where one ends the box -- its paragraph's formatting
 * as well as its text.
 *
 * Unlike {@link lineEdit}, the formatting goes too. With the break gone, the
 * line above's paragraph runs on to the end of the document, and RTF applies
 * a paragraph's settings as they stand where it ends: a `\pard\qr` left
 * behind would right-align the line above, and ProPresenter restates every
 * paragraph's settings after its break. Nothing follows the last line, so
 * nothing else was governed by what it set.
 *
 * Every brace in that stretch that pairs with one inside it goes with it;
 * one that pairs with a brace outside it -- closing a group the line above
 * opened, or opening one closed after the text -- stays, so the groups stay
 * balanced.
 *
 * A box ending in a break is no exception: {@link lineEdit} would take the
 * break after the text and leave the formatting before it, which with
 * nothing after it reads as an empty line of its own.
 *
 * After a soft break -- `\line`, which ends a line but not its paragraph --
 * the formatting stays and only the break and the text go. The last line is
 * then the same paragraph as the line above, so a `\qr` on it right-aligns
 * that line too, and taking it away would move a line that stays.
 *
 * Returns null for a box of one line, which has no break before it, and for
 * a last line whose characters cannot be cut whole.
 */
export function lastLineEdit(rtf: string, lines: readonly RtfLine[]): SourceEdit[] | null {
  const line = lines.at(-1);
  const above = lines.at(-2);
  if (!line || above?.breakStart === undefined) return null;
  if (SOFT_BREAK.test(rtf.slice(above.breakStart, above.breakEnd))) {
    const text = cutsToEdits(line, [{ start: 0, end: line.text.length }]);
    return text && [{ start: above.breakStart, end: above.breakEnd! }, ...text];
  }

  const start = above.breakStart;
  const end = line.breakEnd ?? line.contentEnd;
  const kept: number[] = [];
  const opened: number[] = [];
  for (let i = start; i < end; i++) {
    // An escaped brace is text, and whatever follows a backslash is never a
    // group's brace.
    if (rtf[i] === "\\") i++;
    else if (rtf[i] === "{") opened.push(i);
    else if (rtf[i] === "}" && opened.pop() === undefined) kept.push(i);
  }
  kept.push(...opened);

  const edits: SourceEdit[] = [];
  let from = start;
  for (const brace of [...kept, end]) {
    if (brace > from) edits.push({ start: from, end: brace });
    from = brace + 1;
  }
  return edits;
}

/**
 * Whether a UTF-16 code unit is a control character other than a tab, or a
 * line break by Unicode's own count -- next line, line and paragraph
 * separator -- which cannot sit on one line of a slide.
 */
function isLineControl(code: number): boolean {
  return (code < 0x20 && code !== 0x09) || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029;
}

/** Whether text holds a line break or another control character, so it cannot sit on one line. */
export function hasLineControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (isLineControl(text.charCodeAt(i))) return true;
  return false;
}

/**
 * Plain text as RTF a slide will read back exactly, or null for text that
 * cannot sit on one line: a line break, or any other control character.
 *
 * Written the way ProPresenter writes: ASCII as itself, everything above it as
 * a `\uN` escape, never a raw byte, since the payload is read as latin-1 and a
 * raw "é" would be a different character to another reader. The three
 * characters RTF reserves are escaped, and a tab is `\tab`.
 *
 * Every control word ends with its delimiter space, whatever follows it --
 * the text after an insertion is the document's, not this function's, and a
 * `\tab` meeting a letter would be a different control word.
 *
 * @param skip The `\ucN` in force where this goes, as the reader recorded it.
 */
export function encodeRtfText(text: string, skip: number): string | null {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === "\\" || ch === "{" || ch === "}") out += "\\" + ch;
    else if (ch === "\t") out += "\\tab ";
    else if (isLineControl(code)) return null;
    else if (code < 0x7f) out += ch;
    // UTF-16 code units, so a character past the BMP is a surrogate pair of
    // escapes, which is how RTF spells one; signed, since \u takes a 16-bit
    // signed number.
    else out += `\\u${code > 0x7fff ? code - 0x10000 : code} ` + "?".repeat(skip);
  }
  return out;
}

/** A place in the source to write text, and the `\ucN` in force there. */
interface Point {
  at: number;
  uc: number;
}

/** Where text typed at `at` on a line goes in the source, keeping the formatting of the character before it. */
function insertionPoint(line: RtfLine, at: number): Point {
  if (at > 0) {
    const span = line.spans.find((s) => s.textStart < at && at <= s.textEnd)!;
    return { at: span.plain ? span.sourceStart + (at - span.textStart) : span.sourceEnd, uc: span.uc };
  }
  if (line.spans.length > 0) return { at: line.spans[0].sourceStart, uc: line.spans[0].uc };
  if (line.breakStart !== undefined) return { at: line.breakStart, uc: line.breakUc! };
  // The empty last line of a document, typically a theme's placeholder box:
  // where its content ends, inside the group its formatting is in, which is
  // not always before the document's last brace.
  return lineEnd(line);
}

/** Where the content of a line nothing terminated ends. */
function lineEnd(line: RtfLine): Point {
  return { at: line.contentEnd, uc: line.contentUc };
}

/**
 * Plain text as RTF to write at `point`, or null where it cannot be: text
 * that will not sit on one line, or a `\ucN` no real writer uses -- negative,
 * or large enough to make the fallback run a denial of service.
 */
function encodeAt(point: Point, text: string): string | null {
  if (point.uc < 0 || point.uc > 8) return null;
  return encodeRtfText(text, point.uc);
}

/**
 * The one splice that turns `before` into `after`, in the line's characters:
 * `before.slice(start, end)` is replaced by `inserted`. Only what differs is
 * in it -- the characters the two share at either end are not -- and it
 * never stops between the halves of a surrogate pair. `replaceLineText`
 * makes its RTF edit from exactly this, so the attribute ranges of a
 * ProPresenter 22 box are moved through the same splice the text is.
 */
export function lineSplice(before: string, after: string): { start: number; end: number; inserted: string } {
  // Never stop between the halves of a surrogate pair. Each half is its own
  // escape, so the RTF would still read back, but the attribute ranges are
  // moved through this same splice, and a range ending at such a boundary
  // would cover half a character. Each boundary sits in both strings, so it
  // moves when it falls inside a pair in either -- and only then: a lone half
  // next to it is a character of its own, and stepping over one can carry the
  // boundary into the pair beside it. Neither step can land inside another
  // pair, since the unit it steps over is in both strings, a high half at the
  // start and a low half at the end.
  const pairAt = (s: string, i: number) =>
    i > 0 && (s.charCodeAt(i - 1) & 0xfc00) === 0xd800 && (s.charCodeAt(i) & 0xfc00) === 0xdc00;
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  // Before the tail is trimmed, so that the tail can take the whole of what
  // the two share at the end: "a😀b" to "a😁😀b" adds just the "😁".
  if (pairAt(before, start) || pairAt(after, start)) start--;
  let tail = 0;
  while (
    tail < before.length - start &&
    tail < after.length - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }
  if (tail > 0 && (pairAt(before, before.length - tail) || pairAt(after, after.length - tail))) tail--;
  return { start, end: before.length - tail, inserted: after.slice(start, after.length - tail) };
}

/**
 * Splice that makes a line read `after`, or null when that cannot be done.
 *
 * Only what differs is touched: the characters the two share at either end
 * are left where they are, so "Amazing grace" to "Amazing Grace" replaces one
 * letter, and a bold word elsewhere on the line stays bold because its
 * formatting is never in the splice. New text takes the formatting in force
 * where it goes -- the character it replaces, or the one before it -- which
 * is what typing at that point in ProPresenter would do.
 *
 * Null for text with a line break or a control character in it, and for a
 * payload that is not an RTF document, which has nowhere to put new text. The
 * common-ends trim never stops inside a surrogate pair; see {@link lineSplice}.
 *
 * Each edit is right on its own; whether a set of them reads back as asked
 * once composed -- a removed line's break meeting new text on the next, say --
 * is for the caller to check by reading the result, as `planLineEdits` does.
 */
export function replaceLineText(rtf: string, line: RtfLine, after: string): SourceEdit[] | null {
  if (!rtf.startsWith("{\\rtf")) return null;
  const { start, end: cutEnd, inserted } = lineSplice(line.text, after);
  if (start === cutEnd && inserted === "") return [];

  const edits = start < cutEnd ? cutsToEdits(line, [{ start, end: cutEnd }]) : [];
  if (edits === null) return null;
  if (inserted === "") return edits;

  // The new text goes where the removal begins, under the \ucN of the first
  // character it replaces, or where it would be typed.
  const replaced = edits.length > 0 && line.spans.find((s) => s.textStart <= start && start < s.textEnd);
  const point = replaced ? { at: edits[0].start, uc: replaced.uc } : insertionPoint(line, start);
  const encoded = encodeAt(point, inserted);
  if (encoded === null) return null;
  return [{ start: point.at, end: point.at, insert: encoded }, ...edits];
}

/** Which side of an existing line a new line goes. */
export type InsertSide = "before" | "after";

/**
 * A break spelled to stand anywhere: a control word with its delimiter
 * space, a control symbol as it is, since a space after a control symbol
 * is text.
 */
function breakSource(rtf: string, line: RtfLine | undefined): string | undefined {
  if (line?.breakStart === undefined) return undefined;
  const source = rtf.slice(line.breakStart, line.breakEnd);
  const word = /^\\[a-zA-Z]+(-?\d+)?/.exec(source);
  return word ? `${word[0]} ` : source;
}

/** The control words in a stretch of RTF, a backslash and what follows it read as a pair. */
function controlWords(source: string): string[] {
  return [...source.matchAll(/\\([a-zA-Z]+)|\\[^a-zA-Z]/g)].flatMap((m) => (m[1] ? [m[1]] : []));
}

/**
 * Whether a break written at `at`, rather than at `end` where the paragraph
 * ends now, would end it under other paragraph settings: a paragraph word
 * between the two (`one\qr \par`), or a group closed between them that set
 * one before `at` (`{\qr one}\par`), whose setting the new break would end
 * the paragraph inside. Words in a group the stretch opens and closes are
 * counted too, which can only refuse more.
 */
function movesParagraphSettings(rtf: string, at: number, end: number): boolean {
  if (controlWords(rtf.slice(at, end)).some(isParagraphWord)) return true;
  // The groups open at `at`, by where each opened.
  const open: number[] = [];
  for (let i = 0; i < at; i++) {
    if (rtf[i] === "\\") i++;
    else if (rtf[i] === "{") open.push(i);
    else if (rtf[i] === "}") open.pop();
  }
  // How many of them the stretch closes.
  let depth = 0;
  let closed = 0;
  for (let i = at; i < end; i++) {
    if (rtf[i] === "\\") i++;
    else if (rtf[i] === "{") depth++;
    else if (rtf[i] === "}" && --depth < 0) {
      closed++;
      depth = 0;
    }
  }
  if (closed === 0) return false;
  const from = open[open.length - closed] ?? 0;
  return controlWords(rtf.slice(from, at)).some(isParagraphWord);
}

/**
 * Splice that adds a new line beside `lines[index]`, reading `text`, or null
 * when that cannot be done.
 *
 * The new line is the old one's formatting with new text, and is made
 * without touching a character of any line already there:
 *
 * - **After** a line, it goes right after that line's last character, as a
 *   break of the kind the line ends in followed by the text: `one\par two`
 *   becomes `one\par new\par two`, and `{\b one}` becomes `{\b one\par
 *   new}`. So the new line reads in the state that character is in, as both
 *   ProPresenters type it (#84), even where the line's formatting is
 *   switched off before its break (`one\b0 \par`), and the old break now
 *   ends the new line, so the line after it starts in exactly the state it
 *   did. An empty line, which has no character, gives the state of its
 *   break, or, as the last line, of where its content ends, inside the group
 *   it is in, as Return pressed there would. Null where a paragraph setting
 *   sits between that character and the break (`one\qr \par`, as removing
 *   a last line after a soft break leaves it), or a group closed between
 *   them set one (`{\qr one}\par`): the line takes its settings from where
 *   its paragraph ends, and the new break would end it under others.
 * - **Before** a line, it goes where text typed at that line's start would,
 *   after its formatting, as the text followed by a break: the state the old
 *   line starts in, as ProPresenter 20.0.1 types it. Before an empty last
 *   line it goes before that line's formatting instead, which is all that
 *   keeps it a line.
 * - **Before** a line of a ProPresenter 22 database (`kind`), but the
 *   first, it goes at the break before that line, where the break starts:
 *   the state that break is in, not the line above's last character.
 *   ProPresenter 22 types a line added there in the break's formatting, not
 *   the line's (#84), and the attribute ranges
 *   move by the same rule (`moveRanges()` in `ranges.ts`), so the new line
 *   never comes out with one and not the other.
 *
 * The break is the one already between the two lines the new one goes
 * between, or failing that any break in the box, or `\par` in a box that
 * has none, which is what ProPresenter writes. Every break in a real
 * workspace of 8,079 boxes is `\par` or a backslash and a newline, and no
 * box mixes the two.
 *
 * Several lines at one place are several of these at one offset, which
 * `applyEdits` writes in the order given, so any of them can be left out
 * and the rest still read in order. Null for text that is empty or will not
 * sit on one line, a payload that is not an RTF document, and a `\ucN` no
 * writer uses.
 *
 * As with {@link replaceLineText}, whether a set of edits reads back once
 * composed is for the caller to check by reading the result.
 */
export function insertLineEdit(
  rtf: string,
  lines: readonly RtfLine[],
  index: number,
  side: InsertSide,
  text: string,
  kind: WorkspaceKind = "folder"
): SourceEdit | null {
  if (!rtf.startsWith("{\\rtf") || !lines[index] || text === "") return null;
  // ProPresenter 22 types it in the break's formatting: there, after the line above.
  const atBreak = kind === "database" && side === "before" && index > 0;
  const at = atBreak ? index - 1 : index;
  const after = atBreak || side === "after";
  const line = lines[at];
  const brk =
    breakSource(rtf, after ? line : lines[at - 1]) ?? breakSource(rtf, lines.find((l) => l.breakStart !== undefined)) ?? "\\par ";

  let point: Point;
  if (!after) {
    // An empty last line is a line only because something follows the break
    // before it; text added after its formatting would take that away, and
    // it would read as no line at all. So before its formatting, where the
    // line before it ended. An empty box has no line before to go after.
    const trailing = at > 0 && line.spans.length === 0 && line.breakStart === undefined;
    point = trailing ? { at: line.sourceStart, uc: lines[at - 1].breakUc! } : insertionPoint(line, 0);
  } else if (!atBreak && line.spans.length > 0) {
    point = insertionPoint(line, line.spans[line.spans.length - 1].textEnd);
    // RTF gives a paragraph the settings that stand where it ends: a `\qr`
    // between the last character and the break right-aligns the line, and
    // with the new break before it would right-align the new line instead.
    if (movesParagraphSettings(rtf, point.at, line.breakStart ?? line.contentEnd)) return null;
  } else if (line.breakStart !== undefined) point = { at: line.breakStart, uc: line.breakUc! };
  // After an empty last line, where its content ends: as if Return were pressed there.
  else point = lineEnd(line);

  const encoded = encodeAt(point, text);
  if (encoded === null) return null;
  // Starting with a backslash, the break needs nothing before it; ending
  // with one, it is followed by whatever was there before, and `applyEdits`
  // delimits the two where they need it.
  const insert = after ? brk + encoded : encoded + brk;
  return { start: point.at, end: point.at, insert };
}
