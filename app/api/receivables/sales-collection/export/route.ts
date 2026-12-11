import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { DETAIL_ROW_LIMIT, describeSalesCollectionFilters, invoiceStatus, parseSalesCollectionFilters, pctOfSales, type CollectionFigures } from "@/lib/salesCollections";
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
  "Collected Later", "Collected Later %", "Credit Notes & Adjustments", "Credit Notes & Adjustments %",
  "Uncollected", "Uncollected %", "Uncollected Invoices", "PDC Not Yet Due", "Total Debts", "Total Debts %",
  "Collected", "Collected %", "Unallocated Payments", "Unallocated Payments %", "Net Debts", "Net Debts %",
];

function principalCells(label: string, f: CollectionFigures): (string | number)[] {
  return [
    label, f.invoices, f.customers, f.sales,
    f.paidOnDelivery, pct(f.paidOnDelivery, f.sales), f.pdcWithin30, pct(f.pdcWithin30, f.sales), f.pdcOver30, pct(f.pdcOver30, f.sales),
    f.collectedLater, pct(f.collectedLater, f.sales), f.creditsAndAdjustments, pct(f.creditsAndAdjustments, f.sales),
    f.uncollected, pct(f.uncollected, f.sales), f.uncollectedInvoices, f.pdcNotYetDue, f.totalDebts, pct(f.totalDebts, f.sales),
    f.collected, pct(f.collected, f.sales), f.unallocatedPayments, pct(f.unallocatedPayments, f.sales), f.netDebts, pct(f.netDebts, f.sales),
  ];
}

// The Sales Collection Excel report: Summary (filters, totals, definitions), By Principal (the screen's table), Invoices (each invoice
// per principal), Payments (every payment applied to them, with how it is counted) and Unallocated Payments. Same filters as the screen.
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
        ["Credit Notes & Adjustments", t.creditsAndAdjustments],
        ["Uncollected", t.uncollected],
        ["Uncollected Invoices", t.uncollectedInvoices],
        ["PDC Not Yet Due", t.pdcNotYetDue],
        ["Total Debts", t.totalDebts],
        ["Collected", t.collected],
        ["Collected %", pct(t.collected, t.sales)],
        ["Unallocated Payments", t.unallocatedPayments],
        ["Net Debts", t.netDebts],
        ...capNote("Invoices", detail.truncated.invoices),
        ...capNote("Payments", detail.truncated.payments),
        ...capNote("Unallocated Payments", detail.truncated.unallocated),
        ["", ""],
        ["Definitions", ""],
        ["Sales (Invoiced)", "SAP A/R invoices (not cancelled) dated in the period, incl. VAT, shared across principals by the gross of their lines."],
        ["Paid on Delivery", `Incoming payments applied to the invoice and received within ${summary.rules.onDeliveryDays} day(s) of the invoice date, except post-dated cheques.`],
        ["PDC Within 30 Days", `Post-dated cheques applied to the invoice and dated within ${summary.rules.pdcWindowDays} days of the invoice date. Post-dated = cheque dated after the day it was received.`],
        ["PDC Over 30 Days", `Post-dated cheques dated more than ${summary.rules.pdcWindowDays} days after the invoice date.`],
        ["Collected Later", "Other incoming payments applied to the invoice, received later, except post-dated cheques."],
        ["Credit Notes & Adjustments", "What SAP marks paid on the invoice that is not an incoming payment: credit notes and other reconciliations (counted whatever their date)."],
        ["Uncollected", "Sales minus the payments received by the as-at date minus credit notes & adjustments."],
        ["PDC Not Yet Due", "Post-dated cheques dated after the as-at date: held, not yet money."],
        ["Total Debts", "Uncollected + PDC Not Yet Due."],
        ["Collected", "Sales - Credit Notes & Adjustments - Total Debts."],
        ["Unallocated Payments", "Payments dated in the period that SAP still shows as not applied to any invoice (today), shared across the customer's principals by what it was invoiced."],
        ["Net Debts", "Total Debts - Unallocated Payments."],
        ["%", "Every % is of Sales (Invoiced)."],
      ],
    };

    const principalSheet: ExtractSheet = {
      name: "By Principal",
      columns: PRINCIPAL_COLUMNS,
      rows: [...summary.byPrincipal.map((row) => principalCells(row.principal, row)), principalCells("Total", t)],
    };

    const invoiceSheet: ExtractSheet = {
      name: "Invoices",
      columns: ["Invoice No", "Invoice Date", "Due Date", "BP Code", "Customer", "Sales Employee", "Principal", "Principal Share %", "Invoice Amount", "Paid on Delivery", "PDC Within 30 Days", "PDC Over 30 Days", "Collected Later", "Credit Notes & Adjustments", "Uncollected", "PDC Not Yet Due", "Total Debts", "Status", "Days Outstanding"],
      rows: detail.invoices.map((r) => [r.docNum, r.docDate, r.dueDate ?? "", r.cardCode, r.cardName, r.salesEmployee, r.principal, r.sharePct, r.sales, r.paidOnDelivery, r.pdcWithin30, r.pdcOver30, r.collectedLater, r.creditsAndAdjustments, r.uncollected, r.pdcNotYetDue, Math.round((r.uncollected + r.pdcNotYetDue) * 100) / 100, invoiceStatus(r.sales, r.uncollected, r.pdcNotYetDue), r.daysOutstanding ?? ""]),
    };

    const paymentSheet: ExtractSheet = {
      name: "Payments",
      columns: ["Payment No", "Received On", "Payment Date", "Invoice No", "Invoice Date", "BP Code", "Customer", "Principals", "Paid By", "Applied Amount", "Post-dated Amount", "Cheque Date", "Cancelled On", "Counted As"],
      rows: detail.payments.map((r) => [r.paymentNo, r.receivedOn, r.paymentDate, r.docNum, r.invoiceDate, r.cardCode, r.cardName, r.principals, r.means, r.applied, r.postDated, r.chequeDueOn ?? "", r.canceledOn ?? "", r.treatedAs]),
    };

    const unallocatedSheet: ExtractSheet = {
      name: "Unallocated Payments",
      columns: ["BP Code", "Customer", "Payment Ref", "Payment Date", "Principal", "Principal Share %", "Payment Amount", "Principal Amount"],
      rows: detail.unallocated.map((r) => [r.cardCode, r.cardName, r.paymentRef, r.paymentDate, r.principal, r.sharePct, r.amount, r.principalAmount]),
    };

    const buffer = extractToXlsxBuffer([summarySheet, principalSheet, invoiceSheet, paymentSheet, unallocatedSheet]);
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
