import { LoroDoc, type ContainerID, type JsonOp } from "loro-crdt/base64";
import { LibraryError } from "./paths";

/**
 * A ProPresenter 22 document's change history, and which of its changes a
 * person made: what dates a song's last edit since the upgrade.
 */

/**
 * One change in a document's history.
 *
 * The upgrade's own changes are told apart from a person's by what they
 * carry: the import is stamped with no time at all (peer 1, timestamp 0),
 * and ProPresenter's later migrations each name themselves in a message
 * ("ProCore media identity migration"), where an edit made in the editor has
 * a time and no message. Seen across all 1,227 presentations of a real Cloud
 * workspace.
 */
export interface DocumentChange {
  peer: string;
  /** Where the change's ops start in its peer's count, and how many there are: what a checkout is made to. */
  counter: number;
  length: number;
  /** Loro's Lamport clock at its first op: a change comes after every change it depends on. */
  lamport: number;
  at?: Date;
  message?: string;
  /**
   * The presentation's own fields the change touched, each a key of its
   * root (`name`, `cues`, `selected_arrangement`...), however deep inside
   * them; `?` for an op whose place could not be traced.
   * Empty for every change of a document none of whose changes could be an
   * edit, where nothing asks.
   */
  fields: string[];
}

/**
 * What ProPresenter writes just from showing a presentation: opening one
 * records the arrangement it opened on (docs/propresenter-22-writing.md), a
 * save with a time and no message like any edit's. A change that touches
 * nothing else is not an edit, or opening a song would date it as edited.
 */
export const NOT_EDITS: ReadonlySet<string> = new Set(["selected_arrangement"]);

/** Whether a change is one a person made in ProPresenter, rather than the upgrade's own or opening the song. */
export const isEdit = (change: DocumentChange): boolean =>
  change.at !== undefined && change.message === undefined && change.fields.some((f) => !NOT_EDITS.has(f));

/** The map a presentation is kept in. */
const ROOT: ContainerID = "cid:root-root:Map";
/** How Loro's JSON writes a value that is a container. */
const CONTAINER = "🦜:";

/** Every container an op's value makes, at any depth of the value. */
function containersIn(value: unknown, out: ContainerID[] = []): ContainerID[] {
  if (typeof value === "string" && value.startsWith(CONTAINER)) out.push(value.slice(CONTAINER.length) as ContainerID);
  else if (Array.isArray(value)) for (const v of value) containersIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) containersIn(v, out);
  return out;
}

/**
 * Every change a snapshot records, oldest first, each with the fields it
 * touched. A field is found by walking up from the container an op is in:
 * through the document as it stands where it can, and otherwise through the
 * ops that made each container, since one replaced since -- ProPresenter
 * replaces `selected_arrangement` whole -- is in the document no more.
 * With `fields` false none is traced, for a caller that needs only who
 * made each change and when.
 */
export function historyOf(snapshot: Uint8Array, file: string, { fields = true } = {}): DocumentChange[] {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    const all = [...doc.getAllChanges()].flatMap(([peer, list]) => list.map((change) => ({ peer, change })));
    // Only a change with a time and no message can be an edit; where there is none, as in most songs,
    // nothing needs its fields, and the import's whole content is not turned into JSON for nothing.
    const asked = fields && all.some(({ change }) => change.timestamp && !change.message);
    const changes: (Omit<DocumentChange, "fields"> & { ops: JsonOp[] })[] = [];
    const madeIn = new Map<ContainerID, { container: ContainerID; key?: string }>();
    for (const { peer, change } of all) {
      const ops = asked
        ? doc.exportJsonInIdSpan({ peer: peer as `${number}`, counter: change.counter, length: change.length }).flatMap((c) => c.ops)
        : [];
      for (const op of ops) {
        const key = "key" in op.content ? (op.content.key as string) : undefined;
        for (const made of containersIn(op.content)) madeIn.set(made, { container: op.container, key });
      }
      changes.push({
        peer,
        counter: change.counter,
        length: change.length,
        lamport: change.lamport,
        at: change.timestamp ? new Date(change.timestamp * 1000) : undefined,
        message: change.message || undefined,
        ops,
      });
    }
    const fieldOf = (op: JsonOp): string => {
      let container = op.container;
      let key = "key" in op.content ? (op.content.key as string) : undefined;
      for (let depth = 0; depth < 10_000; depth++) {
        if (container === ROOT) return key ?? "?";
        const parent = madeIn.get(container);
        if (!parent) {
          const path = doc.getPathToContainer(container);
          return path && path[0] === "root" && path.length > 1 ? String(path[1]) : "?";
        }
        ({ container, key } = parent);
      }
      return "?";
    };
    return changes
      .map(({ ops, ...change }) => ({ ...change, fields: [...new Set(ops.map(fieldOf))].sort() }))
      .sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  } catch (e) {
    throw new LibraryError(`Could not read ${file}: ${(e as Error).message}`);
  } finally {
    doc.free();
  }
}
