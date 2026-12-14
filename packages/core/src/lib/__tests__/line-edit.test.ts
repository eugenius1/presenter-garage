import { beforeAll, describe, expect, it } from "vitest";
import { applyFixes, EditError, FixError, planLineEdits, type LineChange } from "../fixes";
import { decodePresentation, readPresentation } from "../presentation";
import { extractLines } from "../rtf";
import {
  applyEdits,
  encodeRtfText,
  insertLineEdit,
  lastLineEdit,
  lineEdit,
  lineSplice,
  replaceLineText,
  type InsertSide,
  type SourceEdit,
} from "../rtf-edit";
import { hasRealLibrary, libraryFiles, readWorkspaceFile } from "./corpus";
import { insidePair, rtfWithHeader as rtf, syntheticTextPresentation, textLines } from "./synthetic";

/**
 * Writing new text into a line, rather than only cutting characters out.
 *
 * The same contract as the deletion gate in `rtf-splice.test.ts`: the edited
 * line reads exactly what was asked for, and no other line reads any
 * differently. Checked exhaustively over hand-written documents built to hit
 * every trap the deletion side has met, and over every line of a real workspace
 * where there is one.
 */


/** Make one line read `after` and return every line's text. */
function edit(source: string, lineIndex: number, after: string): string[] {
  const line = extractLines(source)[lineIndex];
  const edits = replaceLineText(source, line, after);
  expect(edits, JSON.stringify(after)).not.toBeNull();
  return extractLines(applyEdits(source, edits!)).map((l) => l.text);
}

/** Every line as it was, with one replaced. */
function expected(source: string, lineIndex: number, after: string): string[] {
  const lines = extractLines(source).map((l) => l.text);
  lines[lineIndex] = after;
  return lines;
}

/**
 * Documents chosen for the traps: an escape right after a control word with no
 * delimiter, a fallback count other than one, a nested formatting group, a
 * blank line of formatting, a literal brace and backslash, a code point past
 * the BMP written as a surrogate pair, and a placeholder with no text at all.
 */
const TRICKY = [
  rtf("\\cb3 Que ton nom\\par\\pard\\cb3 pour toujours"),
  rtf("\\cb2\\u212 ? ce nom\\par\\pard\\qc\\u212 ?abc"),
  rtf("\\cb3 caf\\u233 ? cr\\u232 ?me", "\\uc0"),
  rtf("\\cb3 deux \\u233 ??x", "\\uc2"),
  rtf("\\cb3 a {\\b bold} word\\par\\pard\\li0\\qc\\fs200\\par\\pard\\cb3 Below"),
  rtf("\\cb3 \\{brace\\} and \\\\ slash\\tab end"),
  rtf("\\cb3 joy \\u-10179 ?\\u-8704 ? here"),
  // A lone high half straight before a pair, and a lone low half after one.
  rtf("\\cb3 \\u-10240 ?\\u-10179 ?\\u-8704 ?\\u-10179 ?\\u-8704 ?\\u-9216 ?x"),
  rtf("\\cb3"),
  rtf("\\cb3 one\\line two\\line\\line four"),
  // A hyphen straight after a bare control word, which a break written
  // before it could take as its parameter.
  rtf("\\cb2-5 degrees"),
  // A control-symbol break, after which a space would be text.
  rtf("\\cb3 a\\\n\\cb2\\u201 ?ternel"),
];

/** What gets typed: plain, accented, reserved by RTF, a tab, a digit, past the BMP. */
const INSERTS = ["x", "é", "{", "}", "\\", "\t", "5", " ", "😀", "-1", "Ω ok"];

describe("applying edits", () => {
  it("never writes out again what a removal already took, with an insertion inside it", () => {
    const edits = [
      { start: 1, end: 6 },
      { start: 3, end: 3, insert: "X" },
      { start: 4, end: 5 },
    ];
    expect(applyEdits("abcdefg", edits)).toBe("aXg");
  });

  /** Remove the first `piece` of `source`. */
  const without = (source: string, piece: string) => {
    const start = source.indexOf(piece);
    return applyEdits(source, [{ start, end: start + piece.length }]);
  };

  it("delimits a control word wherever a join leaves one bare before what would extend it", () => {
    // A removal leaving `\qc` against a letter, against a space, against a
    // hyphen, and an insertion of text after a bare word: one space each.
    expect(without("\\qc\\u212 ?abc", "\\u212 ?")).toBe("\\qc abc");
    expect(without("\\cb2\\u212 ? ce", "\\u212 ?")).toBe("\\cb2  ce");
    expect(without("\\cb2\\u212 ?-5", "\\u212 ?")).toBe("\\cb2 -5");
    expect(applyEdits("\\cb2\\u212 ?", [{ start: 4, end: 4, insert: "x" }])).toBe("\\cb2 x\\u212 ?");
  });

  it("adds nothing where nothing would extend the word, or the word has its delimiter", () => {
    expect(without("\\cb2\\u212 ?\\par", "\\u212 ?")).toBe("\\cb2\\par");
    expect(without("\\cb2\\u212 ?;", "\\u212 ?")).toBe("\\cb2;");
    expect(applyEdits("\\cb2 a", [{ start: 5, end: 5, insert: "x" }])).toBe("\\cb2 xa");
    // An escaped backslash before letters is text, not a control word.
    expect(without("\\\\abc", "b")).toBe("\\\\ac");
  });

  it("puts one delimiter where two edits meet, however many of them would want one", () => {
    // The break removed with a line ends `\cf2`; the new text written at the
    // start of the next line follows it. One space between, not two.
    const source = "{\\rtf1 \\cf0 abc\\cf2\\par\\u233 ?xyz}";
    const lines = extractLines(source);
    const edits = [...lineEdit(lines[0])!, ...replaceLineText(source, lines[1], "Néxyz")!];
    expect(edits.every((e) => e.insert === undefined || !e.insert.startsWith(" "))).toBe(true);
    const fixed = applyEdits(source, edits);
    expect(fixed).toBe("{\\rtf1 \\cf0 \\cf2 N\\u233 ?xyz}");
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["Néxyz"]);
  });
});

