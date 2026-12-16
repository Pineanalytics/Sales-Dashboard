import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { CURRENT_DAYS, DETAIL_ROW_LIMIT, describeSalesCollectionFilters, parseSalesCollectionFilters, pctOfSales } from "@/lib/salesCollections";
import { loadUncollectedReport } from "@/lib/salesCollectionsReport";
import { AGE_BUCKETS, ageBucket, summariseUncollected, type UncollectedGroup } from "@/lib/uncollected";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import type { ExtractSheet } from "@/lib/brandCustomerExtract";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pct = (value: number, of: number) => pctOfSales(value, of) ?? "";
const GROUP_TAIL = ["Invoices", "Customers", "Invoice Amount", "Uncollected", "% Of All Uncollected", ...AGE_BUCKETS, "Overdue (Past Due Date)", "Oldest (Days)"];

function groupCells(g: UncollectedGroup, all: number): (string | number)[] {
  return [g.invoices, g.customers, g.invoiceAmount, g.uncollected, pct(g.uncollected, all), ...g.buckets, g.overdue, g.oldestDays];
}

// The Uncollected Excel extract: Summary, By Principal, By Sales Rep, By Customer and every uncollected invoice line. Same filters
// as the screen.
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const { filters, error } = parseSalesCollectionFilters(request.nextUrl.searchParams, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });

  try {
    const report = await loadUncollectedReport(filters);
    const { total, byPrincipal, bySalesRep, byCustomer } = summariseUncollected(report.lines);
    const described = describeSalesCollectionFilters(filters);
    const all = total.uncollected;
    const cut = report.lines.length > DETAIL_ROW_LIMIT;

    const summarySheet: ExtractSheet = {
      name: "Summary",
      columns: ["Item", "Value"],
      rows: [
        ["Report", "Uncollected Invoices"],
        ["Principals", described.principals],
        ["Invoice dates", described.period],
        ["Collections counted up to", described.asAt],
        ["Last SAP sync", report.coverage.lastSyncedAt ? report.coverage.lastSyncedAt.slice(0, 16).replace("T", " ") + " UTC" : "Never"],
        ...(report.coverage.missingMonths.length > 0 ? [["Months not synced in full", report.coverage.missingMonths.join(", ")]] : []),
        ["Sales (Invoiced) in the period", report.sales],
        ["Uncollected", all],
        ["Uncollected % Of Sales", pct(all, report.sales)],
        ["Uncollected Invoices", total.invoices],
        ["Customers", total.customers],
        ["Overdue (Past Due Date)", total.overdue],
        ...AGE_BUCKETS.map((label, i) => [`Aged ${label}`, total.buckets[i]] as (string | number)[]),
        ...(cut ? [["Invoices sheet", `Shows the first ${DETAIL_ROW_LIMIT.toLocaleString("en-KE")} lines; the totals cover everything.`]] : []),
        ["", ""],
        ["Definitions", ""],
        ["Uncollected", "What SAP has not settled on the invoice by the as-at date: the invoice amount less every payment, post-dated cheque, credit note, journal entry and other adjustment matched to it. The same figure as Sales Collection's Uncollected column for the same filters."],
        ["Principal", "An invoice with several principals is shared across them by the gross of their lines; principals are named as on the Sales Collection Report."],
        ["Age", `Days from the invoice date to the as-at date. The first band (0–${CURRENT_DAYS} days) is Sales Collection's current window.`],
        ["Overdue", "Uncollected on invoices whose due date is before the as-at date."],
        ["PDC Not Yet Due", "Post-dated cheques on the invoice dated after the as-at date (held, not yet money). They are not part of Uncollected."],
      ],
    };

    const groupSheet = (name: string, first: string[], rows: UncollectedGroup[], lead: (g: UncollectedGroup) => (string | number)[]): ExtractSheet => ({
      name,
      columns: [...first, ...GROUP_TAIL],
      rows: [...rows.map((g) => [...lead(g), ...groupCells(g, all)]), [...first.map((_, i) => (i === 0 ? "Total" : "")), ...groupCells(total, all)]],
    });

    const lineRows = report.lines
      .slice()
      .sort((a, b) => b.daysOutstanding - a.daysOutstanding || b.uncollected - a.uncollected)
      .slice(0, DETAIL_ROW_LIMIT)
      .map((l) => [
        l.docNum, l.docDate, l.dueDate ?? "", l.cardCode, l.cardName, l.salesEmployee, l.reportPrincipal, l.principal, l.sharePct,
        l.invoiceAmount, l.uncollected, l.pdcNotYetDue, l.daysOutstanding, AGE_BUCKETS[ageBucket(l.daysOutstanding)], l.daysOverdue ?? "",
      ]);

    const buffer = extractToXlsxBuffer([
      summarySheet,
      groupSheet("By Principal", ["Principal"], byPrincipal, (g) => [g.name]),
      groupSheet("By Sales Rep", ["Sales Employee"], bySalesRep, (g) => [g.name]),
      groupSheet("By Customer", ["BP Code", "Customer"], byCustomer, (g) => [g.code ?? "", g.name]),
      {
        name: "Invoices",
        columns: ["Invoice No", "Invoice Date", "Due Date", "BP Code", "Customer", "Sales Employee", "Principal", "Principal (Sales)", "Principal Share %", "Invoice Amount", "Uncollected", "PDC Not Yet Due", "Days Outstanding", "Age", "Days Overdue"],
        rows: lineRows,
      },
    ]);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="uncollected-${described.slug}.xlsx"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("Failed to build the Uncollected extract", err);
    return NextResponse.json({ error: "Failed to build the Uncollected extract." }, { status: 500 });
  }
}
