import type { SlideAt, StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import type { I18n } from "../../i18n";

/** One structural change in words. */
export function describeDifference(d: StructureDifference, { t, f }: Pick<I18n, "t" | "f">): string {
  const h = t.tools.presentations.history;
  const at = ({ slide, group }: SlideAt) => (group ? f(h.slideInGroup, { slide, group }) : f(h.slideAt, { slide }));
  const s = h.structure;
  switch (d.kind) {
    case "slideAdded":
    case "slideRemoved":
      return f(s[d.kind], { at: at(d.at) });
    case "slideMoved":
      return f(s.slideMoved, { from: at(d.from), to: at(d.to) });
    case "macroAdded":
    case "macroRemoved":
      return f(s[d.kind], { macro: d.macro, at: at(d.at) });
    case "macroSwitched":
      return f(d.on ? s.macroOn : s.macroOff, { macro: d.macro, at: at(d.at) });
    case "arrangementChanged":
      return f(s.arrangementChanged, { name: d.name, from: d.from.join(", "), to: d.to.join(", ") });
    default:
      return f(s[d.kind], d);
  }
}
