import { z } from "zod";
import { styleSlots } from "@presenter-garage/core/lib/style";
import { findThemes, readFoundFile } from "../workspace";
import { readThemeStyles } from "../themes";
import { whole } from "./operation";
import { inRoot } from "./lean";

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
        path: inRoot(root, file),
        styles: styles.map((style, styleIndex) => ({ styleIndex, name: style.name, textBoxes: styleSlots(style) })),
      });
    } catch (e) {
      unreadable.push({ path: inRoot(root, file), reason: (e as Error).message });
    }
  }
  return { root, ...(themes.length > 0 && { themes }), ...(unreadable.length > 0 && { unreadable }) };
}

/** What `plan_edits` says of `applyStyles`, in its description. */
export const APPLY_STYLES_SAID =
  "`applyStyles` restyles slides as ProPresenter's 'apply theme slide' does, from a theme's style (`theme`, and " +
  "`style` by name or styleIndex, from list_themes) or another presentation's slide (`fromPresentation`, and `style` " +
  "its slideIndex): each element is replaced by the style's, its words put in the style's text boxes. `restyles` " +
  "says which slides each leaves alone and why: `listed` (`skipSlides`), `macro` (`skipMacros`), `distinctMacro` " +
  "(another macro than most slides, often a title), `otherElements` (an image or shape, unless " +
  "`replaceOtherElements`), `moreTextThanStyle`, `notASlide`, `hasLook` (has it already), `notChosen` (outside " +
  "`slides`). A presentation restyled has no other change in the plan. ";

const slideIndex = whole();

/** `plan_edits`' `applyStyles`: one presentation to restyle, and how, listed under it in `files`. */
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
