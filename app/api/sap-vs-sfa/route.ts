import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canSeeRepReport, loadRepReport } from "@/lib/repReport/load";
import { readRepReportQuery } from "@/lib/repReport/request";
import { summarizeClasses, summarizeDays } from "@/lib/repReport/summary";
import type { RepReportResponse } from "@/lib/repReport/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The SAP vs SFA report. GET ?months=2026-11,2026-12&principals=Suntory-Nairobi&rep=Van Eagle
 *  `principals` is optional (all the session may see); `rep` narrows only the daily view. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!canSeeRepReport(session.user)) return NextResponse.json({ error: "You don't have access to the SAP vs SFA report." }, { status: 403 });
  const query = readRepReportQuery(req.nextUrl.searchParams);
  if ("error" in query) return NextResponse.json({ error: query.error }, { status: 400 });

  try {
    const { report, meta } = await loadRepReport(session.user, query.months, query.principals);
    const rep = req.nextUrl.searchParams.get("rep")?.trim() || null;
    const body: RepReportResponse = {
      meta,
      months: report.months,
      sales: report.sales,
      coverage: report.coverage,
      compare: report.compare,
      focus: report.focus,
      classes: summarizeClasses(report.classes),
      daily: summarizeDays(report, rep),
      salesReps: [...new Set(report.daily.map((row) => row.salesRep))].sort((a, b) => a.localeCompare(b)),
      unmapped: report.unmapped,
    };
    return NextResponse.json(body, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to build the SAP vs SFA report", error);
    return NextResponse.json({ error: "Failed to build the report." }, { status: 500 });
  }
}
