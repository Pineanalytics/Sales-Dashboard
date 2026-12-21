// Reads what the Order vs Delivery analysis needs (lib/orderDelivery/analysis.ts) and shapes it for the page: SfaOrder for the orders,
// SalesDocument invoices for SAP, OrderRecord for Order 360. Orders and invoices are read with a margin either side of the window, so an
// order placed just before it, or invoiced just after it, still finds its match. Server only.
import { prisma } from "@/lib/db";
import type { TeamLeaderScope } from "@/lib/teamLeaderScope";
import {
  analyzeOrders,
  dailyTrend,
  funnel,
  reconciliation,
  reconciliationByRep,
  NAME_MISMATCH_BELOW,
  type Analysis,
  type DuplicateGroup,
  type FunnelRow,
  type OrderRow,
  type OrderStatus,
  type ReconciliationRow,
  type SapOnlyRow,
  type TrendPoint,
} from "@/lib/orderDelivery/analysis";
import { isSfaSource, SFA_SOURCE_LABELS, SFA_SOURCES, type SfaItem, type SfaSource } from "@/lib/orderDelivery/sources";

const DAY_MS = 86_400_000;
const MARGIN_DAYS = 14;
const CACHE_MS = 5 * 60_000;
export const MAX_WINDOW_DAYS = 92;

const cache = new Map<string, { at: number; analysis: Analysis; lastSync: string | null }>();

const building = new Map<string, Promise<{ analysis: Analysis; lastSync: string | null }>>();

/** The full analysis for orders placed from `from` to `to` (inclusive, yyyy-mm-dd), reused for five minutes. Requests arriving while one is
 *  being worked out share it: many reps open their orders at the same time. */
