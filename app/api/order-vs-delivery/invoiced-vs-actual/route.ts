import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canSeeReport } from "@/lib/pageAccess";
import { principalMatcher } from "@/lib/principalSelection";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";
import { buildInvoicedVsActual, rowStatus, type InvoicedVsActualRow } from "@/lib/invoicedVsActual";
import { loadCountedSales } from "@/lib/invoicedVsActualLoad";
import { csvCell } from "@/lib/outletUniverse/frequencyExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 24;

/** Month index counted from year 0, so a range of months is plain subtraction. */
const monthNumber = (value: string) => {
  const m = MONTH.exec(value);
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};
const monthText = (n: number) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
const monthStart = (n: number) => new Date(Date.UTC(Math.floor(n / 12), n % 12, 1));

function csv(data: ReturnType<typeof buildInvoicedVsActual>): string {
  const header = ["View", "Name", "Order Value", "Invoiced From Orders", "Invoiced Without Order", "Orders Not Converted", "Orders Not Converted (Count)", "Invoiced incl VAT", "VAT", "Invoiced Net", "Credit Notes", "Other Adjustments", "Actual Sales", "Actual % of Invoiced incl VAT", "Actual % of Invoiced Net", "Credit Notes % of Invoiced Net", "Status"];
  const line = (view: string, r: InvoicedVsActualRow) =>
    [view, r.label, r.orderValue ?? "", r.invoicedFromOrders ?? "", r.invoicedWithoutOrder ?? "", r.openOrders, r.openOrderCount, r.invoicedGross ?? "", r.vat ?? "", r.invoicedNet ?? "", r.creditNotes, r.adjustments ?? "", r.actualSales, r.actualPctOfGross ?? "", r.actualPctOfNet ?? "", r.creditPctOfNet ?? "", rowStatus(r)]
      .map((v) => csvCell(v as string | number)).join(",");
  return [header.map(csvCell).join(","), ...data.months.map((r) => line("Month", r)), line("Total", data.totals), ...data.principals.map((r) => line("Principal", r))].join("\r\n");
}

/** Invoiced vs actual sales from SAP invoice lines, by month and principal. ?from=YYYY-MM&to=YYYY-MM (default the last four months, up to 24),
 *  ?format=csv downloads it. Product lines only: claims and other lines with no item are not sales. See lib/invoicedVsActual.ts. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!canSeeReport(session.user.role, session.user.allowedPages ?? [], "order-vs-delivery")) {
    return NextResponse.json({ error: "You do not have access to Order vs Delivery." }, { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const nairobi = new Date(Date.now() + 3 * 3_600_000);
  const current = nairobi.getUTCFullYear() * 12 + nairobi.getUTCMonth();
  const to = params.get("to") ? monthNumber(params.get("to")!) : current;
  const from = params.get("from") ? monthNumber(params.get("from")!) : (to ?? current) - 3;
  if (to === null || from === null) return NextResponse.json({ error: '"from" and "to" must be YYYY-MM.' }, { status: 400 });
  if (to < from) return NextResponse.json({ error: '"to" must be the same month as "from" or later.' }, { status: 400 });
  if (to - from + 1 > MAX_MONTHS) return NextResponse.json({ error: `Choose up to ${MAX_MONTHS} months.` }, { status: 400 });

  try {
    const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
    const allowed = scope ? principalMatcher(scope.principals) : null;
    const { groups, orders, dashboard } = await loadCountedSales(monthStart(from), monthStart(to + 1), (principal) => !allowed || allowed(principal));
    const data = buildInvoicedVsActual(groups, orders);

    if (params.get("format") === "csv") {
      const name = `invoiced-vs-actual-sales-${monthText(from)}-to-${monthText(to)}.csv`;
      return new NextResponse(`\uFEFF${csv(data)}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ meta: { from: monthText(from), to: monthText(to) }, dashboard, ...data });
  } catch (error) {
    console.error("Failed to load Invoiced vs actual sales", error);
    return NextResponse.json({ error: "Failed to load Invoiced vs actual sales." }, { status: 500 });
  }
}
