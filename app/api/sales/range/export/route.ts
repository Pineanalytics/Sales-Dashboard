import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { daysInRange, isIsoDate, MAX_RANGE_DAYS, type RangeGroupBy } from "@/lib/salesRange";
import { buildRangeExport, exportFileName, isExportSection } from "@/lib/salesRangeExport";
import { loadRangeExport } from "@/lib/salesRangeExportData";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GROUPS: RangeGroupBy[] = ["day", "week", "month"];

/** Sales Performance as an Excel workbook, for the section on screen and the date range, grouping and principals chosen (the "Date range" view,
 *  app/api/sales/range): the section's tables plus the raw SAP daily lines behind them (lib/salesRangeExport.ts). Scoped like the view: a
 *  scoped login gets only its own principals and its own reps. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  const params = req.nextUrl.searchParams;
  const from = params.get("from");
  const to = params.get("to");
  const section = params.get("section");
  const groupBy = (GROUPS as string[]).includes(params.get("groupBy") ?? "") ? (params.get("groupBy") as RangeGroupBy) : "day";
  if (!isIsoDate(from) || !isIsoDate(to) || from > to) {
    return NextResponse.json({ error: '"from" and "to" must be dates (YYYY-MM-DD), "from" on or before "to".' }, { status: 400 });
  }
  if (daysInRange(from, to) > MAX_RANGE_DAYS) {
    return NextResponse.json({ error: `A date range can span at most ${MAX_RANGE_DAYS} days.` }, { status: 400 });
  }
  if (!isExportSection(section)) return NextResponse.json({ error: "Unknown section." }, { status: 400 });
  const requested = (params.get("principals") ?? "").split(",").map((value) => value.trim()).filter(Boolean);

  try {
    const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
    if (scope && requested.some((principal) => !scope.principals.includes(principal))) {
      return NextResponse.json({ error: "That principal isn't one of your assigned principals." }, { status: 403 });
    }
    const buffer = await oneAtATime(async () =>
      extractToXlsxBuffer(buildRangeExport(await loadRangeExport({ section, from, to, groupBy, requested, scope })))
    );

    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${exportFileName(section, from, to)}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error("Failed to export date-range sales", err);
    return NextResponse.json({ error: "Failed to build the Excel extract." }, { status: 500 });
  }
}
