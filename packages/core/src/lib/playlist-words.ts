import { createI18n, type Lang } from "../i18n/core";
import type { ChangeSaid } from "./change-words";
import type { PlaylistRefusal } from "./playlist-change";
import type { PlaylistChangeView } from "./playlist-view";
import { visibleWhitespace } from "./whitespace";

/** A list of this many entries or fewer is said whole. */
const WHOLE = 8;
/** In a longer one, how many entries are said either side of what changes. */
const AROUND = 2;

/**
 * Which of a list's places are said, with the list beside it: every one of a
 * short pair, and of a longer one those by where the two differ, at both ends
 * of what differs. A client can cut a long text short, which would leave out
 * the end of the list as it would be.
 */
function placesSaid(list: readonly string[], other: readonly string[]): boolean[] {
  if (Math.max(list.length, other.length) <= WHOLE) return list.map(() => true);
  const shorter = Math.min(list.length, other.length);
  let start = 0;
  while (start < shorter && list[start] === other[start]) start++;
  let same = 0;
  while (same < shorter - start && list[list.length - 1 - same] === other[other.length - 1 - same]) same++;
  const end = list.length - same;
  // The first and the last entry that differ, with those either side; or where this list only lacks what the other holds, the gap it leaves.
  const spans = end > start ? [[start, start + 1], [end - 1, end]] : [[start, start]];
  return list.map((_, i) => spans.some(([from, to]) => i >= from - AROUND && i < to + AROUND));
}

