import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canSeeRepReport, loadRepReport } from "@/lib/repReport/load";
import { readRepReportQuery } from "@/lib/repReport/request";
import { buildRepReportWorkbook } from "@/lib/repReport/workbook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "all";

/** The whole SAP vs SFA report as one Excel workbook. Same query as the page, plus `label` and `principalLabel` for its headings. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!canSeeRepReport(session.user)) return NextResponse.json({ error: "You don't have access to the SAP vs SFA report." }, { status: 403 });
  const params = req.nextUrl.searchParams;
  const query = readRepReportQuery(params);
  if ("error" in query) return NextResponse.json({ error: query.error }, { status: 400 });

  try {
    const { report, meta } = await loadRepReport(session.user, query.months, query.principals);
    if (report.sales.length === 0 && report.compare.length === 0) return NextResponse.json({ error: "There are no sales for this period and principal selection." }, { status: 404 });
    const text = (name: string, fallback: string) => (params.get(name) ?? "").trim().slice(0, 160) || fallback;
    const periodLabel = text("label", query.months.join(", "));
    const principalLabel = text("principalLabel", query.principals.join(", ") || "All principals");
    const generatedAt = new Date();
    const body = await buildRepReportWorkbook({ report, meta, periodLabel, principalLabel, generatedAt });
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="sap-vs-sfa-${slug(principalLabel)}-${slug(periodLabel)}-${generatedAt.toISOString().slice(0, 10)}.xlsx"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("Failed to build the SAP vs SFA workbook", error);
    return NextResponse.json({ error: "Failed to build the export." }, { status: 500 });
  }
}
