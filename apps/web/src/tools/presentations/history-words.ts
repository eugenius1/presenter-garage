import type { SlideAt, StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import type { I18n } from "../../i18n";

/** One structural change in words. A group with no name reads as the slide view shows it, "(no group)". */
export function describeDifference(d: StructureDifference, { t, f }: Pick<I18n, "t" | "f">): string {
  const h = t.tools.presentations.history;
  const at = ({ slide, group }: SlideAt) => (group ? f(h.slideInGroup, { slide, group }) : f(h.slideAt, { slide }));
  const s = h.structure;
  const group = (name: string) => name || h.noGroup;
  const groups = (names: readonly string[]) => names.map(group).join(", ");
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
    case "macrosReordered":
      return f(s.macrosReordered, { at: at(d.at), from: d.from.join(", "), to: d.to.join(", ") });
    case "groupsReordered":
      return f(s.groupsReordered, { from: groups(d.from), to: groups(d.to) });
    case "groupRelinked":
      return f(s.groupRelinked, { name: group(d.name), from: d.from || h.noLink, to: d.to || h.noLink });
    case "arrangementChanged":
      return f(s.arrangementChanged, { name: d.name, from: groups(d.from), to: groups(d.to) });
    case "groupAdded":
    case "groupRemoved":
      return f(s[d.kind], { name: group(d.name) });
    case "groupRenamed":
      return f(s.groupRenamed, { from: group(d.from), to: group(d.to) });
    case "groupRecoloured":
      return f(s.groupRecoloured, { name: group(d.name), from: d.from, to: d.to });
    default:
      return f(s[d.kind], d);
  }
}
