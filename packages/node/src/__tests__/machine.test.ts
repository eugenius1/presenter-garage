import { describe, expect, it, vi } from "vitest";
import { sha256 } from "../hash";
import { readMachine, type MachineSources } from "../machine";

/**
 * Which machine, and which boot of it, a process runs in: what a lock
 * records so another process can tell whether its pid means anything here.
 * Each platform's readers are given, so every platform is tested anywhere;
 * the last test reads this computer's own.
 */

const hashed = (raw: string) => sha256(new TextEncoder().encode(raw));
const fail = () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));

function sources(platform: NodeJS.Platform, files: Record<string, string>, runs: Record<string, string> = {}, links: Record<string, string> = {}): MachineSources {
  return {
    platform,
    hostname: () => "studio mac",
    readFile: (file) => (file in files ? Promise.resolve(files[file]!) : fail()),
    readLink: (file) => (file in links ? Promise.resolve(links[file]!) : fail()),
    run: (command, args) => {
      const key = [command, ...args].join(" ");
      return key in runs ? Promise.resolve(runs[key]!) : fail();
    },
  };
}

const UUID = "B2818108-B4FB-433D-88BC-E58E11703E29";
const HARDWARE = "275EB262-A74F-5A52-AF79-013B823A14EB";
const IOREG = `+-o J616sAP  <class IOPlatformExpertDevice, id 0x100000213, registered, matched, active, busy 0 (191 ms), retain 46>
    {
      "IOPlatformSerialNumber" = "XXXXXXXXXX"
      "IOPlatformUUID" = "${HARDWARE}"
    }
`;
const MAC_RUNS = {
  "/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice": IOREG,
  "/usr/sbin/sysctl -n kern.bootsessionuuid": `${UUID}\n`,
};

const MACHINE_ID = "0123456789abcdef0123456789abcdef";
const BOOT_ID = "6d1f3c2a-1b2c-4d5e-8f90-a1b2c3d4e5f6";
const LINUX_FILES = { "/etc/machine-id": `${MACHINE_ID}\n`, "/proc/sys/kernel/random/boot_id": `${BOOT_ID}\n` };
const LINUX_LINKS = { "/proc/self/ns/pid": "pid:[4026531836]" };

const REG = "C:\\Windows\\System32\\reg.exe";
const GUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const WIN_RUNS = {
  [`${REG} query HKLM\\SOFTWARE\\Microsoft\\Cryptography /v MachineGuid /reg:64`]: `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${GUID}\r\n\r\n`,
  [`${REG} query HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters /v BootId /reg:64`]:
    "\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters\r\n    BootId    REG_DWORD    0x8c\r\n\r\n",
};

