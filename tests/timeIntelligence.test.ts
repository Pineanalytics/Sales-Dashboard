import { describe, it, expect } from "vitest";
import type { Dataset, MonthlySalesRow, MonthlyCoverageRow, MonthlyCoverageTargetRow, MonthlyBrandCustomerRow, MonthlyPLRow } from "@/lib/types";
import {
  resolvePeriodMonths,
  getAvailableYears,
  getAvailableMonths,
  getDefaultPeriod,
  getPriorYearPeriod,
  getPreviousMonthPeriod,
  getMtdTargetPacing,
  summarizeSalesForPeriod,
  summarizeSalesByPrincipal,
  summarizeCoverageForPeriod,
  summarizeCoverageTargetsForPeriod,
  summarizeCoverageByRep,
  summarizeBrandCustomerByCustomer,
  summarizeBrandCustomerByBrand,
  summarizeBrandCustomerByRep,
  summarizeBrandCustomerByPrincipal,
  summarizeBrandCustomerForCurrentWeek,
  summarizePLForPeriod,
  summarizePLByPrincipal,
  summarizePLByAccount,
} from "@/lib/timeIntelligence";

function salesRow(overrides: Partial<MonthlySalesRow>): MonthlySalesRow {
  return {
    year: "2026",
    month: "January",
    monthIndex: 0,
    location: "Nairobi",
    principal: "EABL-Nyeri",
    principalKey: "eabl",
    revenue: 0,
    target: null,
    cogs: 0,
    grossProfit: 0,
    grossMarginPct: null,
    ...overrides,
  };
}

function coverageRow(overrides: Partial<MonthlyCoverageRow>): MonthlyCoverageRow {
  return {
    year: "2026",
    month: "January",
    monthIndex: 0,
    salesRole: "Primary Sales",
    employeeName: "Jane Doe",
    principal: "EABL-Nyeri",
    principalKey: "eabl",
    coverage: 0,
    productiveCalls: 0,
    productivityPct: 0,
    ...overrides,
  };
}

function coverageTargetRow(overrides: Partial<MonthlyCoverageTargetRow>): MonthlyCoverageTargetRow {
  return {
    year: "2026",
    month: "January",
    monthIndex: 0,
    principal: "EABL-Nyeri",
    principalKey: "eabl",
    coverageTarget: null,
    productivityTarget: null,
    ...overrides,
  };
}

function brandCustomerRow(overrides: Partial<MonthlyBrandCustomerRow>): MonthlyBrandCustomerRow {
  return {
    date: "2026-01-01",
    year: "2026",
    month: "January",
    monthIndex: 0,
    principal: "EABL-Nyeri",
    principalKey: "eabl",
    brand: "EABL Lager 500ml",
    salesEmployee: "Jane Doe",
    customerName: "Cash Customer",
    cases: 0,
    revenue: 0,
    grossProfit: 0,
    grossMarginPct: null,
    ...overrides,
  };
}

function plRow(overrides: Partial<MonthlyPLRow>): MonthlyPLRow {
  return {
    year: "2026",
    month: "January",
    monthIndex: 0,
    principal: "EABL-Nyeri",
    principalKey: "eabl",
    accountCode: "4010",
    accountName: "Sales Revenue",
    lineType: "REVENUE",
    amount: 0,
    ...overrides,
  };
}

function buildDataset(overrides: Partial<Dataset>): Dataset {
  return {
    monthlySales: [],
    monthlyCoverage: [],
    monthlyBrandCustomer: [],
    monthlyPL: [],
    stockTotal: {
      volume: 0, pcs: 0, value: 0, rrWeekValue: 0, rrWeekVolume: 0, daysStock: 0,
      itemCount: 0, outOfStockCount: 0, runningOutCount: 0, okCount: 0, noDataCount: 0, action: "",
    },
    stockItems: [],
    reportMeta: { title: "", sheet: "" },
    uploadedAt: "2026-06-30T00:00:00.000Z",
    ...overrides,
  };
}

