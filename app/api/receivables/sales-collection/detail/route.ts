import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { parseSalesCollectionFilters } from "@/lib/salesCollections";
import { loadUncollectedReport } from "@/lib/salesCollectionsReport";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Rows sent to the screen; the Excel export (/api/receivables/uncollected/export) has every one. */
const SCREEN_ROWS = 300;
const r2 = (v: number) => Math.round(v * 100) / 100;

// Financials > Sales Collection: the invoices behind the Uncollected box (?kind=uncollected), for the same filters as the screen,
// largest first.
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const params = request.nextUrl.searchParams;
  const kind = params.get("kind");
  if (kind !== "uncollected") return NextResponse.json({ error: 'kind must be "uncollected".' }, { status: 400 });
  const { filters, error } = parseSalesCollectionFilters(params, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });

  try {
    const report = await loadUncollectedReport(filters);
    const lines = report.lines.slice().sort((a, b) => b.uncollected - a.uncollected || b.daysOutstanding - a.daysOutstanding);
    return NextResponse.json({
      kind,
      total: r2(lines.reduce((s, l) => s + l.uncollected, 0)),
      count: lines.length,
      invoices: new Set(lines.map((l) => l.docNum)).size,
      rows: lines.slice(0, SCREEN_ROWS),
    });
  } catch (err) {
    console.error("Failed to load Sales Collection uncollected detail", err);
    return NextResponse.json({ error: "Failed to load the detail." }, { status: 500 });
  }
}
