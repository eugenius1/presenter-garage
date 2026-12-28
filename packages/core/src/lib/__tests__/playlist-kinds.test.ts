import { describe, expect, it } from "vitest";
import { createI18n } from "../../i18n/core";
import { decodeDocument, encodeDocument, type RawDoc } from "../decode";
import { FixError } from "../fixes";
import { rawItems } from "../model";
import { PlaylistError, ROOT, type PlaylistRefusal, type PlaylistRequest } from "../playlist-change";
import { checkPlaylistDocument, copiedFrom, expectPlaylists, setsToHold, treeOf, TREE, withSets } from "../playlist-database";
import { DOUBLE } from "../database-structure";
import { insertInModel, loroNode, modelNode, plannedEntry, playingArrangement, rawNode, takeFromModel } from "../playlist-kinds/shared";
import { cloneModel, fingerprint, foldUuids, linkedAbove, modelDifference, playlistModel } from "../playlist-model";
import { applyPlaylistChanges, planPlaylistChanges, seenOf, type PlaylistPlanInput } from "../playlist-plan";
import { ACTION_KINDS, viewPlaylistChanges } from "../playlist-view";
import { playlistWords } from "../playlist-words";
import { workspacePlaylists } from "./database-fixtures";
import { AMAZING, document, FOLDER, LATER, MAC, SUNDAY, TIMER, TIMER_ACTION } from "./playlist-fixtures";

/**
 * Each playlist kind's refusals, each change said in both languages, and
 * the comparisons every read-back makes, branch by branch.
 */

const hash = (text: string) => String(text.length) + ":" + text;
const decoded = (bytes = document()) => decodeDocument(bytes, "presentation");
const input = (over: Partial<PlaylistPlanInput> = {}): PlaylistPlanInput => ({ location: MAC, missing: new Set(), ...over });

function refusal(requests: PlaylistRequest[], doc: RawDoc = decoded(), over: Partial<PlaylistPlanInput> = {}): PlaylistRefusal | undefined {
  try {
    planPlaylistChanges(doc, requests, input(over));
  } catch (e) {
    if (e instanceof PlaylistError) return e.reason;
    throw e;
  }
  return undefined;
}

describe("a follow asked of an entry it cannot follow", () => {
  const follow = (at: number, name: string, from: string): PlaylistRequest => ({
    kind: "followSong",
    playlist: "Services / Sunday",
    at,
    name,
    from: { path: from, file: from },
    to: { path: "Libraries/Songs/Vision.pro", file: "Libraries/Songs/Vision.pro" },
  });

  it("is refused for a header, which plays no song", () => {
    expect(refusal([follow(0, "Welcome", "Libraries/Songs/Welcome.pro")])).toBe("notASong");
  });

  it("is refused where the entry does not name the song by the path it follows from", () => {
    expect(refusal([follow(1, "Be Thou My Vision", "Libraries/Songs/Other.pro")])).toBe("notFollowed");
  });
});

/** A media bin's entry, as `mediaEntry()` copies one. */
const CLIP = {
  uuid: { string: "DDDDDDDD-0000-4000-8000-000000000001" },
  name: "Clip",
  cue: {
    uuid: { string: "DDDDDDDD-0000-4000-8000-000000000002" },
    name: "Clip",
    actions: [{ uuid: { string: "DDDDDDDD-0000-4000-8000-000000000003" }, name: "Clip", media: { element: { url: { absolute_string: "file:///Movies/Clip.mov" } } } }],
  },
};

const songUuid = (doc: RawDoc) => String(rawItems(rawNode(doc, SUNDAY))[1].uuid.string).toUpperCase();

