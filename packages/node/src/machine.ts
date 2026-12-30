import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sha256 } from "./hash";

/**
 * Which machine, and which boot of it, this process runs in: what a file
 * lock records beside its holder's pid, so another process can tell whether
 * that pid means anything where it runs (`file-lock.ts`). A pid names a
 * process only within one boot of one kernel, and on Linux one pid
 * namespace; the `Locks` folder can be shared with another computer, over
 * NFS or SMB, or with a container.
 *
 * - **host**: the machine, the same across its boots: a Mac's hardware UUID
 *   (`ioreg`), Linux's machine id (`/etc/machine-id`, or dbus's copy),
 *   Windows's `MachineGuid`.
 * - **boot**: this boot of it: a Mac's `kern.bootsessionuuid`, random each
 *   boot; Linux's `boot_id`, random each boot, with the pid namespace this
 *   process runs in, since a container shares its host's kernel, and so its
 *   boot id, and often a machine id baked into its image, but not its pids;
 *   Windows's `BootId`, a count the system raises each boot. Never a boot
 *   time worked out from the uptime, which moves with every clock
 *   correction.
 *
 * Each is kept as its SHA-256 alone: compared just the same, and the lock
 * then carries no hardware identifier. One that cannot be read is left out,
 * never guessed: a lock without both is judged by no one (`file-lock.ts`).
 * The machine's name is kept for people to read, never compared: a Mac's
 * changes with the network.
 */
export interface Machine {
  host?: string;
  boot?: string;
  /** `os.hostname()`, said to people only. */
  name: string;
}

export interface MachineSources {
  platform?: NodeJS.Platform;
  readFile?: (file: string) => Promise<string>;
  readLink?: (file: string) => Promise<string>;
  /** Runs a program by its absolute path and gives what it printed. */
  run?: (command: string, args: readonly string[]) => Promise<string>;
  hostname?: () => string;
  /** Windows's own folder, where `reg.exe` is. */
  systemRoot?: string;
}

const run = (command: string, args: readonly string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(command, args, { timeout: 5_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hashed = (raw: string | undefined) => (raw === undefined ? undefined : sha256(new TextEncoder().encode(raw)));
/** What `read` gives, if it can be read and `parse` finds it there; never a guess. */
const found = async (read: () => Promise<string>, parse: (text: string) => string | undefined) => {
  try {
    return parse(await read());
  } catch {
    return undefined;
  }
};
const matching = (pattern: RegExp) => (text: string) => pattern.exec(text)?.[1];
const uuid = (text: string) => (UUID.test(text.trim()) ? text.trim() : undefined);

/** This process's machine, read now, from `sources` where given. */
export async function readMachine(sources: MachineSources = {}): Promise<Machine> {
  const platform = sources.platform ?? process.platform;
  const readFile = sources.readFile ?? ((file: string) => fs.readFile(file, "utf8"));
  const readLink = sources.readLink ?? fs.readlink;
  const exec = sources.run ?? run;
  let name = "";
  try {
    name = (sources.hostname ?? os.hostname)();
  } catch {
    // A name is only ever said: without one, the lock says none.
  }
  let host: string | undefined;
  let boot: string | undefined;
  if (platform === "darwin") {
    host = await found(() => exec("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]), matching(/"IOPlatformUUID"\s*=\s*"([0-9A-F-]{36})"/i));
    boot = await found(() => exec("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"]), uuid);
  } else if (platform === "linux") {
    const machineId = (text: string) => (/^[0-9a-f]{32}$/i.test(text.trim()) ? text.trim() : undefined);
    host = (await found(() => readFile("/etc/machine-id"), machineId)) ?? (await found(() => readFile("/var/lib/dbus/machine-id"), machineId));
    const bootId = await found(() => readFile("/proc/sys/kernel/random/boot_id"), uuid);
    const namespace = await found(() => readLink("/proc/self/ns/pid"), matching(/^pid:\[(\d+)\]$/));
    boot = bootId && namespace ? `${bootId}/${namespace}` : undefined;
  } else if (platform === "win32") {
    // reg.exe by its full path, in the 64-bit view whatever this process is built as: MachineGuid is not in the 32-bit one.
    const reg = path.win32.join(sources.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
    const query = (key: string, value: string) => exec(reg, ["query", key, "/v", value, "/reg:64"]);
    host = await found(() => query("HKLM\\SOFTWARE\\Microsoft\\Cryptography", "MachineGuid"), matching(/^\s*MachineGuid\s+REG_SZ\s+(\S+)\s*$/m));
    boot = await found(
      () => query("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters", "BootId"),
      matching(/^\s*BootId\s+REG_DWORD\s+(0x[0-9a-f]+)\s*$/im)
    );
  }
  return { ...(host && { host: hashed(host) }), ...(boot && { boot: hashed(boot) }), name };
}

let here: Promise<Machine> | undefined;

/** This process's machine, read once: none of it can change while a process runs. */
export const thisMachine = (): Promise<Machine> => (here ??= readMachine());