describe("encoding plain text", () => {
  it("escapes what RTF reserves and spells a tab as a control word", () => {
    expect(encodeRtfText("a{b}c\\d\te", 1)).toBe("a\\{b\\}c\\\\d\\tab e");
  });

  it("writes everything above ASCII as \\u escapes, with the fallbacks in force", () => {
    expect(encodeRtfText("é", 1)).toBe("\\u233 ?");
    expect(encodeRtfText("é", 0)).toBe("\\u233 ");
    expect(encodeRtfText("é", 2)).toBe("\\u233 ??");
  });

  it("writes a character past the BMP as a signed surrogate pair", () => {
    expect(encodeRtfText("😀", 1)).toBe("\\u-10179 ?\\u-8704 ?");
  });

  it("refuses a line break or any other control character", () => {
    expect(encodeRtfText("two\nlines", 1)).toBeNull();
    expect(encodeRtfText("bell\u0007", 1)).toBeNull();
  });
});

describe("the \\uc in force", () => {
  it("is written as the reader recorded it, wherever the text goes", () => {
    // Under \uc2, inside a group setting \uc0, after it, and on a line of its
    // own: each inserted "é" carries exactly as many fallbacks as are in force.
    const source = "{\\rtf1\\uc2 a{\\uc0 b}c\\par{\\uc0 }\\par d}";
    const typed = (lineIndex: number, after: string) => {
      const line = extractLines(source)[lineIndex];
      return applyEdits(source, replaceLineText(source, line, after)!);
    };
    expect(typed(0, "éabc")).toContain("\\uc2 \\u233 ??a");
    expect(typed(0, "abéc")).toContain("{\\uc0 b\\u233 }");
    expect(typed(0, "abcé")).toContain("c\\u233 ??\\par");
    expect(typed(1, "é")).toContain("{\\uc0 }\\u233 ??\\par");
    expect(typed(2, "dé")).toContain("d\\u233 ??}");
    for (const [i, after] of [[0, "éabc"], [0, "abéc"], [1, "é"], [2, "dé"]] as const) {
      expect(extractLines(typed(i, after))[i].text).toBe(after);
    }
  });

  it("is not fooled by an escaped brace", () => {
    const source = "{\\rtf1\\uc2 \\{ a}";
    const fixed = applyEdits(source, replaceLineText(source, extractLines(source)[0], "{ aé")!);
    expect(fixed).toBe("{\\rtf1\\uc2 \\{ a\\u233 ??}");
  });
});