describe("refusing a playlist change that cannot be planned", () => {
  it("refuses a playlist named twice, created here, or linked to Planning Center", () => {
    const two = decoded();
    (two as any).root_node.playlists.playlists.push({ uuid: { string: "AAAAAAAA-0000-4000-8000-000000000009" }, name: "Later", items: { items: [] } });
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { header: "x" } }], two)).toBe("twoPlaylists");

    expect(
      refusal([
        { kind: "createPlaylist", playlist: "Services / Evening" },
        { kind: "renamePlaylist", playlist: "Services / Evening", name: "Night" },
      ])
    ).toBe("createdHere");
    expect(
      refusal([
        { kind: "createPlaylist", playlist: "Evening" },
        { kind: "removeEntry", playlist: "Evening", at: 0, name: "x" },
      ])
    ).toBe("createdHere");

    const linked = decoded();
    rawNode(linked, FOLDER).smart_directory = { path: "/Users/me/Songs" };
    expect(linkedAbove(playlistModel(linked), SUNDAY.toUpperCase())).toBe(true);
    expect(refusal([{ kind: "addEntry", playlist: "Services / Sunday", source: { header: "x" } }], linked)).toBe("linked");
    expect(refusal([{ kind: "createPlaylist", playlist: "Services / Evening" }], linked)).toBe("linked");
  });

  it("refuses a song's entry where ProPresenter's folder is not known, and media that is none", () => {
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { song: AMAZING } }], decoded(), { location: undefined })).toBe("noLocation");
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { media: { name: "no cue" }, name: "x" } }])).toBe("notAMedia");
  });

  it("refuses places that hold nothing, or an entry already named by another request", () => {
    expect(refusal([{ kind: "addEntry", playlist: "Services / Sunday", at: 3, source: { header: "x" } }])).toBe("noEntry");
    expect(refusal([{ kind: "removeEntry", playlist: "Services / Sunday", at: -1, name: "Welcome" }])).toBe("noEntry");
    expect(
      refusal([
        { kind: "addEntry", playlist: "Services / Sunday", at: 0, source: { header: "x" } },
        { kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" },
      ])
    ).toBe("twice");
    expect(
      refusal([
        { kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" },
        { kind: "addEntry", playlist: "Services / Sunday", at: 0, source: { header: "x" } },
      ])
    ).toBe("twice");
    expect(refusal([{ kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Services / Sunday", toAt: 1 }])).toBe("unchanged");
    expect(refusal([{ kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Services / Sunday", toAt: 0 }])).toBe("twice");
    expect(refusal([{ kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Services" }])).toBe("notAPlaylist");
  });

  it("refuses an arrangement or a pointing that changes nothing, or an entry that plays no song", () => {
    expect(refusal([{ kind: "setArrangement", playlist: "Services / Sunday", at: 0, name: "Welcome", arrangement: null, song: AMAZING }])).toBe("notASong");
    expect(refusal([{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: null, song: AMAZING }])).toBe("unchanged");
    expect(refusal([{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: "Medium", song: AMAZING }])).toBe(
      "noArrangement"
    );
    expect(refusal([{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING }])).toBe("notMissing");
  });

  it("refuses a name a playlist cannot have, or a rename to the name it has", () => {
    expect(refusal([{ kind: "renamePlaylist", playlist: "Later", name: "Later" }])).toBe("unchanged");
    expect(refusal([{ kind: "renamePlaylist", playlist: "Later", name: "services" }])).toBe("nameTaken");
    expect(refusal([{ kind: "renamePlaylist", playlist: "Later", name: " " }])).toBe("badName");
    expect(refusal([{ kind: "renamePlaylist", playlist: "Services", name: "Other" }])).toBe("notAPlaylist");
    expect(refusal([{ kind: "createPlaylist", playlist: "" }])).toBe("badName");
  });
});

describe("a playlist change as a person reads it", () => {
  const requests: PlaylistRequest[] = [
    { kind: "createPlaylist", playlist: "Evening" },
    { kind: "createPlaylist", playlist: "Services / Morning" },
    { kind: "renamePlaylist", playlist: "Later", name: "Next week" },
    { kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Short" } },
    { kind: "addEntry", playlist: "Later", source: { header: "Notes" } },
    { kind: "addEntry", playlist: "Later", source: { media: CLIP, name: "Clip" } },
    { kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later", toAt: 0 },
    { kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING, arrangement: "Long" },
  ];

  it("says every kind, in English and in French, with its playlist as it is and as it would be", () => {
    const doc = decoded();
    const changes = planPlaylistChanges(doc, requests, input({ missing: new Set([songUuid(doc)]) }));
    const views = viewPlaylistChanges(playlistModel(doc), changes, 1);
    expect(views.map((v) => v.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const move = views[6];
    expect(move).toMatchObject({ kind: "moveEntry", where: "Services / Sunday", to: "Next week", entry: "Welcome" });
    expect(move.toAfter?.at(-1)).toBe("Welcome");
    for (const lang of ["en", "fr"] as const) {
      const words = playlistWords(lang);
      for (const view of views) {
        const { summary, details } = words.said(view);
        expect(summary, `${lang} ${view.kind}`).not.toMatch(/[{}]/);
        expect((details ?? []).join(" ")).not.toMatch(/[{}]/);
        // Each change's line follows its playlist's name, so it never says it again.
        if (view.kind !== "renamePlaylist") expect(summary, `${lang} ${view.kind}`).not.toContain(view.where || "\0");
        expect(words.where(view)).not.toMatch(/[{}]/);
      }
      expect(words.said(move).details).toHaveLength(4);
      expect(words.said(views[0]).summary).toContain("Evening");
    }
  });

  it("says an arrangement taken off, a move within its playlist, and an entry with no name", () => {
    const first = decodeDocument(
      applyPlaylistChanges(
        document(),
        planPlaylistChanges(
          decoded(),
          [
            { kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Short" } },
            { kind: "addEntry", playlist: "Later", source: { header: "Notes" } },
          ],
          input()
        ),
        {},
        hash
      ),
      "presentation"
    );
    const changes = planPlaylistChanges(
      first,
      [
        { kind: "setArrangement", playlist: "Later", at: 0, name: "Amazing Grace", arrangement: null, song: AMAZING },
        { kind: "moveEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", to: "Services / Sunday", toAt: 0 },
        { kind: "removeEntry", playlist: "Later", at: 1, name: "Notes" },
      ],
      input()
    );
    const [arrange, move, removal] = viewPlaylistChanges(playlistModel(first), changes, 1);
    expect(removal).toMatchObject({ kind: "removeEntry", entry: "Notes", after: ["Amazing Grace"] });
    expect(playlistWords("fr").said(removal).summary).toContain("Notes");
    // Written, the move within its playlist goes before the entry it names.
    const written = decodeDocument(applyPlaylistChanges(encodeDocument(first), changes, {}, hash), "presentation");
    expect(rawItems(rawNode(written, SUNDAY)).map((item: any) => item.name)).toEqual(["Be Thou My Vision", "Welcome"]);
    expect(arrange).toMatchObject({ was: "Short", becomes: undefined });
    expect(move.to).toBeUndefined();
    const en = playlistWords("en");
    expect(en.said(arrange).summary).toBe("“Amazing Grace” (entry 1), arrangement “Short” → the song's own");
    expect(en.said(arrange).details).toEqual(["Before: “Amazing Grace” (Short), “Notes”.", "After: “Amazing Grace” (the song's own arrangement), “Notes”."]);
    expect(en.said({ ...move, entry: "", before: [], after: [""] }).details).toEqual([
      expect.stringContaining(createI18n("en").t.playlistChange.empty),
      expect.stringContaining(createI18n("en").t.playlistChange.unnamed),
    ]);
  });

  it("says every refusal in both languages", () => {
    for (const lang of ["en", "fr"] as const) {
      const words = playlistWords(lang);
      for (const reason of Object.keys(createI18n("en").t.playlistChange.refusals) as PlaylistRefusal[]) expect(words.refusal(reason)).toMatch(/\S/);
    }
  });
});

describe("a header added", () => {
  it("is a copy of one the document holds, its whole colour and its timer's action under uuids of its own, in a .pro library too", () => {
    const color = { red: 1, green: 0.25, blue: 0.5, alpha: 1 };
    const doc = decoded(document({ headerColor: color, headerTimer: true }));
    const changes = planPlaylistChanges(doc, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input());
    expect(changes[0]).toMatchObject({ kind: "addEntry", template: rawItems(rawNode(doc, SUNDAY))[0].uuid.string });
    const written = decodeDocument(applyPlaylistChanges(encodeDocument(doc), changes, {}, hash), "presentation");
    const [header] = rawItems(rawNode(written, LATER)) as any[];
    expect(header.name).toBe("Notes");
    expect(header.header.color).toMatchObject(color);
    expect(header.header.actions).toHaveLength(1);
    expect(header.header.actions[0].uuid.string.toUpperCase()).not.toBe(TIMER_ACTION);
    expect(header.header.actions[0].timer.timer_identification.parameter_uuid.string.toUpperCase()).toBe(TIMER);
  });

  it("is a new one, opaque black, only where the document holds none", () => {
    const changes = planPlaylistChanges(decoded(), [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input());
    expect(changes[0]).toMatchObject({ template: expect.any(String) });
    const none = decoded();
    rawItems(rawNode(none, SUNDAY)).splice(0, 1);
    expect(planPlaylistChanges(none, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input())[0]).not.toHaveProperty("template");
  });

  it("is never a copy of a header an earlier request takes out", () => {
    const doc = decoded();
    const header = rawItems(rawNode(doc, SUNDAY))[0] as any;
    expect(header.header).toBeDefined();
    const added = { kind: "addEntry", playlist: "Later", source: { header: "Notes" } } as const;
    const removed = planPlaylistChanges(doc, [{ kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: header.name }, added], input());
    expect(removed[1]).not.toHaveProperty("template");
    expect(planPlaylistChanges(doc, [added], input())[0]).toMatchObject({ template: header.uuid.string });
  });
});

describe("the read-back's comparison of two playlist trees", () => {
  it("names the first difference, and takes a copy's empty messages aside only where it is told to", () => {
    const read = playlistModel(decoded());
    expect(modelDifference(read, cloneModel(read))).toBeUndefined();
    const changed = (edit: (model: ReturnType<typeof cloneModel>) => void) => {
      const model = cloneModel(read);
      edit(model);
      return modelDifference(read, model);
    };
    expect(changed((m) => (m.outside = "{}"))).toBe("the document's own fields");
    expect(changed((m) => m.nodes.delete(LATER))).toMatch(/missing/);
    expect(changed((m) => (m.nodes.get(LATER)!.own = "{}"))).toMatch(/own fields/);
    expect(changed((m) => (m.nodes.get(LATER)!.parent = FOLDER))).toMatch(/folder$/);
    expect(changed((m) => m.nodes.get(FOLDER)!.children!.reverse())).toBeUndefined();
    expect(changed((m) => m.nodes.get("#ROOT")!.children!.reverse())).toMatch(/playlists$/);
    expect(changed((m) => delete m.nodes.get(LATER)!.items)).toMatch(/kind$/);
    expect(changed((m) => m.nodes.get(SUNDAY)!.items!.pop())).toMatch(/entries$/);
    expect(changed((m) => (m.nodes.get(SUNDAY)!.items![0] = { ...m.nodes.get(SUNDAY)!.items![0], json: "{}" }))).toMatch(/entry 0$/);

    // A copy that keeps an empty message, its uuids in another case: the same, where it is allowed to.
    const copy = cloneModel(read);
    const later = copy.nodes.get(LATER)!;
    const own = JSON.parse(later.own);
    later.own = JSON.stringify({ ...own, uuid: { string: String(own.uuid.string).toLowerCase() }, hot_key: {} });
    expect(modelDifference(read, copy)).toMatch(/own fields/);
    expect(modelDifference(read, copy, new Set([LATER]))).toBeUndefined();
  });

  it("refuses a ProPresenter 22 document changed outside the plan", () => {
    const before = workspacePlaylists(document());
    expect(() => checkPlaylistDocument(before, structuredClone(before), [], { own: new Map() })).not.toThrow();

    const outside = { ...structuredClone(before), extra: 1 };
    expect(() => checkPlaylistDocument(before, outside, [], { own: new Map() })).toThrow(FixError);

    // A field the conversion does not read, changed on a node no change names.
    const after = structuredClone(before);
    const node = treeOf(after).byUuid.get(LATER)!;
    node.meta = { ...node.meta, unknown: "changed" };
    expect(() => checkPlaylistDocument(before, after, [], { own: new Map() })).toThrow(FixError);

    const renamed = structuredClone(before);
    treeOf(renamed).byUuid.get(LATER)!.meta.name = "Elsewhere";
    expect(() => checkPlaylistDocument(before, renamed, [], { own: new Map() })).toThrow(FixError);
    expect(Array.isArray(before[TREE])).toBe(true);
  });

  it("refuses to write a .pro document that changed where the plan touches it, or one that no longer holds its entry", () => {
    const bytes = document();
    const changes = planPlaylistChanges(decoded(bytes), [{ kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" }], input());
    const seen = seenOf(playlistModel(decoded(bytes)), changes, hash);
    const gone = decoded(bytes);
    rawItems(rawNode(gone, SUNDAY)).shift();
    expect(() => applyPlaylistChanges(encodeDocument(gone), changes, seen, hash)).toThrow(FixError);
    expect(() => applyPlaylistChanges(encodeDocument(gone), changes, {}, hash)).toThrow(FixError);

    // A folder above the playlist linked since the plan, the playlist itself reading as seen.
    const linked = decoded(bytes);
    rawNode(linked, FOLDER).smart_directory = { path: "/Users/me/Songs" };
    expect(() => applyPlaylistChanges(encodeDocument(linked), changes, seen, hash)).toThrow(new FixError("stale"));
  });
});

describe("the values a copied node is set to", () => {
  const value = (v: unknown) => ({ type: "Value" as const, value: v });
  const map = (entries: Record<string, unknown>) => ({ type: "Map" as const, value: entries });
  const list = (items: unknown[]) => ({ type: "List" as const, value: items });
  const held = map({
    name: value("Old"),
    count: value({ [DOUBLE]: 2 }),
    gone: value(""),
    nested: map({ text: value("a"), empty: map({}) }),
    tags: list([value("x"), map({ k: value(1) })]),
  });

  it("sets plain values over plain values, each number of the kind it replaces, and leaves alike ones", () => {
    const sets = setsToHold(held, { name: "New", count: 3, nested: { text: "b" }, tags: ["x", { k: 2 }], added: "yes", ignored: 0 });
    expect(sets).toEqual([
      { path: [], key: "name", value: "New" },
      { path: [], key: "count", value: { [DOUBLE]: 3 } },
      { path: ["nested"], key: "text", value: "b" },
      { path: ["tags", 1], key: "k", value: 2 },
      { path: [], key: "added", value: "yes" },
    ]);
    expect(withSets({ name: "Old", nested: { text: "a" }, tags: ["x", { k: 1 }] }, sets!)).toEqual({ name: "New", nested: { text: "b" }, tags: ["x", { k: 2 }], count: 3, added: "yes" });
    expect(setsToHold(held, { name: "Old", count: { [DOUBLE]: 2 }, nested: { text: "a" }, tags: ["x", { k: 1 }] })).toEqual([]);
  });

  it("refuses where a container would be made, emptied, or a list changed in length or value", () => {
    expect(setsToHold(value(1), {})).toBeUndefined();
    expect(setsToHold(held, { name: "Old", made: { a: 1 } })).toBeUndefined();
    expect(setsToHold(held, { name: "Old", made: [1] })).toBeUndefined();
    expect(setsToHold(map({ nested: map({ text: value("a") }) }), {})).toBeUndefined();
    expect(setsToHold(map({ tags: list([value("x")]) }), { tags: ["x", "y"] })).toBeUndefined();
    expect(setsToHold(map({ tags: list([value("x")]) }), { tags: ["y"] })).toBeUndefined();
    expect(setsToHold(map({ odd: { type: "Text", value: "" } as never }), { odd: "x" })).toBeUndefined();
    expect(setsToHold(map({ nested: map({ empty: map({}) }) }), { nested: null })).toEqual([]);
    // A string the planned node leaves out would be null over it, a kind ProPresenter does not hold there: another template may serve.
    expect(setsToHold(map({ name: value("Old") }), {})).toBeUndefined();
    // A whole number where nothing was has no kind to take, integer or double; a fractional one is a double.
    expect(setsToHold(map({}), { n: 3 })).toBeUndefined();
    expect(setsToHold(map({}), { n: 0.5 })).toEqual([{ path: [], key: "n", value: 0.5 }]);
  });

  it("folds the case of a uuid only in a field the schema types as one, never of a name that looks like one", () => {
    const lower = "aaaaaaaa-0000-4000-8000-000000000001";
    const upper = lower.toUpperCase();
    const node = map({ uuid: value(lower), name: value(lower), tags: list([value(lower)]) });
    expect(setsToHold(node, { uuid: upper, name: upper, tags: [upper] })).toEqual([{ path: [], key: "name", value: upper }]);
    expect(foldUuids({ name: lower, uuid: { string: lower }, tags: [{ name: lower }] })).toEqual({ name: lower, uuid: { string: upper }, tags: [{ name: lower }] });
  });
});

describe("a playlist document as the model reads it", () => {
  it("keys a node or entry with no uuid by its place, refuses two nodes of one uuid, and finds no copy where none will do", () => {
    const doc = decoded();
    delete rawItems(rawNode(doc, SUNDAY))[0].uuid;
    delete rawNode(doc, LATER).uuid;
    const model = playlistModel(doc);
    expect(model.nodes.get("#ROOT/1")?.name).toBe("Later");
    expect(model.nodes.get(SUNDAY)!.items![0].uuid).toBe(`${SUNDAY}#0`);

    const twice = decoded();
    rawNode(twice, LATER).uuid = { string: SUNDAY };
    expect(() => playlistModel(twice)).toThrow(/two playlists/);

    const none = { node: () => undefined, nodes: [], typed: () => undefined, typedHash: () => "", avoid: new Set<string>() };
    expect(() => copiedFrom(none, () => true, () => ({}))).toThrow(FixError);
  });
});

describe("finding what a change names", () => {
  it("refuses as stale a playlist, entry or place no longer there, and as of another shape a node the tree lacks", () => {
    const doc = decoded();
    expect(rawNode(doc, ROOT)).toBe((doc as any).root_node);
    expect(() => rawNode(doc, "nowhere")).toThrow(FixError);
    const model = playlistModel(doc);
    expect(() => modelNode(model, "nowhere")).toThrow(FixError);
    const sunday = modelNode(model, SUNDAY.toLowerCase());
    expect(() => insertInModel(sunday, sunday.items![0], "nowhere")).toThrow(FixError);
    expect(() => takeFromModel(modelNode(model, LATER), "nowhere")).toThrow(FixError);
    expect(() => loroNode({ node: () => undefined, nodes: [], typed: () => undefined, typedHash: () => "", avoid: new Set() }, LATER)).toThrow(/documentShape/);
    expect(fingerprint(model, "nowhere")).toBeUndefined();
    expect(linkedAbove(model, LATER)).toBe(false);

    const fewer = cloneModel(model);
    const extra = cloneModel(model);
    extra.nodes.set("EXTRA", { uuid: "EXTRA", id: "EXTRA", own: "{}", name: "", linked: false });
    expect(modelDifference(fewer, extra)).toMatch(/not expected/);
    expect(plannedEntry({}, "header")).toMatchObject({ kind: "header", name: "" });
  });
});

describe("an entry moved down its own playlist", () => {
  it("lands before the entry it names, counted without itself", () => {
    const write = (doc: RawDoc, requests: PlaylistRequest[]) =>
      decodeDocument(applyPlaylistChanges(encodeDocument(doc), planPlaylistChanges(doc, requests, input()), {}, hash), "presentation");
    const three = write(decoded(), [{ kind: "addEntry", playlist: "Services / Sunday", source: { header: "Notes" } }]);
    const moved = write(three, [{ kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Services / Sunday", toAt: 2 }]);
    expect(rawItems(rawNode(moved, SUNDAY)).map((item: any) => item.name)).toEqual(["Be Thou My Vision", "Welcome", "Notes"]);
  });
});

describe("an entry pointed at another song", () => {
  it("keeps its tags, whether it is hidden, where it shows and its key, and the read-back refuses one dropped", () => {
    const doc = decoded();
    const entry = rawItems(rawNode(doc, SUNDAY))[1];
    entry.tags = [{ string: "DDDDDDDD-0000-4000-8000-000000000001" }];
    entry.is_hidden = true;
    entry.presentation.content_destination = 1;
    entry.presentation.user_music_key = { music_key: 9 };
    const request: PlaylistRequest[] = [{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING }];
    const changes = planPlaylistChanges(doc, request, input({ missing: new Set([songUuid(doc)]) }));
    const written = decodeDocument(applyPlaylistChanges(encodeDocument(doc), changes, {}, hash), "presentation");
    const now = rawItems(rawNode(written, SUNDAY))[1];
    expect(now).toMatchObject({ name: "Amazing Grace", tags: entry.tags, is_hidden: true });
    expect(now.presentation).toMatchObject({ content_destination: entry.presentation.content_destination, user_music_key: entry.presentation.user_music_key });

    // A writer that rebuilt the entry, dropping them, is refused by the read-back.
    const { model } = expectPlaylists(playlistModel(doc), changes, { own: new Map() });
    delete now.tags;
    expect(modelDifference(model, playlistModel(written))).toBeDefined();
  });

  it("records the arrangement it played as the uuid it holds, with no song to name it from", () => {
    const doc = decoded();
    const entry = rawItems(rawNode(doc, SUNDAY))[1];
    entry.presentation.arrangement = { string: "DDDDDDDD-0000-4000-8000-000000000009" };
    entry.presentation.arrangement_name = "";
    const request: PlaylistRequest[] = [{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING }];
    const [change] = planPlaylistChanges(doc, request, input({ missing: new Set([songUuid(doc)]) }));
    expect(change.kind === "pointEntry" && change.before.arrangement).toBe("DDDDDDDD-0000-4000-8000-000000000009");
  });
});

describe("an entry said by its place", () => {
  it("tells two entries of one name apart, in English and in French, and says an arrangement with no name as one", () => {
    const doc = decoded();
    const items = rawItems(rawNode(doc, SUNDAY));
    items.push({ ...structuredClone(items[0]), uuid: { string: "DDDDDDDD-0000-4000-8000-000000000002" } });
    const changes = planPlaylistChanges(doc, [{ kind: "removeEntry", playlist: "Services / Sunday", at: 2, name: "Welcome" }], input());
    const [removal] = viewPlaylistChanges(playlistModel(doc), changes, 1);
    expect(removal.place).toBe(3);
    expect(playlistWords("en").said(removal).summary).toBe("“Welcome” (entry 3) removed");
    expect(playlistWords("fr").said(removal).summary).toContain("(entrée 3)");

    const song = { ...AMAZING, arrangements: [...AMAZING.arrangements, { uuid: "EEEEEEEE-0000-4000-8000-000000000009", name: "" }] };
    const arranged = planPlaylistChanges(doc, [{ kind: "addEntry", playlist: "Later", source: { song, arrangement: "" } }], input());
    const [added] = viewPlaylistChanges(playlistModel(doc), arranged, 1);
    // Where it would be, which a long playlist's lists of names alone may not tell.
    expect(added.at?.after).toBe(added.after.indexOf(added.entry!));
    expect(playlistWords("en").said(added).summary).toBe("“Amazing Grace” added: the song “Amazing Grace” from library “Songs”, playing “(no name)”");
    const unnamed = { ...removal, kind: "setArrangement" as const, was: "", becomes: undefined };
    expect(playlistWords("en").said(unnamed).summary).toBe("“Welcome” (entry 3), arrangement “(no name)” → the song's own");
  });

  it("says where an entry goes in a long playlist truly, whichever changes before it are left ticked", () => {
    const header = (name: string, at?: number): PlaylistRequest => ({ kind: "addEntry", playlist: "Later", ...(at !== undefined && { at }), source: { header: name } });
    const write = (bytes: Uint8Array, changes: ReturnType<typeof planPlaylistChanges>) => applyPlaylistChanges(bytes, changes, seenOf(playlistModel(decoded(bytes)), changes, hash), hash);
    // "Song", "Prayer" five times over: only its place tells one "Prayer" from another.
    const long = write(document(), planPlaylistChanges(decoded(), Array.from({ length: 10 }, (_, i) => header(i % 2 ? "Prayer" : "Song")), input()));
    const items = (bytes: Uint8Array) => playlistModel(decoded(bytes)).nodes.get(LATER)!.items!.map(({ uuid }) => uuid);
    const read = items(long);

    const requests: PlaylistRequest[] = [header("Welcome", 0), { kind: "moveEntry", playlist: "Later", to: "Later", at: 9, name: "Prayer", toAt: 3 }, header("Offering", 6), header("Close")];
    const changes = planPlaylistChanges(decoded(long), requests, input());
    const said = viewPlaylistChanges(playlistModel(decoded(long)), changes, 1).map((view) => playlistWords("en").said(view).summary);
    expect(said[1]).toBe("“Prayer” (entry 10) moved before “Prayer” (entry 4)");
    expect(said[2]).toMatch(/^header “Offering” \(before “Song”, entry 7\) added/);
    expect(said[3]).toMatch(/^header “Close” \(at the end\) added/);
    // With the additions above it or without them, the entry lands just before the one said.
    for (const ticked of [changes, [changes[1]], changes.slice(1)]) {
      const after = items(write(long, ticked));
      expect(after[after.indexOf(read[9]) + 1]).toBe(read[3]);
    }
    for (const ticked of [changes, [changes[2]]]) {
      const after = items(write(long, ticked));
      expect(read.includes(after[after.indexOf(read[6]) - 1])).toBe(false);
    }
  });

  it("says a song added, or an entry pointed at one, by its library and name and the arrangement it plays: two of one name read apart", () => {
    const doc = decoded();
    const other = { ...AMAZING, path: "Libraries/Hymns/Amazing Grace.pro", file: "Libraries/Hymns/Amazing Grace.pro" };
    const arrangement = AMAZING.arrangements[0].name;
    const views = (song: typeof AMAZING) => viewPlaylistChanges(playlistModel(doc), planPlaylistChanges(doc, [{ kind: "addEntry", playlist: "Later", source: { song, arrangement } }], input()), 1);
    const [one] = views(AMAZING);
    const [two] = views(other);
    expect(one.song).toEqual({ library: "Songs", name: "Amazing Grace", arrangement });
    expect(two.song).toEqual({ library: "Hymns", name: "Amazing Grace", arrangement });
    for (const lang of ["en", "fr"] as const) {
      const words = playlistWords(lang);
      expect(words.said(one).summary).not.toBe(words.said(two).summary);
      expect(words.said(two).summary).toContain("Hymns");
      expect(words.said(two).summary).toContain(arrangement);
      // An entry pointed at a song, its missing one's repair, is said the same way.
      const pointed = { ...one, kind: "pointEntry" as const };
      expect(words.said(pointed).summary).toContain("Songs");
      expect(words.said(pointed).summary).toContain(arrangement);
      expect(words.said({ ...pointed, song: two.song }).summary).not.toBe(words.said(pointed).summary);
    }
  });

  it("says a header added as a copy of the one it is taken from: its colour and its actions, in English and in French", () => {
    const doc = decoded(document({ headerColor: { red: 1, green: 0.25, blue: 0.5, alpha: 1 }, headerTimer: true }));
    const template = (rawItems(rawNode(doc, SUNDAY))[0] as any).name;
    const [view] = viewPlaylistChanges(playlistModel(doc), planPlaylistChanges(doc, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input()), 1);
    expect(view.header).toEqual({ template, colour: "#FF4080", actions: ["timer"] });
    expect(playlistWords("en").said(view).summary).toBe(`header “Notes” added, a copy of the header “${template}”: colour #FF4080, its action: a timer`);
    expect(playlistWords("fr").said(view).summary).toContain("un minuteur");
    expect(playlistWords("fr").said(view).summary).toContain(template);
    const bare = { ...view, header: { colour: "#000000", opacity: 50, actions: [] } };
    expect(playlistWords("en").said(bare).summary).toBe("header “Notes” added: colour #000000 at 50% opacity, no action");

    // A see-through template's opacity is said with its colour, as the copy will have it.
    const faint = decoded(document({ headerColor: { red: 0, green: 0, blue: 1, alpha: 0.4 } }));
    const [copy] = viewPlaylistChanges(playlistModel(faint), planPlaylistChanges(faint, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input()), 1);
    expect(copy.header).toEqual({ template, colour: "#0000FF", opacity: 40, actions: [] });
    expect(playlistWords("en").said(copy).summary).toContain("colour #0000FF at 40% opacity, no action");
  });
  it("says every kind of action a header can hold, by ProPresenter's own schema, in English and in French", () => {
    // A template whose actions are a look and a transport control, kinds whose fields read nothing like their words.
    const doc = decoded(document({ headerColor: { red: 1, green: 0.25, blue: 0.5, alpha: 1 }, headerTimer: true }));
    const header = rawItems(rawNode(doc, SUNDAY))[0] as any;
    header.header.actions = [
      { uuid: { string: "5B0D1C77-1D41-4F43-9E0C-2C1E5A3F0A01" }, audience_look: {} },
      { uuid: { string: "5B0D1C77-1D41-4F43-9E0C-2C1E5A3F0A02" }, transport_control: {} },
    ];
    const [view] = viewPlaylistChanges(playlistModel(doc), planPlaylistChanges(doc, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], input()), 1);
    expect(view.header!.actions).toEqual(["audience_look", "transport_control"]);
    expect(playlistWords("en").said(view).summary).toContain("its 2 actions: a look and a transport control");
    expect(playlistWords("fr").said(view).summary).toContain("un aspect et une commande de lecture");

    // Every kind there is, each said in words of its own in both languages, never as its field.
    expect(ACTION_KINDS).toHaveLength(26);
    for (const lang of ["en", "fr"] as const) {
      const kinds = createI18n(lang).t.playlistChange.actionKinds as Record<string, string>;
      expect(Object.keys(kinds).sort()).toEqual([...ACTION_KINDS].sort());
      for (const kind of ACTION_KINDS) {
        const said = playlistWords(lang).said({ ...view, header: { colour: "#000000", actions: [kind] } }).summary;
        expect(said).toContain(kinds[kind]);
        if (kind.includes("_")) expect(said).not.toContain(kind);
      }
    }
  });
});

describe("an entry's place and arrangement as said", () => {
  it("says the place as read, whatever an earlier change does, and tells the song's own arrangement by its uuid", () => {
    const doc = decoded();
    const items = rawItems(rawNode(doc, SUNDAY));
    items.push({ ...structuredClone(items[1]), uuid: { string: "DDDDDDDD-0000-4000-8000-000000000003" } });
    const changes = planPlaylistChanges(
      doc,
      [
        { kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" },
        { kind: "setArrangement", playlist: "Services / Sunday", at: 2, name: "Be Thou My Vision", arrangement: "Long", song: { ...AMAZING, name: "Be Thou My Vision" } },
      ],
      input()
    );
    const [removal, arranged] = viewPlaylistChanges(playlistModel(doc), changes, 1);
    expect([removal.place, arranged.place]).toEqual([1, 3]);
    expect(playlistWords("en").said(arranged).summary).toContain("(entry 3)");

    expect(playingArrangement({ presentation: { arrangement: {}, arrangement_name: "" } })).toBeUndefined();
    expect(playingArrangement({ presentation: { arrangement: {}, arrangement_name: "Stale" } })).toBeUndefined();
    expect(playingArrangement({ presentation: { arrangement: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, arrangement_name: "" } })).toBe("");
    expect(playingArrangement({ presentation: { arrangement: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, arrangement_name: "Long" } })).toBe("Long");
  });

  it("names an arrangement ProPresenter 22 keeps by its uuid alone from the song, in any case, and says plainly one the song no longer has (#188)", () => {
    const long = AMAZING.arrangements[1];
    const held = (uuid: string) => ({ presentation: { arrangement: { string: uuid }, arrangement_name: "" } });
    expect(playingArrangement(held(long.uuid.toLowerCase()), AMAZING)).toBe("Long");
    expect(playingArrangement(held("DDDDDDDD-0000-4000-8000-000000000009"), AMAZING)).toBe("DDDDDDDD-0000-4000-8000-000000000009");
    // The name the entry holds is the one it plays, as before; without the song, "" as before.
    expect(playingArrangement({ presentation: { arrangement: { string: long.uuid }, arrangement_name: "Stale" } }, AMAZING)).toBe("Stale");
    expect(playingArrangement(held(long.uuid))).toBe("");

    const song = { ...AMAZING, name: "Be Thou My Vision" };
    const said = (uuid: string, arrangement: string | null) => {
      const doc = decoded();
      Object.assign(rawItems(rawNode(doc, SUNDAY))[1].presentation, { arrangement: { string: uuid }, arrangement_name: "" });
      const changes = planPlaylistChanges(doc, [{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement, song }], input());
      const [view] = viewPlaylistChanges(playlistModel(doc), changes, 1);
      return { view, en: playlistWords("en").said(view).summary, fr: playlistWords("fr").said(view).summary };
    };
    const cleared = said(long.uuid.toUpperCase(), null);
    expect(cleared.view).toMatchObject({ was: "Long", becomes: undefined });
    expect(cleared.view.wasUnknown).toBeUndefined();
    expect(cleared.en).toBe("“Be Thou My Vision” (entry 2), arrangement “Long” → the song's own");
    expect(said(long.uuid.toUpperCase(), "Short").en).toContain("arrangement “Long” → “Short”");

    const gone = said("DDDDDDDD-0000-4000-8000-000000000009", null);
    expect(gone.view).toMatchObject({ was: "DDDDDDDD-0000-4000-8000-000000000009", wasUnknown: true });
    expect(gone.en).toContain("arrangement DDDDDDDD-0000-4000-8000-000000000009 (which the song no longer has) → the song's own");
    expect(gone.fr).toContain("arrangement DDDDDDDD-0000-4000-8000-000000000009 (que le chant n'a plus) → celui du chant");

    // An arrangement the song has, named by its own uuid, is one it has: said by that name, never as one it no longer has.
    const self = { ...long, name: long.uuid.toLowerCase() };
    const selfNamed = { ...song, arrangements: [AMAZING.arrangements[0], self] };
    const doc = decoded();
    Object.assign(rawItems(rawNode(doc, SUNDAY))[1].presentation, { arrangement: { string: long.uuid.toUpperCase() }, arrangement_name: "" });
    const [view] = viewPlaylistChanges(playlistModel(doc), planPlaylistChanges(doc, [{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: null, song: selfNamed }], input()), 1);
    expect(view).toMatchObject({ was: self.name });
    expect(view.wasUnknown).toBeUndefined();
  });
});
