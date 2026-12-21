import { describe, expect, it } from "vitest";
import { buildInvoicedVsActual, invoicedRow, type InvoicedGroup } from "@/lib/invoicedVsActual";

const group = (over: Partial<InvoicedGroup>): InvoicedGroup => ({
  month: "2026-11", principal: "Mars-Nairobi", docType: "INVOICE", lines: 10, missing: 0, lineTotal: 1000, vat: 160, salesAmount: 999, orderValue: 990, orderLines: 9, ...over,
});

describe("invoiced vs actual sales", () => {
  it("takes VAT, credit notes and the stock-value cap off what was invoiced to reach actual sales", () => {
    const row = invoicedRow("m", "Nov", [group({}), group({ docType: "CREDIT_NOTE", lineTotal: -100, vat: -16, salesAmount: -100, orderValue: 0, orderLines: 0 })]);
    expect(row).toMatchObject({ complete: true, invoicedNet: 1000, vat: 160, invoicedGross: 1160, creditNotes: -100, adjustments: -1, actualSales: 899, orderValue: 990 });
    expect(row.invoicedNet! + row.adjustments! + row.creditNotes).toBe(row.actualSales);
    expect(row).toMatchObject({ actualPctOfGross: 77.5, actualPctOfNet: 89.9, creditPctOfNet: 10 });
  });

  it("leaves the order value blank when no invoice line came from an order", () => {
    expect(invoicedRow("m", "Nov", [group({ orderLines: 0, orderValue: 0 })]).orderValue).toBeNull();
  });

  it("shows only actual sales for a month still waiting for its line totals, and keeps it out of the totals", () => {
    const result = buildInvoicedVsActual([
      group({ month: "2026-10", missing: 10, lineTotal: 0, vat: 160, salesAmount: 800 }),
      group({ month: "2026-11" }),
      group({ month: "2026-11", principal: "EABL-Nyeri", lineTotal: 3000, vat: 480, salesAmount: 2990 }),
    ]);
    expect(result.pendingMonths).toEqual(["2026-10"]);
    expect(result.months[0]).toMatchObject({ key: "2026-10", complete: false, invoicedGross: null, actualSales: 800 });
    expect(result.totals).toMatchObject({ invoicedNet: 4000, actualSales: 3989 });
    expect(result.principals.map((p) => p.label)).toEqual(["EABL-Nyeri", "Mars-Nairobi"]);
  });

  it("copes with nothing at all", () => {
    expect(buildInvoicedVsActual([]).totals).toMatchObject({ invoicedNet: 0, actualSales: 0, actualPctOfNet: null });
  });
});
