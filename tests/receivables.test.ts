import { describe, expect, it } from "vitest";
import { ageBucket, summarizeDebtors } from "@/lib/receivables";
import { buildGlobalAgeingReport, toSummary } from "@/lib/globalAgeing";

const asOf = new Date("2026-09-02T12:00:00.000Z");

describe("summarizeDebtors", () => {
  const items = [
    { customerCode: "A", openBalance: 100 },
    { customerCode: "B", openBalance: 50 },
    { customerCode: "B", openBalance: -50 }, // nets to nothing
    { customerCode: "C", openBalance: -20 }, // in credit: still a balance
  ];
  const cheques = [{ customerCode: "D", amount: 70 }, { customerCode: "A", amount: 30 }];
  const totals = ["A", "B", "C"].map((customerCode) => ({ customerCode, total: items.filter((i) => i.customerCode === customerCode).reduce((sum, i) => sum + i.openBalance, 0) }));

  it("counts only customers with a balance or a cheque held", () => {
    expect(summarizeDebtors(totals, cheques)).toEqual({ customersWithBalance: 3, pdqCheques: 100, pdqChequeCount: 2 });
  });

  it("agrees with the Global Ageing report on the same ledger", () => {
    const report = toSummary(
      buildGlobalAgeingReport(
        asOf,
        items.map((i) => ({ ...i, taxDate: asOf, postingDate: asOf })),
        [],
        cheques.map((c, n) => ({ ...c, paymentNo: n, chequeNumber: null, bankCode: null, dueDate: asOf }))
      )
    );
    const mine = summarizeDebtors(totals, cheques);
    expect(mine.customersWithBalance).toBe(report.customerCount);
    expect(mine.pdqCheques).toBe(report.grandTotal.pdqCheques);
    expect(mine.pdqChequeCount).toBe(report.chequeCount);
  });
});

describe("ageBucket", () => {
  it("keeps items due today or in the future current", () => {
    expect(ageBucket(new Date("2026-09-02T00:00:00.000Z"), asOf)).toBe("Current");
    expect(ageBucket(new Date("2026-09-03T00:00:00.000Z"), asOf)).toBe("Current");
  });

  it("uses inclusive due-date ageing boundaries", () => {
    expect(ageBucket(new Date("2026-09-01T00:00:00.000Z"), asOf)).toBe("1–30 days");
    expect(ageBucket(new Date("2026-08-03T00:00:00.000Z"), asOf)).toBe("1–30 days");
    expect(ageBucket(new Date("2026-08-02T00:00:00.000Z"), asOf)).toBe("31–60 days");
    expect(ageBucket(new Date("2026-07-04T00:00:00.000Z"), asOf)).toBe("31–60 days");
    expect(ageBucket(new Date("2026-07-03T00:00:00.000Z"), asOf)).toBe("61–90 days");
    expect(ageBucket(new Date("2026-06-04T00:00:00.000Z"), asOf)).toBe("61–90 days");
    expect(ageBucket(new Date("2026-06-03T00:00:00.000Z"), asOf)).toBe("Over 90 days");
  });
});
