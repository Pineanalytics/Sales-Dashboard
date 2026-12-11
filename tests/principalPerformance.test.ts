import { describe, expect, it } from "vitest";
import {
  PRINCIPAL_DAILY_COLUMNS,
  PRINCIPAL_DEBT_COLUMNS,
  PRINCIPAL_OUTLET_COLUMNS,
  PRINCIPAL_SKU_COLUMNS,
  PRINCIPAL_SKUS_FEED,
  powerQueryScript,
} from "@/lib/dataFeedScript";
import { DAILY_BUILDERS, debtBuilders, OUTLET_BUILDERS, previousEnd, rankSkus, resolvePrincipalPeriod, skuBuilders, type SkuRow } from "@/lib/principalPerformance/build";
import { toCsv } from "@/lib/repUniverse/build";

const now = new Date("2026-12-11T09:00:00Z");
const d = (x: Date) => x.toISOString().slice(0, 10);

describe("principal periods", () => {
  it("covers each period up to today and compares with the same stretch before", () => {
    const at = (v: string) => { const p = resolvePrincipalPeriod(v, now); return [d(p.start), d(p.end), d(p.previousStart), d(previousEnd(p))]; };
    expect(at("month")).toEqual(["2026-12-01", "2026-12-12", "2026-11-01", "2026-11-12"]);
    expect(at("lastmonth")).toEqual(["2026-11-01", "2026-12-01", "2026-10-01", "2026-10-31"]);
    expect(at("last30")).toEqual(["2026-11-12", "2026-12-12", "2026-10-13", "2026-11-12"]);
    expect(at("quarter")).toEqual(["2026-10-01", "2026-12-12", "2026-07-01", "2026-09-11"]);
    expect(at("ytd")).toEqual(["2026-01-01", "2026-12-12", "2025-01-01", "2025-12-12"]);
    expect(at("anything")).toEqual(at("month"));
  });
});

const sku = (over: Partial<SkuRow>): SkuRow => ({
  principal: "Mars-Nairobi", itemCode: "A", itemName: "A", itemGroup: null, soldQty: 10, cases: 1, sales: 0, grossProfit: 10, outlets: 1, invoices: 1, daysSold: 1,
  lastSold: "2026-12-10", previousSales: 0, purchasedQty: 0, purchasedValue: 0, onHandQty: 0, onHandValue: 0, daysCover: null, stockAction: null, ...over,
});

describe("SKU status", () => {
  it("ranks each principal's SKUs into ABC classes and labels them Good, Average or Bad", () => {
    const ranked = rankSkus([
      sku({ itemCode: "TOP", sales: 700, previousSales: 650 }),
      sku({ itemCode: "MID", sales: 200, previousSales: 120 }),
      sku({ itemCode: "TAIL", sales: 60, previousSales: 60 }),
      sku({ itemCode: "DROP", sales: 40, previousSales: 100 }),
      sku({ itemCode: "LOSS", sales: 0.5, grossProfit: -2 }),
      sku({ itemCode: "DEAD", sales: 0, soldQty: 0, onHandQty: 50 }),
      sku({ itemCode: "BOUGHT", sales: 0, soldQty: 0, purchasedQty: 24 }),
      sku({ principal: "EABL", itemCode: "TUSKER", sales: 5 }),
    ]);
    const by = Object.fromEntries(ranked.map((r) => [`${r.principal}:${r.itemCode}`, [r.rank, r.abcClass, r.status, r.reason]]));
    expect(by["Mars-Nairobi:TOP"]).toEqual([1, "A", "Good", "Top seller (class A)"]);
    expect(by["Mars-Nairobi:MID"]).toEqual([2, "A", "Good", "Top seller, up 67%"]);
    expect(by["Mars-Nairobi:TAIL"]).toEqual([3, "B", "Average", "Class B seller"]);
    expect(by["Mars-Nairobi:DROP"]).toEqual([4, "C", "Bad", "Sales down 60% on the comparison period"]);
    expect(by["Mars-Nairobi:LOSS"]).toEqual([5, "C", "Bad", "Selling at a loss"]);
    expect(by["Mars-Nairobi:DEAD"]).toEqual([null, null, "Bad", "Not selling, stock on hand"]);
    expect(by["Mars-Nairobi:BOUGHT"]).toEqual([null, null, "Bad", "Not selling, bought in the period"]);
    expect(by["EABL:TUSKER"]).toEqual([1, "A", "Good", "Top seller (class A)"]);
  });
});

describe("principal feed columns", () => {
  it("serves every listed column", () => {
    const period = resolvePrincipalPeriod("month", now);
    for (const [columns, builders] of [
      [PRINCIPAL_DAILY_COLUMNS, DAILY_BUILDERS],
      [PRINCIPAL_OUTLET_COLUMNS, OUTLET_BUILDERS],
      [PRINCIPAL_SKU_COLUMNS, skuBuilders(period)],
      [PRINCIPAL_DEBT_COLUMNS, debtBuilders("2026-12-11", Array.from({ length: 12 }, (_, i) => `M${i}`), "Dec 2026")],
    ] as const) {
      expect(columns.filter((c) => !(c in builders))).toEqual([]);
    }
  });

  it("works out collection % and what is still owed, and the share of debt over three months", () => {
    const row = { date: "2026-12-07", principal: "Mars-Nairobi", sales: 1000, cogs: 800, grossProfit: 200, invoiced: 1160, creditNotes: 0, collected: 870, invoices: 3, outlets: 2, skus: 4, purchasedQty: 0, purchasedValue: 0 };
    expect(toCsv([row], ["Principal Brand", "Week Start", "GP %", "Collection %", "Still Owed On These Invoices"], DAILY_BUILDERS)).toBe(
      "Principal Brand,Week Start,GP %,Collection %,Still Owed On These Invoices\r\nMars,2026-12-07,20,75,290\r\n"
    );
    const debt = { principal: "MARS", totalDebts: 1100, balanceDue: 1000, pdqCheques: 100, future: 0, currentMonth: 500, monthsAgo: [200, 100, 50, 50, 0, 0, 0, 0, 0, 0, 0, 0], over12: 100 };
    const builders = debtBuilders("2026-12-11", Array.from({ length: 12 }, (_, i) => `M${i}`), "Dec 2026");
    expect(["Over 3 Months Share %", "1 Month Ago", "1 Month Ago Label"].map((c) => builders[c](debt))).toEqual([15, 200, "M0"]);
  });

  it("writes a Power Query script with the period", () => {
    const script = powerQueryScript({ baseUrl: "https://example.test", feed: PRINCIPAL_SKUS_FEED, key: "pfk_x" });
    expect(script).toContain('RelativePath = "api/feeds/principal-skus"');
    expect(script).toContain('Period = "month"');
  });
});