describe("readMachine", () => {
  it("reads a Mac's hardware UUID and boot session, and keeps only their hashes", async () => {
    const here = await readMachine(sources("darwin", {}, MAC_RUNS));
    expect(here).toEqual({ host: hashed(HARDWARE), boot: hashed(UUID), name: "studio mac" });
  });

  it("reads Linux's machine id, and its boot id with the pid namespace, so a container is not its host", async () => {
    const here = await readMachine(sources("linux", LINUX_FILES, {}, LINUX_LINKS));
    expect(here).toEqual({ host: hashed(MACHINE_ID), boot: hashed(`${BOOT_ID}/4026531836`), name: "studio mac" });
    // A container of the same kernel: the same boot id and machine id, another pid namespace.
    const container = await readMachine(sources("linux", LINUX_FILES, {}, { "/proc/self/ns/pid": "pid:[4026532201]" }));
    expect(container.host).toBe(here.host);
    expect(container.boot).not.toBe(here.boot);
    // dbus's copy where systemd's is not there.
    const dbus = await readMachine(sources("linux", { "/var/lib/dbus/machine-id": MACHINE_ID, "/proc/sys/kernel/random/boot_id": BOOT_ID }, {}, LINUX_LINKS));
    expect(dbus.host).toBe(here.host);
  });

  it("reads Windows's machine GUID and boot count from the registry", async () => {
    const here = await readMachine({ ...sources("win32", {}, WIN_RUNS), systemRoot: "C:\\Windows" });
    expect(here).toEqual({ host: hashed(GUID), boot: hashed("0x8c"), name: "studio mac" });
  });

  it("runs reg.exe from Windows's own folder, wherever the system says that is", async () => {
    const atD = Object.fromEntries(Object.entries(WIN_RUNS).map(([run, printed]) => [run.replace(REG, "D:\\WINNT\\System32\\reg.exe"), printed]));
    vi.stubEnv("SystemRoot", "D:\\WINNT");
    try {
      expect(await readMachine(sources("win32", {}, atD))).toEqual({ host: hashed(GUID), boot: hashed("0x8c"), name: "studio mac" });
      // C:\Windows where nothing says.
      vi.stubEnv("SystemRoot", undefined);
      expect(await readMachine(sources("win32", {}, WIN_RUNS))).toEqual({ host: hashed(GUID), boot: hashed("0x8c"), name: "studio mac" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("runs a Mac's own programs by their paths, and gives no name it cannot read", async () => {
    const here = await readMachine({
      platform: "darwin",
      hostname: () => {
        throw new Error("no name");
      },
    });
    expect(here.name).toBe("");
    // A Mac reads its ids; any other system has no such programs, and gives none.
    if (process.platform !== "darwin") expect(here).toEqual({ name: "" });
  });

  it("gives no id it could not read, rather than a guess", async () => {
    // A Mac whose boot session cannot be read.
    expect(await readMachine(sources("darwin", {}, { "/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice": IOREG }))).toEqual({ host: hashed(HARDWARE), name: "studio mac" });
    // A Mac printing something that is not a UUID.
    expect(await readMachine(sources("darwin", {}, { ...MAC_RUNS, "/usr/sbin/sysctl -n kern.bootsessionuuid": "\n" }))).toEqual({ host: hashed(HARDWARE), name: "studio mac" });
    // Linux with no /proc: neither half of the boot id.
    expect(await readMachine(sources("linux", { "/etc/machine-id": MACHINE_ID }))).toEqual({ host: hashed(MACHINE_ID), name: "studio mac" });
    // Linux whose boot id can be read but not its pid namespace.
    expect(await readMachine(sources("linux", LINUX_FILES))).toEqual({ host: hashed(MACHINE_ID), name: "studio mac" });
    // A container with no machine id.
    expect(await readMachine(sources("linux", { "/proc/sys/kernel/random/boot_id": BOOT_ID }, {}, LINUX_LINKS))).toEqual({ boot: hashed(`${BOOT_ID}/4026531836`), name: "studio mac" });
    // Linux whose machine id is not one, in either place.
    const garbled = { ...LINUX_FILES, "/etc/machine-id": "uninitialized\n" };
    expect((await readMachine(sources("linux", garbled, {}, LINUX_LINKS))).host).toBeUndefined();
    expect((await readMachine(sources("linux", { ...garbled, "/var/lib/dbus/machine-id": MACHINE_ID }, {}, LINUX_LINKS))).host).toBe(hashed(MACHINE_ID));
    // Windows without the boot count.
    const [guid, printed] = Object.entries(WIN_RUNS)[0]!;
    expect(await readMachine({ ...sources("win32", {}, { [guid]: printed }), systemRoot: "C:\\Windows" })).toEqual({ host: hashed(GUID), name: "studio mac" });
    // A system it knows nothing of.
    expect(await readMachine(sources("freebsd", LINUX_FILES, MAC_RUNS, LINUX_LINKS))).toEqual({ name: "studio mac" });
  });

  // On every system CI has (the suite on Linux; the desktop job on macOS and Windows), so a system that stops giving one fails there, not quietly.
  // CI only: a container of one's own may well have no machine id, and must still pass the suite, its locks refused rather than taken over.
  it.runIf(!!process.env.CI && ["darwin", "linux", "win32"].includes(process.platform))("reads this computer's own host and boot ids", async () => {
    const here = await readMachine();
    expect(here.host).toMatch(/^[0-9a-f]{64}$/);
    expect(here.boot).toMatch(/^[0-9a-f]{64}$/);
  });
});
