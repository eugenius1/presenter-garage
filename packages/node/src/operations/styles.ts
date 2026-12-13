import { z } from "zod";
import { styleSlots } from "@presenter-garage/core/lib/style";
import { findThemes, readFoundFile } from "../workspace";
import { readThemeStyles } from "../themes";
import { MAX_REVIEW_LINES } from "../edits";

/** Themes and slide styles: `list_themes`, and `plan_edits`' `applyStyles`. */

/**
 * The slide styles each theme offers, in the theme's own order.
 *
 * A theme that cannot be read is named with why rather than left out, so an
 * absent theme is never mistaken for one that is not there.
 */
export async function listThemes(root: string) {
  const themes: { name: string; path: string; styles: { styleIndex: number; name: string; textBoxes: number }[] }[] = [];
  const unreadable: { path: string; reason: string }[] = [];
  for (const { name, file } of await findThemes([root])) {
    try {
      const styles = readThemeStyles((await readFoundFile(file)).bytes, name);
      themes.push({
        name,
        path: file,
        styles: styles.map((style, styleIndex) => ({ styleIndex, name: style.name, textBoxes: styleSlots(style) })),
      });
    } catch (e) {
      unreadable.push({ path: file, reason: (e as Error).message });
    }
  }
  return { themes, unreadable };
}

/** What `plan_edits` says of `applyStyles`, in its description. */
export const APPLY_STYLES_SAID =
  "`applyStyles` gives a presentation's slides a look, as ProPresenter's 'apply theme slide' does: from a theme's " +
  "style (`theme`, and `style` by name or styleIndex as list_themes gives them) or from a slide of another " +
  "presentation (`fromPresentation`, and `style` its slideIndex). Every element of each slide is replaced by the " +
  "style's, and its words go into the style's text boxes, so a slide holding an image or shape is left alone unless " +
  "`replaceOtherElements`. Each slide restyled is a change of its own, shown with its look as it is and as it would " +
  "be; `restyles` says, for each presentation, which slides are left alone and why: `listed` (in `skipSlides`), " +
  "`macro` (triggers one of `skipMacros`), `distinctMacro` (carries another macro than most slides, usually a title " +
  "slide), `otherElements`, `moreTextThanStyle` (more text boxes than the style), `notASlide`, `hasLook` (has the " +
  "look already), `notChosen` (outside `slides`). A presentation restyled has no other change in the same plan. ";

const slideIndex = z.number().int().min(0);

/** One presentation to restyle, and how: without its path, as `plan_edits`' `files` lists it under the file. */
export const APPLY_STYLE = z.object({
  theme: z.string().optional().describe("Take the style from this theme, by name as list_themes gives it."),
  fromPresentation: z.string().optional().describe("Or take it from a slide of this presentation."),
  style: z
    .union([z.string(), slideIndex])
    .optional()
    .describe(
      "With theme: the style's name or styleIndex (optional when the theme has one). With " +
        "fromPresentation: the slideIndex of the slide to copy, as read_presentation gives it."
    ),
  slides: z.array(slideIndex).optional().describe("Only these slideIndexes; by default every slide not left alone."),
  skipSlides: z.array(slideIndex).optional().describe("slideIndexes to leave alone."),
  skipMacros: z.array(z.string()).optional().describe("Leave alone any slide triggering one of these macros."),
  skipDistinctMacro: z.boolean().optional().describe("Leave alone slides carrying a different macro from most (default true)."),
  replaceOtherElements: z.boolean().optional().describe("Restyle slides holding images or shapes too, which removes them (default false)."),
});

/** `plan_edits`' `applyStyles`: the presentations to restyle, and how. */
export const APPLY_STYLES = z
  .array(APPLY_STYLE.extend({ path: z.string().describe("The presentation to restyle.") }))
  .max(MAX_REVIEW_LINES)
  .optional();
