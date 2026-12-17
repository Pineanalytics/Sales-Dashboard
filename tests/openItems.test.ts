import { describe, expect, it } from "vitest";
import { summariseOpenItems, toOpenItemLine, type OpenItemInput } from "@/lib/openItems";

const today = "2026-12-17";
const row = (over: Partial<OpenItemInput>): OpenItemInput => ({
  customerCode: "C1", customerName: "Shop One", principal: "MARS", documentRef: "INV 1", transactionType: 13, postingDate: "2026-11-17", dueDate: "2026-12-01", openBalance: 1000,
  ...over,
});

describe("toOpenItemLine", () => {
  it("keeps open invoices and unallocated payments, as positive amounts, and drops every other kind of line", () => {
    expect(toOpenItemLine(row({}), today)).toMatchObject({ kind: "Open invoice", amount: 1000, daysOpen: 30, daysOverdue: 16 });
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: -400, documentRef: "RCT 9" }), today)).toMatchObject({ kind: "Unallocated payment", amount: 400, daysOverdue: null });
    expect(toOpenItemLine(row({ transactionType: 14, openBalance: -50 }), today)).toBeNull(); // credit note
    expect(toOpenItemLine(row({ transactionType: 30, openBalance: 50 }), today)).toBeNull(); // journal entry
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: 20 }), today)).toBeNull(); // a payment with a debit balance is not unallocated money
    expect(toOpenItemLine(row({ dueDate: "2026-12-30" }), today)!.daysOverdue).toBeNull();
    expect(toOpenItemLine(row({ principal: null, customerName: null }), today)).toMatchObject({ principal: "Unclassified", customerName: "C1" });
  });
});

describe("summariseOpenItems", () => {
  const lines = [
    row({}),
    row({ documentRef: "INV 2", openBalance: 500 }),
    row({ transactionType: 24, openBalance: -900, postingDate: "2026-12-07" }),
    row({ customerCode: "C2", customerName: "Shop Two", transactionType: 24, openBalance: -300 }),
    row({ customerCode: "C3", customerName: "Shop Three", principal: "EABL", openBalance: 2000 }),
  ].map((r) => toOpenItemLine(r, today)!);
  const s = summariseOpenItems(lines);

  it("works out per customer what can be allocated now: the lesser of open invoices and unallocated payments", () => {
    expect(s.byCustomer.map((c) => [c.code, c.openInvoices, c.unallocated, c.allocatable, c.net])).toEqual([
      ["C1", 1500, 900, 900, 600],
      ["C2", 0, 300, 0, -300],
      ["C3", 2000, 0, 0, 2000],
    ]);
  });

  it("adds customers up per principal and in total, counting allocatable per customer", () => {
    expect(s.totals).toMatchObject({ openInvoices: 3500, openInvoiceCount: 3, unallocated: 1200, unallocatedCount: 2, allocatable: 900, net: 2300, customers: 3, customersWithBoth: 1 });
    expect(s.byPrincipal.map((p) => [p.name, p.openInvoices, p.unallocated, p.allocatable, p.customers])).toEqual([
      ["MARS", 1500, 1200, 900, 2],
      ["EABL", 2000, 0, 0, 1],
    ]);
  });
});
