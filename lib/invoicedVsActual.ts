// Invoiced vs actual sales (Order vs Delivery): SAP invoice lines against the sales actually counted, by month and by principal.
// Sales activity only: the lines are product lines (SalesLine), so claims, rebates and other invoice lines with no item are not in it.
//
//   Invoiced incl. VAT  = Σ (line total + VAT) of invoice lines            Invoiced net = Σ line total of invoice lines
//   Credit notes        = Σ sales amount of credit-note lines (negative)
//   Other adjustments   = Σ (sales amount - line total) of invoice lines: the stock-value rule that caps a line at its stock value
//   Actual sales        = Invoiced net + Other adjustments + Credit notes = Σ sales amount of every line
//   Order value         = the sales orders behind the invoice lines, for the quantity invoiced; null when no line came from an order
//   From / without order = invoiced net split by whether SAP links the line to a sales order: van and counter sales have none
//   Orders not converted = the part of SAP sales orders still open, by the month of the order (OpenOrderLine): not in any figure above
// A month read before line totals were kept (lineTotal null) cannot show the invoiced side, so it is reported as pending.
// Sales under a principal the dashboard does not count that month are left out and named, so actual sales is the Executive dashboard's figure.
// Pure: lib/invoicedVsActualLoad.ts reads the lines.
import type { SalesVsActualDetail } from "@/lib/invoicedVsActualFeed";
import type { Cell } from "@/lib/repUniverse/build";

export interface InvoicedGroup {
  month: string; // YYYY-MM
  principal: string;
  docType: "INVOICE" | "CREDIT_NOTE";
  lines: number;
  /** Lines of this group whose line total was not stored yet. */
  missing: number;
  lineTotal: number;
  vat: number;
  salesAmount: number;
  orderValue: number;
  orderLines: number;
  /** The line total of the lines that came from an order. */
  fromOrders: number;
}

/** What is still open of one SAP sales order, for one principal. */
export interface OpenOrder {
  month: string; // YYYY-MM of the order
  principal: string;
  docEntry: number;
  docNum: string;
  date: string;
  customer: string;
  rep: string;
  value: number;
}

export interface InvoicedVsActualRow {
  key: string;
  label: string;
  /** False for a month still waiting for its line totals: only actual sales are known. */
  complete: boolean;
  invoiceLines: number;
  orderValue: number | null;
  invoicedFromOrders: number | null;
  invoicedWithoutOrder: number | null;
  openOrders: number;
  openOrderCount: number;
  invoicedGross: number | null;
  vat: number | null;
  invoicedNet: number | null;
  creditNotes: number;
  adjustments: number | null;
  actualSales: number;
  /** Actual sales as a share of what was invoiced, including VAT and net of it; credit notes as a share of invoiced net. */
  actualPctOfGross: number | null;
  actualPctOfNet: number | null;
  creditPctOfNet: number | null;
}

