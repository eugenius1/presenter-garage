import { applyFixes } from "../fixes";
import { checkPresentationFidelity, decodePresentation, slidesInOrder } from "../presentation";
import { planStructure } from "../structure-plan";
import { encodeLook, planStyle, slideOf, StyleError, type SlidePlan, type SlideStyle, type StyleOptions } from "../style";
import { lookChanges } from "../style-look";

/**
 * A presentation's slides given `style`'s look as `plan_edits`' `applyStyles`
 * plans it and `applyFixes()` writes it: a change a slide, each slide
 * `planStyle()` leaves alone left alone, and so is one with the look already.
 * `plan` is what `planStyle()` says of every slide, `written` how many of
 * them reached `applyFixes()`.
 */
export function applyStyle(
  bytes: Uint8Array,
  style: SlideStyle,
  options: StyleOptions = {},
): { bytes: Uint8Array; plan: SlidePlan[]; written: number } {
  if (!checkPresentationFidelity(bytes).exportSafe) throw new StyleError("lossy");
  const raw = decodePresentation(bytes);
  const plan = planStyle(raw, style, options);
  const slides = slidesInOrder(raw);
  const look = { name: style.name, look: encodeLook(style) };
  const requests = plan
    .filter((p) => !p.skip && lookChanges(slideOf(slides[p.slideIndex].cue), style).length > 0)
    .map((p) => ({ kind: "applyStyle" as const, slideIndex: p.slideIndex, style: look }));
  if (requests.length === 0) return { bytes, plan, written: 0 };
  return { bytes: applyFixes(bytes, planStructure(raw, requests, {})), plan, written: requests.length };
}
