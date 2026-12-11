import { beforeAll, describe, expect, it, it as baseIt } from "vitest";
import { encodeDocument, messageType } from "../decode";
import { buildMediaBin, decodeMediaDocument } from "../model";
import { diffMediaBins } from "../diff";
import { planPlaylistMerge } from "../merge";
import { auditMediaBin } from "../audit";
import { SOURCES } from "./fixtures";
import { syntheticMediaFile } from "./synthetic";

/** Deep-clone a decoded document by round-tripping it through the wire format. */
function clone(bytes: Uint8Array) {
  return decodeMediaDocument(encodeDocument(decodeMediaDocument(bytes)));
}

/** Depth-first walk over raw playlist nodes. */
function rawNodes(raw: any, out: any[] = []): any[] {
  out.push(raw);
  for (const c of raw.playlists?.playlists ?? raw.children ?? []) rawNodes(c, out);
  return out;
}

function playlistsWithItems(doc: any): any[] {
  return rawNodes(doc.root_node).filter((n) => (n.items?.items ?? []).length > 0);
}

describe.each(SOURCES)("diff against a mutated copy [$name]", (source) => {
  const it = source.available ? baseIt : baseIt.skip;
  // Read in beforeAll, not here: a describe body runs even when skipped.
  let bytes: Uint8Array;
  beforeAll(() => {
    if (source.available) bytes = source.read();
  });

  it("reports no changes when nothing changed", () => {
    const a = buildMediaBin(decodeMediaDocument(bytes));
    const b = buildMediaBin(clone(bytes));
    const result = diffMediaBins(a, b);
    expect(result.changes).toEqual([]);
    expect(result.playlistChanges).toEqual([]);
  });

  it("detects a removed item", () => {
    const mutated = clone(bytes);
    const pl = playlistsWithItems(mutated)[0];
    const [dropped] = pl.items.items.splice(0, 1);

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.removed).toBe(1);
    expect(result.counts.added).toBe(0);
    expect(result.changes[0].item.uuid).toBe(dropped.uuid.string);
  });

  it("detects an item moved between playlists as a move, not delete+add", () => {
    const mutated = clone(bytes);
    const [from, to] = playlistsWithItems(mutated);
    const [item] = from.items.items.splice(0, 1);
    to.items.items.push(item);

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.moved).toBe(1);
    expect(result.counts.added).toBe(0);
    expect(result.counts.removed).toBe(0);

    const move = result.changes.find((c) => c.type === "moved")!;
    expect(move.before!.playlistPath).toContain(from.name);
    expect(move.item.playlistPath).toContain(to.name);
    expect(move.fuzzy).toBe(false);
  });

  it("detects a rename", () => {
    const mutated = clone(bytes);
    playlistsWithItems(mutated)[0].items.items[0].name = "Renamed For Test";

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.renamed).toBe(1);
    expect(result.changes[0].detail).toMatchObject({ kind: "rename", to: "Renamed For Test" });
  });

  it("detects a relinked file path", () => {
    const mutated = clone(bytes);
    const item = playlistsWithItems(mutated)[0].items.items[0];
    item.cue.actions.find((a: any) => a.media).media.element.url.local.path =
      "Media/Assets/somewhere-else.mp4";

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.relinked).toBe(1);
    expect(result.changes[0].detail).toMatchObject({
      kind: "relink",
      to: "Media/Assets/somewhere-else.mp4",
    });
  });

  it("detects changed playback settings as retimed", () => {
    const mutated = clone(bytes);
    // The element, not the action: see `mediaKind` for a bin whose actions
    // were all typed as audio.
    const item = playlistsWithItems(mutated)
      .flatMap((p) => p.items.items)
      .find((i: any) => i.cue?.actions?.some((a: any) => a.media?.element?.video))!;
    const media = item.cue.actions.find((a: any) => a.media).media;
    media.transition_duration = (media.transition_duration ?? 0) + 2.5;

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.retimed).toBe(1);
    expect(result.changes[0].detail).toMatchObject({
      kind: "playback",
      deltas: [{ key: "transitionDuration" }],
    });
  });

  it("matches a re-added item by path when its UUID changed", () => {
    const mutated = clone(bytes);
    const item = playlistsWithItems(mutated)[0].items.items[0];
    item.uuid.string = "00000000-0000-4000-8000-000000000abc";

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.added).toBe(0);
    expect(result.counts.removed).toBe(0);
    expect(result.changes.every((c) => c.fuzzy)).toBe(true);
  });

  it("ignores absolute-path churn from a moved workspace", () => {
    const mutated = clone(bytes);
    for (const pl of playlistsWithItems(mutated)) {
      for (const it of pl.items.items) {
        const url = it.cue?.actions?.find((a: any) => a.media)?.media?.element?.url;
        // Media on an external volume has no `local` path, so leave it alone --
        // only the show-relative items are being churned here.
        if (url?.absolute_string && url.local?.path) {
          url.absolute_string = `D:\\NewLocation\\${url.local.path.replace(/\//g, "\\")}`;
        }
      }
    }
    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.changes).toEqual([]);
  });

  it("does not report items as moved when their playlist is merely renamed", () => {
    const mutated = clone(bytes);
    const pl = playlistsWithItems(mutated)[0];
    const itemCount = pl.items.items.length;
    expect(itemCount).toBeGreaterThan(1);
    pl.name = `${pl.name} 2026`;

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    // A playlist rename is one structural change, not `itemCount` moves.
    expect(result.counts.moved).toBe(0);
    expect(result.counts.added).toBe(0);
    expect(result.counts.removed).toBe(0);
    expect(result.playlistChanges).toHaveLength(1);
    expect(result.playlistChanges[0].type).toBe("renamed");
  });

  it("still reports a move when the item changes playlist and that playlist is renamed", () => {
    const mutated = clone(bytes);
    const [from, to] = playlistsWithItems(mutated);
    const [item] = from.items.items.splice(0, 1);
    to.items.items.push(item);
    to.name = `${to.name} renamed`;

    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.counts.moved).toBe(1);
  });

  it("detects a renamed playlist", () => {
    const mutated = clone(bytes);
    playlistsWithItems(mutated)[0].name = "Renamed Playlist";
    const result = diffMediaBins(buildMediaBin(decodeMediaDocument(bytes)), buildMediaBin(mutated));
    expect(result.playlistChanges.some((c) => c.type === "renamed")).toBe(true);
  });
});

