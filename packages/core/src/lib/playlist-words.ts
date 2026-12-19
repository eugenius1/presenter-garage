import { createI18n, type Lang } from "../i18n/core";
import type { ChangeSaid } from "./change-words";
import type { PlaylistRefusal } from "./playlist-change";
import type { PlaylistChangeView } from "./playlist-view";

/**
 * A playlist change in a person's language, from the facts its view holds:
 * what it does, in a line, then the playlist it changes as it is and as it
 * would be. Every surface that asks a person to tick one says it so.
 */
export function playlistWords(lang: Lang) {
  const { t, f, list } = createI18n(lang);
  const p = t.playlistChange;
  const q = (text: string) => `${t.change.quoteOpen}${text}${t.change.quoteClose}`;
  const names = (items: readonly string[]) => (items.length === 0 ? p.empty : list(items.map((name) => q(name || p.unnamed))));

  /** Where a change is, for its tick box's title. */
  const where = (view: PlaylistChangeView) => (view.where === "" ? p.atTop : f(p.at, { where: q(view.where) }));

  function said(view: PlaylistChangeView): ChangeSaid {
    const w = q(view.where);
    const entry = view.place === undefined ? q(view.entry || p.unnamed) : f(p.placed, { entry: q(view.entry || p.unnamed), place: String(view.place) });
    // An arrangement with no name is still one of the song's: only none at all is the song's own.
    const arrangement = (name?: string) => (name === undefined ? p.ownArrangement : q(name || p.unnamed));
    const summary = (() => {
      switch (view.kind) {
        case "createPlaylist":
          return view.where === "" ? f(p.createdTop, { name: q(view.name!) }) : f(p.created, { name: q(view.name!), where: w });
        case "renamePlaylist":
          return f(p.renamed, { where: w, name: q(view.name!) });
        case "addEntry":
          return view.becomes !== undefined ? f(p.addedPlaying, { entry, where: w, becomes: q(view.becomes || p.unnamed) }) : f(p.added, { entry, where: w });
        case "removeEntry":
          return f(p.removed, { entry, where: w });
        case "moveEntry":
          return view.to ? f(p.movedTo, { entry, where: w, to: q(view.to) }) : f(p.movedWithin, { entry, where: w });
        case "setArrangement":
          return f(p.arrangement, { entry, where: w, was: arrangement(view.was), becomes: arrangement(view.becomes) });
        case "pointEntry":
          return f(p.pointed, { entry, where: w, becomes: q(view.becomes ?? "") });
      }
    })();
    const details = [f(p.asIs, { list: names(view.before) }), f(p.wouldBe, { list: names(view.after) })];
    if (view.to && view.toBefore && view.toAfter) {
      details.push(f(p.otherAsIs, { where: q(view.to), list: names(view.toBefore) }), f(p.otherWouldBe, { where: q(view.to), list: names(view.toAfter) }));
    }
    return { summary, details };
  }

  const refusal = (reason: PlaylistRefusal) => p.refusals[reason];

  return { said, where, refusal, quitFirst: p.quitFirst };
}
