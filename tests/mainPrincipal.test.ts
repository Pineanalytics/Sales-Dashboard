import { describe, expect, it } from "vitest";
import { applyMainPrincipalChange, groupByMainPrincipal, mainPrincipalOf, principalsOfMainPrincipals, selectedMainPrincipals } from "@/lib/mainPrincipal";

const PRINCIPALS = ["EABL-Nyeri", "EABL-Nyahururu", "Mars-Nairobi", "Unilever-Nairobi", "Unilever-Nyeri", "Ukl-Intl-Nairobi", "Tropikal-Machakos", "Bidco-Nyeri", "Bidco-Nairobi"];

describe("main principal", () => {
  it("takes the location off a principal's name", () => {
    expect(mainPrincipalOf("EABL-Nyeri")).toBe("EABL");
    expect(mainPrincipalOf("Eabl-Nyahururu")).toBe("Eabl");
    expect(mainPrincipalOf("Ukl-Intl-Nairobi")).toBe("Ukl-Intl");
    expect(mainPrincipalOf("Tropikal-Machakos")).toBe("Tropikal");
    expect(mainPrincipalOf("Milly Fruits - Nairobi")).toBe("Milly Fruits");
    expect(mainPrincipalOf("Mars")).toBe("Mars");
  });

  it("groups the principals of one brand, whatever their spelling", () => {
    const groups = groupByMainPrincipal([...PRINCIPALS, "Eabl-Nyeri"]);
    expect(groups.map((g) => g.main)).toEqual(["Bidco", "EABL", "Mars", "Tropikal", "Ukl-Intl", "Unilever"]);
    expect(groups.find((g) => g.main === "EABL")?.principals).toEqual(["EABL-Nyeri", "EABL-Nyahururu", "Eabl-Nyeri"]);
  });

  it("ticks a brand only while all its principals are selected", () => {
    const groups = groupByMainPrincipal(PRINCIPALS);
    expect(selectedMainPrincipals(groups, ["EABL-Nyeri", "EABL-Nyahururu", "Mars-Nairobi"])).toEqual(["EABL", "Mars"]);
    expect(selectedMainPrincipals(groups, ["EABL-Nyeri"])).toEqual([]);
    expect(principalsOfMainPrincipals(groups, ["EABL", "Bidco"])).toEqual(["Bidco-Nyeri", "Bidco-Nairobi", "EABL-Nyeri", "EABL-Nyahururu"]);
  });

  it("adds and removes whole brands and leaves single picks alone", () => {
    const groups = groupByMainPrincipal(PRINCIPALS);
    // Ticking EABL adds both its locations to what is already picked.
    expect(applyMainPrincipalChange(groups, ["Mars-Nairobi"], [], ["EABL"])).toEqual(["Mars-Nairobi", "EABL-Nyeri", "EABL-Nyahururu"]);
    // Unticking it takes them off again, keeping the single pick of Mars.
    expect(applyMainPrincipalChange(groups, ["Mars-Nairobi", "EABL-Nyeri", "EABL-Nyahururu"], ["EABL"], [])).toEqual(["Mars-Nairobi"]);
    // One location of Unilever picked on its own stays picked when EABL is ticked; ticking Unilever fills in its other location without repeating it.
    expect(applyMainPrincipalChange(groups, ["Unilever-Nyeri"], [], ["EABL", "Unilever"])).toEqual(["Unilever-Nyeri", "EABL-Nyeri", "EABL-Nyahururu", "Unilever-Nairobi"]);
  });
});
