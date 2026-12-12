import type { Finding } from "../lib/rules";
import type { I18n } from "./core";

/**
 * A rule's finding as a sentence in the reader's language.
 *
 * Built from the finding's structured detail at the moment it is shown, never
 * stored, so the same findings read in French for a French team and in
 * English for anyone else. Group and macro names are quoted as stored: they
 * are ProPresenter's names, not ours to translate.
 */
export function describeFinding(i18n: I18n, finding: Finding): string {
  const { t, f, plural, quote, list } = i18n;
  const r = t.rules;
  const d = finding.detail;
  const names = (values: string[]) => list(values.map(quote));
  switch (d.kind) {
    case "text":
      return t.tools.presentations.kinds[d.issue];
    case "marker":
      return d.means === "repeat" && d.count !== undefined
        ? plural(r.repeatMarker, d.count, { marker: quote(d.marker) })
        : f(r.marker, { marker: quote(d.marker) });
    case "groupName":
      if (d.spacing !== undefined) return f(r.groupNameSpacing, { group: quote(d.group), listed: quote(d.spacing) });
      return f(r.groupName, { group: quote(d.group) });
    case "groupAfter":
      return f(r.groupAfter, { group: quote(d.group), after: quote(d.after) });
    case "firstGroup":
      return d.actual
        ? f(r.firstGroup, { actual: quote(d.actual), expected: quote(d.expected) })
        : f(r.firstGroupUnnamed, { expected: quote(d.expected) });
    case "lastGroup":
      return d.actual
        ? f(r.lastGroup, { actual: quote(d.actual), expected: quote(d.expected) })
        : f(r.lastGroupUnnamed, { expected: quote(d.expected) });
    case "repeatedGroup":
      return f(r.repeatedGroup, { group: quote(d.group), slide: d.firstSlide + 1 });
    case "slideMacros": {
      const parts: string[] = [];
      if (d.count === 0) parts.push(r.macrosNone);
      if (d.missing.length) parts.push(f(r.macrosMissing, { macros: names(d.missing) }));
      if (d.extra.length) parts.push(f(r.macrosExtra, { macros: names(d.extra) }));
      // Adding what is missing may still leave the slide short of its minimum.
      if (d.min !== undefined && d.count + d.missing.length < d.min) parts.push(plural(r.macrosTooFew, d.min));
      if (d.max !== undefined && d.count > d.max) parts.push(plural(r.macrosTooMany, d.max));
      if (d.disabled.length) parts.push(f(r.macrosDisabled, { macros: names(d.disabled) }));
      return parts.join(r.separator);
    }
    case "macroAlone":
      return f(r.macroAlone, { macro: quote(d.macro), others: names(d.others) });
    case "slideStyle": {
      const slides = (indexes: number[]) => plural(r.slides, new Set(indexes).size, { list: slideList(indexes) });
      if (d.boxFontOnly) return f(r.slideStyleBoxFont, { style: quote(d.style), slides: slides(d.differences.flatMap((x) => x.slides)) });
      // Two fields a person knows by one name, a background's colour and whether it shows, are said once, on every slide either is.
      const said = new Map<string, number[]>();
      for (const { property, slides: on } of d.differences) {
        const name = lookPropertyName(t, property);
        said.set(name, [...(said.get(name) ?? []), ...on]);
      }
      const differences = [...said].map(([property, on]) => f(r.slideStyleOn, { property, slides: slides(on) }));
      return f(r.slideStyle, { style: quote(d.style), differences: differences.join(r.separator) });
    }
  }
}

/** A look property in words, as a person knows it, or its path in the message where they have no name for it. */
export function lookPropertyName(t: I18n["t"], property: string): string {
  const key = LOOK_PROPERTIES[property];
  return key ? t.rules.lookProperties[key] : property;
}

/** The look properties a person has a name for; any other is shown by its path in the message, as ProPresenter's own vocabulary. */
const LOOK_PROPERTIES: Partial<Record<string, keyof I18n["t"]["rules"]["lookProperties"]>> = {
  textBoxes: "textBoxes",
  otherElements: "otherElements",
  elementOrder: "elementOrder",
  buildOrder: "buildOrder",
  "text.attributes.font": "boxFont",
  "rtf.fonts": "rtfFonts",
  "rtf.sizes": "rtfSizes",
  "rtf.colours": "rtfColours",
  "rtf.caps": "rtfCaps",
  "rtf.alignment": "rtfAlignment",
  "rtf.other": "rtfOther",
  bounds: "bounds",
  rotation: "rotation",
  opacity: "opacity",
  fill: "fill",
  stroke: "stroke",
  shadow: "shadow",
  feather: "feather",
  "text.scale_behavior": "scaleBehavior",
  "text.vertical_alignment": "verticalAlignment",
  "text.shadow": "textShadow",
  "text.margins": "margins",
  "text.attributes.capitalization": "capitalization",
  "text.attributes.paragraph_style": "paragraphStyle",
  "text.attributes.kerning": "kerning",
  "text.attributes.text_solid_fill": "textFill",
  "text.attributes.text_gradient_fill": "textGradient",
  "text.attributes.stroke_color": "textStroke",
  "slide.background_color": "background",
  "slide.draws_background_color": "background",
  "slide.size": "slideSize",
};

/** Slide numbers as a person reads them, runs shortened: 2–5, 7. */
function slideList(indexes: readonly number[]): string {
  const sorted = [...new Set(indexes)].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    runs.push(j > i + 1 ? `${sorted[i] + 1}–${sorted[j] + 1}` : j === i + 1 ? `${sorted[i] + 1}, ${sorted[j] + 1}` : `${sorted[i] + 1}`);
    i = j;
  }
  return runs.join(", ");
}

/** The finding's tier, and whether a person excepted it, as a short label. */
export function findingTags({ t, f }: I18n, finding: Finding): string {
  const tags = [f(t.rules.tier, { n: finding.tier })];
  if (finding.excepted !== undefined) {
    tags.push(finding.excepted ? f(t.rules.exceptedBecause, { reason: finding.excepted }) : t.rules.excepted);
  }
  return tags.join(", ");
}
