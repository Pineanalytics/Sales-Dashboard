import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { DETAIL_ROW_LIMIT, describeSalesCollectionFilters, invoiceStatus, parseSalesCollectionFilters, pctOfSales, type CollectionFigures, type CollectionReportRow } from "@/lib/salesCollections";
import { loadSalesCollectionDetail, loadSalesCollectionSummary } from "@/lib/salesCollectionsReport";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import type { ExtractSheet } from "@/lib/brandCustomerExtract";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pct = (value: number, sales: number) => pctOfSales(value, sales) ?? "";

const PRINCIPAL_COLUMNS = [
  "Principal", "Invoices", "Customers", "Sales (Invoiced)",
  "Paid on Delivery", "Paid on Delivery %", "PDC Within 30 Days", "PDC Within 30 Days %", "PDC Over 30 Days", "PDC Over 30 Days %",
  "Collected Later", "Collected Later %", "Credit Notes", "Credit Notes %", "Journal Entries", "Journal Entries %", "Other Adjustments", "Other Adjustments %",
  "Uncollected", "Uncollected %", "Uncollected Invoices", "PDC Not Yet Due", "Total Debts", "Total Debts %",
  "Collected", "Collected %", "Unallocated Payments", "Unallocated Payments %", "Net Debts", "Net Debts %",
];

const REPORT_COLUMNS = ["Principal", "Total Debts", "Total Sales", "Debts % Of Sales", "POD", "POD %", "PDC 30 Days", "PDC 30 Days %", "Uncollected", "Uncollected %", "Unallocated", "Unallocated %"];

function reportCells(r: CollectionReportRow): (string | number)[] {
  return [r.principal, r.totalDebts, r.sales, pct(r.totalDebts, r.sales), r.paidOnDelivery, pct(r.paidOnDelivery, r.sales), r.pdcDue30, pct(r.pdcDue30, r.sales), r.uncollected, pct(r.uncollected, r.sales), r.unallocatedPayments, pct(r.unallocatedPayments, r.sales)];
}

function principalCells(label: string, f: CollectionFigures): (string | number)[] {
  return [
    label, f.invoices, f.customers, f.sales,
    f.paidOnDelivery, pct(f.paidOnDelivery, f.sales), f.pdcWithin30, pct(f.pdcWithin30, f.sales), f.pdcOver30, pct(f.pdcOver30, f.sales),
    f.collectedLater, pct(f.collectedLater, f.sales), f.creditNotes, pct(f.creditNotes, f.sales), f.journalEntries, pct(f.journalEntries, f.sales),
    f.otherAdjustments, pct(f.otherAdjustments, f.sales),
    f.uncollected, pct(f.uncollected, f.sales), f.uncollectedInvoices, f.pdcNotYetDue, f.totalDebts, pct(f.totalDebts, f.sales),
    f.collected, pct(f.collected, f.sales), f.unallocatedPayments, pct(f.unallocatedPayments, f.sales), f.netDebts, pct(f.netDebts, f.sales),
  ];
}