describe("the splice a line's change is", () => {
  it("keeps a pair whole after a lone high half, rather than stepping into it", () => {
    // The shared tail is the whole pair; stepping back over the lone half
    // before it put the end between the pair's halves.
    expect(lineSplice("\uD800😀", "A😀")).toEqual({ start: 0, end: 1, inserted: "A" });
  });

  it("starts after a lone high half, which is a character of its own", () => {
    expect(lineSplice("\uD83DA", "\uD83DB")).toEqual({ start: 1, end: 2, inserted: "B" });
  });

  it("takes a pair whole when only one of its halves changes", () => {
    expect(lineSplice("😀x", "😁x")).toEqual({ start: 0, end: 2, inserted: "😁" });
    expect(lineSplice("😀", "🈀")).toEqual({ start: 0, end: 2, inserted: "🈀" });
  });

  it("adds just the new character before a pair the two share at the end", () => {
    // The start steps back before the tail is trimmed, so the tail can take
    // the whole shared pair; a range over the old "😀" is then not widened.
    expect(lineSplice("a😀b", "a😁😀b")).toEqual({ start: 1, end: 1, inserted: "😁" });
  });

  it("takes a pair whole when it is a pair only in the new text", () => {
    expect(lineSplice("\uD83DA", "😀")).toEqual({ start: 0, end: 2, inserted: "😀" });
    expect(lineSplice("X\uDE00", "😀")).toEqual({ start: 0, end: 2, inserted: "😀" });
  });

  it("makes the change and never stops inside a pair, for every short mix of halves", () => {
    const units = ["a", "\uD83D", "\uDE00", "\uD800", "\uDC00"];
    const texts = [""];
    for (let size = 1; size <= 3; size++) {
      for (const text of texts.filter((t) => t.length === size - 1)) texts.push(...units.map((u) => text + u));
    }
    const failures: string[] = [];
    for (const before of texts) {
      for (const after of texts) {
        const { start, end, inserted } = lineSplice(before, after);
        const afterEnd = start + inserted.length;
        if (
          start > end ||
          before.slice(0, start) + inserted + before.slice(end) !== after ||
          insidePair(before, start) || insidePair(after, start) ||
          insidePair(before, end) || insidePair(after, afterEnd)
        ) {
          failures.push(`${JSON.stringify(before)} → ${JSON.stringify(after)}: ${JSON.stringify({ start, end, inserted })}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("replacing a line's text", () => {
  it("touches only what differs, so formatting elsewhere on the line stays", () => {
    const source = rtf("\\cb3 a {\\b bold} word");
    const line = extractLines(source)[0];
    const fixed = applyEdits(source, replaceLineText(source, line, "a bold Word")!);
    expect(fixed).toContain("{\\b bold} Word");
    expect(extractLines(fixed)[0].text).toBe("a bold Word");
  });

  it("delimits a control word the new text would otherwise run into", () => {
    // `\cb2\u212 ?` shows "Ô"; replacing it with "x" must not leave `\cb2x`.
    const source = rtf("\\cb2\\u212 ? ce nom");
    expect(edit(source, 0, "x ce nom")).toEqual(["x ce nom"]);
  });

  it("fills an empty placeholder box inside the document, not after it", () => {
    const source = rtf("\\cb3");
    const fixed = applyEdits(source, replaceLineText(source, extractLines(source)[0], "Hello")!);
    expect(fixed.endsWith("Hello}")).toBe(true);
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["Hello"]);
  });

  it("fills a placeholder whose formatting sits in a trailing group inside that group", () => {
    // `\cf2{\b }}`: the document's last brace is not the one that closes it
    // for the text. Written after `{\b }`, the text would not be bold.
    const source = rtf("\\cf2{\\b }");
    const fixed = applyEdits(source, replaceLineText(source, extractLines(source)[0], "Hello")!);
    expect(fixed.endsWith("\\cf2{\\b Hello}}")).toBe(true);
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["Hello"]);
    // And under the \uc that group sets, not the one outside it.
    const uc = rtf("\\cf2{\\uc0\\b }", "\\uc2");
    expect(applyEdits(uc, replaceLineText(uc, extractLines(uc)[0], "é")!).endsWith("{\\uc0\\b \\u233 }}")).toBe(true);
  });

  it("fills a box with nothing but its header after the header's tables", () => {
    const source = "{\\rtf1\\ansi{\\fonttbl\\f0\\fnil ArialMT;}\n{\\*\\expandedcolortbl;;}\n}";
    const fixed = applyEdits(source, replaceLineText(source, extractLines(source)[0], "Hello")!);
    expect(fixed).toBe("{\\rtf1\\ansi{\\fonttbl\\f0\\fnil ArialMT;}\n{\\*\\expandedcolortbl;;}Hello\n}");
  });

  it("writes into a blank line between two others", () => {
    const source = rtf("\\cb3 Above\\par\\pard\\li0\\qc\\fs200\\par\\pard\\cb3 Below");
    expect(edit(source, 1, "Middle")).toEqual(["Above", "Middle", "Below"]);
  });

  it("refuses a document whose \\uc no writer would use, rather than writing a vast fallback", () => {
    const source = rtf("\\cb3 x", "\\uc100000000");
    expect(replaceLineText(source, extractLines(source)[0], "é")).toBeNull();
  });

  it("asks for nothing when the line already reads that", () => {
    const source = rtf("\\cb3 same");
    expect(replaceLineText(source, extractLines(source)[0], "same")).toEqual([]);
  });

  it("refuses text that would not sit on one line", () => {
    const source = rtf("\\cb3 one");
    expect(replaceLineText(source, extractLines(source)[0], "one\ntwo")).toBeNull();
  });

  it("leaves a pair's escapes alone when only the lone half before it changes", () => {
    // Under \uc0, \uc1 and \uc2, and with the pair's halves in different
    // groups, the edit takes out the lone half's escape alone and writes "A"
    // for it: no new escape for half a pair, and the pair's two untouched.
    const cases = [
      ["{\\rtf1\\ansi\\uc1 \\u-10240 ?\\u-10179 ?\\u-8704 ?}", "{\\rtf1\\ansi\\uc1 A\\u-10179 ?\\u-8704 ?}"],
      ["{\\rtf1\\ansi\\uc0 \\u-10240 \\u-10179 \\u-8704 }", "{\\rtf1\\ansi\\uc0 A\\u-10179 \\u-8704 }"],
      ["{\\rtf1\\ansi\\uc2 \\u-10240 ??\\u-10179 ??\\u-8704 ??}", "{\\rtf1\\ansi\\uc2 A\\u-10179 ??\\u-8704 ??}"],
      ["{\\rtf1\\ansi\\uc2 \\u-10240 ??\\u-10179 ??{\\uc0\\u-8704 }}", "{\\rtf1\\ansi\\uc2 A\\u-10179 ??{\\uc0\\u-8704 }}"],
    ];
    for (const [source, written] of cases) {
      expect(extractLines(source)[0].text).toBe("\uD800😀");
      const edits = replaceLineText(source, extractLines(source)[0], "A😀")!;
      expect(edits.filter((e) => e.end > e.start).map((e) => source.slice(e.start, e.end).trim())).toEqual([
        source.match(/\\u-10240 \?*/)![0].trim(),
      ]);
      expect(edits.filter((e) => e.insert).map((e) => e.insert)).toEqual(["A"]);
      const fixed = applyEdits(source, edits);
      expect(fixed).toBe(written);
      expect(extractLines(fixed)[0].text).toBe("A😀");
    }
  });

  it("keeps an insertion at the edge of a removed line apart from that removal", () => {
    // Removing line 0 takes its break; writing at the very start of line 1
    // lands where that removal ends. The two must not merge and lose the text.
    const source = "{\\rtf1 one\\par two}";
    const lines = extractLines(source);
    const edits = [...lineEdit(lines[0])!, ...replaceLineText(source, lines[1], "Xtwo")!];
    expect(extractLines(applyEdits(source, edits)).map((l) => l.text)).toEqual(["Xtwo"]);
  });

  for (const [n, source] of TRICKY.entries()) {
    it(`inserts, replaces and removes anywhere in tricky document ${n}`, () => {
      const failures: string[] = [];
      extractLines(source).forEach((line, index) => {
        const text = line.text;
        const tries: string[] = [];
        for (let at = 0; at <= text.length; at++) {
          for (const insert of INSERTS) tries.push(text.slice(0, at) + insert + text.slice(at));
          if (at < text.length) {
            tries.push(text.slice(0, at) + text.slice(at + 1));
            tries.push(text.slice(0, at) + "Z" + text.slice(at + 1));
          }
        }
        tries.push("", "Entirely new text, é {}", text.toUpperCase());

        for (const after of tries) {
          if (after === text) continue;
          const edits = replaceLineText(source, line, after);
          if (edits === null) {
            failures.push(`line ${index} refused ${JSON.stringify(after)}`);
            continue;
          }
          const got = extractLines(applyEdits(source, edits)).map((l) => l.text);
          const want = expected(source, index, after);
          // Emptying a bare last line is the one honest mismatch: it reads back
          // as no line at all, which planLineEdits refuses by reading it back.
          const vanished =
            after === "" &&
            line.breakStart === undefined &&
            got.length === want.length - 1 &&
            got.every((t, i) => t === want[i]);
          if (!vanished && (got.length !== want.length || got.some((t, i) => t !== want[i]))) {
            failures.push(`line ${index} → ${JSON.stringify(after)}: got ${JSON.stringify(got)}`);
          }
          if (failures.length >= 5) break;
        }
      });
      expect(failures).toEqual([]);
    });
  }
});

/** Add lines beside one line, in order, and return every line's text. */
function add(source: string, lineIndex: number, side: InsertSide, texts: readonly string[]): string[] {
  const lines = extractLines(source);
  const edits = texts.map((text) => insertLineEdit(source, lines, lineIndex, side, text));
  expect(edits, JSON.stringify(texts)).not.toContain(null);
  return extractLines(applyEdits(source, edits as SourceEdit[])).map((l) => l.text);
}

/** Every line as it was, with lines added beside one. */
function withAdded(source: string, lineIndex: number, side: InsertSide, texts: readonly string[]): string[] {
  const lines = extractLines(source).map((l) => l.text);
  lines.splice(side === "after" ? lineIndex + 1 : lineIndex, 0, ...texts);
  return lines;
}

/**
 * Whether `got` reads as `want`. A line added before a box's one empty line
 * leaves nothing after its break, so that line reads as gone: the one honest
 * mismatch, refused by planLineEdits. Every other line must still match.
 */
function readsAsAdded(got: readonly string[], want: readonly string[], vanishes: boolean): boolean {
  const same = (w: readonly string[]) => got.length === w.length && got.every((t, i) => t === w[i]);
  return same(want) || (vanishes && same(want.slice(0, -1)));
}

describe("adding a line", () => {
  it("goes at the line's break, so neither neighbour's formatting moves", () => {
    const source = rtf("\\pard\\qc\\cb3 one\\par\\pard\\cb3 two");
    const lines = extractLines(source);
    const edit = insertLineEdit(source, lines, 0, "after", "new")!;
    // Zero-width: not one character of the document is taken.
    expect(edit).toEqual({ start: lines[0].breakStart, end: lines[0].breakStart, insert: "\\par new" });
    expect(applyEdits(source, [edit])).toContain("\\qc\\cb3 one\\par new\\par\\pard\\cb3 two");
  });

  // As ProPresenter writes a line styled without its break: the formatting
  // is switched off before the `\par`, so the break itself is plain. Both
  // versions type a line added after it in the line's formatting (#84).
  const closedBeforeBreak = rtf("\\pard\\f1\\b\\i\\ul\\cf2\\cb3 alpha one\\f0\\b0\\i0\\ulnone\\cf0\\cb0 \\par plain two");

  it("after a whole formatted line whose formatting stops before its break, goes in the line's formatting", () => {
    const fixed = applyEdits(closedBeforeBreak, [insertLineEdit(closedBeforeBreak, extractLines(closedBeforeBreak), 0, "after", "new A")!]);
    expect(fixed).toContain("\\cb3 alpha one\\par new A\\f0\\b0\\i0\\ulnone\\cf0\\cb0 \\par plain two");
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["alpha one", "new A", "plain two"]);
  });

  it("after a line formatted only at its end, goes in that end's formatting", () => {
    const source = rtf("\\pard plain \\f1\\b\\cf2 one\\f0\\b0\\cf0 \\par two");
    const fixed = applyEdits(source, [insertLineEdit(source, extractLines(source), 0, "after", "new")!]);
    expect(fixed).toContain("\\b\\cf2 one\\par new\\f0\\b0\\cf0 \\par two");
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["plain one", "new", "two"]);
  });

  it("refuses to go after a line whose paragraph settings stand between its last character and its break", () => {
    // RTF applies a paragraph's settings as they stand where it ends: written
    // before the `\\qr`, the new break would centre "Above" and right-align the new line.
    const source = "{\\rtf1\\qc Above\\qr \\par}";
    expect(insertLineEdit(source, extractLines(source), 0, "after", "new")).toBeNull();
    // At the end of the last line too, where no break follows.
    const last = "{\\rtf1\\qc one\\par two\\qr }";
    expect(insertLineEdit(last, extractLines(last), 1, "after", "new")).toBeNull();
    // Nor where a group closed before the break set one: the new break would end "Above" inside it, right-aligned.
    for (const grouped of ["{\\rtf1\\qc {\\qr Above}\\par}", "{\\rtf1\\qc {\\pard\\qr {\\b Above}}\\par two}"]) {
      expect(insertLineEdit(grouped, extractLines(grouped), 0, "after", "new"), grouped).toBeNull();
    }
    // A group of character settings closed there still takes the line, inside it.
    const bold = "{\\rtf1\\qc {\\b Above}\\par two}";
    expect(applyEdits(bold, [insertLineEdit(bold, extractLines(bold), 0, "after", "new")!])).toBe("{\\rtf1\\qc {\\b Above\\par new}\\par two}");
    // Character settings there are what it goes before, on purpose.
    expect(insertLineEdit(closedBeforeBreak, extractLines(closedBeforeBreak), 0, "after", "new")).not.toBeNull();
    // A line added before the next one still goes, after the break.
    expect(add(source, 0, "before", ["new"])).toEqual(["new", "Above"]);
  });

  it("before a line of a database, goes at the break above in the break's formatting, plain under a plain one", () => {
    const source = rtf("\\pard plain one\\par \\f1\\b\\cb3 alpha two\\f0\\b0\\cb0 \\par three");
    const lines = extractLines(source);
    const edit = insertLineEdit(source, lines, 1, "before", "new", "database")!;
    expect(edit.start).toBe(lines[0].breakStart);
    expect(applyEdits(source, [edit])).toContain("plain one\\par new\\par \\f1\\b\\cb3 alpha two");
    // Above a formatted line whose formatting stops before its break, the break's: plain.
    const below = rtf("\\pard\\f1\\b\\cb3 alpha one\\f0\\b0\\cb0 \\par plain two");
    const fixed = applyEdits(below, [insertLineEdit(below, extractLines(below), 1, "before", "new", "database")!]);
    expect(fixed).toContain("alpha one\\f0\\b0\\cb0 \\par new\\par plain two");
  });

  it("goes after a line's formatting when added before it, so it starts as that line does", () => {
    const source = rtf("\\pard\\cb3 one\\par\\pard\\qc\\cb3 two");
    const fixed = applyEdits(source, [insertLineEdit(source, extractLines(source), 1, "before", "new")!]);
    expect(fixed).toContain("\\par\\pard\\qc\\cb3 new\\par two");
    expect(extractLines(fixed).map((l) => l.text)).toEqual(["one", "new", "two"]);
  });

  it("takes the break the gap already has", () => {
    const source = rtf("\\cb3 one\\\ntwo");
    expect(insertLineEdit(source, extractLines(source), 0, "after", "new")!.insert).toBe("\\\nnew");
    expect(insertLineEdit(source, extractLines(source), 1, "after", "new")!.insert).toBe("\\\nnew");
    expect(add(source, 1, "before", ["new"])).toEqual(["one", "new", "two"]);
  });

  it("after the last line, goes where its text ends, so it takes that text's formatting", () => {
    const source = rtf("\\cb3 {\\b one}");
    const fixed = applyEdits(source, [insertLineEdit(source, extractLines(source), 0, "after", "two")!]);
    expect(fixed.endsWith("{\\b one\\par two}}")).toBe(true);
    const placeholder = rtf("\\cf2{\\b }");
    expect(applyEdits(placeholder, [insertLineEdit(placeholder, extractLines(placeholder), 0, "after", "two")!])).toContain(
      "{\\b \\par two}}"
    );
  });

  it("uses \\par in a box with no break at all, as ProPresenter does", () => {
    const source = rtf("\\cb3 only");
    const fixed = applyEdits(source, [insertLineEdit(source, extractLines(source), 0, "after", "new")!]);
    expect(fixed.endsWith("only\\par new}")).toBe(true);
    expect(add(source, 0, "before", ["new"])).toEqual(["new", "only"]);
  });

  it("adds several at one place in the order given, and any of them alone", () => {
    const source = rtf("\\pard\\cb3 one\\par\\pard\\cb3 two");
    const texts = ["A", "B", "C"];
    for (const side of ["before", "after"] as const) {
      for (const index of [0, 1]) {
        expect(add(source, index, side, texts)).toEqual(withAdded(source, index, side, texts));
        expect(add(source, index, side, ["A", "C"])).toEqual(withAdded(source, index, side, ["A", "C"]));
      }
    }
  });

  it("before a line opening on an escape, delimits the word before it and leaves the break bare", () => {
    const source = rtf("\\cb2\\u201 ?ternel");
    const lines = extractLines(source);
    // Pure content: the delimiter `\cb2` needs before "Gloire" is applyEdits' to write.
    expect(insertLineEdit(source, lines, 0, "before", "Gloire")!.insert).toBe("Gloire\\par ");
    expect(insertLineEdit(source, lines, 0, "before", "À toi")!.insert).toBe("\\u192 ? toi\\par ");
    expect(applyEdits(source, [insertLineEdit(source, lines, 0, "before", "Gloire")!])).toContain("\\cb2 Gloire\\par \\u201 ?ternel");
    for (const texts of [["Gloire"], ["Gloire", " à toi", "À lui", "5"]]) {
      expect(add(source, 0, "before", texts)).toEqual([...texts, "Éternel"]);
    }
  });

  it("keeps the line it is added beside, word for word, when that line is also rewritten", () => {
    const source = rtf("\\pard\\cb3 one\\par\\pard\\cb3 two");
    const lines = extractLines(source);
    const edits = [
      insertLineEdit(source, lines, 0, "before", "zero")!,
      ...replaceLineText(source, lines[0], "One more")!,
      insertLineEdit(source, lines, 0, "after", "between")!,
    ];
    expect(extractLines(applyEdits(source, edits)).map((l) => l.text)).toEqual(["zero", "One more", "between", "two"]);
  });

  it("before an empty last line, goes before its formatting so that the line survives", () => {
    // How ProPresenter often ends a box: a break, then a paragraph of
    // formatting with nothing in it. Added after that formatting, the text
    // would leave nothing after its break, and the empty line would vanish.
    const source = rtf("\\pard\\cb3 one\\par\\pard\\qc\\cb3 ");
    expect(add(source, 1, "before", ["x2", "x3"])).toEqual(["one", "x2", "x3", ""]);
    expect(add(source, 1, "after", ["x2"])).toEqual(["one", "", "x2"]);
  });

  it("refuses what it cannot write so that it reads back", () => {
    const source = rtf("\\cb3 one");
    const lines = extractLines(source);
    expect(insertLineEdit(source, lines, 0, "after", "")).toBeNull();
    expect(insertLineEdit(source, lines, 0, "after", "two\nlines")).toBeNull();
    expect(insertLineEdit(source, lines, 1, "after", "x")).toBeNull();
    expect(insertLineEdit("", extractLines(""), 0, "after", "x")).toBeNull();
  });

  it("goes before a line opening on a hyphen or after a control-symbol break, which it once refused", () => {
    // A hyphen after a bare control word could have become a bare break's
    // parameter, and a space after a control symbol is text, so a break could
    // not end bare there. Breaks are now written with their delimiter.
    const hyphen = rtf("\\cb2-5 degrees");
    expect(add(hyphen, 0, "before", ["x"])).toEqual(["x", "-5 degrees"]);
    const symbol = rtf("\\cb3 a\\\n\\cb2\\u201 ?ternel");
    expect(add(symbol, 1, "before", ["x", "y"])).toEqual(["a", "x", "y", "Éternel"]);
  });

  for (const [n, source] of TRICKY.entries()) {
    it(`adds lines beside every line of tricky document ${n}`, () => {
      const failures: string[] = [];
      const lines = extractLines(source);
      for (const index of lines.keys()) {
        for (const side of ["before", "after"] as const) {
          for (const texts of [...INSERTS.map((t) => [t]), INSERTS.slice(0, 4), [lines[index].text || "copy", "x2"]]) {
            const edits = texts.map((text) => insertLineEdit(source, lines, index, side, text));
            if (edits.includes(null)) {
              failures.push(`line ${index} ${side} refused ${JSON.stringify(texts)}`);
              continue;
            }
            const got = extractLines(applyEdits(source, edits as SourceEdit[])).map((l) => l.text);
            const want = withAdded(source, index, side, texts);
            const vanishes = side === "before" && lines.length === 1 && lines[0].text === "";
            if (!readsAsAdded(got, want, vanishes)) {
              failures.push(`line ${index} ${side} ${JSON.stringify(texts)}: got ${JSON.stringify(got)}`);
            }
          }
        }
      }
      expect(failures).toEqual([]);
    });
  }
});

describe("planning line edits on a presentation", () => {
  const bytes = () => syntheticTextPresentation();
  const doc = () => readPresentation(decodePresentation(bytes()));

  it("writes several lines across boxes and reads back exactly that", () => {
    const changes: LineChange[] = [
      { boxIndex: 0, lineIndex: 0, text: "A tidier line" },
      { boxIndex: 0, lineIndex: 1, text: "And one more" },
      { boxIndex: 5, lineIndex: 0, text: "Filled placeholder" },
      { boxIndex: 3, lineIndex: 1, text: null },
    ];
    const fixes = planLineEdits(doc(), changes);
    const want = textLines(bytes());
    want[0] = ["A tidier line", "And one more"];
    want[5] = ["Filled placeholder"];
    want[3] = ["Above", "Below"];
    expect(textLines(applyFixes(bytes(), fixes))).toEqual(want);
  });

  it("describes each change as the fixer does, so it can be shown before it is made", () => {
    const [fix] = planLineEdits(doc(), [{ boxIndex: 6, lineIndex: 0, text: "Que ton nom" }]);
    expect(fix).toMatchObject({ before: "Que ton nom,", after: "Que ton nom", groupName: "Chorus", kinds: [] });
  });

  it("refuses the lot when one change cannot be made", () => {
    const refuse = (changes: LineChange[]) => {
      try {
        planLineEdits(doc(), changes);
      } catch (e) {
        expect(e).toBeInstanceOf(EditError);
        return (e as EditError).reason;
      }
      return "planned";
    };
    expect(refuse([{ boxIndex: 99, lineIndex: 0, text: "x" }])).toBe("noSuchLine");
    expect(refuse([{ boxIndex: 0, lineIndex: 9, text: "x" }])).toBe("noSuchLine");
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: "A tidy line" }])).toBe("unchanged");
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: "two\nlines" }])).toBe("notOneLine");
    // Line breaks by Unicode's count too: next line, line separator, paragraph separator.
    for (const brk of ["\u0085", "\u2028", "\u2029"]) {
      expect(refuse([{ boxIndex: 0, lineIndex: 0, text: `two${brk}lines` }])).toBe("notOneLine");
      expect(refuse([{ boxIndex: 0, lineIndex: 0, text: `two${brk}lines`, insert: "after" }])).toBe("notOneLine");
    }
    // A box's only line: removed, the box would read as one empty line.
    expect(refuse([{ boxIndex: 4, lineIndex: 0, text: null }])).toBe("onlyLine");
    expect(refuse([{ boxIndex: 5, lineIndex: 0, text: null }])).toBe("onlyLine");
    // The last line with the one before it: each alone takes a break the
    // other needs, so together they leave the line before's formatting as an
    // empty line. One plan for each, in turn.
    expect(
      refuse([
        { boxIndex: 6, lineIndex: 1, text: null },
        { boxIndex: 6, lineIndex: 2, text: null },
      ])
    ).toBe("lastLines");
    expect(
      refuse([
        { boxIndex: 0, lineIndex: 0, text: "a" },
        { boxIndex: 0, lineIndex: 0, text: "b" },
      ])
    ).toBe("duplicate");
  });

  it("plans a removed line whose break ends in a control word beside text written at the start of the next", () => {
    // Each edit once put back a delimiter of its own, and composed they gave
    // the new line a leading space, which the read-back refused. Now the one
    // place text is joined decides, so the pair plans, alone and together.
    const rtf = "{\\rtf1 \\cf0 abc\\cf2\\par\\u233 ?xyz}";
    const one = { name: "x", slideCount: 1, slides: [], textBoxes: [{ boxIndex: 0, slideIndex: 0, cueName: "1", lines: extractLines(rtf), rtf }] };
    const fixes = planLineEdits(one, [
      { boxIndex: 0, lineIndex: 0, text: null },
      { boxIndex: 0, lineIndex: 1, text: "Néxyz" },
    ]);
    expect(extractLines(applyEdits(rtf, fixes.flatMap((f) => f.edits))).map((l) => l.text)).toEqual(["Néxyz"]);
  });

  it("removes the last line of a box with the break before it, alone or beside other changes", () => {
    const fixes = planLineEdits(doc(), [
      { boxIndex: 0, lineIndex: 1, text: null },
      { boxIndex: 6, lineIndex: 2, text: null },
      { boxIndex: 6, lineIndex: 1, text: "pour toujours" },
      { boxIndex: 6, lineIndex: 1, text: "(bis)", insert: "after" },
      { boxIndex: 7, lineIndex: 3, text: null },
      { boxIndex: 7, lineIndex: 1, text: null },
    ]);
    const want = textLines(bytes());
    want[0] = ["A tidy line"];
    want[6] = ["Que ton nom,", "pour toujours", "(bis)"];
    want[7] = ["Tu es saint;", "et je chanterai…"];
    const written = applyFixes(bytes(), fixes);
    expect(textLines(written)).toEqual(want);
    // The removed line's own paragraph formatting went with it.
    const box = readPresentation(decodePresentation(written)).textBoxes[0];
    expect(box.rtf.endsWith("\\cb3 A tidy line}")).toBe(true);
    // And any one of them alone, as a person may leave only that one ticked.
    for (const fix of fixes) expect(() => applyFixes(bytes(), [fix])).not.toThrow();
  });

  it("refuses at plan time to empty a last line that would then not be read as a line", () => {
    const rtf = "{\\rtf1 one\\line two}";
    const one = { name: "x", slideCount: 1, slides: [], textBoxes: [{ boxIndex: 0, slideIndex: 0, cueName: "1", lines: extractLines(rtf), rtf }] };
    expect(() => planLineEdits(one, [{ boxIndex: 0, lineIndex: 1, text: "" }])).toThrow(EditError);
  });

  it("refuses to write into a box that is not an RTF document", () => {
    const rtf = "";
    const lines = extractLines(rtf);
    expect(replaceLineText(rtf, lines[0], "hi")).toBeNull();
  });

  it("adds lines through the same gate and read-back, beside the edits it is planned with", () => {
    const changes: LineChange[] = [
      { boxIndex: 6, lineIndex: 0, text: "Que ton nom" },
      { boxIndex: 6, lineIndex: 0, text: "Que ton nom", insert: "after" },
      { boxIndex: 6, lineIndex: 2, text: "sois glorifié", insert: "after" },
      { boxIndex: 6, lineIndex: 2, text: "(bis)", insert: "after" },
      { boxIndex: 6, lineIndex: 0, text: "Refrain", insert: "before" },
      { boxIndex: 5, lineIndex: 0, text: "Filled placeholder" },
      { boxIndex: 4, lineIndex: 0, text: "only line", insert: "before" },
    ];
    const fixes = planLineEdits(doc(), changes);
    const want = textLines(bytes());
    want[6] = ["Refrain", "Que ton nom", "Que ton nom", "pour toujours ,", "sois glorifie", "sois glorifié", "(bis)"];
    want[5] = ["Filled placeholder"];
    want[4] = ["only line", "two  spaces here"];
    expect(textLines(applyFixes(bytes(), fixes))).toEqual(want);
    // Each added line its own fix, in reading order, saying where it goes.
    expect(fixes.filter((fix) => fix.boxIndex === 6).map((fix) => [fix.lineIndex, fix.insert, fix.after])).toEqual([
      [0, "before", "Refrain"],
      [0, undefined, "Que ton nom"],
      [0, "after", "Que ton nom"],
      [2, "after", "sois glorifié"],
      [2, "after", "(bis)"],
    ]);
  });

  it("writes any subset of the added lines a person leaves ticked", () => {
    const fixes = planLineEdits(doc(), [
      { boxIndex: 0, lineIndex: 0, text: "one", insert: "after" },
      { boxIndex: 0, lineIndex: 0, text: "two", insert: "after" },
      { boxIndex: 0, lineIndex: 0, text: "three", insert: "after" },
    ]);
    expect(textLines(applyFixes(bytes(), [fixes[0], fixes[2]]))[0]).toEqual(["A tidy line", "one", "three", "And another"]);
    expect(textLines(applyFixes(bytes(), [fixes[1]]))[0]).toEqual(["A tidy line", "two", "And another"]);
  });

  it("refuses an added line it cannot place", () => {
    const refuse = (changes: LineChange[]) => {
      try {
        planLineEdits(doc(), changes);
      } catch (e) {
        return (e as EditError).reason;
      }
      return "planned";
    };
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: "", insert: "after" }])).toBe("emptyLine");
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: null, insert: "after" }])).toBe("emptyLine");
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: "a\nb", insert: "after" }])).toBe("notOneLine");
    expect(refuse([{ boxIndex: 0, lineIndex: 2, text: "x", insert: "before" }])).toBe("noSuchLine");
    expect(
      refuse([
        { boxIndex: 3, lineIndex: 1, text: "x", insert: "after" },
        { boxIndex: 3, lineIndex: 1, text: null },
      ])
    ).toBe("besideRemoved");
    // Before an empty placeholder, which would then read as no line at all.
    expect(refuse([{ boxIndex: 5, lineIndex: 0, text: "x", insert: "before" }])).toBe("unsupported");
    // Nor with a line added after it, which keeps the placeholder alive only
    // while that one stays ticked; the line after it, alone, is fine.
    const both: LineChange[] = [
      { boxIndex: 5, lineIndex: 0, text: "x", insert: "before" },
      { boxIndex: 5, lineIndex: 0, text: "y", insert: "after" },
    ];
    expect(() => planLineEdits(doc(), both)).toThrow(
      expect.objectContaining({ reason: "unsupported", change: expect.objectContaining({ insert: "before" }) })
    );
    expect(refuse([both[1]])).toBe("planned");
    // A line that reads like its neighbour is the point, not a no-op.
    expect(refuse([{ boxIndex: 0, lineIndex: 0, text: "A tidy line", insert: "after" }])).toBe("planned");
  });

  it("keeps added lines to the same guards as any other edit", () => {
    const fixes = planLineEdits(doc(), [{ boxIndex: 0, lineIndex: 0, text: "added", insert: "after" }]);
    // Stale: the box changed since the plan, so its offsets describe nothing.
    const moved = applyFixes(bytes(), planLineEdits(doc(), [{ boxIndex: 0, lineIndex: 1, text: "Elsewhere" }]));
    expect(() => applyFixes(moved, fixes)).toThrow(new FixError("stale"));
    // A splice other than the one that adds that line, where that line goes, is not written.
    const wrong = fixes.map((fix) => ({ ...fix, edits: [{ ...fix.edits[0], insert: "\\par different" }] }));
    expect(() => applyFixes(bytes(), wrong)).toThrow(new FixError("stale"));
    // A line said to go before whose splice puts it after is not where a line added before goes, in this kind of workspace.
    const promisedElsewhere = fixes.map((fix) => ({ ...fix, insert: "before" as const }));
    expect(() => applyFixes(bytes(), promisedElsewhere)).toThrow(new FixError("stale"));
    // Nor the other way round.
    const before = planLineEdits(doc(), [{ boxIndex: 0, lineIndex: 0, text: "added", insert: "before" }]);
    expect(() => applyFixes(bytes(), before.map((fix) => ({ ...fix, insert: "after" as const })))).toThrow(new FixError("stale"));
  });

  it("writes a line added after one that is also lengthened, whatever order the fixes come in", () => {
    const text = doc().textBoxes[0].lines[0].text;
    const fixes = planLineEdits(doc(), [
      { boxIndex: 0, lineIndex: 0, text: `${text} more` },
      { boxIndex: 0, lineIndex: 0, text: "added", insert: "after" },
    ]);
    const lines = (bytes: Uint8Array) => readPresentation(decodePresentation(bytes)).textBoxes[0].lines.map((l) => l.text);
    expect(lines(applyFixes(bytes(), [...fixes].reverse())).slice(0, 2)).toEqual([`${text} more`, "added"]);
  });

  it("is refused as stale against a file that changed since it was planned", () => {
    const fixes = planLineEdits(doc(), [{ boxIndex: 0, lineIndex: 0, text: "Changed" }]);
    const moved = applyFixes(bytes(), planLineEdits(doc(), [{ boxIndex: 0, lineIndex: 1, text: "Elsewhere" }]));
    expect(() => applyFixes(moved, fixes)).toThrow(FixError);
  });
});

/**
 * The gate for writing text, over a real workspace: for every line of every
 * box, a character typed at the start, the middle and the end, an accented
 * word replacing the whole line, and RTF's reserved characters, each read back
 * exactly and every other line untouched. Only a machine with a workspace runs
 * it; CI skips.
 */
describe.skipIf(!hasRealLibrary)("writing into every line of a real workspace", () => {
  const sources: { file: string; rtf: string }[] = [];

  beforeAll(() => {
    if (!hasRealLibrary) return;
    for (const file of libraryFiles()) {
      for (const box of readPresentation(decodePresentation(readWorkspaceFile(file))).textBoxes) {
        sources.push({ file, rtf: box.rtf });
      }
    }
  });

  it("reads back exactly what was written and nothing else", () => {
    expect(sources.length).toBeGreaterThan(100);
    const failures: string[] = [];

    for (const { file, rtf: source } of sources) {
      const lines = extractLines(source);
      const before = lines.map((l) => l.text);
      lines.forEach((line, index) => {
        const t = line.text;
        const mid = Math.floor(t.length / 2);
        const tries = ["x" + t, t.slice(0, mid) + "é" + t.slice(mid), t + " {\\}", "Ça ira 😀", t.toUpperCase()];
        for (const after of tries) {
          if (after === t || failures.length >= 5) continue;
          const edits = replaceLineText(source, line, after);
          if (edits === null) {
            failures.push(`${file} line ${index}: refused ${JSON.stringify(after)}`);
            continue;
          }
          const got = extractLines(applyEdits(source, edits)).map((l) => l.text);
          const want = [...before];
          want[index] = after;
          if (got.length !== want.length || got.some((x, n) => x !== want[n])) {
            failures.push(`${file} line ${index} → ${JSON.stringify(after)}: ${JSON.stringify(got)}`);
          }
        }
      });
    }

    expect(failures).toEqual([]);
  }, 120_000);

  it("removes a line and writes at either end of the next, composed, and reads back exactly that", () => {
    // Where two edits meet: the removed line's break is followed straight
    // away by the new text, so whether a delimiter goes between them is
    // decided once, where the two are joined.
    const failures: string[] = [];
    for (const { file, rtf: source } of sources) {
      const lines = extractLines(source);
      const before = lines.map((l) => l.text);
      for (let index = 0; index + 1 < lines.length && failures.length < 5; index++) {
        const next = lines[index + 1];
        for (const after of ["Né " + next.text, next.text + " é"]) {
          const removed = lineEdit(lines[index]);
          const written = replaceLineText(source, next, after);
          if (removed === null || written === null) {
            failures.push(`${file} line ${index}: refused`);
            continue;
          }
          const got = extractLines(applyEdits(source, [...removed, ...written])).map((l) => l.text);
          const want = [...before.slice(0, index), after, ...before.slice(index + 2)];
          if (got.length !== want.length || got.some((x, n) => x !== want[n])) {
            failures.push(`${file} line ${index} → ${JSON.stringify(after)}: ${JSON.stringify(got)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it("removes the last line and rewrites the line above it, composed, and reads back exactly that", () => {
    // The removal begins at the break that ends the line above, right where
    // text added at its end goes.
    const failures: string[] = [];
    for (const { file, rtf: source } of sources) {
      const lines = extractLines(source);
      const removed = lastLineEdit(source, lines);
      if (removed === null || failures.length >= 5) continue;
      const above = lines.at(-2)!;
      for (const after of [above.text + " é", "Né " + above.text, ""]) {
        if (after === above.text) continue;
        const written = replaceLineText(source, above, after);
        if (written === null) {
          failures.push(`${file}: refused ${JSON.stringify(after)}`);
          continue;
        }
        const got = extractLines(applyEdits(source, [...removed, ...written])).map((l) => l.text);
        const want = [...lines.slice(0, -2).map((l) => l.text), after];
        // Emptied, the line above becomes an empty last line, which reads as
        // no line at all only when nothing at all is left on it.
        const vanished = after === "" && got.length === want.length - 1 && got.every((x, n) => x === want[n]);
        if (!vanished && (got.length !== want.length || got.some((x, n) => x !== want[n]))) {
          failures.push(`${file} → ${JSON.stringify(after)}: ${JSON.stringify(got.slice(-2))}`);
        }
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);
});

/**
 * The same gate for adding lines: beside every line of every box of a real
 * workspace, a line added after it and one before it, each read back with
 * every line already there unchanged. Only a machine with a workspace runs it.
 */
describe.skipIf(!hasRealLibrary)("adding a line beside every line of a real workspace", () => {
  const sources: { file: string; rtf: string }[] = [];

  beforeAll(() => {
    if (!hasRealLibrary) return;
    for (const file of libraryFiles()) {
      for (const box of readPresentation(decodePresentation(readWorkspaceFile(file))).textBoxes) {
        sources.push({ file, rtf: box.rtf });
      }
    }
  });

  it("reads back exactly the lines added and every other line as it was", () => {
    expect(sources.length).toBeGreaterThan(100);
    const failures: string[] = [];
    let refused = 0;

    for (const { file, rtf: source } of sources) {
      const lines = extractLines(source);
      for (const [index, line] of lines.entries()) {
        for (const side of ["before", "after"] as const) {
          for (const texts of [[line.text || "x2"], ["Ça ira 😀", "(bis)"]]) {
            if (failures.length >= 5) break;
            const edits = texts.map((text) => insertLineEdit(source, lines, index, side, text));
            if (edits.includes(null)) {
              // Refused rather than written approximately; counted, so a rule
              // that refuses too much shows here.
              refused++;
              continue;
            }
            const got = extractLines(applyEdits(source, edits as SourceEdit[])).map((l) => l.text);
            const want = withAdded(source, index, side, texts);
            const vanishes = side === "before" && lines.length === 1 && line.text === "";
            if (!readsAsAdded(got, want, vanishes)) {
              failures.push(`${file} line ${index} ${side} ${JSON.stringify(texts)}: ${JSON.stringify(got)}`);
            }
          }
        }
      }
    }

    expect(failures).toEqual([]);
    expect(refused).toBeLessThan(sources.length / 100);
  }, 120_000);
});
