import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import { compareSongs, summarise } from "../commands/compare";
import { reportHtml } from "../commands/report";
import { songOf, type Song } from "../commands/song";
import type { Source } from "../commands/source";
import { proFile, type SongSpec } from "./songs";

/**
 * `report.html` as a person uses it: the page built from a comparison, its
 * script run on it, and its buttons clicked.
 */

function song(spec: SongSpec): Song {
  const opened = openPresentation(proFile(spec));
  if (opened.problem) throw new Error(opened.problem);
  return songOf(`Chants/${spec.name}.pro`, opened.raw, opened.doc, { source: "none" });
}

const source = (label: string, songs: Song[]): Source => ({ label, root: `/${label}`, kind: "folder", libraries: true, songs, failures: [], truncated: false, ruleNotes: [] });

/** Two songs that differ between the two workspaces, the page opened on the first. */
function open() {
  const a = [song({ name: "Gloire", groups: [{ name: "Refrain", slides: [["Gloire à toi"]] }] }), song({ name: "Louange", groups: [{ name: "Couplet", slides: [["Louez-le"]] }] })];
  const b = [song({ name: "Gloire", groups: [{ name: "Refrain", slides: [["Gloire à toi, Seigneur"]] }] }), song({ name: "Louange", groups: [{ name: "Couplet", slides: [["Louez-le tous"]] }] })];
  const labels = { a: "annex", b: "main" };
  const pairs = compareSongs(a, b, { labels, prefer: "main" });
  const summary = summarise(pairs, { label: "annex", songs: 2, failures: 0 }, { label: "main", songs: 2, failures: 0 }, "b");
  const html = reportHtml({ created: "2026-12-13T10:00:00.000Z", a: source("annex", a), b: source("main", b), pairs, summary, prefer: "main" });
  // Its script run as a browser runs it; a page of its own, so the suite's other tests run in Node, as they need.
  return new JSDOM(html, { runScripts: "dangerously", url: "http://localhost/" }).window as Window & typeof globalThis;
}

/** jsdom, which has no types of its own: only the page's window is used, typed as a browser's. */
const { JSDOM } = createRequire(import.meta.url)("jsdom") as { JSDOM: new (html: string, options: object) => { window: unknown } };

let page: Window & typeof globalThis;
const $ = (id: string) => page.document.getElementById(id) as HTMLElement;
const toggle = () => page.document.querySelector("#song h2 button") as HTMLButtonElement;
const body = () => $("song-body");
const next = () => $("next").click();
const storage = () => page.localStorage;

beforeEach(() => {
  page = open();
});
afterEach(() => page.close());

describe("folding songs in report.html", () => {
  it("starts open, and folds a song to its name and how many differences it has", () => {
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(body().hidden).toBe(false);
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(body().hidden).toBe(true);
    expect(toggle().textContent).toContain("Gloire");
    expect($("song").querySelector("h2")!.textContent).toMatch(/1 difference$/);
    // The next song is a song of its own, still open.
    next();
    expect(toggle().textContent).toContain("Louange");
    expect(body().hidden).toBe(false);
  });

  it("folds and opens every song at once", () => {
    $("collapse-all").click();
    expect(body().hidden).toBe(true);
    next();
    expect(body().hidden).toBe(true);
    toggle().click();
    expect(body().hidden).toBe(false);
    $("expand-all").click();
    $("prev").click();
    expect(body().hidden).toBe(false);
  });

  it("keeps the focus on the heading it folds, for whoever folds by keyboard", () => {
    toggle().focus();
    toggle().click();
    expect(page.document.activeElement).toBe(toggle());
    expect(body().hidden).toBe(true);
  });

  it("decides no folded song by key, since its differences are out of sight", () => {
    const key = (k: string) => page.document.dispatchEvent(new page.KeyboardEvent("keydown", { key: k }));
    toggle().click();
    key("b");
    expect(storage().length).toBe(0);
    expect(toggle().textContent).toContain("Gloire");
    toggle().click();
    key("b");
    expect(storage().length).toBe(1);
  });

  it("changes no pick, and keeps none of its own", () => {
    [...page.document.querySelectorAll<HTMLButtonElement>(".decide button")].find((b) => b.textContent === "Keep main (B)")!.click();
    expect(storage().length).toBe(1);
    const picked = storage().getItem(storage().key(0)!);
    $("collapse-all").click();
    $("expand-all").click();
    toggle().click();
    expect(storage().length).toBe(1);
    expect(storage().getItem(storage().key(0)!)).toBe(picked);
    // A pick moves on to the next song; the one picked, folded, says it is decided.
    $("prev").click();
    toggle().click();
    expect(body().hidden).toBe(true);
    expect($("song").querySelector("h2")!.textContent).toMatch(/Gloire1 difference, decided$/);
  });
});
