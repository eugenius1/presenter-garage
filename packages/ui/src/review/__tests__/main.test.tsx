import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewSnapshot } from "@presenter-garage/core/lib/review-data";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = "";
});

describe("the page's entry", () => {
  it("opens a review.html from the disk on the snapshot inside it, asking no server, in the system's theme", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const snapshot: ReviewSnapshot = {
      at: "2026-12-09T22:30:00Z",
      review: {
        writing: { to: [{ name: "Library", database: false, cloud: false }], cloud: false, database: false },
        files: [
          {
            name: "Song",
            changes: [
              { n: 1, kind: "renameGroup", groupIndex: 0, slides: [], before: { name: "</script> Verse", color: "none" }, after: { name: "Verse", color: "none" } },
            ],
            runs: [],
            stray: [1],
          },
        ],
        choices: { 1: { ticked: true } },
        written: [],
        needNewPlan: [],
        runs: [],
      },
    };
    // As `reviewPage()` writes it: every `<` escaped.
    document.body.innerHTML = `<script type="application/json" id="data">${JSON.stringify(snapshot).replace(/</g, "\\u003c")}</script><div id="root"></div>`;
    await import("../main");
    expect(await screen.findByText(/^Group renamed: “<\/script> Verse” → “Verse”\./)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Slide edits reviewed");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(fetched).not.toHaveBeenCalled();
  });
});
