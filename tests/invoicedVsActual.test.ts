import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DashboardNote } from "@/components/orderDelivery/InvoicedVsActualView";
import { buildInvoicedVsActual, invoicedRow, SALES_VS_ACTUAL_BUILDERS, salesVsActualLines, splitCounted, type InvoicedGroup, type OpenOrder } from "@/lib/invoicedVsActual";
import { SALES_VS_ACTUAL_COLUMNS, SALES_VS_ACTUAL_FEED } from "@/lib/invoicedVsActualFeed";
import { powerQueryScript } from "@/lib/dataFeedScript";
import { toCsv } from "@/lib/repUniverse/build";
import { OPEN_ORDERS_SQL, toOpenOrderRow } from "../scripts/db-bridge/sales-lines/openOrders";

const group = (over: Partial<InvoicedGroup>): InvoicedGroup => ({
  month: "2026-11", principal: "Mars-Nairobi", docType: "INVOICE", lines: 10, missing: 0, lineTotal: 1000, vat: 160, salesAmount: 999, orderValue: 990, orderLines: 9, fromOrders: 900, ...over,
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

describe("against the Executive dashboard", () => {
  it("leaves out, and names, a principal the dashboard does not count that month", () => {
    const { counted, leftOut } = splitCounted(
      [group({}), group({ principal: "Jumra-Nairobi", salesAmount: 30 }), group({ month: "2026-01", principal: "Promasidor-Nairobi" }), group({ principal: "Promasidor-Nairobi", salesAmount: 7 })],
      [{ month: "2026-01", principal: "Promasidor-Nairobi", sales: 999 }],
      new Set(["Mars-Nairobi"])
    );
    expect(counted.map((g) => `${g.month} ${g.principal}`)).toEqual(["2026-11 Mars-Nairobi", "2026-01 Promasidor-Nairobi"]);
    expect(leftOut).toEqual([{ principal: "Jumra-Nairobi", sales: 30 }, { principal: "Promasidor-Nairobi", sales: 7 }]);
  });

  it("says whether the two agree", () => {
    const note = (difference: number) => renderToStaticMarkup(createElement(DashboardNote, { check: { sales: 5_000_000, difference, readAt: "2026-12-31T12:00:00Z", leftOut: [] } }));
    expect(note(12)).toContain("agree with the Executive dashboard");
    expect(note(400_000)).toContain("more than here");
  });
});

describe("the Sales vs Actual Summary report", () => {
  const groups = [group({}), group({ docType: "CREDIT_NOTE", lineTotal: -100, vat: -16, salesAmount: -100, orderValue: 0, orderLines: 0 }), group({ principal: "EABL-Nyeri", lineTotal: 3000, vat: 480, salesAmount: 2990 }), group({ month: "2026-10", missing: 10 })];

  it("gives a line per month and principal that adds up to the page's months", () => {
    const lines = salesVsActualLines(groups, "Principal");
    expect(lines.map((l) => [l.month, l.principal, l.row.actualSales])).toEqual([["2026-10", "Mars-Nairobi", 999], ["2026-11", "EABL-Nyeri", 2990], ["2026-11", "Mars-Nairobi", 899]]);
    const page = buildInvoicedVsActual(groups).months.find((m) => m.key === "2026-11")!;
    expect(salesVsActualLines(groups, "Month").find((l) => l.month === "2026-11")!.row).toMatchObject({ actualSales: page.actualSales, invoicedGross: page.invoicedGross });
  });

  it("fills every column, and says when invoiced amounts are missing", () => {
    expect(Object.keys(SALES_VS_ACTUAL_BUILDERS)).toEqual(SALES_VS_ACTUAL_COLUMNS);
    const [header, first, second] = toCsv(salesVsActualLines(groups, "Principal"), SALES_VS_ACTUAL_COLUMNS, SALES_VS_ACTUAL_BUILDERS).split("\r\n");
    expect(header.split(",")).toHaveLength(SALES_VS_ACTUAL_COLUMNS.length);
    expect(first).toContain("Invoiced amounts not loaded yet");
    expect(second).toContain("2026-11-01,EABL-Nyeri,EABL,");
  });

  it("makes a script with the choice of lines", () => {
    const script = powerQueryScript({ baseUrl: "https://example.test", feed: SALES_VS_ACTUAL_FEED, key: "k" });
    expect(script).toContain('Detail = "Principal"');
    expect(script).toContain("api/feeds/sales-vs-actual");
    expect(script).toContain('{"Actual Sales", type number}');
  });
});

describe("orders not yet converted", () => {
  const order = (over: Partial<OpenOrder>): OpenOrder => ({ month: "2026-11", principal: "Mars-Nairobi", docEntry: 1, docNum: "11", date: "2026-11-05", customer: "Shop", rep: "Rep", value: 100, ...over });
  const orders = [order({}), order({ principal: "EABL-Nyeri", value: 50 }), order({ docEntry: 2, docNum: "12", principal: "Bic-Nairobi", value: 400 }), order({ docEntry: 3, month: "2026-10", value: 7 })];

  it("splits invoiced net by whether it came from an order, and keeps open orders out of sales", () => {
    const row = invoicedRow("m", "Nov", [group({})], [order({})]);
    expect(row).toMatchObject({ invoicedFromOrders: 900, invoicedWithoutOrder: 100, openOrders: 100, openOrderCount: 1, actualSales: 999 });
  });

  it("counts an order once, and shows a principal with orders and no invoice", () => {
    const page = buildInvoicedVsActual([group({}), group({ month: "2026-10", missing: 1 })], orders);
    expect(page.months.map((m) => [m.key, m.openOrders, m.openOrderCount])).toEqual([["2026-10", 7, 1], ["2026-11", 550, 2]]);
    expect(page.totals).toMatchObject({ openOrders: 550, openOrderCount: 2 });
    expect(page.principals.find((p) => p.key === "Bic-Nairobi")).toMatchObject({ openOrders: 400, invoicedNet: 0, actualSales: 0 });
    expect(page.biggestOrders.map((o) => [o.docNum, o.principal, o.value])).toEqual([["12", "Bic-Nairobi", 400], ["11", "Mars-Nairobi, EABL-Nyeri", 150]]);
  });

  it("does not call a month that is not loaded nothing invoiced", () => {
    const lines = salesVsActualLines([group({ month: "2026-10", missing: 1 })], "Principal", [order({ month: "2026-10", principal: "Bic-Nairobi" })]);
    expect(lines.find((l) => l.principal === "Bic-Nairobi")!.row).toMatchObject({ complete: false, invoicedNet: null, openOrders: 100 });
  });

  it("values only the part of a line not invoiced yet", () => {
    const line = { docEntry: 1, lineNum: 0, docNum: 9, docDate: new Date("2026-12-01T00:00:00Z"), ref: " oi-1 ", cardCode: "C", customerName: " Shop ", salesEmployee: null, itemCode: "M1", itemName: null, whsCode: "01", quantity: 10, openQty: 4, lineTotal: 1000 };
    expect(toOpenOrderRow(line, () => "Mars-Nairobi")).toMatchObject({ ref: "OI-1", customerName: "Shop", salesEmployee: "(Unassigned)", openValue: 400, principal: "Mars-Nairobi", docDate: "2026-12-01" });
    expect(OPEN_ORDERS_SQL).toContain("T0.CANCELED = 'N'");
    expect(OPEN_ORDERS_SQL).not.toMatch(/\b(INSERT|UPDATE|DELETE|EXEC)\b/i);
  });
});
