// Invoiced vs actual sales (Order vs Delivery): SAP invoice lines against the sales actually counted, by month and by principal.
// Sales activity only: the lines are product lines (SalesLine), so claims, rebates and other invoice lines with no item are not in it.
//
//   Invoiced incl. VAT  = Σ (line total + VAT) of invoice lines            Invoiced net = Σ line total of invoice lines
//   Credit notes        = Σ sales amount of credit-note lines (negative)
//   Other adjustments   = Σ (sales amount - line total) of invoice lines: the stock-value rule that caps a line at its stock value
//   Actual sales        = Invoiced net + Other adjustments + Credit notes = Σ sales amount of every line
//   Order value         = the sales orders behind the invoice lines, for the quantity invoiced; null when no line came from an order
// A month read before line totals were kept (lineTotal null) cannot show the invoiced side, so it is reported as pending.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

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

/** The lines from `from` (first day) up to but not including `toExclusive`, grouped by month, principal and document type. */
export async function loadInvoicedGroups(from: Date, toExclusive: Date, inScope: (principal: string) => boolean): Promise<InvoicedGroup[]> {
  const rows = await prisma.$queryRaw<
    { month: string; principal: string; docType: string; lines: number; missing: number; lineTotal: number; vat: number; salesAmount: number; orderValue: number; orderLines: number }[]
  >(Prisma.sql`
    SELECT to_char("docDate", 'YYYY-MM') AS month, principal, "docType",
      COUNT(*)::int AS lines,
      COUNT(*) FILTER (WHERE "lineTotal" IS NULL)::int AS missing,
      COALESCE(SUM("lineTotal"), 0)::float8 AS "lineTotal",
      COALESCE(SUM("vatAmount"), 0)::float8 AS vat,
      COALESCE(SUM("salesAmount"), 0)::float8 AS "salesAmount",
      COALESCE(SUM("orderValue"), 0)::float8 AS "orderValue",
      COUNT("orderValue")::int AS "orderLines"
    FROM "SalesLine"
    WHERE "docDate" >= ${from} AND "docDate" < ${toExclusive}
    GROUP BY 1, 2, 3
  `);
  return rows.filter((r) => inScope(r.principal)).map((r) => ({ ...r, docType: r.docType === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE" }));
}
