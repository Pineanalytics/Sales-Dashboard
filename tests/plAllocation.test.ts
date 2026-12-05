import { describe, expect, it } from "vitest";
import { allocatePL, brandForProfitCentre, type PLEntryRow } from "../lib/plAllocation";
import { buildPLStatement } from "../lib/plStatement";
import { summarizePLByAccount, summarizePLForPeriod, summarizePLPrincipalTable, summarizePLWithAllocation } from "../lib/timeIntelligence";
import { filterDatasetToPrincipals } from "../lib/datasetFilters";
import { normalizePrincipalKey } from "../lib/normalize";
import type { Dataset } from "../lib/types";

const entry = (principal: string, accountCode: string, lineType: PLEntryRow["lineType"], amount: number, monthIndex = 11): PLEntryRow => ({
  year: "2026",
  month: monthIndex === 11 ? "December" : "November",
  monthIndex,
  principal,
  accountCode,
  accountName: `Account ${accountCode}`,
  lineType,
  amount,
});

// December: Mars sells 600, UPFIEL 300, Santury 100 (so shares 60/30/10); 100 of head-office salaries sit on N/APP,
// 20 of supplier-discount refunds (a negative expense) on no profit centre, and Mars carries 50 of its own expenses.
const entries: PLEntryRow[] = [
  entry("Mars", "40100", "REVENUE", 600),
  entry("Mars", "50100", "COGS", 450),
  entry("Mars", "60110", "EXPENSE", 50),
  entry("UPFIEL", "40100", "REVENUE", 300),
  entry("UPFIEL", "50100", "COGS", 200),
  entry("Santury", "40100", "REVENUE", 100),
  entry("Santury", "50100", "COGS", 60),
  entry("N/APP", "60110", "EXPENSE", 100),
  entry("", "70100", "EXPENSE", -20),
  entry("Mars", "40100", "REVENUE", 1000, 10), // November: no shared costs, to check the months stay apart
];

describe("profit centre to brand", () => {
  it("maps the profit centres whose names differ from the dashboard's brand names", () => {
    expect(brandForProfitCentre("UPFIEL")).toEqual({ key: "upfield", name: "Upfield" });
    expect(brandForProfitCentre("Santury")).toEqual({ key: "suntory", name: "Suntory" });
    expect(brandForProfitCentre("PROM")).toEqual({ key: "promasidor", name: "Promasidor" });
    expect(brandForProfitCentre("UKL INT")).toEqual({ key: "ukl", name: "Ukl Intl" });
    expect(brandForProfitCentre("Mars")).toEqual({ key: "mars", name: "Mars" });
    // the keys the sales principals give
    expect(normalizePrincipalKey("Suntory-Nairobi")).toBe("suntory");
    expect(normalizePrincipalKey("Upfield-Nairobi")).toBe("upfield");
    expect(normalizePrincipalKey("Ukl-Intl-Nairobi")).toBe("ukl");
  });

  it("treats the no-brand profit centres as shared", () => {
    for (const code of ["N/APP", "N/AP", "Centr_z", "Centr_z3", "", "Unassigned"]) expect(brandForProfitCentre(code)).toBeNull();
  });
});

