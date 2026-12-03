import { describe, expect, it } from "vitest";
import { assignToBucket, buildAsAtReport, buildGlobalAgeingReport, bucketsFromAsAtRows, describeFilters, monthsBetween, parseGlobalAgeingFilters, toSummary } from "../lib/globalAgeing";
import { AS_AT_CHEQUES, AS_AT_FUTURE, AS_AT_OVER_12, asAtBucketIndex, isAsAtBucket, lastDaysOfPreviousMonths } from "../lib/globalAgeingAsAt";

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const customers = [
  { customerCode: "C1", customerName: "Mars shop", principal: "Mars", slpCode: null },
  { customerCode: "C2", customerName: "EABL bar", principal: "EABL", slpCode: null },
];

describe("as-at buckets", () => {
  it("numbers a month difference the way Global Ageing buckets it", () => {
    const asOf = day(2026, 10, 31);
    for (const taxDate of [day(2026, 11, 2), day(2026, 10, 5), day(2026, 9, 20), day(2025, 10, 1), day(2025, 9, 30), day(2020, 1, 1)]) {
      const live = { future: 0, currentMonth: 0, monthsAgo: new Array(12).fill(0), over12: 0 };
      assignToBucket(live, asOf, taxDate, 1);
      const index = asAtBucketIndex(monthsBetween(asOf, taxDate));
      const stored = bucketsFromAsAtRows([{ customerCode: "x", bucket: index, amount: 1 }]).get("x");
      expect(stored).toEqual(live);
    }
    expect(asAtBucketIndex(-3)).toBe(AS_AT_FUTURE);
    expect(asAtBucketIndex(13)).toBe(AS_AT_OVER_12);
  });

  it("accepts only the stored bucket numbers", () => {
    expect([-1, 0, 7, 13, AS_AT_CHEQUES].every(isAsAtBucket)).toBe(true);
    expect(AS_AT_CHEQUES).toBe(14);
    expect([-2, 15, 1.5, "3", null].some(isAsAtBucket)).toBe(false);
  });

  it("lists the last days of the months before this one, oldest first", () => {
    const days = lastDaysOfPreviousMonths(day(2026, 12, 3)).map((d) => d.toISOString().slice(0, 10));
    expect(days).toHaveLength(12);
    expect(days[0]).toBe("2025-12-31");
    expect(days[11]).toBe("2026-11-30");
    expect(lastDaysOfPreviousMonths(day(2026, 3, 1), 2).map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-01-31", "2026-02-28"]);
  });
});

describe("buildAsAtReport", () => {
  const rows = [
    { customerCode: "C1", bucket: 0, amount: 100 },
    { customerCode: "C1", bucket: 1, amount: 40 },
    { customerCode: "C1", bucket: AS_AT_OVER_12, amount: 10 },
    { customerCode: "C2", bucket: 2, amount: 70 },
    { customerCode: "C2", bucket: AS_AT_FUTURE, amount: -5 },
  ];
  const asAt = day(2026, 10, 31);

  it("builds the pivot from the stored buckets, relative to that month end, noting that no cheques were stored", () => {
    const report = buildAsAtReport(asAt, rows, customers);
    expect(report.asOf).toBe(asAt.toISOString());
    expect(report.currentMonthLabel).toBe("Oct 2026");
    expect(report.monthLabels[0]).toBe("Sep 2026");
    expect(report.cheques).toEqual([]);
    expect(report.asAtChequesStored).toBe(false);
    expect(report.grandTotal).toMatchObject({ balanceDue: 215, pdqCheques: 0, totalDebts: 215 });
    const mars = report.byPrincipal.find((p) => p.principal === "Mars");
    expect(mars?.buckets).toMatchObject({ currentMonth: 100, over12: 10 });
    expect(mars?.buckets.monthsAgo[0]).toBe(40);
    expect(report.filters.asAt).toBe("2026-10-31");
  });

  it("narrows by principal but still offers every principal", () => {
    const report = buildAsAtReport(asAt, rows, customers, { principals: ["Mars"], from: null, to: null });
    expect(report.grandTotal.balanceDue).toBe(150);
    expect(report.availablePrincipals).toEqual(["EABL", "Mars"]);
  });

  it("agrees with the live builder when the stored buckets come from the same open items", () => {
    const items = [
      { customerCode: "C1", taxDate: day(2026, 10, 2), postingDate: day(2026, 10, 2), openBalance: 100 },
      { customerCode: "C1", taxDate: day(2026, 9, 12), postingDate: day(2026, 9, 12), openBalance: 40 },
      { customerCode: "C2", taxDate: day(2025, 1, 5), postingDate: day(2025, 1, 5), openBalance: 70 },
    ];
    const live = buildGlobalAgeingReport(asAt, items, customers, []);
    const stored = items.map((item) => ({ customerCode: item.customerCode, bucket: asAtBucketIndex(monthsBetween(asAt, item.taxDate)), amount: item.openBalance }));
    const asAtReport = buildAsAtReport(asAt, stored, customers);
    expect(asAtReport.byPrincipal.map((p) => [p.principal, p.balanceDue, p.buckets])).toEqual(live.byPrincipal.map((p) => [p.principal, p.balanceDue, p.buckets]));
  });

  describe("with the post-dated cheques held then", () => {
    const withCheques = [
      ...rows,
      { customerCode: "C1", bucket: AS_AT_CHEQUES, amount: 30 },
      { customerCode: "C2", bucket: AS_AT_CHEQUES, amount: 20 },
      { customerCode: "C3", bucket: AS_AT_CHEQUES, amount: 7 }, // holds only a cheque, no ledger balance
    ];
    const all = [...customers, { customerCode: "C3", customerName: "Cheque only", principal: "Mars", slpCode: null }];

    it("adds them to Total Debts and PDQ Cheques but not to Balance Due or the month buckets", () => {
      const report = buildAsAtReport(asAt, withCheques, all);
      expect(report.asAtChequesStored).toBe(true);
      expect(report.grandTotal).toMatchObject({ balanceDue: 215, pdqCheques: 57, totalDebts: 272 });
      const mars = report.byPrincipal.find((p) => p.principal === "Mars");
      expect(mars).toMatchObject({ balanceDue: 150, pdqCheques: 37, totalDebts: 187 });
      expect(mars?.buckets).toMatchObject({ currentMonth: 100, over12: 10 });
      const chequeOnly = report.byCustomer.find((c) => c.customerCode === "C3");
      expect(chequeOnly).toMatchObject({ balanceDue: 0, pdqCheques: 7, totalDebts: 7 });
      expect(report.cheques).toEqual([]);
    });

    it("narrows the cheques by principal too", () => {
      const report = buildAsAtReport(asAt, withCheques, all, { principals: ["EABL"], from: null, to: null });
      expect(report.grandTotal).toMatchObject({ balanceDue: 65, pdqCheques: 20, totalDebts: 85 });
    });

    it("counts a customer that holds only a cheque in the principal list and the customer count", () => {
      const onlyCheque = buildAsAtReport(asAt, [{ customerCode: "C3", bucket: AS_AT_CHEQUES, amount: 7 }], all);
      expect(onlyCheque.availablePrincipals).toEqual(["Mars"]);
      expect(toSummary(onlyCheque).customerCount).toBe(1);
      expect(onlyCheque.grandTotal.totalDebts).toBe(7);
    });

    it("keeps the live report's cheque flag on", () => {
      expect(buildGlobalAgeingReport(asAt, [], customers, []).asAtChequesStored).toBe(true);
    });
  });

  it("summarises the available month ends", () => {
    const summary = toSummary({ ...buildAsAtReport(asAt, rows, customers), asAtDates: ["2026-09-30", "2026-10-31"] });
    expect(summary.asAtDates).toEqual(["2026-09-30", "2026-10-31"]);
    expect(summary.customerCount).toBe(2);
  });
});

describe("as-at filter", () => {
  it("is read from the query, and wins over a period", () => {
    const { filters, error } = parseGlobalAgeingFilters(new URLSearchParams("asAt=2026-10-31&month=2026-03&principal=Mars"));
    expect(error).toBeNull();
    expect(filters.asAt?.toISOString().slice(0, 10)).toBe("2026-10-31");
    expect(filters.from).toBeNull();
    expect(filters.to).toBeNull();
    expect(filters.principals).toEqual(["Mars"]);
  });

  it("rejects a malformed date and leaves the default filter alone", () => {
    expect(parseGlobalAgeingFilters(new URLSearchParams("asAt=31/10/2026")).error).toMatch(/as-at date/);
    expect(parseGlobalAgeingFilters(new URLSearchParams("")).filters).toEqual({ principals: [], from: null, to: null });
  });

  it("describes itself for the cover sheet and file name", () => {
    expect(describeFilters({ principals: ["Mars"], from: null, to: null, asAt: day(2026, 10, 31) })).toEqual({ principals: "Mars", period: "As at 2026-10-31", slug: "mars-as-at-2026-10-31" });
  });
});
