import { describe, expect, it } from "vitest";
import { allowedPrincipalKeys, principalAllowed, principalBrandOptions, principalKeys } from "@/lib/feedPrincipals";
import { EABL_TIMESTAMPS_FEED, PRINCIPAL_DAILY_FEED, powerQueryScript } from "@/lib/dataFeedScript";
import { withTotal } from "@/lib/principalPerformance/build";

describe("feed principal limits", () => {
  it("offers one option per brand", () => {
    expect(principalBrandOptions(["Mars-Nairobi", "Mars-Mombasa", "EABL", "Unilever-Nairobi", "Nestle"])).toEqual([
      { key: "eabl", label: "EABL" },
      { key: "mars", label: "Mars" },
      { key: "nestle", label: "Nestle" },
      { key: "unilever", label: "Unilever" },
    ]);
    expect(principalKeys("Mars|eabl, Mars-Nairobi")).toEqual(["mars", "eabl"]);
  });

  it("never lets the script widen a limited key", () => {
    expect(allowedPrincipalKeys([], [])).toBeNull();
    expect([...allowedPrincipalKeys([], ["Mars"])!]).toEqual(["mars"]);
    expect([...allowedPrincipalKeys(["mars", "eabl"], [])!].sort()).toEqual(["eabl", "mars"]);
    expect([...allowedPrincipalKeys(["mars", "eabl"], ["Mars", "Nestle"])!]).toEqual(["mars"]);
    // Asking only for principals the key does not cover gives nothing, not everything.
    expect([...allowedPrincipalKeys(["mars"], ["Nestle"])!]).toEqual([]);
  });

  it("matches rows by brand, however the feed spells the principal", () => {
    const allowed = new Set(["mars"]);
    expect(principalAllowed(allowed, "Mars-Nairobi")).toBe(true);
    expect(principalAllowed(allowed, "MARS")).toBe(true);
    expect(principalAllowed(allowed, "Nestle")).toBe(false);
    // An outlet buying several principals is served when any one is allowed.
    expect(principalAllowed(allowed, "Nestle", "Bic-Nairobi, Mars-Nairobi")).toBe(true);
    expect(principalAllowed(allowed, null, undefined)).toBe(false);
    expect(principalAllowed(null, "anything")).toBe(true);
  });

  it("gives a limited key a total of its own principals only", () => {
    const row = (principal: string, v: number) => ({ principal, totalDebts: v, balanceDue: v, pdqCheques: 0, future: 0, currentMonth: v, monthsAgo: new Array(12).fill(0), over12: 0 });
    const rows = withTotal([row("MARS", 100), row("MARS 2", 50)]);
    expect(rows.at(-1)).toMatchObject({ principal: "Total", totalDebts: 150, currentMonth: 150 });
  });

  it("writes the Principals step into the script, except for a single-principal feed", () => {
    const script = powerQueryScript({ baseUrl: "https://example.test", feed: PRINCIPAL_DAILY_FEED, key: "pfk_x", principals: ["Mars", "EABL"] });
    expect(script).toContain('    Principals = {"Mars", "EABL"},');
    expect(script).toContain('principals = Text.Combine(Principals, "|")');
    const eabl = powerQueryScript({ baseUrl: "https://example.test", feed: EABL_TIMESTAMPS_FEED, key: "pfk_x" });
    expect(eabl).not.toContain("Principals");
  });
});