describe.each(SOURCES)("audit [$name]", (source) => {
  const it = source.available ? baseIt : baseIt.skip;
  it("separates within-playlist duplicates from cross-playlist ones", () => {
    const audit = auditMediaBin(buildMediaBin(decodeMediaDocument(source.read())));
    for (const g of audit.withinPlaylistDuplicates) expect(g.repeatedWithin.length).toBeGreaterThan(0);
    for (const g of audit.crossPlaylistDuplicates) expect(g.repeatedWithin).toEqual([]);
    expect(audit.totals.items).toBeGreaterThan(0);
  });
});

describe("playlist changes [synthetic]", () => {
  const Playlist = messageType("rv.data.Playlist");
  const fresh = () => decodeMediaDocument(syntheticMediaFile());
  const top = (doc: any) => doc.root_node.playlists.playlists;
  const named = (doc: any, name: string) => rawNodes(doc.root_node).find((n) => n.name === name);

  it("reports a renamed group once, not once per playlist inside it", () => {
    // Every descendant's path changes; none of them has.
    const before = fresh();
    const after = fresh();
    named(after, "Backgrounds").name = "Fonds";
    const result = diffMediaBins(buildMediaBin(before), buildMediaBin(after));
    expect(result.playlistChanges).toEqual([
      expect.objectContaining({ type: "renamed", name: "Fonds", fromName: "Backgrounds" }),
    ]);
  });

  it("marks a playlist moved to another group, and will not pretend to merge it", () => {
    const before = fresh();
    const after = fresh();
    const logos = top(after).findIndex((n: any) => n.name === "Logos");
    named(after, "Backgrounds").playlists.playlists.push(top(after).splice(logos, 1)[0]);

    const result = diffMediaBins(buildMediaBin(before), buildMediaBin(after));
    expect(result.playlistChanges).toEqual([
      expect.objectContaining({ type: "renamed", name: "Logos", reparented: true }),
    ]);
    const plan = planPlaylistMerge(result.playlistChanges[0], "intoBaseline", before, after);
    expect(plan.blocked).toBe("unsupported");
    expect(plan.operations).toEqual([]);
  });

  it("pairs a recreated playlist by its own uuids, not a namesake's", () => {
    const twin = (id: string, items: unknown[]) =>
      Playlist.fromObject({ uuid: { string: id }, name: "Twin", items: { items } });
    const kept = "00000000-0000-4000-8000-00000000aa01";
    const deleted = "00000000-0000-4000-8000-00000000aa02";
    const remade = "00000000-0000-4000-8000-00000000aa03";
    const entry = named(fresh(), "Logos").items.items[0];

    const before = fresh();
    top(before).push(twin(kept, []), twin(deleted, [entry]));
    const after = fresh();
    top(after).push(twin(kept, []), twin(remade, []));

    const result = diffMediaBins(buildMediaBin(before), buildMediaBin(after));
    const recreated = result.playlistChanges.filter((c) => c.type === "recreated");
    expect(recreated).toEqual([
      expect.objectContaining({ uuid: remade, itemsBefore: 1, itemsAfter: 0 }),
    ]);
  });

  it("reports an added effect as a restyle only, not a retime too", () => {
    const before = fresh();
    const after = fresh();
    const item = named(after, "Logos").items.items[0];
    const media = item.cue.actions.find((a: any) => a.media).media;
    media.effects = [
      { uuid: { string: "00000000-0000-4000-8000-00000000ee01" }, enabled: true, name: "Color Swap" },
    ];
    const result = diffMediaBins(buildMediaBin(before), buildMediaBin(after));
    expect(result.counts.restyled).toBe(1);
    expect(result.counts.retimed).toBe(0);
  });
});

describe("audit details [synthetic]", () => {
  const fresh = () => decodeMediaDocument(syntheticMediaFile());
  const entries = (doc: any) => playlistsWithItems(doc).flatMap((p) => p.items.items);
  const elementOf = (entry: any) => entry.cue.actions.find((a: any) => a.media).media.element;

  it("folds accents before calling a label and its file different", () => {
    const doc = fresh();
    const [entry] = entries(doc);
    entry.name = "Sainte Cène";
    elementOf(entry).url.local.path = "Media/Assets/Sainte Cene.jpg";
    const audit = auditMediaBin(buildMediaBin(doc));
    expect(audit.nameMismatches.map((m) => m.item.name)).not.toContain("Sainte Cène");
  });

  it("does not group entries that name no file as duplicates", () => {
    const doc = fresh();
    const pathless = entries(doc).slice(0, 2);
    for (const entry of pathless) delete elementOf(entry).url;
    const uuids = new Set(pathless.map((e: any) => e.uuid.string));
    const audit = auditMediaBin(buildMediaBin(doc));
    const grouped = [...audit.withinPlaylistDuplicates, ...audit.crossPlaylistDuplicates]
      .flatMap((g) => g.items)
      .filter((i) => uuids.has(i.uuid));
    expect(grouped).toEqual([]);
  });
});