// The Sales Collection Excel report: Summary (filters, totals, definitions), By Principal (the screen's table), Invoices (each invoice
// per principal), Settlements (everything SAP matched to them, with how it is counted) and Unallocated Payments. Same filters as the screen.
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const { filters, error } = parseSalesCollectionFilters(request.nextUrl.searchParams, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });

  try {
    const [summary, detail] = await Promise.all([loadSalesCollectionSummary(filters), loadSalesCollectionDetail(filters)]);
    const described = describeSalesCollectionFilters(filters);
    const t = summary.total;
    const capNote = (label: string, cut: boolean) => (cut ? [[`${label} sheet`, `Shows the first ${DETAIL_ROW_LIMIT.toLocaleString("en-KE")} rows; the totals cover everything.`]] : []);

    const summarySheet: ExtractSheet = {
      name: "Summary",
      columns: ["Item", "Value"],
      rows: [
        ["Report", "Sales Collection"],
        ["Total Debts (Collection Report)", `Global Ageing total debts ${summary.report.debtsAsOf ? `as of ${summary.report.debtsAsOf.slice(0, 10)}` : "(not synced yet)"}, all invoice dates: ${Math.round(summary.report.total.totalDebts).toLocaleString("en-KE")}`],
        ["PDC 30 Days", `Post-dated cheques on the period's invoices dated after ${filters.asAt} and up to ${summary.rules.pdcWindowDays} days later`],
        ["Principals", described.principals],
        ["Invoice dates", described.period],
        ["Collections counted up to", described.asAt],
        ["Last SAP sync", summary.coverage.lastSyncedAt ? summary.coverage.lastSyncedAt.slice(0, 16).replace("T", " ") + " UTC" : "Never"],
        ...(summary.coverage.missingMonths.length > 0 ? [["Months not synced in full", summary.coverage.missingMonths.join(", ")]] : []),
        ["Invoices", t.invoices],
        ["Customers", t.customers],
        ["Sales (Invoiced)", t.sales],
        ["Paid on Delivery", t.paidOnDelivery],
        ["PDC Within 30 Days", t.pdcWithin30],
        ["PDC Over 30 Days", t.pdcOver30],
        ["Collected Later", t.collectedLater],
        ["Credit Notes", t.creditNotes],
        ["Journal Entries", t.journalEntries],
        ["Other Adjustments", t.otherAdjustments],
        ["Uncollected", t.uncollected],
        ["Uncollected Invoices", t.uncollectedInvoices],
        ["PDC Not Yet Due", t.pdcNotYetDue],
        ["PDC Due In 30 Days", t.pdcDue30],
        ["Total Debts", t.totalDebts],
        ["Collected", t.collected],
        ["Collected %", pct(t.collected, t.sales)],
        ["Unallocated Payments", t.unallocatedPayments],
        ["Net Debts", t.netDebts],
        ...capNote("Invoices", detail.truncated.invoices),
        ...capNote("Settlements", detail.truncated.settlements),
        ...capNote("Unallocated Payments", detail.truncated.unallocated),
        ["", ""],
        ["Definitions", ""],
        ["Sales (Invoiced)", "SAP A/R invoices (not cancelled) dated in the period, incl. VAT, shared across principals by the gross of their lines."],
        ["Settled", "What SAP matched to the invoice (its reconciliations up to the as-at date), whether a payment was applied directly or taken on account and matched later. Cancelled matchings net out."],
        ["Paid on Delivery", `Payments received within ${summary.rules.onDeliveryDays} day(s) of the invoice date (by the day received, not the day matched), except post-dated cheques.`],
        ["PDC Within 30 Days", `Post-dated cheques matched to the invoice and dated within ${summary.rules.pdcWindowDays} days of the invoice date. Post-dated = cheque dated after the day it was received.`],
        ["PDC Over 30 Days", `Post-dated cheques dated more than ${summary.rules.pdcWindowDays} days after the invoice date.`],
        ["Collected Later", "Other payments matched to the invoice, received later, except post-dated cheques."],
        ["Credit Notes", "Credit notes matched to the invoice."],
        ["Journal Entries", "Journal entries matched to the invoice (see their memo on the Settlements sheet)."],
        ["Other Adjustments", "Anything else matched to the invoice, plus any gap between what SAP marks paid and its reconciliations."],
        ["Uncollected", "Sales minus everything above."],
        ["PDC Not Yet Due", "Post-dated cheques dated after the as-at date: held, not yet money."],
        ["Total Debts", "Uncollected + PDC Not Yet Due."],
        ["Collected", "Sales - Credit Notes - Journal Entries - Other Adjustments - Total Debts: the payments that are money."],
        ["Unallocated Payments", "Payments dated in the period that SAP still shows as not applied to any invoice (today), shared across the customer's principals by what it was invoiced."],
        ["Net Debts", "Total Debts - Unallocated Payments."],
        ["%", "Every % is of Sales (Invoiced)."],
      ],
    };

    const reportSheet: ExtractSheet = {
      name: "Collection Report",
      columns: REPORT_COLUMNS,
      rows: [...summary.report.rows.map(reportCells), reportCells(summary.report.total)],
    };

    const principalSheet: ExtractSheet = {
      name: "By Principal",
      columns: PRINCIPAL_COLUMNS,
      rows: [...summary.byPrincipal.map((row) => principalCells(row.principal, row)), principalCells("Total", t)],
    };

    const invoiceSheet: ExtractSheet = {
      name: "Invoices",
      columns: ["Invoice No", "Invoice Date", "Due Date", "BP Code", "Customer", "Sales Employee", "Principal", "Principal Share %", "Invoice Amount", "Paid on Delivery", "PDC Within 30 Days", "PDC Over 30 Days", "Collected Later", "Credit Notes", "Journal Entries", "Other Adjustments", "Uncollected", "PDC Not Yet Due", "Total Debts", "Status", "Days Outstanding"],
      rows: detail.invoices.map((r) => [r.docNum, r.docDate, r.dueDate ?? "", r.cardCode, r.cardName, r.salesEmployee, r.principal, r.sharePct, r.sales, r.paidOnDelivery, r.pdcWithin30, r.pdcOver30, r.collectedLater, r.creditNotes, r.journalEntries, r.otherAdjustments, r.uncollected, r.pdcNotYetDue, Math.round((r.uncollected + r.pdcNotYetDue) * 100) / 100, invoiceStatus(r.sales, r.uncollected, r.pdcNotYetDue), r.daysOutstanding ?? ""]),
    };

    const settlementSheet: ExtractSheet = {
      name: "Settlements",
      columns: ["Invoice No", "Invoice Date", "BP Code", "Customer", "Principals", "Settled By", "Reference", "Paid By", "Received On", "Payment Date", "Reconciliation No", "Matched On", "Settled Amount", "Post-dated Amount", "Cheque Date", "Memo", "Counted As"],
      rows: detail.settlements.map((r) => [r.docNum, r.invoiceDate, r.cardCode, r.cardName, r.principals, r.kind, r.reference, r.means, r.receivedOn ?? "", r.paymentDate ?? "", r.reconNum, r.reconciledOn, r.amount, r.postDated, r.chequeDueOn ?? "", r.memo, r.treatedAs]),
    };

    const unallocatedSheet: ExtractSheet = {
      name: "Unallocated Payments",
      columns: ["BP Code", "Customer", "Payment Ref", "Payment Date", "Principal", "Principal Share %", "Payment Amount", "Principal Amount"],
      rows: detail.unallocated.map((r) => [r.cardCode, r.cardName, r.paymentRef, r.paymentDate, r.principal, r.sharePct, r.amount, r.principalAmount]),
    };

    const buffer = extractToXlsxBuffer([summarySheet, reportSheet, principalSheet, invoiceSheet, settlementSheet, unallocatedSheet]);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="sales-collection-${described.slug}.xlsx"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("Failed to build the Sales Collection report", err);
    return NextResponse.json({ error: "Failed to build the Sales Collection report." }, { status: 500 });
  }
}