describe("allocatePL", () => {
  const rows = allocatePL(entries);
  const dataset = { monthlyPL: rows } as unknown as Dataset;
  const december = { kind: "MONTH", year: "2026", month: "December" } as const;

  it("adds up to the ledger, line for line", () => {
    const total = (type: PLEntryRow["lineType"], source: { amount: number; lineType: string }[]) => source.filter((r) => r.lineType === type).reduce((t, r) => t + r.amount, 0);
    for (const type of ["REVENUE", "COGS", "EXPENSE"] as const) {
      expect(total(type, rows)).toBeCloseTo(total(type, entries), 9);
    }
  });

  it("shares the no-brand costs by each brand's share of that month's revenue", () => {
    const mars = summarizePLWithAllocation(dataset, december, "mars");
    const upfield = summarizePLWithAllocation(dataset, december, "upfield");
    const suntory = summarizePLWithAllocation(dataset, december, "suntory");
    // shared costs December: 100 + (-20) = 80; shares 60% / 30% / 10%
    expect(mars.allocatedExpenses).toBeCloseTo(48);
    expect(upfield.allocatedExpenses).toBeCloseTo(24);
    expect(suntory.allocatedExpenses).toBeCloseTo(8);
    expect(mars.directExpenses).toBe(50);
    expect(mars.revenueSharePct).toBe(60);
    expect(mars.netProfit).toBeCloseTo(600 - 450 - 50 - 48);
  });

  it("does not carry one month's shared costs into another", () => {
    const november = summarizePLWithAllocation(dataset, { kind: "MONTH", year: "2026", month: "November" }, "mars");
    expect(november.allocatedExpenses).toBe(0);
    expect(november.revenue).toBe(1000);
  });

  it("keeps a month's shared costs visible when no brand has revenue to carry them", () => {
    const orphan = allocatePL([entry("N/APP", "60110", "EXPENSE", 40, 9)]);
    expect(orphan).toHaveLength(1);
    expect(orphan[0]).toMatchObject({ principal: "Unallocated", principalKey: "unallocated", basis: "ALLOCATED", amount: 40 });
  });

  it("selects by the brand key, the brand name or a location-suffixed principal, so a filtered P&L is never blank", () => {
    for (const selection of ["mars", "Mars", "Mars-Nairobi"]) {
      expect(summarizePLForPeriod(dataset, december, selection).revenue).toBe(600);
    }
    expect(summarizePLForPeriod(dataset, december, "Upfield-Nairobi").revenue).toBe(300);
    expect(summarizePLForPeriod(dataset, december, "Suntory-Nairobi").revenue).toBe(100);
  });

  it("survives the global principal filter, which keeps rows by brand key", () => {
    const scoped = filterDatasetToPrincipals({ monthlyPL: rows, monthlySales: [], monthlyCoverage: [], monthlyBrandCustomer: [], stockItems: [] } as unknown as Dataset, new Set(["upfield"]));
    expect(scoped.monthlyPL.length).toBeGreaterThan(0);
    expect(summarizePLForPeriod(scoped, december, "upfield").revenue).toBe(300);
  });

  it("lists one row per brand, largest revenue first, and the brands add up to the company", () => {
    const table = summarizePLPrincipalTable(dataset, december);
    expect(table.map((r) => r.principalKey)).toEqual(["mars", "upfield", "suntory"]);
    const all = summarizePLForPeriod(dataset, december, null);
    expect(table.reduce((t, r) => t + r.netProfit, 0)).toBeCloseTo(all.netProfit);
    expect(table.reduce((t, r) => t + r.allocatedExpenses, 0)).toBeCloseTo(80);
  });
});

describe("buildPLStatement", () => {
  const dataset = { monthlyPL: allocatePL(entries) } as unknown as Dataset;
  const december = { kind: "MONTH", year: "2026", month: "December" } as const;

  it("runs from revenue to net profit with the direct and allocated expenses apart", () => {
    const lines = buildPLStatement(summarizePLByAccount(dataset, december, "mars"));
    const amountOf = (label: string) => lines.find((l) => l.label === label)?.amount;
    expect(amountOf("Total revenue")).toBe(600);
    expect(amountOf("Gross profit")).toBe(150);
    expect(amountOf("Direct expenses")).toBe(50);
    expect(amountOf("Allocated shared costs")).toBeCloseTo(48);
    expect(amountOf("Total expenses")).toBeCloseTo(98);
    expect(amountOf("Net profit")).toBeCloseTo(52);
    expect(lines.find((l) => l.label === "Gross profit")?.pctOfRevenue).toBe(25);
    // and it agrees with the summary the cards show
    expect(amountOf("Net profit")).toBeCloseTo(summarizePLForPeriod(dataset, december, "mars").netProfit);
  });
});