export async function loadOrderDelivery(from: Date, toInclusive: Date): Promise<{ analysis: Analysis; lastSync: string | null }> {
  const key = `${from.toISOString()}|${toInclusive.toISOString()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const running = building.get(key);
  if (running) return running;
  const work = analyseWindow(key, from, toInclusive).finally(() => building.delete(key));
  building.set(key, work);
  return work;
}

async function analyseWindow(key: string, from: Date, toInclusive: Date): Promise<{ analysis: Analysis; lastSync: string | null }> {
  const toExclusive = new Date(toInclusive.getTime() + DAY_MS);
  const loadFrom = new Date(from.getTime() - MARGIN_DAYS * DAY_MS);
  const loadTo = new Date(toExclusive.getTime() + MARGIN_DAYS * DAY_MS);
  const [orders, invoices, order360, sync] = await Promise.all([
    prisma.sfaOrder.findMany({
      where: { orderDate: { gte: loadFrom, lt: toExclusive } },
      select: { id: true, source: true, ref: true, orderDate: true, orderTime: true, customerCode: true, customerName: true, repName: true, amount: true, lineCount: true, items: true, deliveryDate: true },
    }),
    prisma.salesDocument.findMany({
      where: { docType: "INVOICE", docDate: { gte: loadFrom, lt: loadTo } },
      select: { docNum: true, docDate: true, numAtCard: true, sfaCustomer: true, accountName: true, cardCode: true, repName: true, principal: true, netSales: true },
    }),
    prisma.orderRecord.findMany({
      where: { orderDate: { gte: loadFrom, lt: loadTo }, isReturn: false },
      select: { erpNumber: true, invoiceNumber: true, cleared: true, picked: true, dispatched: true, delivered: true, deliveryDate: true, deliveredBy: true, driver: true },
    }),
    prisma.sfaOrder.aggregate({ _max: { updatedAt: true } }),
  ]);
  const analysis = analyzeOrders({
    orders: orders
      .filter((o) => isSfaSource(o.source))
      .map((o) => ({ ...o, source: o.source as SfaSource, items: Array.isArray(o.items) ? (o.items as unknown as SfaItem[]) : [] })),
    invoices,
    order360: order360.map((r) => ({ ...r, deliveredBy: r.deliveredBy ?? r.driver ?? null })),
    from,
    toExclusive,
  });
  const entry = { at: Date.now(), analysis, lastSync: sync._max.updatedAt?.toISOString() ?? null };
  cache.set(key, entry);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return entry;
}

export interface OrderDeliveryFilters {
  sources: SfaSource[];
  status: OrderStatus | null;
  q: string;
  /** Narrow to one exception list. */
  flag: "duplicates" | "multi-invoiced" | "name-mismatch" | "matched-by-name" | "via-order-360" | null;
}

const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function inScope(scope: TeamLeaderScope | null, ...names: (string | null | undefined)[]): boolean {
  return !scope || names.some((name) => name && scope.normalizedNames.has(lower(name)));
}

export function filterOrders(rows: OrderRow[], filters: OrderDeliveryFilters, scope: TeamLeaderScope | null): OrderRow[] {
  const q = lower(filters.q);
  return rows.filter((r) => {
    if (!inScope(scope, r.repName, r.invoice?.repName)) return false;
    if (filters.sources.length && !filters.sources.includes(r.source)) return false;
    if (filters.status && r.status !== filters.status) return false;
    if (filters.flag === "duplicates" && !r.duplicateGroup) return false;
    if (filters.flag === "multi-invoiced" && r.invoiceCount < 2) return false;
    if (filters.flag === "name-mismatch" && !(r.invoice?.matchedBy === "Reference" && r.invoice.nameScore < NAME_MISMATCH_BELOW)) return false;
    if (filters.flag === "matched-by-name" && r.invoice?.matchedBy !== "Customer & amount") return false;
    if (filters.flag === "via-order-360" && r.deliveredVia !== "Order 360") return false;
    if (q) {
      const hay = [r.customerName, r.customerCode, r.repName, r.ref, r.invoice?.docNum, r.invoice?.sfaCustomer, r.invoice?.accountName].map(lower).join(" ");
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function filterSapOnly(rows: SapOnlyRow[], filters: OrderDeliveryFilters, scope: TeamLeaderScope | null): SapOnlyRow[] {
  const q = lower(filters.q);
  return rows.filter((r) => {
    if (!inScope(scope, r.repName)) return false;
    if (filters.sources.length && !(r.source && filters.sources.includes(r.source))) return false;
    if (q && ![r.docNum, r.numAtCard, r.sfaCustomer, r.accountName, r.repName].map(lower).join(" ").includes(q)) return false;
    return true;
  });
}

export interface OrderDeliverySummary {
  totals: FunnelRow;
  bySource: FunnelRow[];
  trend: TrendPoint[];
  /** Invoices vs Reconciled Sales: what the field systems raised against what reached SAP as an invoice. */
  reconciliation: { totals: ReconciliationRow; bySource: ReconciliationRow[]; byRep: ReconciliationRow[] };
  multiInvoiced: { orders: number; value: number };
  nameMismatches: number;
  matchedByName: number;
  duplicates: { groups: number; orders: number; extraValue: number; invoicedTwice: number };
  sapOnly: { count: number; value: number; withRef: number; withRefValue: number; noRef: number; noRefValue: number };
}

export function summarize(rows: OrderRow[], duplicates: DuplicateGroup[], sapOnly: SapOnlyRow[]): OrderDeliverySummary {
  const sum = (values: number[]) => Math.round(values.reduce((s, v) => s + v, 0) * 100) / 100;
  const multi = rows.filter((r) => r.invoiceCount > 1);
  const withRef = sapOnly.filter((r) => r.source);
  const noRef = sapOnly.filter((r) => !r.source);
  return {
    totals: funnel("all", "All systems", rows),
    bySource: SFA_SOURCES.map((s) => funnel(s, SFA_SOURCE_LABELS[s], rows.filter((r) => r.source === s))).filter((f) => f.placed > 0),
    trend: dailyTrend(rows),
    reconciliation: {
      totals: reconciliation("all", "All systems", rows),
      bySource: SFA_SOURCES.map((s) => reconciliation(s, SFA_SOURCE_LABELS[s], rows.filter((r) => r.source === s))).filter((f) => f.documents > 0),
      byRep: reconciliationByRep(rows),
    },
    multiInvoiced: { orders: multi.length, value: sum(multi.map((r) => r.amount)) },
    nameMismatches: rows.filter((r) => r.invoice?.matchedBy === "Reference" && r.invoice.nameScore < NAME_MISMATCH_BELOW).length,
    matchedByName: rows.filter((r) => r.invoice?.matchedBy === "Customer & amount").length,
    duplicates: {
      groups: duplicates.length,
      orders: duplicates.reduce((s, g) => s + g.orders.length, 0),
      extraValue: sum(duplicates.map((g) => g.extraValue)),
      invoicedTwice: duplicates.filter((g) => g.invoicedCount > 1).length,
    },
    sapOnly: {
      count: sapOnly.length,
      value: sum(sapOnly.map((r) => r.netSales)),
      withRef: withRef.length,
      withRefValue: sum(withRef.map((r) => r.netSales)),
      noRef: noRef.length,
      noRefValue: sum(noRef.map((r) => r.netSales)),
    },
  };
}
