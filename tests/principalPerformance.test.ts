import { describe, expect, it } from "vitest";
import {
  PRINCIPAL_DAILY_COLUMNS,
  PRINCIPAL_DEBT_COLUMNS,
  PRINCIPAL_OUTLET_COLUMNS,
  PRINCIPAL_SKU_COLUMNS,
  PRINCIPAL_SKUS_FEED,
  powerQueryScript,
} from "@/lib/dataFeedScript";
import { DAILY_BUILDERS, debtBuilders, monthWindows, OUTLET_ITEM_BUILDERS, previousEnd, rankSkus, resolvePrincipalPeriod, skuBuilders, type SkuRow } from "@/lib/principalPerformance/build";
import { csvHeader, csvRows, toCsv } from "@/lib/repUniverse/build";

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
      [PRINCIPAL_OUTLET_COLUMNS, OUTLET_ITEM_BUILDERS],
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

import { buildSummary, summaryBuilders, type DailyRow, type OutletRow, type RankedSku, type DebtRow } from "@/lib/principalPerformance/build";
import { DATA_FEEDS, PRINCIPAL_PACK, PRINCIPAL_SUMMARY_COLUMNS, feedsForKey } from "@/lib/dataFeedScript";

describe("principal summary", () => {
  const day = (date: string, principal: string, sales: number, invoiced: number, collected: number): DailyRow => ({
    date, principal, sales, cogs: sales * 0.8, grossProfit: sales * 0.2, invoiced, creditNotes: 0, collected, invoices: 1, outlets: 1, skus: 1, purchasedQty: 10, purchasedValue: 100,
  });
  const outlet = (date: string, principal: string, outletKey: string, invoices = 1): OutletRow => ({
    date, principal, outletKey, outlet: outletKey, accountCode: "C", account: "A", salesEmployee: "Ann", invoices, sales: 1, grossProfit: 0, skus: 1, qty: 1,
  });
  const sku = (principal: string, itemCode: string, sales: number, status: "Good" | "Average" | "Bad", rank: number | null, onHandQty = 0): RankedSku => ({
    principal, itemCode, itemName: itemCode, itemGroup: null, soldQty: 5, cases: null, sales, grossProfit: 1, outlets: 1, invoices: 1, daysSold: 1, lastSold: null, previousSales: 0,
    purchasedQty: 0, purchasedValue: 0, onHandQty, onHandValue: onHandQty * 10, daysCover: null, stockAction: null, rank, sharePct: null, cumulativePct: null, abcClass: null, growthPct: null, status, reason: "",
  });
  const debt = (principal: string, totalDebts: number, over12 = 0): DebtRow => ({ principal, totalDebts, balanceDue: totalDebts, pdqCheques: 0, future: 0, currentMonth: totalDebts - over12, monthsAgo: new Array(12).fill(0), over12 });

  it("puts the five parts side by side per principal, counting each outlet once over the period", () => {
    const rows = buildSummary(
      [day("2026-12-01", "Mars-Nairobi", 300, 348, 200), day("2026-12-02", "Mars-Nairobi", 100, 116, 116), day("2026-12-02", "Mars-Mombasa", 100, 116, 0)],
      [outlet("2026-12-01", "Mars-Nairobi", "DUKA A"), outlet("2026-12-02", "Mars-Nairobi", "DUKA A"), outlet("2026-12-02", "Mars-Nairobi", "DUKA B"), outlet("2026-12-03", "Mars-Nairobi", "DUKA C", 0)],
      [sku("Mars-Nairobi", "SNK", 300, "Good", 1), sku("Mars-Nairobi", "BNT", 100, "Average", 2), sku("Mars-Nairobi", "TWX", 0, "Bad", null, 24)],
      [debt("MARS", 1000, 200), debt("Unclassified", 50), debt("Total", 1050)]
    );
    const nbo = rows.find((r) => r.principal === "Mars-Nairobi")!;
    expect(nbo).toMatchObject({ sales: 400, invoiced: 464, collected: 316, outlets: 2, skusSold: 2, goodSkus: 1, averageSkus: 1, badSkus: 1, stuckSkus: 1, topSku: "SNK SNK", onHandValue: 240, soldQty: 15 });
    // MARS's debt shared 80/20 by sales between its two principals; the total still adds up.
    expect(nbo.totalDebts).toBeCloseTo(800);
    expect(nbo.debtOver3Months).toBeCloseTo(160);
    expect(rows.find((r) => r.principal === "Mars-Mombasa")!.totalDebts).toBeCloseTo(200);
    expect(rows.find((r) => r.principal === "Unclassified")).toMatchObject({ totalDebts: 50, sales: 0, debtBasis: "Brand debt, no sales in the period" });
    expect(rows.reduce((s, r) => s + r.totalDebts, 0)).toBeCloseTo(1050);
    const builders = summaryBuilders(resolvePrincipalPeriod("month", now), "2026-12-11");
    expect(PRINCIPAL_SUMMARY_COLUMNS.filter((c) => !(c in builders))).toEqual([]);
    expect(["Collection %", "Sales Per Outlet", "Debt Basis"].map((c) => builders[c](nbo))).toEqual([68.1, 200, "Brand debt shared by sales (80%)"]);
  });

  it("makes one pack key work on its six tables and nothing else", () => {
    expect(feedsForKey(PRINCIPAL_PACK.id)).toEqual(["principal-summary", "principal-monthly", "principal-daily", "principal-outlets", "principal-skus", "principal-debt"]);
    expect(PRINCIPAL_PACK.bundle!.every((id) => DATA_FEEDS.some((feed) => feed.id === id && !feed.bundle))).toBe(true);
    expect(feedsForKey("principal-daily")).toEqual(["principal-daily"]);
  });
});

