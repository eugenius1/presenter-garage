import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { peerInToml, thisComputerPeer } from "../workspace-peer";

/**
 * Which peer is this computer's ProPresenter: `peer_id` in
 * `media-manager.toml` where it carries one, and on macOS the
 * `CRDTPeerIdentifier` preference, never a guess.
 */

const PEER = "8605992135545059269";

describe("this computer's ProPresenter peer", () => {
  let tmp: string;
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pp-peer-"));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const toml = (text: string) => {
    const file = path.join(tmp, `${Math.random()}.toml`);
    fs.writeFileSync(file, text);
    return file;
  };
  const never = async () => {
    throw new Error("not asked");
  };

  it("reads `peer_id` from media-manager.toml, quoted or not, whatever its table", () => {
    expect(peerInToml(`[workspaces]\nlocations = []\n\n[generator]\npeer_id = ${PEER}\n`)).toBe(PEER);
    expect(peerInToml(`[generator]\n  peer_id = "${PEER}" # this computer\n`)).toBe(PEER);
    expect(peerInToml(`[generator]\n`)).toBeUndefined();
    expect(peerInToml(`[generator]\nother_peer_id = ${PEER}\n`)).toBeUndefined();
  });

  it("takes the file's first, on any system", async () => {
    expect(await thisComputerPeer({ tomlFile: toml(`[generator]\npeer_id = ${PEER}\n`), platform: "win32", readDefault: never })).toBe(PEER);
  });

  it("asks macOS's preferences when the file has none", async () => {
    const asked: string[] = [];
    const readDefault = async (domain: string, key: string) => {
      asked.push(`${domain} ${key}`);
      return `${PEER}\n`;
    };
    expect(await thisComputerPeer({ tomlFile: toml("[generator]\n"), platform: "darwin", readDefault })).toBe(PEER);
    expect(asked).toEqual(["com.renewedvision.propresenter CRDTPeerIdentifier"]);
  });

  it("finds none rather than guess: no file, another system, or a preference that is not a peer", async () => {
    const missing = path.join(tmp, "missing.toml");
    expect(await thisComputerPeer({ tomlFile: missing, platform: "win32", readDefault: never })).toBeUndefined();
    expect(await thisComputerPeer({ tomlFile: missing, platform: "darwin", readDefault: never })).toBeUndefined();
    expect(await thisComputerPeer({ tomlFile: missing, platform: "darwin", readDefault: async () => "(null)" })).toBeUndefined();
  });
});
