import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { parseSalesCollectionFilters } from "@/lib/salesCollections";
import { loadUncollectedReport } from "@/lib/salesCollectionsReport";
import { AGE_BUCKETS, principalOthers, summariseUncollected, type UncollectedSummary } from "@/lib/uncollected";
import { nairobiToday } from "@/lib/salesRange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Customers sent to the screen; the Excel extract lists every one. */
const SCREEN_CUSTOMERS = 200;


// Financials > Uncollected (components/financials/UncollectedTab.tsx). Same filters as Sales Collection: ?principal=, ?month= or
// ?from=&to= (invoice dates), ?asAt=. The invoice-level list is in the Excel extract (./export).
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const { filters, error } = parseSalesCollectionFilters(request.nextUrl.searchParams, nairobiToday());
  if (!filters) return NextResponse.json({ error }, { status: 400 });
  try {
    const report = await loadUncollectedReport(filters);
    const breakdown = summariseUncollected(report.lines);
    const body: UncollectedSummary = {
      filters,
      buckets: AGE_BUCKETS,
      sales: report.sales,
      total: breakdown.total,
      byPrincipal: breakdown.byPrincipal,
      principalOthers: principalOthers(report.lines, breakdown.byPrincipal),
      bySalesRep: breakdown.bySalesRep,
      topCustomers: breakdown.byCustomer.slice(0, SCREEN_CUSTOMERS),
      customerCount: breakdown.byCustomer.length,
      availablePrincipals: report.availablePrincipals,
      coverage: report.coverage,
    };
    return NextResponse.json(body);
  } catch (err) {
    console.error("Failed to load Uncollected", err);
    return NextResponse.json({ error: "Failed to load the uncollected invoices." }, { status: 500 });
  }
}