export interface InvoicedVsActual {
  totals: InvoicedVsActualRow;
  months: InvoicedVsActualRow[];
  principals: InvoicedVsActualRow[];
  /** Months (YYYY-MM) without line totals yet. */
  pendingMonths: string[];
  /** The biggest orders not yet converted. */
  biggestOrders: OpenOrder[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? round2((part / whole) * 100) : null);

export function invoicedRow(key: string, label: string, groups: InvoicedGroup[], orders: OpenOrder[] = []): InvoicedVsActualRow {
  const open = { openOrders: round2(orders.reduce((s, o) => s + o.value, 0)), openOrderCount: new Set(orders.map((o) => o.docEntry)).size };
  const invoices = groups.filter((g) => g.docType === "INVOICE");
  const notes = groups.filter((g) => g.docType === "CREDIT_NOTE");
  const sum = (list: InvoicedGroup[], pick: (g: InvoicedGroup) => number) => round2(list.reduce((s, g) => s + pick(g), 0));
  const creditNotes = sum(notes, (g) => g.salesAmount);
  const actualSales = sum(groups, (g) => g.salesAmount);
  const complete = groups.every((g) => g.missing === 0);
  if (!complete) {
    return { key, label, complete, invoiceLines: sum(invoices, (g) => g.lines), orderValue: null, invoicedFromOrders: null, invoicedWithoutOrder: null, ...open, invoicedGross: null, vat: null, invoicedNet: null, creditNotes, adjustments: null, actualSales, actualPctOfGross: null, actualPctOfNet: null, creditPctOfNet: null };
  }
  const invoicedNet = sum(invoices, (g) => g.lineTotal);
  const vat = sum(invoices, (g) => g.vat);
  const invoicedGross = round2(invoicedNet + vat);
  const invoicedFromOrders = sum(invoices, (g) => g.fromOrders);
  return {
    key,
    label,
    complete,
    invoiceLines: sum(invoices, (g) => g.lines),
    orderValue: invoices.some((g) => g.orderLines > 0) ? sum(invoices, (g) => g.orderValue) : null,
    invoicedFromOrders,
    invoicedWithoutOrder: round2(invoicedNet - invoicedFromOrders),
    ...open,
    invoicedGross,
    vat,
    invoicedNet,
    creditNotes,
    adjustments: sum(invoices, (g) => g.salesAmount - g.lineTotal),
    actualSales,
    actualPctOfGross: pct(actualSales, invoicedGross),
    actualPctOfNet: pct(actualSales, invoicedNet),
    creditPctOfNet: invoicedNet > 0 ? pct(-creditNotes, invoicedNet) : null,
  };
}

const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-KE", { month: "short", year: "numeric", timeZone: "UTC" });

export interface DashboardSales {
  month: string; // YYYY-MM
  principal: string;
  sales: number;
}

/** How the months' actual sales stand against the main sales table, which the Executive dashboard shows. */
export interface DashboardCheck {
  sales: number;
  /** The dashboard less the actual sales here: what was invoiced since the lines were read. */
  difference: number;
  /** When the lines were last checked against SAP. */
  readAt: string | null;
  /** Sales left out, by principal. */
  leftOut: { principal: string; sales: number }[];
}

/** Splits the lines into those the dashboard counts and those it does not. A principal counts in a month when it is on the main table then, or is Active. */
export function splitCounted(groups: InvoicedGroup[], dashboard: DashboardSales[], active: Set<string>, orders: OpenOrder[] = []): { counted: InvoicedGroup[]; orders: OpenOrder[]; leftOut: DashboardCheck["leftOut"] } {
  const onTable = new Set(dashboard.map((row) => `${row.month}|${row.principal}`));
  const isCounted = (g: { month: string; principal: string }) => active.has(g.principal) || onTable.has(`${g.month}|${g.principal}`);
  const left = new Map<string, number>();
  for (const g of groups) if (!isCounted(g)) left.set(g.principal, (left.get(g.principal) ?? 0) + g.salesAmount);
  const leftOut = [...left].map(([principal, sales]) => ({ principal, sales: round2(sales) })).filter((row) => row.sales !== 0).sort((a, b) => Math.abs(b.sales) - Math.abs(a.sales));
  return { counted: groups.filter(isCounted), orders: orders.filter(isCounted), leftOut };
}

export interface SalesVsActualLine {
  month: string;
  principal: string;
  row: InvoicedVsActualRow;
}

/** Sorts the lines and the open orders into the same rows. A row can have only one of them: an order placed and nothing invoiced yet. */
function rowsBy(groups: InvoicedGroup[], orders: OpenOrder[], keyOf: (of: { month: string; principal: string }) => string): [string, InvoicedGroup[], OpenOrder[]][] {
  const by = new Map<string, [InvoicedGroup[], OpenOrder[]]>();
  const at = (key: string) => {
    const held = by.get(key) ?? [[], []];
    by.set(key, held);
    return held;
  };
  for (const g of groups) at(keyOf(g))[0].push(g);
  for (const o of orders) at(keyOf(o))[1].push(o);
  return [...by].map(([key, [lines, open]]) => [key, lines, open]);
}

/** The lines of the Sales vs Actual Summary feed, by month, then the biggest principals first. */
export function salesVsActualLines(groups: InvoicedGroup[], detail: SalesVsActualDetail, orders: OpenOrder[] = []): SalesVsActualLine[] {
  const pendingMonths = new Set(groups.filter((g) => g.missing > 0).map((g) => g.month));
  return rowsBy(groups, orders, (of) => `${of.month}|${detail === "Month" ? "All" : of.principal}`)
    .map(([key, lines, open]) => {
      const row = invoicedRow(key, key.slice(8), lines, open);
      // Only an order that month, and the month itself is not loaded: nothing invoiced is not known.
      const known = lines.length > 0 || !pendingMonths.has(key.slice(0, 7));
      return { month: key.slice(0, 7), principal: key.slice(8), row: known ? row : { ...row, complete: false, invoicedFromOrders: null, invoicedWithoutOrder: null, invoicedGross: null, vat: null, invoicedNet: null, adjustments: null } };
    })
    .sort((a, b) => a.month.localeCompare(b.month) || b.row.actualSales - a.row.actualSales || a.principal.localeCompare(b.principal));
}

const pending = "Invoiced amounts not loaded yet";
export const rowStatus = (row: InvoicedVsActualRow): string => (row.complete ? "" : pending);

export const SALES_VS_ACTUAL_BUILDERS: Record<string, (line: SalesVsActualLine) => Cell> = {
  Month: (l) => monthLabel(l.month),
  "Month Start": (l) => `${l.month}-01`,
  Principal: (l) => l.principal,
  "Principal Brand": (l) => (l.principal === "All" ? "All" : l.principal.split("-")[0]),
  "Order Value": (l) => l.row.orderValue,
  "Invoiced From Orders": (l) => l.row.invoicedFromOrders,
  "Invoiced Without Order": (l) => l.row.invoicedWithoutOrder,
  "Orders Not Converted": (l) => l.row.openOrders,
  "Orders Not Converted (Count)": (l) => l.row.openOrderCount,
  "Invoiced incl VAT": (l) => l.row.invoicedGross,
  VAT: (l) => l.row.vat,
  "Invoiced Net": (l) => l.row.invoicedNet,
  "Credit Notes": (l) => l.row.creditNotes,
  "Other Adjustments": (l) => l.row.adjustments,
  "Actual Sales": (l) => l.row.actualSales,
  "Actual % of Invoiced incl VAT": (l) => l.row.actualPctOfGross,
  "Actual % of Invoiced Net": (l) => l.row.actualPctOfNet,
  "Credit Notes % of Invoiced Net": (l) => l.row.creditPctOfNet,
  Status: (l) => rowStatus(l.row),
};

const BIGGEST_ORDERS = 50;

/** One row an order, biggest first; an order for several principals names them all. */
export function openByOrder(orders: OpenOrder[]): OpenOrder[] {
  const by = new Map<number, OpenOrder>();
  for (const o of orders) {
    const held = by.get(o.docEntry);
    by.set(o.docEntry, held ? { ...held, principal: `${held.principal}, ${o.principal}`, value: round2(held.value + o.value) } : { ...o, value: round2(o.value) });
  }
  return [...by.values()].sort((a, b) => b.value - a.value);
}

/** The three views of the same lines. Totals and principals cover the months that are complete; months still pending are listed apart. */
export function buildInvoicedVsActual(groups: InvoicedGroup[], orders: OpenOrder[] = []): InvoicedVsActual {
  const months = rowsBy(groups, orders, (of) => of.month)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, lines, open]) => invoicedRow(month, monthLabel(month), lines, open));
  const pendingMonths = months.filter((r) => !r.complete).map((r) => r.key);
  const counted = groups.filter((g) => !pendingMonths.includes(g.month));
  const openCounted = orders.filter((o) => !pendingMonths.includes(o.month));
  const principals = rowsBy(counted, openCounted, (of) => of.principal)
    .map(([principal, lines, open]) => invoicedRow(principal, principal, lines, open))
    .sort((a, b) => (b.invoicedNet ?? 0) - (a.invoicedNet ?? 0) || a.label.localeCompare(b.label));
  const biggestOrders = openByOrder(openCounted).slice(0, BIGGEST_ORDERS);
  return { totals: invoicedRow("all", "All", counted, openCounted), months, principals, pendingMonths, biggestOrders };
}
