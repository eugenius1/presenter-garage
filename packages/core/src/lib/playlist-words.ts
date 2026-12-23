import { createI18n, type Lang } from "../i18n/core";
import type { ChangeSaid } from "./change-words";
import type { PlaylistRefusal } from "./playlist-change";
import type { PlaylistChangeView } from "./playlist-view";
import { visibleWhitespace } from "./whitespace";

/**
 * A playlist change in a person's language, from the facts its view holds:
 * what it does, in a line, then the playlist it changes as it is and as it
 * would be. Every surface that asks a person to tick one says it so.
 */
export function playlistWords(lang: Lang) {
  const { t, f, list, plural } = createI18n(lang);
  const p = t.playlistChange;
  const q = (text: string) => `${t.change.quoteOpen}${text}${t.change.quoteClose}`;
  const same = (text: string) => text;
  /**
   * The names an entry following a renamed song is said with: their whitespace made visible, as the rename's own
   * names are (`describeChange()`), so the entry's line shows the doubled space the rename puts in or takes out.
   */
  const shownFor = (view: PlaylistChangeView) => (view.kind === "followSong" ? visibleWhitespace : same);
  const names = (items: readonly string[], shown = same) => (items.length === 0 ? p.empty : list(items.map((name) => q(shown(name) || p.unnamed))));

  /** Where a change is, for its tick box's title. */
  const where = (view: PlaylistChangeView) => (view.where === "" ? p.atTop : f(p.at, { where: q(view.where) }));

  function said(view: PlaylistChangeView): ChangeSaid {
    const w = q(view.where);
    const shown = shownFor(view);
    const entryName = q(shown(view.entry ?? "") || p.unnamed);
    const entry = view.place === undefined ? entryName : f(p.placed, { entry: entryName, place: String(view.place) });
    // An arrangement with no name is still one of the song's: only none at all is the song's own.
    const arrangement = (name?: string) => (name === undefined ? p.ownArrangement : q(name || p.unnamed));
    // A song by its library and name: two songs of one name in two libraries read apart.
    const song = (s: NonNullable<PlaylistChangeView["song"]>) => {
      const name = q(shown(s.name) || p.unnamed);
      return s.library ? f(p.songIn, { name, library: q(s.library) }) : name;
    };
    // What a header copies or is made with: its colour, then its actions by kind.
    const look = (h: NonNullable<PlaylistChangeView["header"]>) => {
      const colour = h.opacity === undefined ? f(p.colour, { colour: h.colour }) : f(p.colourOpacity, { colour: h.colour, opacity: String(h.opacity) });
      const actions = h.actions.length === 0 ? p.noActions : plural(p.actions, h.actions.length, { kinds: list(h.actions.map((k) => (p.actionKinds as Record<string, string>)[k] ?? p.unknownAction)) });
      return f(p.look, { colour, actions });
    };
    const summary = (() => {
      switch (view.kind) {
        case "createPlaylist":
          return view.where === "" ? f(p.createdTop, { name: q(view.name!) }) : f(p.created, { name: q(view.name!), where: w });
        case "renamePlaylist":
          return f(p.renamed, { where: w, name: q(view.name!) });
        case "addEntry":
          if (view.song) return f(p.addedSong, { entry, where: w, song: song(view.song), arrangement: arrangement(view.song.arrangement) });
          if (view.header) return f(view.header.template === undefined ? p.addedHeaderNew : p.addedHeader, { entry, where: w, template: q(view.header.template ?? ""), look: look(view.header) });
          return f(p.added, { entry, where: w });
        case "removeEntry":
          return f(p.removed, { entry, where: w });
        case "moveEntry":
          return view.to ? f(p.movedTo, { entry, where: w, to: q(view.to) }) : f(p.movedWithin, { entry, where: w });
        case "setArrangement":
          return f(p.arrangement, { entry, where: w, was: view.wasUnknown ? f(p.unknownArrangement, { uuid: view.was ?? "" }) : arrangement(view.was), becomes: arrangement(view.becomes) });
        case "pointEntry":
          return f(p.pointed, { entry, where: w, song: song(view.song ?? { name: "" }), arrangement: arrangement(view.song?.arrangement) });
        case "followSong":
          return f(view.named === undefined ? p.followed : p.followedNamed, {
            entry,
            where: w,
            was: song(view.songWas ?? { name: "" }),
            song: song(view.song ?? { name: "" }),
            named: q(shown(view.named ?? "")),
          });
      }
    })();
    const details = [f(p.asIs, { list: names(view.before, shown) }), f(p.wouldBe, { list: names(view.after, shown) })];
    if (view.to && view.toBefore && view.toAfter) {
      details.push(f(p.otherAsIs, { where: q(view.to), list: names(view.toBefore) }), f(p.otherWouldBe, { where: q(view.to), list: names(view.toAfter) }));
    }
    return { summary, details };
  }

  const refusal = (reason: PlaylistRefusal) => p.refusals[reason];

  /**
   * An entry following its song, in a line that leaves the song as it is
   * and as it would be to be shown beside it, side by side (the review
   * page's `FollowChange`): never said where it is not.
   */
  const followedShort = (view: PlaylistChangeView) => {
    const shown = shownFor(view);
    const entryName = q(shown(view.entry ?? "") || p.unnamed);
    const entry = view.place === undefined ? entryName : f(p.placed, { entry: entryName, place: String(view.place) });
    return f(view.named === undefined ? p.followedShort : p.followedShortNamed, { entry, where: q(view.where), named: q(shown(view.named ?? "")) });
  };

  return { said, where, refusal, followedShort, quitFirst: p.quitFirst, followsIt: p.followsIt };
}