describe("Principal Outlet Sales item columns", () => {
  it("gives the item, pieces and cases, blank cases without a pack size", async () => {
    const { OUTLET_ITEM_BUILDERS } = await import("@/lib/principalPerformance/build");
    const row: import("@/lib/principalPerformance/build").OutletItemRow = { date: "2026-11-03", principal: "Mars-Nairobi", outletKey: "SHOP A", outlet: "Shop A", accountCode: "C1", account: "Acc", salesEmployee: "Rep", itemCode: "M1", itemName: "Snickers 50g", itemGroup: "Chocolate", invoices: 2, sales: 1234.567, grossProfit: 100.444, qty: 48, cases: 2.0004 };
    const cell = (name: string, r = row) => OUTLET_ITEM_BUILDERS[name](r);
    expect([cell("Item Code"), cell("Item Name"), cell("Item Group"), cell("Qty (Pieces)"), cell("Qty (Cases)"), cell("Week Start"), cell("Principal Brand")]).toEqual(["M1", "Snickers 50g", "Chocolate", 48, 2, "2026-11-02", "Mars"]);
    expect(cell("Qty (Cases)", { ...row, cases: null })).toBeNull();
    expect([cell("SKUs Bought"), cell("SKUs Bought", { ...row, invoices: 0 })]).toEqual([1, 0]);
  });
});

describe("feeds read a month at a time", () => {
  const span = (v: string) => { const p = resolvePrincipalPeriod(v, now); return monthWindows(p.start, p.end).map((w) => [d(w.start), d(w.end)]); };

  it("cuts a year to date at month boundaries, the last month ending tomorrow", () => {
    const windows = span("ytd");
    expect(windows).toHaveLength(12);
    expect(windows[0]).toEqual(["2026-01-01", "2026-02-01"]);
    expect(windows[11]).toEqual(["2026-12-01", "2026-12-12"]);
  });

  it("keeps a short pull in one piece and covers every day once", () => {
    expect(span("month")).toEqual([["2026-12-01", "2026-12-12"]]);
    const mid = monthWindows(new Date("2026-11-20T00:00:00Z"), new Date("2026-12-03T00:00:00Z")).map((w) => [d(w.start), d(w.end)]);
    expect(mid).toEqual([["2026-11-20", "2026-12-01"], ["2026-12-01", "2026-12-03"]]);
  });

  it("writes the same CSV in pieces as in one go", () => {
    const row = (date: string, sales: number) => ({ date, principal: "MARS", outletKey: "K", outlet: "Shop, A", accountCode: "C1", account: "A", salesEmployee: "E", itemCode: "I1", itemName: "Item", itemGroup: null, invoices: 1, sales, grossProfit: null, qty: 2, cases: null });
    const rows = [row("2026-11-30", 10), row("2026-12-01", 20)];
    const columns = ["Date", "Outlet", "Sales"];
    const whole = toCsv(rows, columns, OUTLET_ITEM_BUILDERS);
    expect(csvHeader(columns, OUTLET_ITEM_BUILDERS) + csvRows(rows.slice(0, 1), columns, OUTLET_ITEM_BUILDERS) + csvRows(rows.slice(1), columns, OUTLET_ITEM_BUILDERS)).toBe(whole);
    expect(csvRows([], columns, OUTLET_ITEM_BUILDERS)).toBe("");
    expect(whole).toBe("Date,Outlet,Sales\r\n2026-11-30,\"Shop, A\",10\r\n2026-12-01,\"Shop, A\",20\r\n");
  });
});
