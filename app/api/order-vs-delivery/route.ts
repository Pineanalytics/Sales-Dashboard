import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { canSeeReport } from "@/lib/pageAccess";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";
import { buildDuplicateGroups, ORDER_STATUSES, type OrderRow, type OrderStatus, type ReconciliationRow, type SapOnlyRow } from "@/lib/orderDelivery/analysis";
import { filterOrders, filterSapOnly, loadOrderDelivery, MAX_WINDOW_DAYS, summarize, type OrderDeliveryFilters } from "@/lib/orderDelivery/load";
import { isSfaSource } from "@/lib/orderDelivery/sources";
import { csvCell } from "@/lib/outletUniverse/frequencyExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY_MS = 86_400_000;
const PAGE_SIZE = 100;
const FLAGS = ["duplicates", "multi-invoiced", "name-mismatch", "matched-by-name", "via-order-360"] as const;

function nairobiToday(): Date {
  const n = new Date(Date.now() + 3 * 3_600_000);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
}

function parseDay(raw: string | null): Date | null | "invalid" {
  if (!raw) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "invalid";
  const d = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "invalid" : d;
}

function ordersCsv(rows: OrderRow[]): string {
  const header = ["Order Date", "System", "Order Ref", "Customer Code", "Customer", "Rep", "Lines", "Order Amount", "Status", "SAP Invoice", "Invoice Date", "Days to Invoice", "SAP Net", "SAP SFA Customer", "SAP Account", "SAP Rep", "Principal", "Matched By", "Name Match %", "Times Invoiced", "Delivered", "Delivery Date", "Delivered Via", "Order 360 Stage", "Order 360 Delivered By", "Duplicate Group", "Duplicate Score"];
  const lines = [header.map(csvCell).join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.orderDate, r.sourceLabel, r.ref ?? "", r.customerCode ?? "", r.customerName, r.repName, r.lineCount, r.amount, r.status,
        r.invoice?.docNum ?? "", r.invoice?.docDate ?? "", r.daysToInvoice ?? "", r.invoice?.netSales ?? "", r.invoice?.sfaCustomer ?? "", r.invoice?.accountName ?? "",
        r.invoice?.repName ?? "", r.invoice?.principal ?? "", r.invoice?.matchedBy ?? "", r.invoice ? Math.round(r.invoice.nameScore * 100) : "", r.invoiceCount,
        r.delivered ? "Y" : "N", r.deliveryDate ?? "", r.deliveredVia ?? "", r.order360?.stage ?? "", r.order360?.deliveredBy ?? "", r.duplicateGroup ?? "", r.duplicateScore ?? "",
      ].map((v) => csvCell(v as string | number)).join(",")
    );
  }
  return lines.join("\r\n");
}

function reconciliationCsv(summary: ReturnType<typeof summarize>["reconciliation"]): string {
  const header = ["Level", "Name", "Order Value", "Invoices Done", "Invoices Value", "Reconciled", "Reconciled Value", "SAP Net Sales", "% Reconciled (Count)", "% Reconciled (Value)", "Not Reconciled", "Not Reconciled Value"];
  const line = (level: string, r: ReconciliationRow) =>
    [level, r.label, r.orderValue ?? "", r.documents, r.documentValue, r.reconciled, r.reconciledValue, r.sapValue, r.countPct ?? "", r.valuePct ?? "", r.unreconciled, r.unreconciledValue].map((v) => csvCell(v as string | number)).join(",");
  return [header.map(csvCell).join(","), ...summary.bySource.map((r) => line("System", r)), line("Total", summary.totals), ...summary.byRep.map((r) => line("Rep", r))].join("\r\n");
}

function sapOnlyCsv(rows: SapOnlyRow[]): string {
  const header = ["Invoice Date", "SAP Invoice", "SAP Reference", "Reference System", "SFA Customer", "Account", "Rep", "Principal", "Net Sales"];
  return [header.map(csvCell).join(","), ...rows.map((r) => [r.docDate, r.docNum, r.numAtCard ?? "", r.source ?? "None (raised in SAP)", r.sfaCustomer, r.accountName, r.repName, r.principal, r.netSales].map((v) => csvCell(v as string | number)).join(","))].join("\r\n");
}

