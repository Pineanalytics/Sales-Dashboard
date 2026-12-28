import { describe, expect, it } from "vitest";
import { MARS_SALES_COLUMNS, MARS_SALES_FEED, powerQueryScript } from "@/lib/dataFeedScript";
import { channelGroup, gramsPerUnit, mainRegion, MARS_SALES_BUILDERS, marsYear, summarizeMarsLines, tradeChannel, type MarsLine, type MarsLookups } from "@/lib/marsPineSales";

const lookups: MarsLookups = {
  users: new Map([
    [10, { region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
    [11, { region: "Isiolo", salesTeam: "TDR", category: "12", stockpoint: "NAIROBI" }],
    [12, { region: "Nairobi", salesTeam: "Admins", category: "12", stockpoint: "NAIROBI" }],
    [1, { region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
  ]),
  outlets: new Map([[500, { name: "Shop A", type: "Kiosk", channel: "retail", region: "Jericho", territory: "Jericho", location: "Stage", active: false }]]),
  products: new Map([
    [1, { name: "JCY FRT Orig (1.2gx10P)x30x8", scale: 360, unitsPerCase: 8 }],
    [2, { name: "ORBIT 1 Tab Peppermint 1.7gx50x20", scale: 1.7, unitsPerCase: 20 }],
  ]),
};
const line = (over: Partial<MarsLine> = {}): MarsLine => ({ day: "2026-03-05", saleType: "Van sale", customerId: 500, userId: 10, productId: 1, qty: 16, price: 100, ...over });

describe("Mars Pine sales", () => {
  it("starts each Mars year on its Sunday", () => {
    expect([marsYear("2024-12-28"), marsYear("2024-12-29"), marsYear("2025-12-27"), marsYear("2025-12-28"), marsYear("2027-01-02"), marsYear("2027-01-03")]).toEqual([null, 2025, 2025, 2026, 2026, 2027]);
  });

  it("weighs a unit by the box for Orbit, whose Pine weight is one tablet or pack", () => {
    expect(gramsPerUnit("ORBIT 1 Tab Peppermint 1.7gx50x20", 1.7)).toBeCloseTo(85);
    expect(gramsPerUnit("ORBIT Spearmint 10P 14gx30x20", 14)).toBe(420);
    expect(gramsPerUnit("JCY FRT Orig (1.2gx10P)x30x8", 360)).toBe(360);
    expect(gramsPerUnit("BIG ORG SBC 01C 00/ 50P 30B S KE3.5g", 205)).toBe(205);
  });

  it("groups customer types into channels, and takes the trade channel from the list, else the team", () => {
    expect(["Wholesaler", "Supermarket", "Minimarts", "Retail Shop", "Kiosk", "Chemist", ""].map(channelGroup)).toEqual(["Wholesale", "LMT", "LMT", "Small retailers", "Small retailers", "Other outlets", "Unknown"]);
    expect([tradeChannel(-1, "DSR"), tradeChannel(-1, "TDR")]).toEqual(["Independent", "Retail"]);
  });

  it("takes the main region from the rep, counting Isiolo under Central", () => {
    expect(["Nairobi", "Eastern ", "Isiolo", ""].map(mainRegion)).toEqual(["Nairobi", "Eastern", "Central", "Unknown"]);
    const rows = summarizeMarsLines([line(), line({ userId: 11 })], lookups);
    expect(rows.map((row) => [MARS_SALES_BUILDERS["Main Region"](row), MARS_SALES_BUILDERS.Region(row)])).toEqual([["Nairobi", "Jericho"], ["Central", "Jericho"]]);
  });

  it("nets returns, converts to cases and kg, and keeps a deactivated shop's sales", () => {
    const rows = summarizeMarsLines([line(), line({ qty: -8 }), line({ productId: 2, qty: 40, price: 10 })], lookups);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ year: 2026, month: 3, marsYear: 2026, outletStatus: "Inactive", channel: "Small retailers", units: 48, cases: 3, revenue: 1200 });
    expect(rows[0].volumeKg).toBeCloseTo((8 * 360 + 40 * 85) / 1000);
  });

  it("leaves out other teams, excluded accounts, other products and dates before Mars 2025", () => {
    expect(summarizeMarsLines([line({ userId: 12 }), line({ userId: 1 }), line({ productId: 99 }), line({ day: "2024-12-28" })], lookups)).toEqual([]);
  });

  it("splits sale type and team, and splits a December that crosses the Mars year end", () => {
    const rows = summarizeMarsLines([line(), line({ saleType: "Order" }), line({ userId: 11 }), line({ day: "2025-12-27" }), line({ day: "2025-12-28" })], lookups);
    expect(rows).toHaveLength(5);
  });

  it("builds every column the feed offers, and the script says how to load it", () => {
    expect(Object.keys(MARS_SALES_BUILDERS)).toEqual(MARS_SALES_COLUMNS);
    const [row] = summarizeMarsLines([line({ userId: 11 })], lookups);
    expect([MARS_SALES_BUILDERS.Month(row), MARS_SALES_BUILDERS["Month Start"](row), MARS_SALES_BUILDERS["Sales Level"](row)]).toEqual(["Mar", "2026-03-01", "Indirect"]);
    const script = powerQueryScript({ baseUrl: "https://pinefrostdb.com", feed: MARS_SALES_FEED, key: "pfk_x" });
    expect(script).toContain('RelativePath = "api/feeds/mars-sales",');
    expect(script).toContain('Period = "2025-2026",');
    expect(script).toContain("Add this data to the Data Model");
    expect(script).not.toContain("Principals");
  });
});
