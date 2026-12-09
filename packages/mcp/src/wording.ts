import { createI18n } from "@presenter-garage/core/i18n/core";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import { canonical, colorName, type GroupLink, type MacroRef, type SlidePlace, type StructureChange } from "@presenter-garage/core/lib/structure";
import type { PlannedFile } from "@presenter-garage/node/edits";

/**
 * How a change is said to the person choosing it, wherever they choose: the
 * confirmation form, the review page, and the notes a model reads back. One
 * place, so a change never reads one way in a form and another on the page.
 */

const { t } = createI18n("en");

/** `slide 3`, `slides 3, 4`, `no slides`. */
const slidesSaid = (slides: readonly number[]) =>
  slides.length === 0 ? "no slides" : slides.length === 1 ? `slide ${slides[0] + 1}` : `slides ${slides.map((i) => i + 1).join(", ")}`;

/** Where a structural change is, for its tick box's title. */
export function changeWhere(change: StructureChange): string {
  switch (change.kind) {
    case "renameGroup":
      return `group ${change.groupIndex + 1}, ${slidesSaid(change.slides)}`;
    case "dropGroup":
      return `group ${change.groupIndex + 1}, ${slidesSaid(change.slides)}`;
    case "moveSlide":
      return `slide ${change.slideIndex + 1}, ${change.from.groupName} → ${change.to.groupName}`;
    case "removeSlide":
      return `slide ${change.slideIndex + 1}, ${change.groupName}`;
    case "addSlide":
      return `new slide in ${change.to.groupName}`;
    default:
      return [`slide ${change.slideIndex + 1}`, change.groupName].filter(Boolean).join(", ");
  }
}

/** Where a slide is or goes, in words: its group, and its neighbour there. */
const placeSaid = (place: SlidePlace) =>
  `group “${place.groupName}”, ` +
  (place.beforeSlide !== undefined
    ? `before slide ${place.beforeSlide + 1}`
    : place.afterCue !== undefined
      ? `right after slide ${place.afterSlide! + 1}`
      : place.afterSlide !== undefined
        ? "at its end, after any slide an earlier change here puts there"
        : "at its end; it holds no slides now");

/** A slide's lines as one line of text. */
const linesSaid = (lines: readonly string[]) => (lines.length === 0 ? "no text" : `“${lines.join(" ⏎ ")}”`);

/**
 * A structural change as it is and as it would be, every part of it that
 * changes said: a group's name, its colour and the configured group it is
 * tied to; a macro, and the collection the slide records it in.
 */
