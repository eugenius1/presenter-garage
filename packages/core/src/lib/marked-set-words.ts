import type { I18n } from "../i18n/core";
import type { MarkedCopy, MarkedSet } from "./marked-set";

/**
 * A duplicate set as said beside a copy's rename (`MarkedSet`): in the
 * summary, the copy kept and how this one compares with it, so the person
 * sees what they would lose before ticking it; in the details, every copy of
 * the set, the kept one included, by name and library, how it compares with
 * the kept one, and whether it is renamed by its own change or left because
 * playlists play it; and for a copy whose words differ, the lines only it has.
 */
export function markedSetWords({ t, f, list }: I18n, q: (text: string) => string) {
  const m = t.change.markedSet;
  const copy = ({ name, library }: MarkedCopy) => (library === undefined ? q(name) : f(m.copy, { name: q(name), library }));

  /** How a copy compares with the kept one, in a phrase. */
  const difference = (c: MarkedCopy): string => {
    const percent = f(m.percent, { n: Math.round((c.similarity ?? 1) * 100) });
    switch (c.likeness) {
      case "kept":
        return m.kept;
      case "identical":
        return m.identical;
      case "sameWords":
        return f(m.sameWords, { what: list((c.differs ?? []).map((d) => m.layout[d])) });
      case "reordered":
        return f(m.reordered, { percent });
      case "variant": {
        const g = c.groups;
        const names = (groups: readonly string[]) => list([...new Set(groups)].map(q));
        return [
          f(m.variant, { percent }),
          ...(g?.extra.length ? [f(m.onlyHere, { groups: names(g.extra) })] : []),
          ...(g?.missing.length ? [f(m.missing, { groups: names(g.missing) })] : []),
          ...(g?.changed.length ? [f(m.reworded, { groups: names(g.changed) })] : []),
          ...(g?.order ? [m.order] : []),
        ].join("; ");
      }
    }
  };

  const line = (c: MarkedCopy): string => {
    const said = { copy: copy(c), difference: difference(c) };
    if (c.likeness === "kept") return f(m.copyLine, said);
    if (c.self) return f(m.thisOne, said);
    if (c.alreadyMarked && c.playlists?.length) return f(m.alreadyMarkedPlayed, { ...said, playlists: list(c.playlists.map(q)) });
    if (c.alreadyMarked) return f(m.alreadyMarked, said);
    if (c.playlists?.length) return f(c.playlists.length === 1 ? m.inPlaylist : m.inPlaylists, { ...said, playlists: list(c.playlists.map(q)) });
    return f(m.ownChange, said);
  };

  return {
    /** The copy kept, and how this one compares with it: one sentence of the rename's summary. */
    summary(set: MarkedSet): string | undefined {
      const kept = set.copies.find((c) => c.likeness === "kept");
      const self = set.copies.find((c) => c.self);
      return kept && self ? f(m.keptSummary, { copy: copy(kept), difference: difference(self) }) : undefined;
    },
    /** Every copy of the set, a line each, and the lines only this copy has. */
    details(set: MarkedSet): string[] {
      const onlyHere = set.copies.find((c) => c.self)?.onlyHere ?? [];
      return [...set.copies.map(line), ...(onlyHere.length ? [f(m.linesOnlyHere, { lines: onlyHere.map(q).join(", ") })] : [])];
    },
  };
}
