import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createI18n, type Lang } from "@presenter-garage/core/i18n/core";
import { paragraphs } from "@presenter-garage/core/lib/paragraphs";
import { recoveryWords, type RecoverySong } from "@presenter-garage/core/lib/recovery-words";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import { closeSeen, shownAs, type FoundJournal, type JournalSong, type JournalState } from "@presenter-garage/node/journal";
import type { RecoveryChoice } from "@presenter-garage/node/recovery";
import { inRoot, lean } from "@presenter-garage/node/operations/lean";
import { sayRefusals } from "@presenter-garage/node/operations/review-ops";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import { UserError } from "@presenter-garage/node/workspace";
import { CONFIRM_TIMEOUT_MS } from "./answer";
import type { RecoveryView } from "@presenter-garage/core/lib/review-data";

/**
 * A run stopped between its songs and its playlists (#189), found at the
 * start of `apply_edits` in the workspace it writes: the person chooses,
 * song by song, to finish it or put the song back, and nothing else is
 * written in that call. Asked by elicitation where the client can ask,
 * with what the person chose on a review's page already filled in; taken
 * from that page alone where it cannot, and only for the run the page
 * showed them. Never chosen by the model: no tool takes a choice. One whose
 * files no longer match its record is said to the person instead, and
 * closed once they have seen it. Writing is `applyRecovery()`'s, under the
 * four guards.
 */

type Open = FoundJournal & { state: Extract<JournalState, { kind: "open" }> };
type Mismatch = FoundJournal & { state: Extract<JournalState, { kind: "mismatch" }> };

/** What the review's page recorded of a stopped run: which it showed, and what the person chose there, song by song. */
export interface PageRecovery {
  journal: string;
  /** What the page last showed of it: only a run shown as no longer recoverable is closed as seen. */
  state?: "open" | "mismatch";
  /** Which files it showed no longer matching, and how (`shownAs()`): closed as seen only while they still read so. */
  seen?: string;
  songs?: Record<string, RecoveryChoice>;
}

/** What `apply_edits` answers when it recovered a stopped run, or was turned down, instead of applying. */
export interface RecoveryResult {
  answer: "accept" | "decline" | "cancel" | "notAsked";
  root?: string;
  recovered?: { backupFolder?: string; files: unknown[]; closed?: true; unwritten?: number };
  next: string;
}

const CHOICES: readonly RecoveryChoice[] = ["finish", "putBack"];

/** A file of the run, as the person reads it: inside the workspace, relative to it. */
const shown = (root: string, file: string) => inRoot(root, file);

/** Each song the run moved, its paths in the workspace, with the entries finishing it would update. */
const songsOf = (found: Open, root: string): RecoverySong[] =>
  found.state.moved.map((song) => ({
    n: song.n,
    from: shown(root, song.from),
    to: shown(root, song.to),
    // Each said by itself: a view holds its playlist as the whole run leaves it, which a recovery choosing song by song may not.
    // Every change of a journal taken is an entry following one of its songs (`trusted()`), so none finishing writes is left out here.
    entries: found.journal.playlists.changes
      .filter((c) => c.follows === song.n && c.change.kind === "followSong")
      .map(({ change, view }) => ({ playlist: (change as { playlist: string }).playlist, view })),
  }));

/** A stopped run as a review's page offers it, with what the person chose there for it, if they did. */
export function recoveryView(found: FoundJournal, root: string, page: PageRecovery | undefined): RecoveryView | undefined {
  if (found.state.kind === "mismatch") {
    return { kind: "mismatch", journal: found.hash, backup: found.backupFolder, why: found.state.why.map(({ path: p, how }) => ({ path: shown(root, p), how })) };
  }
  if (found.state.kind !== "open") return undefined;
  const others = found.journal.playlists.others;
  return {
    kind: "open",
    journal: found.hash,
    songs: songsOf(found as Open, root),
    ...(others > 0 && { others }),
    chosen: pageChoices(found, page) ?? {},
  };
}

/** The form asking the person, song by song, to finish the run or put the song back: no choice made for them but on their own page. */
export function recoveryRequest(found: Open, root: string, lang: Lang, saved?: Record<string, RecoveryChoice>) {
  const { t } = createI18n(lang);
  const r = t.recovery;
  const words = recoveryWords(lang);
  const songs = songsOf(found, root);
  const said = words.songs(songs);
  const properties: Record<string, { type: "string"; title: string; description: string; oneOf: { const: string; title: string }[]; default?: string }> = {};
  songs.forEach((song, i) => {
    const own = saved?.[String(song.n)];
    properties[`song${song.n}`] = {
      type: "string",
      title: said[i].title,
      description: said[i].description.join("\n"),
      oneOf: CHOICES.map((choice) => ({ const: choice, title: r[choice] })),
      ...(own && { default: own }),
    };
  });
  return {
    message: paragraphs(
      // What it writes into, as the confirmation form says it: a folder of `.pro` files, its path on a line of its own.
      wordsFor(lang).writingToLines({ name: root, database: false, cloud: false }),
      ...words.stopped(songs.length, found.journal.playlists.others),
      [r.closeFirst, t.change.backedUp, r.notApplied]
    ),
    requestedSchema: { type: "object" as const, properties, required: Object.keys(properties) },
  };
}

