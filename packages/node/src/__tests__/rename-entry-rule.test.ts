import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyPlan, everyChange, newPlan, type PlannedFile } from "../edits";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber, type PlannedPlaylists } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { writeLibrary, writePlaylists, type EntrySpec, type SongSpec } from "./songs";

/**
 * A song renamed or moved in a folder of `.pro` files, its playlist entry
 * in every layout of the cross product below, against an oracle that
 * applies the rule (`entryRule()` in `entry-rule.ts`) to the layout's own
 * description, on a model of the disk told only whether it ignores case
 * and Unicode composition, probed once. Planned, then applied:
 *
 * - FOLLOW: planned with the entry following, and written; the entry's new
 *   path opens the file written, or, for one not on this computer, names
 *   it by exactly the tail the rule rewrites;
 * - LEAVE: planned with nothing in the playlists, and written, the
 *   playlists byte for byte as they were;
 * - REFUSE: not planned, every entry refused named, nothing written.
 *
 * Then the same layout made again, the song's change planned while its
 * playlist was empty and the entries written before the apply: written
 * where the rule leaves them, refused as `inPlaylist` otherwise, so the
 * apply reads the same rule. Synthetic files only.
 */

type Form = "showRelative" | "absoluteInShow" | "absoluteInOtherShow" | "absoluteElsewhere";
type Spelling = "exact" | "case" | "form";
type Target = "song" | "symlinkSameName" | "symlinkOtherName" | "hardLinkSameFolder" | "hardLinkOtherFolder" | "differentSong" | "missing" | "aliasToDestination";
type Change = "rename" | "move";

interface Layout {
  form: Form;
  spelling: Spelling;
  target: Target;
  ext: ".pro" | ".PRO";
  change: Change;
  /** A second entry, in the same form and spelling, naming where the song goes. */
  namesDestination: boolean;
}

const FORMS: Form[] = ["showRelative", "absoluteInShow", "absoluteInOtherShow", "absoluteElsewhere"];
const SPELLINGS: Spelling[] = ["exact", "case", "form"];
const TARGETS: Target[] = ["song", "symlinkSameName", "symlinkOtherName", "hardLinkSameFolder", "hardLinkOtherFolder", "differentSong", "missing", "aliasToDestination"];

const SONG_NAME = "\u00c9lan";
const SONG: SongSpec = { name: SONG_NAME, groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };
const OTHER: SongSpec = { name: "Autre", groups: [{ name: "Verse", slides: [["Nothing like the other"]] }] };

/** The folder of the case an entry's path starts in. */
const prefixOf = (form: Form) => (form === "absoluteInOtherShow" ? "Other ProPresenter" : form === "absoluteElsewhere" ? "Elsewhere" : "ProPresenter");

function spell(segment: string, spelling: Spelling): string {
  if (spelling === "case") return segment.toLowerCase();
  if (spelling === "form") return segment.normalize("NFD");
  return segment;
}

/** The path, from the ProPresenter folder, an entry names for a target, and what is made there, unspelled. */
function targetOf(layout: Layout): { tail: string[]; make?: "symlink" | "hardlink" | "copy" | "folderAlias" } {
  const song = SONG_NAME + layout.ext;
  const inShow = prefixOf(layout.form) === "ProPresenter";
  switch (layout.target) {
    case "song":
      return { tail: ["Libraries", "Default", song] };
    // A library that is not there, so nothing is: outside the show, the song target names nothing at the song's own path already.
    case "missing":
      return { tail: ["Libraries", "Gone", song] };
    case "symlinkSameName":
      return { tail: ["Libraries", "Links", song], make: "symlink" };
    case "symlinkOtherName":
      return { tail: ["Libraries", "Default", `Fav${layout.ext}`], make: "symlink" };
    case "hardLinkSameFolder":
      return { tail: ["Libraries", "Default", `Fav${layout.ext}`], make: "hardlink" };
    case "hardLinkOtherFolder":
      return { tail: ["Libraries", inShow ? "Linked" : "Default", song], make: "hardlink" };
    case "differentSong":
      return { tail: ["Libraries", inShow ? "Copies" : "Default", song], make: "copy" };
    // A folder linked to the one the song goes to, and the song's new name in it: nothing there until the change is made.
    case "aliasToDestination":
      return { tail: ["Libraries", "Alias", destinationTail(layout).at(-1)!], make: "folderAlias" };
  }
}

