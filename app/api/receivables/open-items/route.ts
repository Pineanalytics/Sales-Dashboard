import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { loadOpenItems } from "@/lib/openItemsReport";
import { summariseOpenItems, type OpenItemsGroup, type OpenItemsSummary } from "@/lib/openItems";
import { DETAIL_ROW_LIMIT } from "@/lib/salesCollections";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import type { ExtractSheet } from "@/lib/brandCustomerExtract";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Customers sent to the screen; the Excel export lists every one. */
const SCREEN_CUSTOMERS = 300;
const GROUP_TAIL = ["Open Invoices", "Open Invoice Count", "Unallocated Payments", "Unallocated Payment Count", "Can Be Allocated Now", "Net (Invoices - Payments)", "Oldest Open Invoice (Days)", "Oldest Unallocated Payment (Days)"];
const groupCells = (g: OpenItemsGroup) => [g.openInvoices, g.openInvoiceCount, g.unallocated, g.unallocatedCount, g.allocatable, g.net, g.oldestInvoiceDays, g.oldestPaymentDays];

// Financials > Sales Collection > Unallocated Payments & Open Invoices: every open A/R invoice and unallocated payment, all dates to today
// (not the tab's period), matched by customer. ?format=xlsx: the full report.
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  try {
    const today = nairobiToday();
    const { asOf, lines } = await loadOpenItems(today);
    const { totals, byPrincipal, byCustomer } = summariseOpenItems(lines);

    if (request.nextUrl.searchParams.get("format") !== "xlsx") {
      const body: OpenItemsSummary = { asOf, totals, byPrincipal, topCustomers: byCustomer.slice(0, SCREEN_CUSTOMERS), customerCount: byCustomer.length };
      return NextResponse.json(body);
    }

    const invoices = lines.filter((l) => l.kind === "Open invoice").sort((a, b) => b.daysOpen - a.daysOpen || b.amount - a.amount);
    const payments = lines.filter((l) => l.kind === "Unallocated payment").sort((a, b) => b.amount - a.amount || b.daysOpen - a.daysOpen);
    const cut = (rows: unknown[]) => (rows.length > DETAIL_ROW_LIMIT ? [["", `Shows the first ${DETAIL_ROW_LIMIT.toLocaleString("en-KE")} rows; the totals cover everything.`]] : []);
    const summary: ExtractSheet = {
      name: "Summary",
      columns: ["Item", "Value"],
      rows: [
        ["Report", "Unallocated Payments & Open Invoices"],
        ["Dates", `All dates, from the start of the ledger to ${today}`],
        ["Receivables last synced", asOf ? asOf.slice(0, 16).replace("T", " ") + " UTC" : "Never"],
        ["Open Invoices", totals.openInvoices],
        ["Open Invoice Count", totals.openInvoiceCount],
        ["Unallocated Payments", totals.unallocated],
        ["Unallocated Payment Count", totals.unallocatedCount],
        ["Customers With Both", totals.customersWithBoth],
        ["Can Be Allocated Now", totals.allocatable],
        ["Net (Invoices - Payments)", totals.net],
        ...cut(invoices),
        ...cut(payments),
        ["", ""],
        ["Definitions", ""],
        ["Open Invoices", "SAP A/R invoices with a balance still owed today (the open journal lines of the receivables sync, refreshed every 30 minutes), whatever their date."],
        ["Unallocated Payments", "Customer payments SAP has not applied to any invoice yet (the unapplied part of incoming payments), whatever their date."],
        ["Can Be Allocated Now", "Per customer, the lesser of their open invoices and their unallocated payments: money already received that could settle invoices now. A principal's and the total figure add up their customers."],
        ["Principal", "SAP's customer Property, as on the Global Ageing report (Unclassified when SAP has none)."],
        ["Days", "Days Open: from the posting date to today. Days Overdue: open invoices past their due date."],
      ],
    };
    const lineColumns = ["BP Code", "Customer", "Principal", "Document", "Posting Date", "Due Date", "Amount", "Days Open"];
    const buffer = extractToXlsxBuffer([
      summary,
      { name: "By Customer", columns: ["BP Code", "Customer", "Principal", ...GROUP_TAIL], rows: [...byCustomer.map((g) => [g.code ?? "", g.name, g.principal ?? "", ...groupCells(g)]), ["Total", "", "", ...groupCells(totals)]] },
      { name: "By Principal", columns: ["Principal", "Customers", ...GROUP_TAIL], rows: [...byPrincipal.map((g) => [g.name, g.customers, ...groupCells(g)]), ["Total", totals.customers, ...groupCells(totals)]] },
      { name: "Open Invoices", columns: [...lineColumns, "Days Overdue"], rows: invoices.slice(0, DETAIL_ROW_LIMIT).map((l) => [l.customerCode, l.customerName, l.principal, l.documentRef, l.postingDate, l.dueDate, l.amount, l.daysOpen, l.daysOverdue ?? ""]) },
      { name: "Unallocated Payments", columns: lineColumns, rows: payments.slice(0, DETAIL_ROW_LIMIT).map((l) => [l.customerCode, l.customerName, l.principal, l.documentRef, l.postingDate, l.dueDate, l.amount, l.daysOpen]) },
    ]);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="unallocated-payments-open-invoices-${today}.xlsx"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("Failed to load Unallocated Payments & Open Invoices", err);
    return NextResponse.json({ error: "Failed to load the unallocated payments and open invoices." }, { status: 500 });
  }
}
