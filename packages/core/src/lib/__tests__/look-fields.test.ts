import { describe, expect, it } from "vitest";
import { createI18n, type Lang } from "../../i18n/core";
import { lookPropertyKey, lookPropertyName } from "../../i18n/rules";
import { everyLookCode, everyLookProperty, lookCode, lookPropertyAt } from "../look-fields";

describe("the fields of a look", () => {
  it("names a difference as far down as a person needs telling", () => {
    expect(lookPropertyAt(["text", "attributes", "paragraph_style", "alignment"])).toBe("text.attributes.paragraph_style");
    expect(lookPropertyAt(["slide", "background_color", "red"])).toBe("slide.background_color");
    expect(lookPropertyAt(["bounds", "origin", "x"])).toBe("bounds");
  });

  it("lists every property a comparison can report, and none it cannot", () => {
    const all = everyLookProperty();
    expect(all).toEqual(expect.arrayContaining(["textBoxes", "rtf.fonts", "info", "bounds", "text.shadow.angle", "text.attributes.ligature_style", "slide.size", "Mask"]));
    // What is not compared: what follows the words, names them, or is compared another way.
    expect(all).not.toEqual(expect.arrayContaining(["name"]));
    for (const never of ["name", "text.rtf_data", "text.attributes.custom_attributes", "slide.elements", "slide.guidelines", "element", "uuid"]) expect(all).not.toContain(never);
    // A message is named by its fields where names go that deep, never as a whole.
    for (const never of ["text.shadow", "text.margins", "text.attributes"]) expect(all).not.toContain(never);
  });

  it("reads a code as the names the schema gives it, a field left out as its default", () => {
    expect(lookCode("text.attributes.capitalization")!(1)).toEqual(["CAPITALIZATION_ALL_CAPS"]);
    expect(lookCode("text.attributes.capitalization")!(undefined)).toEqual(["CAPITALIZATION_NONE"]);
    expect(lookCode("info")!(3)).toEqual(["INFO_IS_TEMPLATE_ELEMENT", "INFO_IS_TEXT_ELEMENT"]);
    expect(lookCode("info")!(undefined)).toEqual([]);
    // A bit with no name is said as its number, so that 9 and 1 never read alike.
    expect(lookCode("info")!(9)).toEqual(["INFO_IS_TEMPLATE_ELEMENT", "8"]);
    // info is a uint32: its high bit is said unsigned.
    expect(lookCode("info")!(2147483650)).toEqual(["INFO_IS_TEXT_ELEMENT", "2147483648"]);
    expect(lookCode("text.attributes.fill")!("text_solid_fill")).toEqual(["text_solid_fill"]);
    // A number the schema has no name for is kept as it is.
    expect(lookCode("flipMode")!(9)).toEqual(["9"]);
    expect(lookCode("bounds")).toBeUndefined();
    expect(lookCode("text.shadow.angle")).toBeUndefined();
  });

  describe.each<Lang>(["en", "fr"])("in %s", (lang) => {
    const { t } = createI18n(lang);

    it("has a name for every property a restyle can change or a slide-style finding report", () => {
      expect(everyLookProperty().filter((property) => !lookPropertyKey(property))).toEqual([]);
      for (const property of everyLookProperty()) expect(lookPropertyName(t, property)).not.toMatch(/[._]/);
    });

    it("says every code a property can hold in words", () => {
      const words = t.change.lookValues as Record<string, string>;
      expect(everyLookCode().filter((code) => !words[code])).toEqual([]);
      // And nothing it cannot hold, which would be a word nobody reads.
      expect(Object.keys(words).filter((code) => !everyLookCode().includes(code))).toEqual([]);
    });
  });
});
