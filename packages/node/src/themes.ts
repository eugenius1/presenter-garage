import { StyleError, themeStyles, type SlideStyle } from "@presenter-garage/core/lib/style";
import { fold } from "@presenter-garage/core/lib/search";
import { findThemes, readWorkspaceFile, UserError } from "./workspace";

/**
 * A theme's slide styles, found by name in the workspace open: what
 * `list_themes` lists, what a `slide-style` rule compares slides with, and
 * what a style is planned from.
 */

/** A `StyleError` in words a model can act on; anything else is not ours to explain. */
export function styleProblem(e: unknown, source: string): unknown {
  if (!(e instanceof StyleError)) return e;
  switch (e.code) {
    case "lossy":
      return new UserError(
        `${source}: carries something the schema does not declare, so it cannot be read whole: its look is neither copied nor compared with.`
      );
    case "noSuchSlide":
      return new UserError(`${source} has no slide ${e.params.slide} (slideIndex ${Number(e.params.slide) - 1}).`);
    case "noTextBox":
      return new UserError(`The style "${e.params.style}" has no text box to put words in.`);
    default:
      return new UserError(`${source}: ${e.message}`);
  }
}

/** A theme's styles, or why they cannot be read, as a `UserError` naming `source`. */
export function readThemeStyles(bytes: Uint8Array, source: string): SlideStyle[] {
  try {
    return themeStyles(bytes);
  } catch (e) {
    if (e instanceof StyleError) throw styleProblem(e, source);
    throw new UserError(`${source}: not a ProPresenter theme (${(e as Error).message}).`);
  }
}

/**
 * One style of a theme in `roots`: the theme by its name as `list_themes`
 * gives it, or the path of its `Theme` file; the style by its name or its
 * `styleIndex`, or the theme's only style when none is named. A name two
 * themes, or two of a theme's styles, answer to is refused rather than
 * guessed at: comparing with, or restyling to, the wrong one of two would
 * say nothing true.
 */
export async function themeStyle(roots: readonly string[], theme: string, style: string | number | undefined): Promise<SlideStyle> {
  return (await findThemeStyle(roots, theme, style)).style;
}

/**
 * `themeStyle()`, with where the style was found: its theme's name and
 * file, its `styleIndex`, and what `stored` read of the file, from whose
 * bytes the style is then read. `stored` reads a theme of a ProPresenter
 * 22 workspace from one snapshot, so its style and the document a restyle
 * copies it from are the same; a file gives nothing, and is read as one.
 */
export async function findThemeStyle<T extends { bytes: Uint8Array }>(
  roots: readonly string[],
  theme: string,
  style: string | number | undefined,
  stored?: (file: string) => Promise<T | undefined>
): Promise<{ style: SlideStyle; index: number; name: string; file: string; stored?: T }> {
  const wanted = fold(theme);
  const named = (await findThemes(roots)).filter((t) => fold(t.name) === wanted);
  if (named.length > 1) {
    throw new UserError(`${named.length} themes are named "${theme}": ${named.map((t) => t.file).join(", ")}. Name one by its path.`);
  }
  let file: string;
  let bytes: Uint8Array;
  try {
    ({ path: file, bytes } = await readWorkspaceFile(roots, named[0]?.file ?? theme));
  } catch (e) {
    if (named.length || !(e instanceof UserError)) throw e;
    throw new UserError(`No theme named "${theme}". \`list_themes\` lists the themes there are.`);
  }
  const read = await stored?.(file);
  const styles = readThemeStyles(read?.bytes ?? bytes, theme);
  const found = (index: number) => ({ style: styles[index], index, name: named[0]?.name ?? theme, file, ...(read && { stored: read }) });
  const names = styles.map((s, i) => `${i}: ${s.name}`).join(", ");
  if (style === undefined) {
    if (styles.length === 1) return found(0);
    throw new UserError(`Theme "${theme}" has ${styles.length} styles; name one, by its name or styleIndex: ${names}.`);
  }
  if (typeof style === "number") {
    if (!styles[style]) throw new UserError(`No style ${style} in theme "${theme}". It has: ${names}.`);
    return found(style);
  }
  const matching = styles.flatMap((s, i) => (fold(s.name) === fold(style) ? [i] : []));
  if (matching.length > 1) {
    throw new UserError(`Theme "${theme}" has ${matching.length} styles named "${style}" (styleIndex ${matching.join(", ")}); name one by its styleIndex.`);
  }
  if (!matching.length) throw new UserError(`No style "${style}" in theme "${theme}". It has: ${names}.`);
  return found(matching[0]);
}