/** Order vs Delivery: field orders (Pine, EABL DMS, DataEdge, Centegy) against SAP invoices and deliveries, with exceptions. See
 *  lib/orderDelivery/analysis.ts. ?from=&to= (yyyy-mm-dd, inclusive, up to 92 days; default the last 30 days), ?source=A,B, ?status=,
 *  ?flag=, ?q=, ?page=; ?format=csv&view=orders|sap-only|reconciliation downloads the filtered list. */
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!canSeeReport(session.user.role, session.user.allowedPages ?? [], "order-vs-delivery")) {
    return NextResponse.json({ error: "You do not have access to Order vs Delivery." }, { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const today = nairobiToday();
  const toParsed = parseDay(params.get("to"));
  const fromParsed = parseDay(params.get("from"));
  if (toParsed === "invalid" || fromParsed === "invalid") return NextResponse.json({ error: '"from" and "to" must be YYYY-MM-DD.' }, { status: 400 });
  const to = toParsed ?? today;
  const from = fromParsed ?? new Date(to.getTime() - 29 * DAY_MS);
  if (to < from) return NextResponse.json({ error: '"to" must be on or after "from".' }, { status: 400 });
  if ((to.getTime() - from.getTime()) / DAY_MS + 1 > MAX_WINDOW_DAYS) return NextResponse.json({ error: `Choose up to ${MAX_WINDOW_DAYS} days.` }, { status: 400 });

  const status = params.get("status");
  const flag = params.get("flag");
  const filters: OrderDeliveryFilters = {
    sources: (params.get("source") ?? "").split(",").map((s) => s.trim()).filter(isSfaSource),
    status: status && (ORDER_STATUSES as string[]).includes(status) ? (status as OrderStatus) : null,
    q: (params.get("q") ?? "").slice(0, 100),
    flag: flag && (FLAGS as readonly string[]).includes(flag) ? (flag as OrderDeliveryFilters["flag"]) : null,
  };

  try {
    const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
    const { analysis, lastSync } = await loadOrderDelivery(from, to);
    // Exceptions and the funnel follow the system, search and scope filters; the status and exception filters only narrow the list.
    const base = filterOrders(analysis.orders, { ...filters, status: null, flag: null }, scope);
    const listed = filters.status || filters.flag ? filterOrders(base, { ...filters, sources: [], q: "" }, null) : base;
    const sapOnly = filterSapOnly(analysis.sapOnly, filters, scope);
    const duplicates = buildDuplicateGroups(base);

    if (params.get("format") === "csv") {
      const requested = params.get("view");
      const view = requested === "sap-only" || requested === "reconciliation" ? requested : "orders";
      const body = view === "sap-only" ? sapOnlyCsv(sapOnly) : view === "reconciliation" ? reconciliationCsv(summarize(base, duplicates, sapOnly).reconciliation) : ordersCsv(listed);
      const name = `order-vs-delivery-${view}-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}.csv`;
      return new NextResponse(`﻿${body}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store" } });
    }

    const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
    const sapPage = Math.max(1, Number(params.get("sapPage") ?? 1) || 1);
    return NextResponse.json({
      meta: { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), lastSync, pageSize: PAGE_SIZE },
      summary: summarize(base, duplicates, sapOnly),
      orders: { rows: listed.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: listed.length, page },
      duplicates: duplicates.slice(0, 200),
      sapOnly: { rows: sapOnly.slice((sapPage - 1) * PAGE_SIZE, sapPage * PAGE_SIZE), total: sapOnly.length, page: sapPage },
    });
  } catch (error) {
    console.error("Failed to load Order vs Delivery", error);
    return NextResponse.json({ error: "Failed to load Order vs Delivery." }, { status: 500 });
  }
}
