import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { workspacesDir } from "./workspace";

/**
 * Which Loro peer is this computer's ProPresenter, so a revision can be put
 * down to "this computer" rather than "another".
 *
 * ProPresenter writes every document under one peer id per computer, kept
 * outside the workspace: on macOS (22.x) as `CRDTPeerIdentifier` in its
 * preferences, `com.renewedvision.propresenter`; where `media-manager.toml`
 * beside the workspaces carries a `peer_id`, as docs/propresenter-22-writing.md
 * found it did, that. Nothing in a workspace names the other computers' peers
 * (docs/propresenter-22-workspaces.md), so they stay "another computer".
 *
 * Read only: the file is read and `defaults read` reads the preference.
 */

/** A peer id as Loro spells one: a decimal u64, too large for a JavaScript number. */
const PEER = /^\d{1,20}$/;

/** `peer_id = 123` (quoted or not) in a TOML file, under whatever table. */
export function peerInToml(toml: string): string | undefined {
  const found = /^\s*peer_id\s*=\s*"?(\d{1,20})"?\s*(?:#.*)?$/m.exec(toml);
  return found?.[1];
}

export interface PeerSources {
  /** `media-manager.toml`, beside the `Workspaces` folder. */
  tomlFile?: string;
  platform?: NodeJS.Platform;
  /** Runs `defaults read <domain> <key>` and gives what it printed. */
  readDefault?: (domain: string, key: string) => Promise<string>;
}

const readDefault = (domain: string, key: string) =>
  new Promise<string>((resolve, reject) =>
    execFile("defaults", ["read", domain, key], { timeout: 5_000 }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  );

/** This computer's ProPresenter peer, or nothing where it cannot be found; never a guess. */
export async function thisComputerPeer(sources: PeerSources = {}): Promise<string | undefined> {
  const tomlFile = sources.tomlFile ?? path.join(path.dirname(workspacesDir()), "media-manager.toml");
  const fromToml = peerInToml(await fs.readFile(tomlFile, "utf8").catch(() => ""));
  if (fromToml) return fromToml;
  if ((sources.platform ?? process.platform) !== "darwin") return undefined;
  const printed = await (sources.readDefault ?? readDefault)("com.renewedvision.propresenter", "CRDTPeerIdentifier").catch(() => "");
  const peer = printed.trim();
  return PEER.test(peer) ? peer : undefined;
}
