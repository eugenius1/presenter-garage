import { describe, expect, it } from "vitest";
import { isProPresenter } from "../propresenter-running";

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
