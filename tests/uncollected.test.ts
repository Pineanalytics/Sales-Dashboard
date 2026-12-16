import { describe, expect, it } from "vitest";
import { ageBucket, summariseUncollected, toUncollectedLine, type UncollectedLineInput } from "@/lib/uncollected";

const input = (over: Partial<UncollectedLineInput>): UncollectedLineInput => ({
  docNum: "1",
  docDate: "2026-12-01",
  dueDate: null,
  cardCode: "C1",
  cardName: "Shop One",
  salesEmployee: "Rep A",
  principal: "Mars-Nairobi",
  share: 1,
  docTotal: 1000,
  uncollected: 1000,
  pdcPending: 0,
  ...over,
});

describe("ageBucket", () => {
  it("bands days since the invoice into 0–30, 31–60, 61–90 and over 90", () => {
    expect([0, 30, 31, 60, 61, 90, 91, 400].map(ageBucket)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});

describe("toUncollectedLine", () => {
  it("shares the invoice to the principal and ages it as at the as-at day", () => {
    const line = toUncollectedLine(input({ share: 0.25, docTotal: 1000, uncollected: 800, pdcPending: 40, docDate: "2026-11-01", dueDate: "2026-12-01" }), "2026-12-16");
    expect(line).toMatchObject({ invoiceAmount: 250, uncollected: 200, pdcNotYetDue: 10, sharePct: 25, daysOutstanding: 45, daysOverdue: 15, reportPrincipal: "Mars" });
  });

  it("is not overdue before its due date, and names a missing sales employee", () => {
    const line = toUncollectedLine(input({ dueDate: "2026-12-31", salesEmployee: "  " }), "2026-12-16");
    expect(line.daysOverdue).toBeNull();
    expect(line.salesEmployee).toBe("No sales employee");
  });
});

describe("summariseUncollected", () => {
  const asAt = "2026-12-16";
  const lines = [
    // One invoice shared across two Mars branches and Upfield.
    toUncollectedLine(input({ docNum: "10", principal: "Mars-Nairobi", share: 0.5, uncollected: 1000, docDate: "2026-12-10" }), asAt),
    toUncollectedLine(input({ docNum: "10", principal: "Mars-Mombasa", share: 0.3, uncollected: 1000, docDate: "2026-12-10" }), asAt),
    toUncollectedLine(input({ docNum: "10", principal: "Upfield-Nairobi", share: 0.2, uncollected: 1000, docDate: "2026-12-10" }), asAt),
    toUncollectedLine(input({ docNum: "11", cardCode: "C2", cardName: "Shop Two", salesEmployee: "Rep B", principal: "Upfield-Nairobi", uncollected: 600, docDate: "2026-08-01", dueDate: "2026-09-01" }), asAt),
  ];
  const s = summariseUncollected(lines);

  it("totals invoices, customers, ageing and overdue", () => {
    expect(s.total).toMatchObject({ invoices: 2, customers: 2, uncollected: 1600, overdue: 600, buckets: [1000, 0, 0, 600], oldestDays: 137 });
  });

  it("groups principals as the Sales Collection Report names them, largest first and ties by name", () => {
    expect(s.byPrincipal.map((g) => [g.name, g.uncollected, g.invoices])).toEqual([
      ["Mars", 800, 1],
      ["UPFIELD", 800, 2],
    ]);
  });

  it("groups by sales rep and by customer, and every grouping adds back to the total", () => {
    expect(s.bySalesRep.map((g) => [g.name, g.uncollected])).toEqual([["Rep A", 1000], ["Rep B", 600]]);
    expect(s.byCustomer[0]).toMatchObject({ name: "Shop One", code: "C1", uncollected: 1000 });
    for (const groups of [s.byPrincipal, s.bySalesRep, s.byCustomer]) {
      expect(groups.reduce((sum, g) => sum + g.uncollected, 0)).toBeCloseTo(s.total.uncollected, 2);
    }
  });
});
