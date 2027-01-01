import { describe, expect, it } from "vitest";
import { MARS_SALES_COLUMNS, MARS_SALES_FEED, powerQueryScript } from "@/lib/dataFeedScript";
import { channelGroup, gramsPerUnit, mainRegion, MARS_SALES_BUILDERS, marsCustomerTiers, marsPeriod, marsYear, summarizeMarsLines, tradeChannel, type MarsLine, type MarsLookups } from "@/lib/marsPineSales";

const lookups: MarsLookups = {
  users: new Map([
    [10, { name: "Jane Wanjiru", region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
    [13, { name: " Peter Otieno ", region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
    [14, { name: "", region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
    [11, { region: "Isiolo", salesTeam: "TDR", category: "12", stockpoint: "NAIROBI" }],
    [12, { region: "Nairobi", salesTeam: "Admins", category: "12", stockpoint: "NAIROBI" }],
    [1, { region: "Nairobi", salesTeam: "DSR", category: "12", stockpoint: "NAIROBI" }],
  ]),
  outlets: new Map([[500, { name: "Shop A", type: "Kiosk", channel: "retail", region: "Jericho", territory: "Jericho", location: "Stage", active: false }]]),
  products: new Map([
    [1, { code: "MARS0007", name: "JCY FRT Orig (1.2gx10P)x30x8", category: "10P", brand: "JCY", ssuPerUnit: 2, scale: 360, unitsPerCase: 8 }],
    [2, { code: "MARS0019", name: "ORBIT 1 Tab Peppermint 1.7gx50x20", category: "Orbit", brand: "Orbit", ssuPerUnit: 0.6, scale: 1.7, unitsPerCase: 20 }],
  ]),
};
const line = (over: Partial<MarsLine> = {}): MarsLine => ({ day: "2026-03-05", saleType: "Van sale", customerId: 500, userId: 10, productId: 1, qty: 16, price: 100, ...over });

describe("Mars Pine sales", () => {
  it("starts each Mars year on its Sunday", () => {
    expect([marsYear("2024-12-28"), marsYear("2024-12-29"), marsYear("2025-12-27"), marsYear("2025-12-28"), marsYear("2027-01-02"), marsYear("2027-01-03")]).toEqual([null, 2025, 2025, 2026, 2026, 2027]);
  });

  it("gives each Mars period four weeks, and the last one of 2026 five", () => {
    expect(["2024-12-28", "2024-12-29", "2025-01-25", "2025-01-26", "2025-12-27", "2025-12-28", "2026-03-31", "2026-11-28", "2026-11-29", "2026-12-27", "2027-01-02", "2027-01-03", "2027-01-31"].map(marsPeriod)).toEqual([null, 1, 1, 2, 13, 1, 4, 12, 13, 13, 13, 1, 2]);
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

  it("keeps the selling rep on each row: a line per rep, with their Pine user code and name", () => {
    const rows = summarizeMarsLines([line(), line(), line({ userId: 13 }), line({ userId: 14 })], lookups);
    expect(rows.map((row) => [MARS_SALES_BUILDERS["Sales Rep"](row), MARS_SALES_BUILDERS["User Code"](row), row.units])).toEqual([
      ["Jane Wanjiru", "10", 32],
      ["Peter Otieno", "13", 16],
      ["User 14", "14", 16],
    ]);
    expect(MARS_SALES_COLUMNS.slice(MARS_SALES_COLUMNS.indexOf("Sales Team"), MARS_SALES_COLUMNS.indexOf("Sales Team") + 3)).toEqual(["Sales Team", "Sales Rep", "User Code"]);
    expect(MARS_SALES_COLUMNS.every((column) => column in MARS_SALES_BUILDERS)).toBe(true);
  });

  it("takes the main region from the rep, counting Isiolo under Central", () => {
    expect(["Nairobi", "Eastern ", "Isiolo", ""].map(mainRegion)).toEqual(["Nairobi", "Eastern", "Central", "Unknown"]);
    const rows = summarizeMarsLines([line(), line({ userId: 11 })], lookups);
    expect(rows.map((row) => [MARS_SALES_BUILDERS["Main Region"](row), MARS_SALES_BUILDERS.Region(row)])).toEqual([["Nairobi", "Jericho"], ["Central", "Jericho"]]);
  });

  it("nets returns, converts to cases, SSU and kg by item, and keeps a deactivated shop's sales", () => {
    const rows = summarizeMarsLines([line(), line({ qty: -8 }), line({ productId: 2, qty: 40, price: 10 })], lookups);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ year: 2026, month: 3, marsYear: 2026, marsPeriod: 3, outletStatus: "Inactive", channel: "Small retailers", itemCode: "MARS0007", category: "10P", brand: "JCY", units: 8, cases: 1, ssu: 16, revenue: 800 });
    expect(rows[0].volumeKg).toBeCloseTo((8 * 360) / 1000);
    expect(rows[1]).toMatchObject({ itemCode: "MARS0019", category: "Orbit", units: 40, cases: 2, ssu: 24, revenue: 400 });
    expect(rows[1].volumeKg).toBeCloseTo((40 * 85) / 1000);
  });

  it("splits a month that crosses two Mars periods", () => {
    const rows = summarizeMarsLines([line({ day: "2026-03-21" }), line({ day: "2026-03-22" })], lookups);
    expect(rows.map((row) => [row.month, MARS_SALES_BUILDERS["Mars Period"](row)])).toEqual([[3, "P03"], [3, "P04"]]);
  });

  it("leaves out other teams, excluded accounts, other products and dates before Mars 2025", () => {
    expect(summarizeMarsLines([line({ userId: 12 }), line({ userId: 1 }), line({ productId: 99 }), line({ day: "2024-12-28" })], lookups)).toEqual([]);
  });

  it("splits sale type and team, and splits a December that crosses the Mars year end", () => {
    const rows = summarizeMarsLines([line(), line({ saleType: "Order" }), line({ userId: 11 }), line({ day: "2025-12-27" }), line({ day: "2025-12-28" })], lookups);
    expect(rows).toHaveLength(5);
  });

  it("tiers customers by share of sales, separately for each level and year", () => {
    const sales = (level: string, year: number, revenues: number[]) => revenues.map((revenue, i) => ({ year, level, customerId: String(i + 1), revenue }));
    const tiers = marsCustomerTiers([...sales("Direct", 2026, [15, 40, 20, 15, 10, -5]), ...sales("Indirect", 2026, [1, 3]), ...sales("Direct", 2025, [100])], { gold: 50, silver: 30 });
    // 40 and 20 reach 50% (the second one crosses the line), the first 15 starts at 60%, the next at 75%, 10 at 90%.
    expect(["2", "3", "1", "4", "5", "6"].map((id) => tiers.get(`2026|Direct|${id}`))).toEqual([
      { tier: "Gold", rank: 1 }, { tier: "Gold", rank: 2 }, { tier: "Silver", rank: 3 }, { tier: "Silver", rank: 4 }, { tier: "Bronze", rank: 5 }, { tier: "Bronze", rank: 6 },
    ]);
    expect([tiers.get("2026|Indirect|2"), tiers.get("2026|Indirect|1"), tiers.get("2025|Direct|1")]).toEqual([{ tier: "Gold", rank: 1 }, { tier: "Silver", rank: 2 }, { tier: "Gold", rank: 1 }]);
  });

  it("builds every column the feed offers, and says how to load it", () => {
    expect(Object.keys(MARS_SALES_BUILDERS)).toEqual(MARS_SALES_COLUMNS);
    const [row] = summarizeMarsLines([line({ userId: 11 })], lookups);
    expect([MARS_SALES_BUILDERS.Month(row), MARS_SALES_BUILDERS["Month Start"](row), MARS_SALES_BUILDERS["Sales Level"](row)]).toEqual(["Mar", "2026-03-01", "Indirect"]);
    const script = powerQueryScript({ baseUrl: "https://pinefrostdb.com", feed: MARS_SALES_FEED, key: "pfk_x" });
    expect(script).toContain('RelativePath = "api/feeds/mars-sales",');
    expect(script).toContain('Period = "2025-2026",');
    expect(script).toContain('Detail = "Product",');
    expect(script).toContain("Timeout = #duration(0, 0, 40, 0)");
    expect(script).toContain("detail = Detail, gold = GoldShare, silver = SilverShare");
    expect(MARS_SALES_FEED.notes!.join(" ")).toContain("Add this data to the Data Model");
    expect(script).not.toContain("Principals");
  });
});
