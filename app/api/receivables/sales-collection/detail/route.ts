import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { DETAIL_ROW_LIMIT, describeSalesCollectionFilters, parseSalesCollectionFilters } from "@/lib/salesCollections";
import { loadCollectionAdjustments, loadUncollectedReport } from "@/lib/salesCollectionsReport";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import type { ExtractSheet } from "@/lib/brandCustomerExtract";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Rows sent to the screen; the Excel export has every one. */
const SCREEN_ROWS = 300;
const r2 = (v: number) => Math.round(v * 100) / 100;

// Financials > Sales Collection: what is behind the Credit Notes & Journals box (?kind=adjustments) and the Uncollected box
// (?kind=uncollected), for the same filters as the screen. ?format=xlsx exports the credit notes & journals in full (the uncollected
// invoices are exported by /api/receivables/uncollected/export).
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const params = request.nextUrl.searchParams;
  const kind = params.get("kind");
  if (kind !== "adjustments" && kind !== "uncollected") return NextResponse.json({ error: 'kind must be "adjustments" or "uncollected".' }, { status: 400 });
  const { filters, error } = parseSalesCollectionFilters(params, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });

  try {
    if (kind === "uncollected") {
      const report = await loadUncollectedReport(filters);
      const lines = report.lines.slice().sort((a, b) => b.uncollected - a.uncollected || b.daysOutstanding - a.daysOutstanding);
      return NextResponse.json({
        kind,
        total: r2(lines.reduce((s, l) => s + l.uncollected, 0)),
        count: lines.length,
        invoices: new Set(lines.map((l) => l.docNum)).size,
        rows: lines.slice(0, SCREEN_ROWS),
      });
    }

    const rows = await loadCollectionAdjustments(filters);
    const byType = new Map<string, { amount: number; count: number }>();
    for (const r of rows) {
      const t = byType.get(r.type) ?? { amount: 0, count: 0 };
      t.amount += r.amount;
      t.count += 1;
      byType.set(r.type, t);
    }
    const total = r2(rows.reduce((s, r) => s + r.amount, 0));

    if (params.get("format") === "xlsx") {
      const described = describeSalesCollectionFilters(filters);
      const cut = rows.length > DETAIL_ROW_LIMIT;
      const summary: ExtractSheet = {
        name: "Summary",
        columns: ["Item", "Value"],
        rows: [
          ["Report", "Sales Collection: Credit Notes & Journals"],
          ["Principals", described.principals],
          ["Invoice dates", described.period],
          ["Matched up to", described.asAt],
          ["Total", total],
          ...[...byType.entries()].map(([type, t]) => [type, r2(t.amount)] as (string | number)[]),
          ...(cut ? [["Detail sheet", `Shows the first ${DETAIL_ROW_LIMIT.toLocaleString("en-KE")} rows; the totals cover everything.`]] : []),
          ["", ""],
          ["What this is", "The part of the period's invoices SAP settled without a customer payment: credit notes, journal entries and other adjustments matched to each invoice by the as-at date, plus any amount SAP marks paid that no reconciliation explains. Each is shared across the invoice's principals by the gross of their lines. The total equals the Credit Notes & Journals column for the same filters."],
        ],
      };
      const detail: ExtractSheet = {
        name: "Credit Notes & Journals",
        columns: ["Invoice No", "Invoice Date", "BP Code", "Customer", "Sales Employee", "Principal", "Principal (Sales)", "Principal Share %", "Type", "Reference", "Memo", "Document Date", "Matched On", "Amount"],
        rows: rows.slice(0, DETAIL_ROW_LIMIT).map((r) => [r.docNum, r.docDate, r.cardCode, r.cardName, r.salesEmployee, r.reportPrincipal, r.principal, r.sharePct, r.type, r.reference, r.memo, r.receivedOn ?? "", r.reconciledOn ?? "", r.amount]),
      };
      const buffer = extractToXlsxBuffer([summary, detail]);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="credit-notes-journals-${described.slug}.xlsx"`,
          "Cache-Control": "private, no-store",
        },
      });
    }

    return NextResponse.json({
      kind,
      total,
      count: rows.length,
      invoices: new Set(rows.map((r) => r.docNum)).size,
      byType: [...byType.entries()].map(([type, t]) => ({ type, amount: r2(t.amount), count: t.count })).sort((a, b) => b.amount - a.amount),
      rows: rows.slice(0, SCREEN_ROWS),
    });
  } catch (err) {
    console.error(`Failed to load Sales Collection ${kind} detail`, err);
    return NextResponse.json({ error: "Failed to load the detail." }, { status: 500 });
  }
}