describe("resolvePeriodMonths", () => {
  it("MTD/MONTH resolves to a single month", () => {
    expect(resolvePeriodMonths({ kind: "MTD", year: "2026", month: "June" })).toEqual([{ year: "2026", monthIndex: 5 }]);
  });

  it("YTD resolves January through the selected month, inclusive", () => {
    const months = resolvePeriodMonths({ kind: "YTD", year: "2026", month: "March" });
    expect(months).toEqual([
      { year: "2026", monthIndex: 0 },
      { year: "2026", monthIndex: 1 },
      { year: "2026", monthIndex: 2 },
    ]);
  });

  it("QTD resolves quarter-start through the selected month, not the full quarter", () => {
    const months = resolvePeriodMonths({ kind: "QTD", year: "2026", month: "May" }); // Q2 = Apr-Jun
    expect(months).toEqual([
      { year: "2026", monthIndex: 3 },
      { year: "2026", monthIndex: 4 },
    ]);
  });

  it("Q1-Q4 always resolve the full 3-month quarter regardless of the selected month", () => {
    expect(resolvePeriodMonths({ kind: "Q2", year: "2026" }).map((m) => m.monthIndex)).toEqual([3, 4, 5]);
    expect(resolvePeriodMonths({ kind: "Q4", year: "2026" }).map((m) => m.monthIndex)).toEqual([9, 10, 11]);
  });

  it("H1/H2 always resolve the full half-year", () => {
    expect(resolvePeriodMonths({ kind: "H1", year: "2026" }).map((m) => m.monthIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(resolvePeriodMonths({ kind: "H2", year: "2026" }).map((m) => m.monthIndex)).toEqual([6, 7, 8, 9, 10, 11]);
  });

  it("returns an empty array when a required month is missing", () => {
    expect(resolvePeriodMonths({ kind: "MTD", year: "2026" })).toEqual([]);
  });
});

describe("getMtdTargetPacing", () => {
  it("paces a live MTD target to Nairobi calendar days elapsed, including today", () => {
    expect(getMtdTargetPacing(
      { kind: "MTD", year: "2026", month: "September" },
      new Date("2026-09-09T06:00:00.000Z"),
    )).toEqual({ elapsedDays: 9, daysInMonth: 30, factor: 0.3 });
  });

  it("uses the Nairobi business date rather than a viewer's browser date", () => {
    // 21:30 UTC is already 00:30 on 9 September in Nairobi.
    expect(getMtdTargetPacing(
      { kind: "MTD", year: "2026", month: "September" },
      new Date("2026-09-08T21:30:00.000Z"),
    )).toMatchObject({ elapsedDays: 9, daysInMonth: 30, factor: 0.3 });
  });

  it("keeps completed months whole and future months at zero", () => {
    const asOf = new Date("2026-09-09T06:00:00.000Z");
    expect(getMtdTargetPacing({ kind: "MTD", year: "2026", month: "August" }, asOf)).toMatchObject({ elapsedDays: 31, daysInMonth: 31, factor: 1 });
    expect(getMtdTargetPacing({ kind: "MTD", year: "2026", month: "October" }, asOf)).toMatchObject({ elapsedDays: 0, daysInMonth: 31, factor: 0 });
  });
});

describe("getPriorYearPeriod", () => {
  it("decrements the year while preserving kind and month for a MONTH period", () => {
    expect(getPriorYearPeriod({ kind: "MONTH", year: "2026", month: "July" })).toEqual({
      kind: "MONTH",
      year: "2025",
      month: "July",
    });
  });

  it("decrements the year while preserving kind and month for a YTD period", () => {
    expect(getPriorYearPeriod({ kind: "YTD", year: "2026", month: "July" })).toEqual({
      kind: "YTD",
      year: "2025",
      month: "July",
    });
  });

  it("decrements the year while preserving kind for a quarter period with no month", () => {
    expect(getPriorYearPeriod({ kind: "Q2", year: "2026" })).toEqual({ kind: "Q2", year: "2025" });
  });
});

describe("getPreviousMonthPeriod", () => {
  it("returns the prior calendar month within the same year", () => {
    expect(getPreviousMonthPeriod({ kind: "MONTH", year: "2026", month: "July" })).toEqual({
      kind: "MONTH",
      year: "2026",
      month: "June",
    });
  });

  it("rolls back to December of the prior year when the anchor month is January", () => {
    expect(getPreviousMonthPeriod({ kind: "MONTH", year: "2026", month: "January" })).toEqual({
      kind: "MONTH",
      year: "2025",
      month: "December",
    });
  });

  it("always resolves to a MONTH-kind period even when the input period is YTD", () => {
    expect(getPreviousMonthPeriod({ kind: "YTD", year: "2026", month: "July" })).toEqual({
      kind: "MONTH",
      year: "2026",
      month: "June",
    });
  });

  it("returns null when the period has no anchor month (H1/H2/Q1-Q4)", () => {
    expect(getPreviousMonthPeriod({ kind: "H1", year: "2026" })).toBeNull();
    expect(getPreviousMonthPeriod({ kind: "Q2", year: "2026" })).toBeNull();
  });
});

describe("dataset availability helpers", () => {
  const dataset = buildDataset({
    monthlySales: [
      salesRow({ year: "2025", month: "May", monthIndex: 4 }),
      salesRow({ year: "2026", month: "June", monthIndex: 5 }),
      salesRow({ year: "2026", month: "July", monthIndex: 6 }),
    ],
  });

  it("getAvailableYears returns sorted distinct years", () => {
    expect(getAvailableYears(dataset)).toEqual(["2025", "2026"]);
  });

  it("getAvailableMonths returns only months present for that year, in calendar order", () => {
    expect(getAvailableMonths(dataset, "2026")).toEqual(["June", "July"]);
  });

  it("getDefaultPeriod defaults to MTD of the latest year/month present", () => {
    expect(getDefaultPeriod(dataset)).toEqual({ kind: "MTD", year: "2026", month: "July" });
  });
});

describe("summarizeSalesForPeriod — the null-target invariant", () => {
  it("resolves target for a single month when that month has a non-null target", () => {
    const dataset = buildDataset({
      monthlySales: [
        salesRow({ year: "2026", month: "May", monthIndex: 4, revenue: 100000, target: 90000 }),
        salesRow({ year: "2026", month: "June", monthIndex: 5, revenue: 110000, target: 95000 }),
      ],
    });
    const summary = summarizeSalesForPeriod(dataset, { kind: "MONTH", year: "2026", month: "May" }, null);
    expect(summary.target).toBe(90000);
    expect(summary.revenue).toBe(100000);
  });

  it("returns target=null only when there is zero target data anywhere in the match — a single missing row doesn't poison the rest", () => {
    const dataset = buildDataset({
      monthlySales: [
        salesRow({ year: "2025", month: "May", monthIndex: 4, revenue: 50000, target: null }),
        salesRow({ year: "2026", month: "January", monthIndex: 0, revenue: 60000, target: 55000 }),
        // February has two principals; one lacks a target (e.g. not yet targeted) —
        // this must NOT null out the whole period, unlike the old stricter behavior.
        salesRow({ principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "February", monthIndex: 1, revenue: 65000, target: 58000 }),
        salesRow({ principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "February", monthIndex: 1, revenue: 20000, target: null }),
      ],
    });
    const ytd = summarizeSalesForPeriod(dataset, { kind: "YTD", year: "2026", month: "February" }, null);
    expect(ytd.target).toBe(55000 + 58000); // Upfield's null row contributes 0, not a full null
    expect(ytd.revenue).toBe(60000 + 65000 + 20000); // revenue still includes the untargeted row

    // A 2025 month has zero target data at all -> genuinely null.
    const y2025 = summarizeSalesForPeriod(dataset, { kind: "MTD", year: "2025", month: "May" }, null);
    expect(y2025.target).toBeNull();
    expect(y2025.revenue).toBe(50000); // revenue is still reported even without a target
  });

  it("sums whatever target data exists even when a requested month has no rows at all", () => {
    const dataset = buildDataset({
      monthlySales: [salesRow({ year: "2026", month: "March", monthIndex: 2, revenue: 10000, target: 9000 })],
    });
    // YTD through March asks for Jan+Feb+Mar; Jan/Feb have no rows at all, but March
    // does — a partial sum from the months we have is more useful than "N/A".
    const summary = summarizeSalesForPeriod(dataset, { kind: "YTD", year: "2026", month: "March" }, null);
    expect(summary.target).toBe(9000);
    expect(summary.revenue).toBe(10000); // revenue only sums rows that actually exist
    expect(summary.monthsIncluded).toBe(1); // signals only 1 of 3 requested months had data
  });

  it("computes achievementPct and grossMarginPct only when their denominators are positive", () => {
    const dataset = buildDataset({
      monthlySales: [salesRow({ year: "2026", month: "June", monthIndex: 5, revenue: 100000, target: 80000, grossProfit: 15000 })],
    });
    const summary = summarizeSalesForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    expect(summary.achievementPct).toBe(125);
    expect(summary.grossMarginPct).toBe(15);
  });

  it("an MTD target is the full month's commitment, not pro-rated to elapsed calendar days — Achievement % is actuals-so-far vs. the whole month", () => {
    const dataset = buildDataset({
      monthlySales: [salesRow({ year: "2026", month: "September", monthIndex: 8, revenue: 30000, target: 100000 })],
    });
    const summary = summarizeSalesForPeriod(
      dataset,
      { kind: "MTD", year: "2026", month: "September" },
      null,
      new Date("2026-09-09T06:00:00.000Z"),
    );
    expect(summary.target).toBe(100000);
    expect(summary.achievementPct).toBe(30);
    // mtdTargetPacing is still computed and returned — Run Rate (lib/executiveSummary.ts)
    // still needs elapsedDays/daysInMonth to pace actuals forward, unrelated to Target itself.
    expect(summary.mtdTargetPacing).toEqual({ elapsedDays: 9, daysInMonth: 30, factor: 0.3 });
  });

  it("filters by the raw principal string (sales are location-granular, not rolled up by brand)", () => {
    const dataset = buildDataset({
      monthlySales: [
        salesRow({ principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 40000 }),
        salesRow({ principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 30000 }),
        salesRow({ principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, revenue: 60000 }),
      ],
    });
    // Selecting one location must NOT pull in its same-brand sibling (EABL-Nyahururu).
    const nyeri = summarizeSalesForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, "EABL-Nyeri");
    expect(nyeri.revenue).toBe(40000);
    const all = summarizeSalesForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    expect(all.revenue).toBe(130000);
  });
});

describe("summarizeSalesByPrincipal", () => {
  it("groups by the raw principal string — same-brand different-location principals list separately", () => {
    const dataset = buildDataset({
      monthlySales: [
        salesRow({ principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 40000 }),
        salesRow({ principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 30000 }),
        salesRow({ principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, revenue: 60000 }),
      ],
    });
    const byPrincipal = summarizeSalesByPrincipal(dataset, { kind: "MTD", year: "2026", month: "June" });
    expect(byPrincipal.get("EABL-Nyeri")?.revenue).toBe(40000);
    expect(byPrincipal.get("EABL-Nyahururu")?.revenue).toBe(30000);
    expect(byPrincipal.get("Upfield-Nairobi")?.revenue).toBe(60000);
    expect(byPrincipal.size).toBe(3);
  });
});

describe("coverage summaries", () => {
  const dataset = buildDataset({
    monthlyCoverage: [
      coverageRow({ employeeName: "Jane Doe", principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, coverage: 100, productiveCalls: 80 }),
      coverageRow({ employeeName: "Jane Doe", principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, coverage: 50, productiveCalls: 45 }),
      coverageRow({ employeeName: "John Smith", principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, coverage: 60, productiveCalls: 50 }),
    ],
  });

  it("summarizeCoverageForPeriod sums across all reps for the period", () => {
    const summary = summarizeCoverageForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    expect(summary.coverage).toBe(210);
    expect(summary.productiveCalls).toBe(175);
  });

  it("summarizeCoverageByRep aggregates a rep's coverage across principals", () => {
    const byRep = summarizeCoverageByRep(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    const jane = byRep.find((r) => r.employeeName === "Jane Doe")!;
    expect(jane.coverage).toBe(150); // 100 + 50, across two principals
    expect(jane.productiveCalls).toBe(125);
  });

  it("keeps Primary and Secondary coverage/productivity summaries separate", () => {
    const roleSplit = buildDataset({
      monthlyCoverage: [
        coverageRow({ employeeName: "Primary Rep", salesRole: "Primary Sales", coverage: 100, productiveCalls: 75 }),
        coverageRow({ employeeName: "Secondary Rep", salesRole: "Secondary Sales", coverage: 40, productiveCalls: 36 }),
      ],
    });
    const selection = { kind: "MTD" as const, year: "2026", month: "January" };

    expect(summarizeCoverageForPeriod(roleSplit, selection, null, "primary")).toMatchObject({ coverage: 100, productiveCalls: 75, productivityPct: 75 });
    expect(summarizeCoverageForPeriod(roleSplit, selection, null, "secondary")).toMatchObject({ coverage: 40, productiveCalls: 36, productivityPct: 90 });
    expect(summarizeCoverageByRep(roleSplit, selection, null, "primary").map((r) => r.employeeName)).toEqual(["Primary Rep"]);
    expect(summarizeCoverageByRep(roleSplit, selection, null, "secondary").map((r) => r.employeeName)).toEqual(["Secondary Rep"]);
  });

  it("summarizeCoverageByRep filters by an already-normalized brand key", () => {
    const byRep = summarizeCoverageByRep(dataset, { kind: "MTD", year: "2026", month: "June" }, "eabl");
    expect(byRep).toHaveLength(2); // Jane Doe (EABL-Nyeri) + John Smith (EABL-Nyahururu)
    expect(byRep.every((r) => r.coverage > 0)).toBe(true);
  });

  it("summarizeCoverageByRep also accepts a raw location principal, normalizing it to the brand key — coverage has no location split, so selecting either EABL location shows the same combined reps", () => {
    const byRep = summarizeCoverageByRep(dataset, { kind: "MTD", year: "2026", month: "June" }, "EABL-Nyeri");
    expect(byRep).toHaveLength(2); // still both Jane Doe and John Smith, same as the "eabl" brand key
    expect(byRep.find((r) => r.employeeName === "John Smith")?.coverage).toBe(60);
  });

  it("rolls same-brand count targets together and ignores zero or blank target entries", () => {
    const targetDataset = buildDataset({
      monthlyCoverageTargets: [
        coverageTargetRow({ year: "2026", month: "June", monthIndex: 5, principal: "EABL-Nyeri", principalKey: "eabl", coverageTarget: 100, productivityTarget: 80 }),
        coverageTargetRow({ year: "2026", month: "June", monthIndex: 5, principal: "EABL-Nyahururu", principalKey: "eabl", coverageTarget: 60, productivityTarget: 90 }),
        coverageTargetRow({ year: "2026", month: "July", monthIndex: 6, principal: "EABL-Nyeri", principalKey: "eabl", coverageTarget: 200, productivityTarget: 75 }),
        coverageTargetRow({ year: "2026", month: "July", monthIndex: 6, principal: "EABL-Nyahururu", principalKey: "eabl", coverageTarget: null, productivityTarget: 0 }),
      ],
    });

    const summary = summarizeCoverageTargetsForPeriod(targetDataset, { kind: "YTD", year: "2026", month: "July" }, "EABL-Nyeri");
    // June: 160 coverage and 170 productive-call target. July: 200 coverage and 75 productive calls.
    expect(summary).toEqual({ coverageTarget: 180, productivityTarget: 123, monthsTargeted: 2 });
  });

  describe("multi-month periods average, not sum, since coverage counts unique outlets", () => {
    const multiMonth = buildDataset({
      monthlyCoverage: [
        coverageRow({ employeeName: "Jane Doe", principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, coverage: 100, productiveCalls: 80 }),
        coverageRow({ employeeName: "John Smith", principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, coverage: 60, productiveCalls: 50 }),
        coverageRow({ employeeName: "Jane Doe", principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "July", monthIndex: 6, coverage: 120, productiveCalls: 90 }),
        coverageRow({ employeeName: "John Smith", principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "July", monthIndex: 6, coverage: 40, productiveCalls: 30 }),
      ],
    });

    it("summarizeCoverageForPeriod averages the monthly (reps-summed) totals across a YTD period", () => {
      const summary = summarizeCoverageForPeriod(multiMonth, { kind: "YTD", year: "2026", month: "July" }, null);
      // June total = 100+60=160, July total = 120+40=160 → average = 160, not the 320 sum.
      expect(summary.coverage).toBe(160);
      expect(summary.monthsIncluded).toBe(2);
    });

    it("summarizeCoverageByRep averages each rep's own monthly totals across the period", () => {
      const byRep = summarizeCoverageByRep(multiMonth, { kind: "YTD", year: "2026", month: "July" }, null);
      const jane = byRep.find((r) => r.employeeName === "Jane Doe")!;
      // June=100, July=120 → average = 110, not the 220 sum.
      expect(jane.coverage).toBe(110);
    });

    it("summing every rep's averaged coverage reproduces the period Total exactly", () => {
      const summary = summarizeCoverageForPeriod(multiMonth, { kind: "YTD", year: "2026", month: "July" }, null);
      const byRep = summarizeCoverageByRep(multiMonth, { kind: "YTD", year: "2026", month: "July" }, null);
      const repSum = byRep.reduce((s, r) => s + r.coverage, 0);
      expect(repSum).toBe(summary.coverage);
    });
  });
});

describe("brand & customer summaries", () => {
  const dataset = buildDataset({
    monthlyBrandCustomer: [
      brandCustomerRow({ customerName: "Cash Customer", salesEmployee: "Jane Doe", principal: "EABL-Nyeri", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 50000, grossProfit: 8000 }),
      brandCustomerRow({ customerName: "Cash Customer", salesEmployee: "Jane Doe", principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, revenue: 20000, grossProfit: 2000 }),
      brandCustomerRow({ customerName: "Golden Marketing", salesEmployee: "John Smith", principal: "EABL-Nyahururu", principalKey: "eabl", year: "2026", month: "June", monthIndex: 5, revenue: 30000, grossProfit: 4500 }),
    ],
  });

  it("summarizeBrandCustomerByCustomer aggregates across principals/reps for the same customer", () => {
    const byCustomer = summarizeBrandCustomerByCustomer(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    const cash = byCustomer.find((c) => c.customerName === "Cash Customer")!;
    expect(cash.revenue).toBe(70000);
    expect(cash.grossMarginPct).toBe(round1((10000 / 70000) * 100));
  });

  it("summarizeBrandCustomerByRep aggregates a rep's revenue across principals/customers", () => {
    const byRep = summarizeBrandCustomerByRep(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    const jane = byRep.find((r) => r.salesEmployee === "Jane Doe")!;
    expect(jane.revenue).toBe(70000);
  });

  it("summarizeBrandCustomerByPrincipal groups by the raw principal string — locations stay separate", () => {
    const byPrincipal = summarizeBrandCustomerByPrincipal(dataset, { kind: "MTD", year: "2026", month: "June" });
    const nyeri = byPrincipal.find((p) => p.principal === "EABL-Nyeri")!;
    const nyahururu = byPrincipal.find((p) => p.principal === "EABL-Nyahururu")!;
    expect(nyeri.revenue).toBe(50000);
    expect(nyahururu.revenue).toBe(30000);
  });

  it("summarizeBrandCustomerByPrincipal honors the selected raw principal", () => {
    const byPrincipal = summarizeBrandCustomerByPrincipal(dataset, { kind: "MTD", year: "2026", month: "June" }, "EABL-Nyeri");
    expect(byPrincipal).toHaveLength(1);
    expect(byPrincipal[0]).toMatchObject({ principal: "EABL-Nyeri", revenue: 50000 });
  });

  it("summarizeBrandCustomerByBrand keeps SAP brand/product labels separate within one principal", () => {
    const byBrand = summarizeBrandCustomerByBrand(buildDataset({
      monthlyBrandCustomer: [
        brandCustomerRow({ brand: "Blue Band 500g", revenue: 100, grossProfit: 20 }),
        brandCustomerRow({ brand: "Blue Band 500g", customerName: "Shop Two", revenue: 50, grossProfit: 5 }),
        brandCustomerRow({ brand: "Royco 100g", revenue: 25, grossProfit: 4 }),
      ],
    }), { kind: "MTD", year: "2026", month: "January" }, "EABL-Nyeri");
    expect(byBrand).toHaveLength(2);
    expect(byBrand.find((row) => row.brand === "Blue Band 500g")).toMatchObject({ revenue: 150, grossProfit: 25 });
  });
});

describe("summarizeBrandCustomerForCurrentWeek", () => {
  // August 2026's 1st is a Saturday, so its Mondays are Aug 3/10/17/24/31
  // ("Aug Week 1".."Aug Week 5") — verified against lib/mtdTarget.ts's own
  // working-day tests, same calendar.
  it("sums revenue/cases/grossProfit for rows within the Monday-Sunday week containing 'today', excluding other weeks", () => {
    const dataset = buildDataset({
      monthlyBrandCustomer: [
        brandCustomerRow({ date: "2026-08-03", revenue: 100, cases: 10, grossProfit: 20 }), // Monday of Aug Week 1
        brandCustomerRow({ date: "2026-08-05", revenue: 200, cases: 20, grossProfit: 40 }), // same week
        brandCustomerRow({ date: "2026-08-10", revenue: 999, cases: 99, grossProfit: 99 }), // Aug Week 2 - excluded
      ],
    });
    const result = summarizeBrandCustomerForCurrentWeek(dataset, null, new Date("2026-08-05T00:00:00Z"));
    expect(result.revenue).toBe(300);
    expect(result.cases).toBe(30);
    expect(result.grossProfit).toBe(60);
    expect(result.weekLabel).toBe("Aug Week 2");
  });

  it("filters by principal when a principalKey is given", () => {
    const dataset = buildDataset({
      monthlyBrandCustomer: [
        brandCustomerRow({ date: "2026-08-03", principal: "EABL-Nyeri", revenue: 100 }),
        brandCustomerRow({ date: "2026-08-03", principal: "Bic-Nairobi", revenue: 500 }),
      ],
    });
    const result = summarizeBrandCustomerForCurrentWeek(dataset, "EABL-Nyeri", new Date("2026-08-05T00:00:00Z"));
    expect(result.revenue).toBe(100);
  });

  it("resolves the correct week label even when the week's Monday falls in the previous month", () => {
    // July 1 2026 is a Wednesday - the Monday of its week (June 29) belongs to
    // June, whose own Mondays (1/8/15/22/29) make June 29 "Jun Week 5", not any
    // July week.
    const dataset = buildDataset({
      monthlyBrandCustomer: [brandCustomerRow({ date: "2026-06-29", revenue: 700 })],
    });
    const result = summarizeBrandCustomerForCurrentWeek(dataset, null, new Date("2026-07-01T00:00:00Z"));
    expect(result.weekLabel).toBe("Jul Week 1");
    expect(result.revenue).toBe(700);
  });

  it("returns zeroed totals for a week with no matching rows (e.g. a historical month's 1st-of-month-only placeholder data)", () => {
    const dataset = buildDataset({
      monthlyBrandCustomer: [brandCustomerRow({ date: "2026-08-01", revenue: 999999 })], // Aug 1 is a Saturday, outside the Aug 3-9 week
    });
    const result = summarizeBrandCustomerForCurrentWeek(dataset, null, new Date("2026-08-05T00:00:00Z"));
    expect(result.revenue).toBe(0);
    expect(result.weekLabel).toBe("Aug Week 2");
  });
});

describe("P&L summaries", () => {
  const dataset = buildDataset({
    monthlyPL: [
      plRow({ principal: "EABL-Nyeri", year: "2026", month: "June", monthIndex: 5, accountCode: "4010", accountName: "Sales Revenue", lineType: "REVENUE", amount: 500000 }),
      plRow({ principal: "EABL-Nyeri", year: "2026", month: "June", monthIndex: 5, accountCode: "5010", accountName: "Cost of Sales", lineType: "COGS", amount: 300000 }),
      plRow({ principal: "EABL-Nyeri", year: "2026", month: "June", monthIndex: 5, accountCode: "6010", accountName: "Salaries", lineType: "EXPENSE", amount: 80000 }),
      plRow({ principal: "EABL-Nyeri", year: "2026", month: "June", monthIndex: 5, accountCode: "4110", accountName: "Interest Income", lineType: "OTHER_INCOME", amount: 5000 }),
      // A second account under the same principal/month/lineType — must sum, not overwrite.
      plRow({ principal: "EABL-Nyeri", year: "2026", month: "June", monthIndex: 5, accountCode: "4011", accountName: "Other Sales", lineType: "REVENUE", amount: 10000 }),
      plRow({ principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, accountCode: "4010", accountName: "Sales Revenue", lineType: "REVENUE", amount: 200000 }),
      plRow({ principal: "Upfield-Nairobi", principalKey: "upfield", year: "2026", month: "June", monthIndex: 5, accountCode: "5010", accountName: "Cost of Sales", lineType: "COGS", amount: 150000 }),
    ],
  });

  it("summarizePLForPeriod computes Gross Profit/Total Income/Net Profit downstream, never from a pre-aggregated row", () => {
    const summary = summarizePLForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, "EABL-Nyeri");
    expect(summary.revenue).toBe(510000); // 500000 + 10000, two REVENUE accounts summed
    expect(summary.cogs).toBe(300000);
    expect(summary.grossProfit).toBe(210000); // revenue - cogs
    expect(summary.otherIncome).toBe(5000);
    expect(summary.totalIncome).toBe(215000); // grossProfit + otherIncome
    expect(summary.expenses).toBe(80000);
    expect(summary.netProfit).toBe(135000); // totalIncome - expenses
    expect(summary.netMarginPct).toBe(round1((135000 / 215000) * 100));
  });

  it("summarizePLForPeriod with no principal filter aggregates across all principals", () => {
    const summary = summarizePLForPeriod(dataset, { kind: "MTD", year: "2026", month: "June" }, null);
    expect(summary.revenue).toBe(710000); // 510000 + 200000
    expect(summary.cogs).toBe(450000); // 300000 + 150000
  });

  it("summarizePLByPrincipal groups by the raw principal string — locations stay separate, matching sales", () => {
    const byPrincipal = summarizePLByPrincipal(dataset, { kind: "MTD", year: "2026", month: "June" });
    const nyeri = byPrincipal.get("EABL-Nyeri")!;
    const upfield = byPrincipal.get("Upfield-Nairobi")!;
    expect(nyeri.revenue).toBe(510000);
    expect(upfield.revenue).toBe(200000);
    expect(upfield.grossProfit).toBe(50000);
  });

  it("summarizePLByAccount returns one row per Account+LineType, summed across matched months", () => {
    const accounts = summarizePLByAccount(dataset, { kind: "MTD", year: "2026", month: "June" }, "EABL-Nyeri");
    // 4010|REVENUE, 5010|COGS, 6010|EXPENSE, 4110|OTHER_INCOME, 4011|REVENUE = 5 distinct Account+LineType rows
    expect(accounts).toHaveLength(5);
    const revenue4010 = accounts.find((a) => a.accountCode === "4010")!;
    expect(revenue4010.amount).toBe(500000);
  });
});

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
