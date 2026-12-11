import { createI18n, detectLanguage, type Lang } from "@presenter-garage/core/i18n/core";
import { editSlides, isLine } from "@presenter-garage/core/lib/edit";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import type { ChangeOnSlides, LineChange } from "@presenter-garage/core/lib/change-view";
import { plannedChange, type AppliedFile, type PlannedFile } from "@presenter-garage/node/edits";

/**
 * What the MCP server's form and page share about saying a change: each
 * edit of a plan as a person is shown it, what they are told before a
 * write, and the language a form speaks where the plan names none. The
 * words themselves are core's (`change-words.ts`), in the person's
 * language; what the model reads stays English.
 */

/** Each edit of a file as a person is shown it, with the slides it is on. */
export function shownChanges(file: PlannedFile): ChangeOnSlides[] {
  return file.edits.map(({ n, edit, styling }) => {
    if (!isLine(edit)) return { change: plannedChange(n, edit), slides: editSlides(edit) };
    const line: LineChange = {
      n,
      kind: "line",
      slideIndex: edit.slideIndex,
      ...(edit.groupName !== undefined && { group: edit.groupName }),
      boxIndex: edit.boxIndex,
      lineIndex: edit.lineIndex,
      ...(edit.insert && { insert: edit.insert }),
      before: edit.before,
      after: edit.after,
      ...(styling && { styling }),
    };
    return { change: line, slides: [edit.slideIndex] };
  });
}

/** Whether anything in these files is in a Cloud workspace, and in a database at all: what a person is told before a write. */
export const writingTo = (files: readonly PlannedFile[]) => ({
  cloud: files.some((file) => file.database?.cloud === true),
  database: files.some((file) => file.database !== undefined),
});

/** What a person is told before anything in these files is written, in `lang`: a Cloud workspace's warning, and to close ProPresenter. */
export function beforeWriting(files: readonly PlannedFile[], lang: Lang = "en"): { cloud: string; closed: string } {
  const { cloud, closed } = wordsFor(lang).beforeWriting(writingTo(files));
  return { cloud: cloud ? `${cloud} ` : "", closed };
}

/**
 * The language of the person at this computer, for a form whose plan names
 * none: the locale the server was started in (the first of `LC_ALL`,
 * `LC_MESSAGES` and `LANG` set, else what `Intl` says), and English where
 * that is not French.
 */
export function osLanguage(env: NodeJS.ProcessEnv = process.env): Lang {
  // The first of these that is set decides, as it does for every program: LANG=fr_FR under LC_ALL=de_DE is German, so English here.
  const set = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(Boolean) ?? Intl.DateTimeFormat().resolvedOptions().locale;
  // fr_FR.UTF-8@euro as fr-FR; C and POSIX name no language.
  const tag = set.replace(/[.@].*$/, "").replace(/_/g, "-");
  return tag === "C" || tag === "POSIX" ? "en" : detectLanguage([tag]);
}

/** An outcome for the model: each refusal said in the app's own English sentence, the system's words after it. */
export function sayRefusals<R extends { files: Pick<AppliedFile, "reason" | "detail">[] }>(run: R): R {
  const refusals = createI18n("en").t.tools.presentations.refusals;
  return { ...run, files: run.files.map((file) => (file.reason ? { ...file, detail: [refusals[file.reason], file.detail].filter(Boolean).join(": ") } : file)) };
}
