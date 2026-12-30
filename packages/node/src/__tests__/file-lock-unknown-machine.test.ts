import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256 } from "../hash";
import { lockFile, lockFolder } from "../file-lock";

/**
 * A process that cannot read which machine or boot it runs in judges no
 * lock: it takes none over, not even one of its own pid and its own words,
 * and the locks it takes say so, so no other process takes them over either.
 */

vi.mock("../machine", () => ({ thisMachine: async () => ({ name: "studio mac" }) }));

let tmp: string;
let file: string;
const lockOf = (at: string) => path.join(lockFolder(), `${sha256(new TextEncoder().encode(at))}.lock`);
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-lock-unknown-")));
  file = path.join(tmp, "Song.pro");
  fs.writeFileSync(file, "x");
});

afterEach(() => {
  for (const left of fs.readdirSync(lockFolder()).filter((n) => n.startsWith(path.basename(lockOf(file))))) fs.rmSync(path.join(lockFolder(), left), { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("writes what it could not read as unknown, and takes nothing over", async () => {
  const held = await lockFile(file);
  expect("release" in held).toBe(true);
  expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} \\S+ - - studio%20mac\\n$`));
  await (held as { release: () => Promise<void> }).release();

  // A dead holder that wrote the same unknowns.
  const pid = deadPid();
  fs.writeFileSync(lockOf(file), `${pid} 2026-12-19T09:00:00.000Z - - studio%20mac\n`);
  expect(await lockFile(file)).toMatchObject({ heldBy: { pid }, detail: expect.stringContaining(`cannot be told from this computer: if it is not, delete ${lockOf(file)}`) });

  // One of its own pid, held by none of it: left as it is too.
  fs.writeFileSync(lockOf(file), `${process.pid} 2026-12-19T09:00:00.000Z - - studio%20mac\n`);
  expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
  expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} 2026-12-19`));
});
