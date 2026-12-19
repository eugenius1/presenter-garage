import { afterEach, describe, expect, it, vi } from "vitest";
import { isProPresenter, propresenterRunning } from "../propresenter-running";

const listed = vi.hoisted(() => ({ stdout: "", calls: [] as string[] }));
vi.mock("node:child_process", () => ({
  execFile: (command: string, _args: string[], _options: unknown, done: (e: Error | null, out?: { stdout: string }) => void) => {
    listed.calls.push(command);
    done(null, { stdout: listed.stdout });
  },
}));

/** ProPresenter told apart in the process list, as `ps` and `tasklist` give its name. */
describe("a ProPresenter process", () => {
  it("is its app's binary, on a Mac and on Windows", () => {
    expect(isProPresenter("/Applications/ProPresenter.app/Contents/MacOS/ProPresenter")).toBe(true);
    expect(isProPresenter("/Applications/ProPresenter 7.app/Contents/MacOS/ProPresenter 7")).toBe(true);
    expect(isProPresenter('"ProPresenter.exe"')).toBe(true);
    expect(isProPresenter("ProPresenter")).toBe(true);
  });

  it("is not a helper, another app, or a name that only holds it", () => {
    expect(isProPresenter("/Applications/ProPresenter.app/Contents/Frameworks/ProPresenter Helper.app/Contents/MacOS/ProPresenter Helper")).toBe(false);
    expect(isProPresenter("/usr/local/bin/presenter-garage")).toBe(false);
    expect(isProPresenter("ProPresenterAudio")).toBe(false);
  });
});

describe("whether ProPresenter runs", () => {
  const platform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    listed.calls = [];
  });

  it("reads `ps` on a Mac", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    listed.stdout = "/sbin/launchd\n/Applications/ProPresenter.app/Contents/MacOS/ProPresenter\n";
    expect(await propresenterRunning()).toBe(true);
    listed.stdout = "/sbin/launchd\n";
    expect(await propresenterRunning()).toBe(false);
    expect(listed.calls).toEqual(["ps", "ps"]);
  });

  it("reads `tasklist` on Windows, its first column", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    listed.stdout = '"explorer.exe","1","Console","1","10 K"\r\n"ProPresenter.exe","2","Console","1","90 K"\r\n';
    expect(await propresenterRunning()).toBe(true);
    listed.stdout = '"explorer.exe","1","Console","1","10 K"\r\n';
    expect(await propresenterRunning()).toBe(false);
    expect(listed.calls).toEqual(["tasklist", "tasklist"]);
  });
});
