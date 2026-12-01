import { describe, expect, it } from "vitest";
import { extractLines, extractText } from "../rtf";
import { rtfWithHeader as rtf } from "./synthetic";

describe("control words are syntax, not text", () => {
  it("does not mistake a control word's terminating space for a leading space", () => {
    // The bug this parser exists to avoid: in `\cb2 Hello` the space after the
    // control word delimits it. Matching spaces with a regular expression
    // reports a leading space on essentially every line of every real file.
    const [line] = extractLines(rtf("\\cf1\\strokec2\\highlight3\\cb3 Hello"));
    expect(line.text).toBe("Hello");
  });

  it("keeps a space that really is in the text", () => {
    // Two spaces: one delimits \cb3, the second is content.
    const [line] = extractLines(rtf("\\cb3  Hello"));
    expect(line.text).toBe(" Hello");
  });

  it("keeps a trailing space", () => {
    const [line] = extractLines(rtf("\\cb3 Hello "));
    expect(line.text).toBe("Hello ");
  });

  it("reads a numeric parameter without leaking it into the text", () => {
    const [line] = extractLines(rtf("\\fs200\\expndtw-40 Text"));
    expect(line.text).toBe("Text");
  });
});

describe("hidden groups", () => {
  it("ignores the font and colour tables", () => {
    expect(extractText(rtf("\\cb3 Only this"))).toBe("Only this");
  });

  it("ignores a group marked ignorable", () => {
    const [line] = extractLines(rtf("\\cb3 Visible{\\*\\unknowndest hidden text}"));
    expect(line.text).toBe("Visible");
  });

  it("resumes reading after an ignorable group closes", () => {
    const [line] = extractLines(rtf("\\cb3 One{\\*\\foo skip me} two"));
    expect(line.text).toBe("One two");
  });
});

describe("lines", () => {
  it("splits on \\par", () => {
    const lines = extractLines(rtf("\\cb3 First\\par\\pard\\cb3 Second"));
    expect(lines.map((l) => l.text)).toEqual(["First", "Second"]);
  });

  it("splits on \\line as well", () => {
    expect(extractLines(rtf("\\cb3 First\\line Second")).map((l) => l.text)).toEqual([
      "First",
      "Second",
    ]);
  });

  it("keeps an empty line between two full ones", () => {
    const lines = extractLines(rtf("\\cb3 First\\par\\pard\\par\\pard\\cb3 Third"));
    expect(lines.map((l) => l.text)).toEqual(["First", "", "Third"]);
  });

  it("marks a line that carries formatting but shows nothing", () => {
    const lines = extractLines(rtf("\\cb3 First\\par\\pard\\li0\\fi0\\qc\\fs200\\par\\pard\\cb3 Third"));
    expect(lines[1].text).toBe("");
    expect(lines[1].markupOnly).toBe(true);
  });

  it("numbers lines from zero", () => {
    const lines = extractLines(rtf("\\cb3 a\\par\\pard\\cb3 b\\par\\pard\\cb3 c"));
    expect(lines.map((l) => l.index)).toEqual([0, 1, 2]);
  });
});

describe("escapes and unicode", () => {
  it("decodes \\u escapes and swallows the fallback character", () => {
    // `\u233 ?` is é followed by the ANSI stand-in that \uc1 says to drop.
    const [line] = extractLines(rtf("\\cb3 r\\u233 ?sonne"));
    expect(line.text).toBe("résonne");
  });

  it("honours a \\uc count greater than one", () => {
    const [line] = extractLines(rtf("\\uc2\\cb3 a\\u233 ??b"));
    expect(line.text).toBe("aéb");
  });

  it("handles code points written as negative numbers", () => {
    // RTF writes anything above 0x7FFF as a signed 16-bit value.
    const [line] = extractLines(rtf("\\cb3 \\u-10179 ?"));
    expect(line.text.codePointAt(0)).toBe(55357);
  });

  it("unescapes braces and backslashes", () => {
    const [line] = extractLines(rtf("\\cb3 a\\{b\\}c\\\\d"));
    expect(line.text).toBe("a{b}c\\d");
  });

  it("treats a non-breaking space as a space", () => {
    const [line] = extractLines(rtf("\\cb3 a\\~b"));
    expect(line.text).toBe("a b");
  });

  it("renders a tab", () => {
    const [line] = extractLines(rtf("\\cb3 a\\tab b"));
    expect(line.text).toBe("a\tb");
  });

  it("decodes a \\'hh escape as one character in the code page", () => {
    // Read as a bare control symbol, the two hex digits would land on the
    // slide: "Caf\'e9" as "Cafe9".
    const [line] = extractLines(rtf("\\cb3 Caf\\'e9 ok, \\'85"));
    expect(line.text).toBe("Café ok, …");
  });

  it("swallows a \\'hh escape written as a \\u fallback", () => {
    const [line] = extractLines(rtf("\\cb3 Caf\\u233\\'e9 ok"));
    expect(line.text).toBe("Café ok");
  });
});

describe("what a writer needs to know about each line", () => {
  it("records the \\uc in force on every run, at every break and where each line's content ends", () => {
    const source = "{\\rtf1\\uc2 a{\\uc0 b}c{\\uc0 }\\par d{\\uc1 e\\uc3 }}";
    const lines = extractLines(source);
    expect(lines[0].spans.map((s) => [s.textStart, s.uc])).toEqual([[0, 2], [1, 0], [2, 2]]);
    // The break is outside the group, its content end inside it.
    expect(lines[0]).toMatchObject({ breakUc: 2, contentUc: 0, contentEnd: source.indexOf("}\\par") });
    expect(lines[1].spans.map((s) => s.uc)).toEqual([2, 1]);
    expect(lines[1].breakUc).toBeUndefined();
    expect(lines[1]).toMatchObject({ contentUc: 3, contentEnd: source.lastIndexOf("}}") });
  });

  it("ends a line's content after its last word, inside the group it is in", () => {
    const source = "{\\rtf1 \\cf2{\\b }}";
    expect(extractLines(source)[0].contentEnd).toBe(source.indexOf("}}"));
  });

  it("ends it after a hidden group, which is part of the document's own content", () => {
    const source = "{\\rtf1\\ansi{\\fonttbl\\f0\\fnil ArialMT;}\n{\\*\\expandedcolortbl;;}\n}";
    expect(extractLines(source)[0].contentEnd).toBe(source.lastIndexOf("\n}"));
  });

  it("ends an empty line's content where it starts, when nothing is on it", () => {
    const source = "{\\rtf1 a\\par\\par b}";
    const lines = extractLines(source);
    expect(lines[1].contentEnd).toBe(lines[1].sourceStart);
    // An optional hyphen is invisible, but it is on the line.
    const hyphen = "{\\rtf1 a\\-}";
    expect(extractLines(hyphen)[0].contentEnd).toBe(hyphen.length - 1);
    // A fallback character belongs to its escape: the content ends after it.
    const escaped = "{\\rtf1 a\\u233 ?}";
    expect(extractLines(escaped)[0].contentEnd).toBe(escaped.length - 1);
  });
});

describe("robustness", () => {
  it("returns a single empty line for an empty document", () => {
    expect(extractLines("{\\rtf0\\ansi}").map((l) => l.text)).toEqual([""]);
  });

  it("does not throw on truncated input", () => {
    expect(() => extractLines("{\\rtf0\\ansi\\cb3 unterminated")).not.toThrow();
  });

  it("ignores raw newlines, which are not line breaks in RTF", () => {
    const [line] = extractLines(rtf("\\cb3 one\ntwo"));
    expect(line.text).toBe("onetwo");
  });
});
