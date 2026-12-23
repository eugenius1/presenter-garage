import { describe, expect, it } from "vitest";
import { mapLimit } from "../map-limit";

describe("mapLimit", () => {
  it("keeps the order of the items, at most `limit` running at once", async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, n));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });

  it("starts no item once one has failed, and throws its error", async () => {
    const started: number[] = [];
    // Two workers: the second fails at once, while the first is still on its item; then the first takes no other.
    const run = mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      if (n === 2) throw new Error("two");
      await new Promise((resolve) => setTimeout(resolve, 5));
      return n;
    });
    await expect(run).rejects.toThrow("two");
    // Give the first worker the time to finish its item and take another, were it to.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toEqual([1, 2]);
  });
});