/** Told to the person where a stopped run can no longer be recovered: nothing to choose, only to have seen it. */
export function mismatchRequest(found: Mismatch, root: string, lang: Lang) {
  const { t } = createI18n(lang);
  const why = found.state.why.map(({ path: p, how }) => ({ path: shown(root, p), how }));
  return {
    message: paragraphs(...recoveryWords(lang).mismatch(why, found.backupFolder), [t.recovery.seen]),
    requestedSchema: { type: "object" as const, properties: {} },
  };
}

/** The choices of a form's answer or a page's, song by song (`of` reads one): every song moved given one of the two, or nothing is taken. */
function chosenIn(moved: readonly JournalSong[], of: (song: JournalSong) => unknown): Map<string, RecoveryChoice> {
  const choices = new Map<string, RecoveryChoice>();
  for (const song of moved) {
    const value = of(song);
    if (typeof value !== "string" || !CHOICES.includes(value as RecoveryChoice)) {
      throw new UserError("The person did not choose finish or put back for every song, so nothing was written. Apply again to ask them again.");
    }
    choices.set(song.from, value as RecoveryChoice);
  }
  return choices;
}

/** The page's choices for `found`, only if the page showed the person that very run: never another's, never a run it did not show. */
function pageChoices(found: FoundJournal, page: PageRecovery | undefined): Record<string, RecoveryChoice> | undefined {
  return page?.journal === found.hash ? page.songs : undefined;
}

/**
 * Before `apply_edits` writes anything in the workspace `made`: a run stopped
 * half done there, recovered as the person chooses, or said to them where
 * it no longer can be. Undefined where there is nothing to say and the apply
 * goes ahead: no such run, one still under way in another process, or one
 * no longer recoverable that the person has now seen (closed here).
 *
 * `page` is what a review's page recorded (absent for a form's plan): only
 * a review's page can stand in for a client that cannot ask.
 */
export async function recoverFirst(
  server: McpServer,
  session: WorkspaceSession,
  made: { root: string; backupDir: string },
  lang: Lang,
  page: { recovery?: PageRecovery } | undefined,
  signal: AbortSignal
): Promise<RecoveryResult | undefined> {
  const found = await session.unfinished(made);
  if (!found || found.state.kind === "inProgress") return undefined;
  const canAsk = !!server.server.getClientCapabilities()?.elicitation?.form;
  const ask = async (request: { message: string; requestedSchema: unknown }) => {
    try {
      return await server.server.elicitInput(request as Parameters<typeof server.server.elicitInput>[0], { timeout: CONFIRM_TIMEOUT_MS, signal });
    } catch (e) {
      throw new UserError(`No answer came back from the question about the run stopped half done (${(e as Error).message}), so nothing was written.`);
    }
  };
  const onPage = page === undefined ? "Plan with `review`: its page shows the person" : "Open the review again with open_review: its page shows the person";

  if (found.state.kind === "mismatch") {
    const mismatch = found as Mismatch;
    if (canAsk) {
      const reply = await ask(mismatchRequest(mismatch, made.root, lang));
      if (reply.action !== "accept") return { answer: reply.action, next: "Nothing was written. The person was told that a run stopped half done in this workspace can no longer be recovered here; apply again once they have seen it." };
    } else if (page?.recovery?.journal !== found.hash || page.recovery.state !== "mismatch" || page.recovery.seen !== shownAs(found.state)) {
      throw new UserError(
        `A run stopped half done in this workspace can no longer be recovered, and the person has not been told, so nothing was written. ${onPage} what was found, and where its backups are.`
      );
    }
    // Closed only while it still reads as the person was told: one that reads otherwise now is left, and nothing written.
    if (!(await closeSeen(session.journalsDir, mismatch))) {
      throw new UserError("The run stopped half done in this workspace reads differently now than when the person was told, so it was left as it is and nothing was written. Apply again.");
    }
    return undefined;
  }

  const open = found as Open;
  const saved = pageChoices(found, page?.recovery);
  let choices: Map<string, RecoveryChoice>;
  let answer: RecoveryResult["answer"];
  if (canAsk) {
    const reply = await ask(recoveryRequest(open, made.root, lang, saved));
    if (reply.action !== "accept") {
      return { answer: reply.action, next: "Nothing was written: a run stopped half done in this workspace waits for the person to finish it or put its songs back, and nothing else is applied until they do." };
    }
    if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was written.");
    choices = chosenIn(open.state.moved, (song) => reply.content?.[`song${song.n}`]);
    answer = "accept";
  } else {
    if (page === undefined || saved === undefined) {
      throw new UserError(
        `This MCP client cannot ask its user, and a run stopped half done in this workspace waits for them to finish it or put its songs back, so nothing was written. ${onPage} each song, to choose for.`
      );
    }
    choices = chosenIn(open.state.moved, (song) => saved[String(song.n)]);
    answer = "notAsked";
  }
  if (signal.aborted) throw new UserError("The call was cancelled before anything was written, so nothing was.");
  const run = await session.recover(made, found, choices, signal);
  const said = sayRefusals(run, made.root);
  return lean({
    answer,
    root: made.root,
    recovered: { backupFolder: run.backupFolder, files: said.files, ...(run.closed && { closed: true as const }), ...(run.unwritten > 0 && { unwritten: run.unwritten }) },
    // Recovered whether or not its journal could close yet: one left open is closed by the next look.
    next: run.recovered
      ? "The run stopped half done is recovered as the person chose. Nothing else was written: apply the plan again to write it."
      : "Not all of the run stopped half done could be recovered; each file's outcome says why. Nothing else was written; the next apply asks the person again.",
  }) as RecoveryResult;
}
