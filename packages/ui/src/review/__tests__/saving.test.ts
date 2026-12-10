import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSaver, SAVE_DELAY_MS, type SaveStatus } from "../saving";

let sent: { body: unknown; keepalive: boolean }[];
let statuses: SaveStatus[];
/** Each save waits on its own promise, for a test to settle when it chooses. */
let landings: { resolve: () => void; reject: (e: Error) => void }[];

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  statuses = [];
  landings = [];
});
afterEach(() => vi.useRealTimers());

const saver = () =>
  createSaver({
    send: (body, keepalive) => {
      sent.push({ body: JSON.parse(body), keepalive });
      return new Promise((resolve, reject) => landings.push({ resolve, reject }));
    },
    onStatus: (status) => statuses.push(status),
  });

/** Let the awaited save settle, and whatever the saver does after it. */
const settle = async (i = landings.length - 1, error?: Error) => {
  if (error) landings[i].reject(error);
  else landings[i].resolve();
  await vi.advanceTimersByTimeAsync(0);
};

describe("saving the choices", () => {
  it("saves half a second after the last change, a burst of clicks as one save of only the fields changed", async () => {
    const save = saver();
    save.changed([1], { ticked: true });
    save.changed([1], { ticked: false });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    save.changed([3], { ticked: false });
    save.changed([2], { note: "" });
    expect(statuses.at(-1)).toEqual({ kind: "saving" });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    // The last value of each field changed, and an emptied note as empty, which the server takes as removing it.
    expect(sent).toEqual([{ body: { changes: { 1: { ticked: false }, 3: { ticked: false }, 2: { note: "" } } }, keepalive: true }]);
    expect(save.busy()).toBe(true);
    await settle();
    expect(statuses.at(-1)).toEqual({ kind: "saved" });
    expect(save.busy()).toBe(false);
  });

  it("saves at once when asked, as losing the focus does, without waiting for the delay", async () => {
    const save = saver();
    save.changed([1], { ticked: false });
    const flushed = save.flush();
    expect(sent).toHaveLength(1);
    await settle();
    await flushed;
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(sent).toHaveLength(1);
  });

  it("sends one save at a time, the next once the last has landed, and resolves once both have", async () => {
    const save = saver();
    save.changed([1], { ticked: true });
    const first = save.flush();
    save.changed([2], { note: "changed meanwhile" });
    const second = save.flush();
    expect(second).toBe(first);
    expect(sent).toHaveLength(1);
    await settle(0);
    expect(sent.map(({ body }) => body)).toEqual([{ changes: { 1: { ticked: true } } }, { changes: { 2: { note: "changed meanwhile" } } }]);
    let done = false;
    void first.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    await settle(1);
    expect(done).toBe(true);
  });

  it("stops taking changes when a save fails, and says why, so nothing done afterwards is silently lost", async () => {
    const save = saver();
    save.changed([1], { ticked: false });
    void save.flush();
    await settle(0, new Error("The review has gone."));
    expect(statuses.at(-1)).toEqual({ kind: "stopped", reason: "The review has gone." });
    expect(save.stopped()).toBe(true);
    // Still unsaved, so closing the tab warns.
    expect(save.busy()).toBe(true);
    save.changed([2], { ticked: false });
    await save.flush();
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(sent).toHaveLength(1);
  });

  it("stops on a failure that gives no reason too, and says only that it stopped", async () => {
    const save = createSaver({ send: () => Promise.reject("gone"), onStatus: (status) => statuses.push(status) });
    save.changed([1], { ticked: false });
    await save.flush();
    expect(statuses.at(-1)).toEqual({ kind: "stopped", reason: "" });
    expect(save.stopped()).toBe(true);
  });

  it("sends a body too big for keepalive without it, measured in bytes as sent", async () => {
    const save = saver();
    // 30,000 Cyrillic characters: under the limit counted in characters, over it in bytes.
    save.changed([1, 2, 3], { note: "ж".repeat(10_000) });
    void save.flush();
    expect(sent[0].keepalive).toBe(false);
  });
});