const songTail = (layout: Layout) => ["Libraries", "Default", SONG_NAME + layout.ext];
/** The name a rename is asked for, typed composed. */
const NEW_NAME = "Gr\u00e2ce";
/** Where the change takes the song: a rename's file named decomposed on a Mac, as ProPresenter names one, else as typed. */
const destinationTail = (layout: Layout) =>
  layout.change === "rename"
    ? ["Libraries", "Default", (process.platform === "darwin" ? NEW_NAME.normalize("NFD") : NEW_NAME) + layout.ext]
    : ["Libraries", "B", SONG_NAME + layout.ext];

/** The form a follow writes a new segment in, from the one its old segment shows: an entry of a Mac. */
function formOf(old: string): "NFC" | "NFD" {
  if (old !== old.normalize("NFC")) return "NFD";
  if (old !== old.normalize("NFD")) return "NFC";
  return "NFD";
}

/** One spelling for a path however it was composed or cased. */
const key = (p: string) => p.normalize("NFC").toLowerCase();

/** What the disk tells apart, probed once. */
interface Disk {
  caseless: boolean;
  formless: boolean;
}

function probe(dir: string): Disk {
  fs.writeFileSync(path.join(dir, "Probe"), "");
  fs.writeFileSync(path.join(dir, "\u00e9"), "");
  const disk = { caseless: fs.existsSync(path.join(dir, "PROBE")), formless: fs.existsSync(path.join(dir, "e\u0301")) };
  fs.rmSync(path.join(dir, "Probe"));
  fs.rmSync(path.join(dir, "\u00e9"));
  return disk;
}

/** A model of the case's folder: names as the disk tells them apart, files by an id, a symbolic link by the id it reaches. */
interface Node {
  id: number;
  link?: boolean;
  children?: Map<string, Node>;
}

class Model {
  root: Node = { id: 0, children: new Map() };
  private next = 100;
  private disk: Disk;
  constructor(disk: Disk) {
    this.disk = disk;
  }
  private same(a: string, b: string) {
    let x = a;
    let y = b;
    if (this.disk.formless) [x, y] = [x.normalize("NFC"), y.normalize("NFC")];
    if (this.disk.caseless) [x, y] = [x.toLowerCase(), y.toLowerCase()];
    return x === y;
  }
  private child(dir: Node, name: string) {
    for (const [n, node] of dir.children ?? []) if (this.same(n, name)) return node;
    return undefined;
  }
  lookup(segments: readonly string[]): Node | undefined {
    let node: Node | undefined = this.root;
    for (const segment of segments) node = node?.children ? this.child(node, segment) : undefined;
    return node;
  }
  put(segments: readonly string[], node: Omit<Node, "id"> & { id?: number }): Node {
    let dir = this.root;
    for (const segment of segments.slice(0, -1)) {
      let next = this.child(dir, segment);
      if (!next) dir.children!.set(segment, (next = { id: this.next++, children: new Map() }));
      dir = next;
    }
    const made = { id: node.id ?? this.next++, ...node } as Node;
    dir.children!.set(segments.at(-1)!, made);
    return made;
  }
}

const SONG_ID = 1;
const OTHER_ID = 2;

type Verdict = { verdict: "follow" | "refuse" | "leave"; rule: string };