export function describeChange(change: StructureChange): string {
  switch (change.kind) {
    case "addMacro": {
      const said = [`Macro added: “${change.macro.name}”, after the slide's other actions, switched on.`];
      if (change.macro.collection) said.push(`The slide records it in collection “${change.macro.collection.name}”.`);
      said.push(`Stored as the macro on slide ${change.template.slideIndex + 1} is, any delay or label it has included, with its own uuid.`);
      return said.join(" ");
    }
    case "moveSlide": {
      const now = `group “${change.from.groupName}”, ${change.from.beforeSlide === undefined ? "its last slide" : `before slide ${change.from.beforeSlide + 1}`}`;
      return `Slide moved: ${now} → ${placeSaid(change.to)}. Its text, macros and everything else on it go with it.`;
    }
    case "duplicateSlide":
      return (
        `Slide copied: a new slide in ${placeSaid(change.to)}, the same as slide ${change.slideIndex + 1} ` +
        "as it will read once any other change to it that is ticked here is made, with uuids of its own. Slide " +
        `${change.slideIndex + 1} stays where it is.`
      );
    case "addSlide": {
      // What the template's box reads that the new words replace: its lines changed or removed. One whose lines are all kept,
      // the new words only adding to them, is said so, never as replacing no text.
      const replaced = [...new Set(change.fixes.filter((f) => !f.insert).map((f) => f.before))];
      const box =
        change.fixes.length === 0
          ? "the first of its text boxes holding words already reading these"
          : replaced.length === 0
            ? `the first of its text boxes holding words keeping its lines, with ${linesSaid(change.fixes.flatMap((f) => (f.after === null ? [] : [f.after])))} added`
            : `the first of its text boxes holding words given these instead of ${linesSaid(replaced)}`;
      return (
        `Slide added: a new slide in ${placeSaid(change.to)}, reading ${linesSaid(change.lines)}. It is made from slide ` +
        `${change.template.slideIndex + 1}, as that slide will read once any other change to it ticked here is made: its look, its ` +
        `macros and any other text box as they are, with uuids of its own, and ${box}. Slide ${change.template.slideIndex + 1} stays as it is.`
      );
    }
    case "removeSlide": {
      const macros = change.macros.length > 0 ? ` It triggers ${change.macros.map((m) => `“${m}”`).join(", ")}, which go with it.` : "";
      return `Slide removed from group “${change.groupName}”: ${linesSaid(change.lines)}.${macros}`;
    }
    case "dropGroup": {
      const said = [
        change.slides.length === 0
          ? `Group dropped: “${change.name}”, which holds no slides.`
          : `Group dropped: “${change.name}”, once ${slidesSaid(change.slides)} ${change.slides.length === 1 ? "is" : "are"} moved or removed by the other changes here. ` +
            "Untick one of those and nothing in this presentation is written.",
      ];
      for (const { name, positions } of change.arrangements) {
        said.push(`Taken out of arrangement “${name}” too, where it is ${count(positions.length, "time")} (place ${positions.map((p) => p + 1).join(", ")}).`);
      }
      return said.join(" ");
    }
  }
  if (change.kind === "swapMacro") {
    const { before, after } = change;
    // Names alone where they differ; with uuids where they do not, so nothing written goes unsaid.
    const sameName = before.name === after.name;
    const macro = (ref: MacroRef) => (sameName ? `“${ref.name}” (${ref.uuid ?? "no uuid"})` : `“${ref.name}”`);
    const said = [`Macro swapped: ${macro(before)} → ${macro(after)}.`];
    if (after.collection && canonical(after.collection) !== canonical(before.collection)) {
      const sameCollection = before.collection?.name === after.collection.name;
      const collection = (c: MacroRef["collection"]) => (c ? `“${c.name}”${sameCollection ? ` (${c.uuid ?? "no uuid"})` : ""}` : "none");
      said.push(`The slide records it in collection ${collection(after.collection)} instead of ${collection(before.collection)}.`);
    }
    if (after.actionName !== before.actionName) said.push(`Its action is renamed to match: “${before.actionName}” → “${after.actionName}”.`);
    return said.join(" ");
  }
  const { before, after, restored, configured } = change;
  const said = [before.name === after.name ? `Group “${after.name}”, its name kept.` : `Group renamed: “${before.name}” → “${after.name}”.`];
  // Whose colour and tie these are: the configured group's, or the revision's a revert puts back.
  const source = restored ? "as the revision has it" : "as the configured group has it";
  // Compared exactly, not as shown: a difference too small to show is still written, and still said.
  if (canonical(before.color) !== canonical(after.color)) {
    const shown = colorName(before.color) === colorName(after.color) ? " (the same to the eye, set exactly)" : "";
    said.push(`Colour: ${colorName(before.color)} → ${colorName(after.color)}, ${source}${shown}.`);
  }
  // Said alike on both sides, though a workspace's group often keeps the uuid without the name a rename writes: by
  // the configured group's name, its uuid only where no configured group has it, or beside a name both sides share.
  const [wasName, willName] = [before.link?.name ?? configured?.before, after.link?.name ?? configured?.after];
  const tie = (link: GroupLink | undefined, name: string | undefined) => {
    if (!name) return link?.uuid ? `uuid ${link.uuid}` : "none";
    return wasName === willName && link?.uuid ? `“${name}” (${link.uuid})` : `“${name}”`;
  };
  const [was, will] = [tie(before.link, wasName), tie(after.link, willName)];
  if (before.link && !after.link) said.push(`No longer tied to configured group ${was}, ${restored ? "as the revision has it" : "which it would no longer be"}.`);
  else if (after.link && canonical(after.link) !== canonical(before.link)) {
    said.push(`Tied to configured group ${will} instead of ${was}${restored ? ", as the revision has it" : ""}.`);
  }
  said.push("Arrangements name groups by uuid, which does not change, so each keeps the group where it was.");
  return said.join(" ");
}

/**
 * Where a line is, for its tick box's title. Box and line too: a slide can
 * hold the same line twice, and a person choosing one of them has to be able
 * to tell which.
 */
export function lineWhere(fix: LineFix): string {
  return [
    `slide ${fix.slideIndex + 1}`,
    fix.groupName,
    `text box ${fix.boxIndex + 1}, ${fix.insert ? `new line ${fix.insert} line` : "line"} ${fix.lineIndex + 1}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * A line as it is and as it would read. An added line as it would read, and
 * the line it goes beside as it reads now, so it can be placed without the
 * slide in front of them.
 */
export function lineSaid(fix: LineFix, styling?: string[]): string {
  return (
    (fix.insert
      ? `Added ${fix.insert} ${fix.before ? `“${fix.before}”` : "an empty line"}: “${fix.after}”`
      : `“${fix.before}” → ${fix.after === null ? "line removed" : `“${fix.after}”`}`) +
    (styling ? `. Styling: ${styling.join("; ")}.` : "")
  );
}

/** What a person is told before anything in these files is written: a Cloud workspace's warning, and to close ProPresenter. */
export function beforeWriting(files: readonly PlannedFile[]): { cloud: string; closed: string } {
  return {
    cloud: files.some((file) => file.workspace?.cloud) ? `${t.tools.presentations.cloudWrite} ` : "",
    closed: files.some((file) => file.workspace)
      ? "Quit ProPresenter first: while it has the workspace open, nothing is written."
      : "If ProPresenter has one of these open, close it first: ProPresenter may save its own copy over the change.",
  };
}

/** `3 lines`, `1 line`. */
export const count = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;

