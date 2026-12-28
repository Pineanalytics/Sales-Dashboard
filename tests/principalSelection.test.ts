import { describe, expect, it } from "vitest";
import { principalMatcher } from "@/lib/principalSelection";

describe("principalMatcher", () => {
  it("keeps one location when the selection names one", () => {
    const matches = principalMatcher(["Bidco-Nyeri"]);
    expect(matches("Bidco-Nyeri")).toBe(true);
    expect(matches("bidco - nyeri")).toBe(true);
    expect(matches("Bidco-Nairobi")).toBe(false);
    expect(matches("Suntory-Nyeri")).toBe(false);
    expect(matches(null)).toBe(false);
  });

  it("keeps every location of a brand named without one", () => {
    for (const selected of ["Bidco", "bidco"]) {
      const matches = principalMatcher([selected]);
      expect(matches("Bidco-Nyeri")).toBe(true);
      expect(matches("Bidco-Nairobi")).toBe(true);
    }
  });

  it("combines several selections, including a brand whose name has a hyphen", () => {
    const matches = principalMatcher(["EABL-Nyeri", "Ukl-Intl-Nairobi"]);
    expect(matches("EABL-Nyeri")).toBe(true);
    expect(matches("EABL-Nyahururu")).toBe(false);
    expect(matches("Ukl-Intl-Nairobi")).toBe(true);
  });

  it("keeps a row that has no location when a location of its brand is selected", () => {
    const matches = principalMatcher(["Mars-Nairobi"]);
    expect(matches("Mars")).toBe(true);
    expect(matches("Bic")).toBe(false);
  });

  it("matches nothing for an empty selection", () => {
    expect(principalMatcher([])("Mars-Nairobi")).toBe(false);
  });
});
