import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { parseSalesCollectionFilters } from "@/lib/salesCollections";
import { loadSalesCollectionSummary } from "@/lib/salesCollectionsReport";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Financials > Sales Collection (components/financials/SalesCollectionTab.tsx): the per-principal summary. The invoice, payment and
// unallocated-payment detail is in the Excel report (./export). Filters: ?principal=A&principal=B, ?month=2026-11 or
// ?from=2026-11-01&to=2026-11-30 (invoice dates; default this month to date), ?asAt=2026-11-30 (default today).
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const { filters, error } = parseSalesCollectionFilters(request.nextUrl.searchParams, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });
  try {
    return NextResponse.json(await loadSalesCollectionSummary(filters));
  } catch (err) {
    console.error("Failed to load Sales Collection", err);
    return NextResponse.json({ error: "Failed to load the Sales Collection report." }, { status: 500 });
  }
}
