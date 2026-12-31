// Invoiced vs actual sales (Order vs Delivery): SAP invoice lines against the sales actually counted, by month and by principal.
// Sales activity only: the lines are product lines (SalesLine), so claims, rebates and other invoice lines with no item are not in it.
//
//   Invoiced incl. VAT  = Σ (line total + VAT) of invoice lines            Invoiced net = Σ line total of invoice lines
//   Credit notes        = Σ sales amount of credit-note lines (negative)
//   Other adjustments   = Σ (sales amount - line total) of invoice lines: the stock-value rule that caps a line at its stock value
//   Actual sales        = Invoiced net + Other adjustments + Credit notes = Σ sales amount of every line
//   Order value         = the sales orders behind the invoice lines, for the quantity invoiced; null when no line came from an order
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
}

export interface InvoicedVsActualRow {
  key: string;
  label: string;
  /** False for a month still waiting for its line totals: only actual sales are known. */
  complete: boolean;
  invoiceLines: number;
  orderValue: number | null;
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
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? round2((part / whole) * 100) : null);

export function invoicedRow(key: string, label: string, groups: InvoicedGroup[]): InvoicedVsActualRow {
  const invoices = groups.filter((g) => g.docType === "INVOICE");
  const notes = groups.filter((g) => g.docType === "CREDIT_NOTE");
  const sum = (list: InvoicedGroup[], pick: (g: InvoicedGroup) => number) => round2(list.reduce((s, g) => s + pick(g), 0));
  const creditNotes = sum(notes, (g) => g.salesAmount);
  const actualSales = sum(groups, (g) => g.salesAmount);
  const complete = groups.every((g) => g.missing === 0);
  if (!complete) {
    return { key, label, complete, invoiceLines: sum(invoices, (g) => g.lines), orderValue: null, invoicedGross: null, vat: null, invoicedNet: null, creditNotes, adjustments: null, actualSales, actualPctOfGross: null, actualPctOfNet: null, creditPctOfNet: null };
  }
  const invoicedNet = sum(invoices, (g) => g.lineTotal);
  const vat = sum(invoices, (g) => g.vat);
  const invoicedGross = round2(invoicedNet + vat);
  return {
    key,
    label,
    complete,
    invoiceLines: sum(invoices, (g) => g.lines),
    orderValue: invoices.some((g) => g.orderLines > 0) ? sum(invoices, (g) => g.orderValue) : null,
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
export function splitCounted(groups: InvoicedGroup[], dashboard: DashboardSales[], active: Set<string>): { counted: InvoicedGroup[]; leftOut: DashboardCheck["leftOut"] } {
  const onTable = new Set(dashboard.map((row) => `${row.month}|${row.principal}`));
  const isCounted = (g: InvoicedGroup) => active.has(g.principal) || onTable.has(`${g.month}|${g.principal}`);
  const left = new Map<string, number>();
  for (const g of groups) if (!isCounted(g)) left.set(g.principal, (left.get(g.principal) ?? 0) + g.salesAmount);
  const leftOut = [...left].map(([principal, sales]) => ({ principal, sales: round2(sales) })).filter((row) => row.sales !== 0).sort((a, b) => Math.abs(b.sales) - Math.abs(a.sales));
  return { counted: groups.filter(isCounted), leftOut };
}

export interface SalesVsActualLine {
  month: string;
  principal: string;
  row: InvoicedVsActualRow;
}

/** The lines of the Sales vs Actual Summary feed, by month, then the biggest principals first. */
export function salesVsActualLines(groups: InvoicedGroup[], detail: SalesVsActualDetail): SalesVsActualLine[] {
  const by = new Map<string, InvoicedGroup[]>();
  for (const g of groups) {
    const key = `${g.month}|${detail === "Month" ? "All" : g.principal}`;
    by.set(key, [...(by.get(key) ?? []), g]);
  }
  return [...by.entries()]
    .map(([key, list]) => ({ month: key.slice(0, 7), principal: key.slice(8), row: invoicedRow(key, key.slice(8), list) }))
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

/** The three views of the same lines. Totals and principals cover the months that are complete; months still pending are listed apart. */
export function buildInvoicedVsActual(groups: InvoicedGroup[]): InvoicedVsActual {
  const byMonth = new Map<string, InvoicedGroup[]>();
  for (const g of groups) byMonth.set(g.month, [...(byMonth.get(g.month) ?? []), g]);
  const monthKeys = [...byMonth.keys()].sort();
  const months = monthKeys.map((m) => invoicedRow(m, monthLabel(m), byMonth.get(m)!));
  const pendingMonths = months.filter((r) => !r.complete).map((r) => r.key);
  const counted = groups.filter((g) => !pendingMonths.includes(g.month));
  const byPrincipal = new Map<string, InvoicedGroup[]>();
  for (const g of counted) byPrincipal.set(g.principal, [...(byPrincipal.get(g.principal) ?? []), g]);
  const principals = [...byPrincipal.entries()]
    .map(([principal, list]) => invoicedRow(principal, principal, list))
    .sort((a, b) => (b.invoicedNet ?? 0) - (a.invoicedNet ?? 0) || a.label.localeCompare(b.label));
  return { totals: invoicedRow("all", "All", counted), months, principals, pendingMonths };
}