/** The rule, applied to an entry naming `entry` (from the case's folder) in the model. */
function oracle(layout: Layout, model: Model, entry: string[]): Verdict {
  const s = ["ProPresenter", ...songTail(layout)];
  const d = ["ProPresenter", ...destinationTail(layout)];
  const node = model.lookup(entry);
  if (node && !node.children) {
    if (node.id !== SONG_ID) return { verdict: "leave", rule: "1c" };
    const itself = model.lookup(entry.slice(0, -1))?.id === model.lookup(s.slice(0, -1))?.id && !node.link && key(entry.at(-1)!) === key(s.at(-1)!);
    if (!itself) return { verdict: "refuse", rule: "1b" };
    // The tail rewritten where the song's path changes: P'.
    const from = songTail(layout);
    const to = destinationTail(layout);
    const tail = entry.slice(-3).map((segment, i) => (from[i] === to[i] ? segment : to[i].normalize(formOf(segment))));
    const after = [...entry.slice(0, -3), ...tail];
    const folder = model.lookup(after.slice(0, -1));
    const named = after.at(-1) === d.at(-1) || (process.platform === "darwin" && after.at(-1)!.normalize("NFC") === d.at(-1)!.normalize("NFC"));
    return folder !== undefined && folder.id === model.lookup(d.slice(0, -1))?.id && named ? { verdict: "follow", rule: "1a" } : { verdict: "refuse", rule: "1a" };
  }
  // Not there: naming D through its folder, however that folder is reached, and by its name however cased or composed.
  const folder = model.lookup(entry.slice(0, -1));
  if (folder?.children && folder.id === model.lookup(d.slice(0, -1))?.id && key(entry.at(-1)!) === key(d.at(-1)!)) return { verdict: "refuse", rule: "2a" };
  if (entry[0] === "ProPresenter") {
    return entry.join("/") === d.join("/") || key(entry.join("/")) === key(d.join("/")) ? { verdict: "refuse", rule: "2a" } : { verdict: "leave", rule: "2a" };
  }
  // Not on this computer: its new path could not be checked, so any tail that plays the song, or would, refuses it.
  const tail = key(entry.slice(-3).join("/"));
  if (tail === key(songTail(layout).join("/")) || tail === key(destinationTail(layout).join("/"))) return { verdict: "refuse", rule: "2b" };
  return { verdict: "leave", rule: "2b" };
}

function everyLayout(): Layout[] {
  const out: Layout[] = [];
  for (const form of FORMS)
    for (const spelling of SPELLINGS)
      for (const target of TARGETS)
        for (const ext of [".pro", ".PRO"] as const)
          for (const change of ["rename", "move"] as const)
            for (const namesDestination of [false, true]) out.push({ form, spelling, target, ext, change, namesDestination });
  return out;
}

const describeLayout = (l: Layout) => `${l.form} ${l.spelling} ${l.target} ${l.ext} ${l.change}${l.namesDestination ? " +destination" : ""}`;

let tmp: string;
let disk: Disk;
let backups: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-entry-rule-")));
  backups = path.join(tmp, "Backups");
  fs.mkdirSync(backups);
  disk = probe(tmp);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Built {
  base: string;
  show: string;
  song: string;
  destination: string;
  entries: { said: string; segments: string[]; spec: EntrySpec }[];
}

/** The layout made in a folder of its own, with its model; undefined where the disk cannot hold it, and why. */
function build(layout: Layout, folder: string): { built: Built; model: Model } | string {
  const base = path.join(tmp, folder);
  const show = path.join(base, "ProPresenter");
  const model = new Model(disk);
  const song = path.join(show, ...songTail(layout));
  writeLibrary(show, {
    [songTail(layout).join("/")]: SONG,
    "Libraries/Default/Autre.pro": OTHER,
    "Libraries/B/Keep.pro": OTHER,
  });
  model.put(["ProPresenter", ...songTail(layout)], { id: SONG_ID });
  model.put(["ProPresenter", "Libraries", "Default", "Autre.pro"], { id: OTHER_ID });
  model.put(["ProPresenter", "Libraries", "B", "Keep.pro"], {});

  const prefix = prefixOf(layout.form);
  const { tail, make } = targetOf(layout);
  const segments = [prefix, ...tail.map((s) => spell(s, layout.spelling))];
  if (make === "folderAlias") {
    // A link to the destination's folder, at the entry's folder: never over a folder already there.
    const aliasAt = segments.slice(0, -1);
    if (model.lookup(aliasAt)) return "the alias's path is already a folder on this disk";
    const at = path.join(base, ...aliasAt);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    try {
      fs.symlinkSync(path.join(show, ...destinationTail(layout).slice(0, -1)), at, "dir");
    } catch (e) {
      return `this disk cannot make it (${(e as NodeJS.ErrnoException).code})`;
    }
    const target = model.lookup(["ProPresenter", ...destinationTail(layout).slice(0, -1)])!;
    model.put(aliasAt, { id: target.id, children: target.children, link: true });
  } else if (make) {
    // Made at the entry's own path: never over what is there, which the disk would make it.
    if (model.lookup(segments)) return "the entry's path is already a file on this disk";
    const at = path.join(base, ...segments);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    try {
      if (make === "symlink") fs.symlinkSync(song, at);
      else if (make === "hardlink") fs.linkSync(song, at);
      else fs.copyFileSync(path.join(show, "Libraries", "Default", "Autre.pro"), at);
    } catch (e) {
      return `this disk cannot make it (${(e as NodeJS.ErrnoException).code})`;
    }
    model.put(segments, make === "copy" ? {} : { id: SONG_ID, ...(make === "symlink" && { link: true }) });
  }

  const entry = (tailOf: string[], name: string) => {
    const segs = [prefix, ...tailOf.map((s) => spell(s, layout.spelling))];
    const relative = segs.slice(1).join("/");
    const spec: EntrySpec =
      layout.form === "showRelative"
        ? { path: relative, recordedAt: show, name, asWritten: true }
        : { path: relative, recordedAt: path.join(base, prefix), absoluteOnly: true, localPath: `${prefix}/${relative}`, name, asWritten: true };
    return { said: name, segments: segs, spec };
  };
  const entries = [entry(tail, "Primary")];
  if (layout.namesDestination) entries.push(entry(destinationTail(layout), "Destination"));
  return { built: { base, show, song, destination: path.join(show, ...destinationTail(layout)), entries }, model };
}