/**
 * A playlist change in a person's language, from the facts its view holds:
 * what it does, in a line that never says again which playlist it is in,
 * since `where()` is always said before it, then the playlist before and
 * after it. Every surface that asks a person to tick one says it so.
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

  /** Where a change is, for its tick box's title. */
  const where = (view: PlaylistChangeView) => {
    if (view.where === "") return p.atTop;
    // A playlist is made in a folder; a rename is said against this name, so its whitespace shows as the new one's does.
    const name = view.kind === "renamePlaylist" ? visibleWhitespace(view.where) : view.where;
    return f(view.kind === "createPlaylist" ? p.atFolder : p.at, { where: q(name) });
  };

  /** The entry a change is about, with its place where it has one. */
  const entrySaid = (view: PlaylistChangeView) => {
    const name = q(shownFor(view)(view.entry ?? "") || p.unnamed);
    return view.place === undefined ? name : f(p.placed, { entry: name, place: String(view.place) });
  };

  // An arrangement with no name is still one of the song's: only none at all is the song's own.
  const arrangement = (name?: string) => (name === undefined ? p.ownArrangement : q(name || p.unnamed));

  /** A song by its library and name: two songs of one name in two libraries read apart. */
  const songSaid = (s: NonNullable<PlaylistChangeView["song"]>, shown = same) => {
    const name = q(shown(s.name) || p.unnamed);
    return s.library ? f(p.songIn, { name, library: q(s.library) }) : name;
  };

  /**
   * What the entry changed is said with in the lists before and after, where
   * its name alone would read the same in both: the arrangement or the song
   * it plays, or for one moved among entries of its own name, its place as read.
   */
  const notes = (view: PlaylistChangeView): { before?: string; after?: string } => {
    switch (view.kind) {
      case "setArrangement": {
        const short = (name?: string) => (name === undefined ? p.ownArrangement : visibleWhitespace(name) || p.unnamed);
        return { before: short(view.was), after: short(view.becomes) };
      }
      case "pointEntry":
        return { before: p.missing, after: songSaid(view.song ?? { name: "" }) };
      case "moveEntry": {
        const name = view.before[view.at?.before ?? -1];
        const twins = [...view.before, ...(view.toBefore ?? [])].filter((other) => other === name).length > 1;
        const place = twins && view.place !== undefined ? f(p.placedNote, { place: String(view.place) }) : undefined;
        return { before: place, after: place };
      }
      default:
        return {};
    }
  };

  /** A playlist's entries before and after, each said by its name, the one at `at` with its note, those far from the change left out. */
  function listsSaid(before: readonly string[], after: readonly string[], at: PlaylistChangeView["at"] = {}, note: { before?: string; after?: string } = {}) {
    const named = (names: readonly string[], place?: number, said?: string) =>
      names.map((name, i) => (said !== undefined && i === place ? f(p.noted, { entry: q(name || p.unnamed), note: said }) : q(name || p.unnamed)));
    const sides = [named(before, at.before, note.before), named(after, at.after, note.after)];
    const said = sides.map((items, side) => {
      if (items.length === 0) return p.empty;
      const kept = placesSaid(items, sides[1 - side]);
      // How many are left out, so that two places whose neighbours have the same names still read apart.
      const leftOut = (from: number) => {
        const next = kept.indexOf(true, from);
        return plural(p.leftOut, (next < 0 ? items.length : next) - from);
      };
      return items.flatMap((item, i) => (kept[i] ? [item] : i === 0 || kept[i - 1] ? [leftOut(i)] : [])).join(", ");
    });
    return { before: said[0], after: said[1], alike: sides[0].join("\n") === sides[1].join("\n") };
  }

  function details(view: PlaylistChangeView): string[] | undefined {
    // A playlist renamed holds what it held, and an entry following its song is said whole in its line.
    if (view.kind === "renamePlaylist" || view.kind === "followSong") return undefined;
    const note = notes(view);
    if (view.to && view.toBefore && view.toAfter) {
      const from = listsSaid(view.before, view.after, { before: view.at?.before }, { before: note.before });
      const to = listsSaid(view.toBefore, view.toAfter, { after: view.at?.after }, { after: note.after });
      return [
        f(p.asIs, { list: from.before }),
        f(p.wouldBe, { list: from.after }),
        f(p.otherAsIs, { where: q(view.to), list: to.before }),
        f(p.otherWouldBe, { where: q(view.to), list: to.after }),
      ];
    }
    const said = listsSaid(view.before, view.after, view.at, note);
    // Two lists that read the same would say that nothing changes: the line above says what does.
    return said.alike ? undefined : [f(p.asIs, { list: said.before }), f(p.wouldBe, { list: said.after })];
  }

  /**
   * Where an entry added or moved goes in a playlist too long to be shown
   * whole: the entries said around two places of it can have the same names,
   * and the person chooses one place, not either. Said by the entry it goes
   * before, as read, or as the end, so it stays true whichever of the plan's
   * other changes are left ticked. A view that does not say which says neither.
   */
  const goes = (view: PlaylistChangeView): "end" | NonNullable<PlaylistChangeView["goesBefore"]> | undefined => {
    const [before, after] = view.to ? [view.toBefore ?? [], view.toAfter ?? []] : [view.before, view.after];
    if (Math.max(before.length, after.length) <= WHOLE) return undefined;
    return view.goesBefore ?? (view.at?.after === after.length - 1 ? "end" : undefined);
  };

  /** An entry added, with where it goes. */
  const addedSaid = (view: PlaylistChangeView) => {
    const entry = entrySaid(view);
    const at = goes(view);
    if (at === undefined) return entry;
    return at === "end" ? f(p.addedAtEnd, { entry }) : f(p.addedBefore, { entry, next: q(at.entry || p.unnamed), place: String(at.place) });
  };

  /** An entry moved, with where it goes. */
  const movedSaid = (view: PlaylistChangeView) => {
    const at = goes(view);
    const said = { entry: entrySaid(view), to: q(view.to ?? "") };
    if (at === undefined) return f(view.to ? p.movedTo : p.movedWithin, said);
    if (at === "end") return f(view.to ? p.movedToEndOf : p.movedToEnd, said);
    const next = f(p.placed, { entry: q(at.entry || p.unnamed), place: String(at.place) });
    return f(view.to ? p.movedToBefore : p.movedBefore, { ...said, next });
  };

  function summary(view: PlaylistChangeView): string {
    const entry = view.kind === "addEntry" ? addedSaid(view) : entrySaid(view);
    // What a header copies or is made with: its colour, then its actions by kind.
    const look = (h: NonNullable<PlaylistChangeView["header"]>) => {
      const colour = h.opacity === undefined ? f(p.colour, { colour: h.colour }) : f(p.colourOpacity, { colour: h.colour, opacity: String(h.opacity) });
      const actions = h.actions.length === 0 ? p.noActions : plural(p.actions, h.actions.length, { kinds: list(h.actions.map((k) => (p.actionKinds as Record<string, string>)[k] ?? p.unknownAction)) });
      return f(p.look, { colour, actions });
    };
    switch (view.kind) {
      case "createPlaylist":
        return f(view.where === "" ? p.createdTop : p.created, { name: q(view.name!) });
      case "renamePlaylist":
        return f(p.renamed, { name: q(visibleWhitespace(view.name!)) });
      case "addEntry":
        if (view.song) return f(p.addedSong, { entry, song: songSaid(view.song), arrangement: arrangement(view.song.arrangement) });
        if (view.header) return f(view.header.template === undefined ? p.addedHeaderNew : p.addedHeader, { entry, template: q(view.header.template ?? ""), look: look(view.header) });
        return f(p.added, { entry });
      case "removeEntry":
        return f(p.removed, { entry });
      case "moveEntry":
        return movedSaid(view);
      case "setArrangement": {
        // Each name's whitespace made visible, so two that differ in it alone never read the same.
        const short = (name?: string) => (name === undefined ? p.own : q(visibleWhitespace(name) || p.unnamed));
        return f(p.arrangement, { entry, was: view.wasUnknown ? f(p.unknownArrangement, { uuid: view.was ?? "" }) : short(view.was), becomes: short(view.becomes) });
      }
      case "pointEntry":
        return f(p.pointed, { entry, song: songSaid(view.song ?? { name: "" }), arrangement: arrangement(view.song?.arrangement) });
      case "followSong": {
        const was = view.songWas ?? { name: "" };
        const now = view.song ?? { name: "" };
        // The library only where it changes: a song renamed stays in its own, and the entry's playlist is said already.
        const said = (song: typeof now) => songSaid(was.library === now.library ? { name: song.name } : song, visibleWhitespace);
        return f(view.named === undefined ? p.followed : p.followedNamed, { entry, was: said(was), song: said(now), named: q(visibleWhitespace(view.named ?? "")) });
      }
    }
  }

  const said = (view: PlaylistChangeView): ChangeSaid => {
    const more = details(view);
    return { summary: summary(view), ...(more && { details: more }) };
  };

  const refusal = (reason: PlaylistRefusal) => p.refusals[reason];

  /**
   * An entry following its song, in a line that leaves the song as it is
   * and as it would be to be shown beside it, side by side (the review
   * page's `FollowChange`): never said where it is not.
   */
  const followedShort = (view: PlaylistChangeView) =>
    f(view.named === undefined ? p.followedShort : p.followedShortNamed, { entry: entrySaid(view), named: q(visibleWhitespace(view.named ?? "")) });

  /**
   * The entries following a song renamed or moved, under that change's own
   * tick box, which says the song as it was and as it will be: each playlist
   * with its entries' places, and an entry's name only where it is not the
   * song's old one. Those whose own name changes with it are said apart.
   * Each entry comes with its playlist's uuid: two playlists can share a path.
   */
  const followedIn = (follows: readonly { playlist: string; view: PlaylistChangeView }[]): string[] =>
    [follows.filter(({ view }) => view.named === undefined), follows.filter(({ view }) => view.named !== undefined)].flatMap((alike, named) => {
      const byUuid = new Map<string, { where: string; views: PlaylistChangeView[] }>();
      for (const { playlist, view } of alike) {
        const known = byUuid.get(playlist);
        if (known) known.views.push(view);
        else byUuid.set(playlist, { where: view.where, views: [view] });
      }
      const playlists = [...byUuid.values()];
      if (playlists.length === 0) return [];
      const place = (view: PlaylistChangeView) => {
        const entry = view.entry ?? "";
        const name = q(visibleWhitespace(entry) || p.unnamed);
        if (view.place === undefined) return name;
        const own = entry.normalize("NFC") !== (view.songWas?.name ?? "").normalize("NFC");
        return own ? f(p.followedOwnName, { place: String(view.place), entry: name }) : String(view.place);
      };
      const each = playlists.map((at) => plural(p.followedAt, at.views.length, { where: q(at.where), places: list(at.views.map(place)) }));
      return [plural(named ? p.followedInNamed : p.followedIn, each.length, { playlists: list(each) })];
    });

  return { said, where, refusal, followedShort, followedIn };
}
