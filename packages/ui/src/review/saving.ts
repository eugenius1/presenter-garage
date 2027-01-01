import type { Choice } from "@presenter-garage/core/lib/review-data";

/** A song of a run stopped half done: its entries written to follow it, or it moved back. */
export type RecoveryChoice = "finish" | "putBack";

/** The choices for a stopped run not yet saved, song by song. */
type PendingRecovery = { journal: string; songs: Record<string, RecoveryChoice> };

/**
 * How the review page saves the person's choices: what changed, half a
 * second after the last change, so a burst of clicks is one save, or at
 * once when the page loses focus; one save at a time, so an older one never
 * lands after a newer; and a save that fails stops everything, so nothing
 * the person does afterwards is silently lost. Nothing is kept in browser
 * storage to merge later.
 *
 * Apart from React so the timing can be tested on its own.
 */

/** What the page shows of saving: a value, worded at render. */
export type SaveStatus = { kind: "saving" } | { kind: "saved" } | { kind: "stopped"; reason: string };

/** Wait this long after the last change before saving. */
export const SAVE_DELAY_MS = 500;

/** Chrome refuses a keepalive body over 64 KiB; a big review with many notes is sent without it. */
const KEEPALIVE_MAX = 60_000;

export interface SaverOptions {
  /** Send one save; rejects with the server's words when it was not saved. */
  send(body: string, keepalive: boolean): Promise<void>;
  onStatus(status: SaveStatus): void;
}

export interface Saver {
  /** These changes now read `fields`: save them soon. A note emptied is sent empty, which the server takes as removed. */
  changed(ns: readonly (number | string)[], fields: Partial<Choice>): void;
  /** The person chose `choice` for song `n` of the stopped run `journal` (#189): save it soon, beside the changes. */
  chose(journal: string, n: number, choice: RecoveryChoice): void;
  /** Save now, resolving once it, and anything changed while it was on its way, has landed. */
  flush(): Promise<void>;
  /** Whether anything is unsaved or on its way, which closing the tab warns of. */
  busy(): boolean;
  /** Whether a save failed, after which nothing more is taken. */
  stopped(): boolean;
}

export function createSaver({ send, onStatus }: SaverOptions): Saver {
  /**
   * What has changed and not yet been saved, by change, each with only the
   * fields changed, as they read last: only those are sent, so a second tab
   * on the same review sends what it changed, never its stale copy of what
   * another tab changed.
   */
  const pending = new Map<string, Partial<Choice>>();
  /** The save on its way, if any: one at a time, since one sent beside it could land first and be overwritten by the older. */
  let inflight: Promise<void> | null = null;
  let recovery: PendingRecovery | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const unsaved = () => pending.size > 0 || recovery !== undefined;
  const soon = () => {
    onStatus({ kind: "saving" });
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), SAVE_DELAY_MS);
  };

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    // It sends again before it resolves if anything changed meanwhile.
    if (inflight) return inflight;
    if (stopped || !unsaved()) return Promise.resolve();
    inflight = (async () => {
      while (unsaved() && !stopped) {
        const sent = [...pending];
        const sentRecovery = recovery;
        pending.clear();
        recovery = undefined;
        const body = JSON.stringify({ changes: Object.fromEntries(sent), ...(sentRecovery && { recovery: sentRecovery }) });
        try {
          // Measured as sent: a note in Cyrillic is two bytes a character.
          await send(body, new TextEncoder().encode(body).byteLength < KEEPALIVE_MAX);
        } catch (e) {
          // Still unsaved, so closing the tab still warns; anything changed since is newer than what was sent.
          for (const [n, fields] of sent) pending.set(n, { ...fields, ...pending.get(n) });
          // Changed since, by a choice made while this save was on its way: newer than what was sent.
          if (sentRecovery) recovery = { journal: sentRecovery.journal, songs: { ...sentRecovery.songs, ...(recovery as PendingRecovery | undefined)?.songs } };
          stopped = true;
          onStatus({ kind: "stopped", reason: e instanceof Error ? e.message : "" });
        }
      }
      inflight = null;
      if (!stopped) onStatus({ kind: "saved" });
    })();
    return inflight;
  };

  return {
    changed(ns, fields) {
      if (stopped || ns.length === 0) return;
      for (const n of ns.map(String)) pending.set(n, { ...pending.get(n), ...fields });
      soon();
    },
    chose(journal, n, choice) {
      if (stopped) return;
      recovery = { journal, songs: { ...(recovery?.journal === journal ? recovery.songs : {}), [n]: choice } };
      soon();
    },
    flush,
    busy: () => unsaved() || inflight !== null,
    stopped: () => stopped,
  };
}