const request = (layout: Layout, root: string, song: string): RequestedChange =>
  (layout.change === "rename"
    ? { path: path.relative(root, song).split(path.sep).join("/"), kind: "renamePresentation", name: NEW_NAME }
    : { path: path.relative(root, song).split(path.sep).join("/"), kind: "movePresentation", library: "B" }) as RequestedChange;

/** The plan `plan_edits` makes: the song's change, and its playlist entries following it. */
async function plan(root: string, change: RequestedChange): Promise<{ files: PlannedFile[]; playlists?: PlannedPlaylists }> {
  const read = (await readPresentationPlaylists(root))!;
  const files = await planFiles([root], [], [change], undefined, undefined, read.path);
  const follows = await followsPlayed(root, read, pathsChanged(files));
  const playlists = follows.length > 0 ? await planPlaylists([root], root, {}, nextNumber(files), follows) : undefined;
  return { files, ...(playlists && { playlists }) };
}

const apply = (root: string, planned: { files: PlannedFile[]; playlists?: PlannedPlaylists }) => {
  const made = newPlan(planned.files, undefined, Date.now(), planned.playlists);
  return applyPlan([root], made, new Set(everyChange(made).map(({ n }) => n)), backups);
};

const sameFile = (a: string, b: string) => {
  try {
    const [x, y] = [fs.statSync(a), fs.statSync(b)];
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

describe("a song's playlist entry in every layout of the rule", () => {
  it("is followed, left alone or refused as the rule says, when the change is planned and when it is applied", async () => {
    const missed: string[] = [];
    const skipped: string[] = [];
    const seen = new Map<string, number>();
    let ran = 0;
    for (const [n, layout] of everyLayout().entries()) {
      const described = describeLayout(layout);
      const made = build(layout, `case-${n}`);
      if (typeof made === "string") {
        skipped.push(`${described}: ${made}`);
        continue;
      }
      ran++;
      const { built, model } = made;
      const verdicts = built.entries.map((entry) => ({ ...entry, ...oracle(layout, model, entry.segments) }));
      const refused = verdicts.filter((v) => v.verdict === "refuse");
      const expected = refused.length > 0 ? "refuse" : verdicts[0].verdict;
      const why = verdicts.map((v) => `${v.said} ${v.verdict} ${v.rule}`).join(", ");
      for (const v of verdicts) seen.set(`${v.rule} ${v.verdict}`, (seen.get(`${v.rule} ${v.verdict}`) ?? 0) + 1);
      writePlaylists(built.show, { Sunday: built.entries.map((e) => e.spec) });
      const playlistsFile = path.join(built.show, "Playlists", "Library");
      const before = fs.readFileSync(playlistsFile);
      const [root] = await openRoots([built.show]);

      // Planned.
      let planned: Awaited<ReturnType<typeof plan>> | undefined;
      let refusal: string | undefined;
      try {
        planned = await plan(root!, request(layout, root!, built.song));
      } catch (e) {
        refusal = (e as Error).message;
      }
      const got = refusal !== undefined ? "refuse" : planned!.playlists ? "follow" : "leave";
      if (got !== expected) {
        missed.push(`${described}: planned ${got}, the rule says ${expected} (${why})${refusal ? `: ${refusal}` : ""}`);
        continue;
      }
      if (expected === "refuse") {
        const unnamed = refused.filter((v) => !refusal!.includes(`Sunday: ${v.said} (`));
        if (unnamed.length > 0) missed.push(`${described}: refused without naming ${unnamed.map((v) => v.said).join(", ")}: ${refusal}`);
        if (!fs.existsSync(built.song) || fs.existsSync(built.destination) || !fs.readFileSync(playlistsFile).equals(before)) missed.push(`${described}: refused, but something was written`);
      } else {
        // Applied.
        const run = await apply(root!, planned!);
        const song = run.files.find((f) => f.renamedTo !== undefined || f.reason !== undefined);
        if (!run.files[0]?.written || !fs.existsSync(built.destination)) {
          missed.push(`${described}: planned ${expected}, but the song was not written (${song?.reason ?? ""} ${song?.detail ?? ""}) (${why})`);
        } else if (expected === "leave") {
          if (!fs.readFileSync(playlistsFile).equals(before)) missed.push(`${described}: left alone, but the playlists changed`);
        } else {
          const read = (await readPresentationPlaylists(root!))!;
          const file = read.playlists[0]!.items[0]!.file!;
          if (!sameFile(file, built.destination)) missed.push(`${described}: followed to ${file}, which does not open the song written`);
        }
      }

      // Applied, the entries come since the plan.
      const again = build(layout, `case-${n}-later`);
      if (typeof again === "string") continue;
      writePlaylists(again.built.show, { Sunday: [] });
      const [later] = await openRoots([again.built.show]);
      let early;
      try {
        early = await plan(later!, request(layout, later!, again.built.song));
      } catch (e) {
        missed.push(`${described}: not planned with an empty playlist: ${(e as Error).message}`);
        continue;
      }
      writePlaylists(again.built.show, { Sunday: again.built.entries.map((e) => e.spec) });
      const laterBefore = fs.readFileSync(path.join(again.built.show, "Playlists", "Library"));
      const run = await apply(later!, early);
      const outcome = run.files[0]!;
      if (expected === "leave" ? !outcome.written : outcome.written || outcome.reason !== "inPlaylist") {
        missed.push(`${described}: applied with the entries come since, ${outcome.written ? "written" : `refused (${outcome.reason})`}, the rule says ${expected} (${why})`);
      }
      if (!fs.readFileSync(path.join(again.built.show, "Playlists", "Library")).equals(laterBefore)) missed.push(`${described}: applied with the entries come since, the playlists changed`);
    }
    console.info(`entry rule: ${ran} layouts ran, ${skipped.length} skipped on this disk (caseless ${disk.caseless}, formless ${disk.formless})${skipped.length ? `:\n${skipped.join("\n")}` : ""}`);
    console.info(`entry rule cases: ${[...seen].sort().map(([k, v]) => `${k}: ${v}`).join(", ")}`);
    expect(missed).toEqual([]);
    expect(ran).toBeGreaterThan(everyLayout().length / 2);
    // Every case of the rule met, with each verdict it can give on this disk: the song's own file is refused (1a) only once moved
    // under a spelling of its name the disk reads as it, as written otherwise, which a disk telling case apart never holds.
    const refusedOwn = disk.caseless || (disk.formless && process.platform !== "darwin");
    const cases = ["1a follow", "1b refuse", "1c leave", "2a leave", "2a refuse", "2b leave", "2b refuse", ...(refusedOwn ? ["1a refuse"] : [])];
    // Only the song's own file follows: its new path is the one the rule checks on disk.
    expect([...seen.keys()].filter((k) => k.endsWith("follow"))).toEqual(["1a follow"]);
    expect([...seen.keys()]).toEqual(expect.arrayContaining(cases));
  }, 600_000);
});
