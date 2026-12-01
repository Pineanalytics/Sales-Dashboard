// Reads the rows behind a rep's orders, stock and credit notes (lib/coachingRepReports.ts).
import { prisma } from "@/lib/db";
import { sapNameResolver, type RosterNames } from "@/lib/coachingRepActivity";
import { loadRosterNames } from "@/lib/coachingRepActivityQuery";
import {
  MAX_REP_ORDERS, orderRepMatcher, principalId, repPrincipals, sapInvoicing, shapeDistributorReturns, shapeRepCreditNotes, shapeRepOrders, shapeRepStock, soldUnderOwnName,
  type UniverseRep,
} from "@/lib/coachingRepReports";
import { loadOrderDelivery } from "@/lib/orderDelivery/load";
import type { SfaItem } from "@/lib/orderDelivery/sources";
import { SALES_RETURNS_BRANCH_LABELS } from "@/lib/salesReturnsControl";

const CACHE_MS = 10 * 60_000;
export const MAX_REPORT_MONTHS_BACK = 11;

let universeCache: { at: number; rows: Promise<UniverseRep[]> } | null = null;

/** The universe's distinct reps, read once every ten minutes: far smaller than the outlet feed itself. */
function universeReps(): Promise<UniverseRep[]> {
  if (universeCache && Date.now() - universeCache.at < CACHE_MS) return universeCache.rows;
  const rows = prisma.outletUniverse
    .groupBy({ by: ["source", "repName", "repCode", "principal"], where: { repName: { not: null } } })
    .then((found) => found.map((r) => ({ source: r.source, repName: r.repName, repCode: r.repCode, principal: r.principal })));
  rows.catch(() => (universeCache = null));
  universeCache = { at: Date.now(), rows };
  return rows;
}

const nairobiToday = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });

/** "2026-11" within the last twelve months, as its first day and the day after its last (UTC midnight); null for anything else. */
export function reportMonth(value: string | null, now = new Date()): { month: string; start: Date; endExclusive: Date; lastDay: Date } | null {
  const today = nairobiToday(now);
  const month = value || today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) return null;
  const [year, m] = month.split("-").map(Number);
  const back = (Number(today.slice(0, 4)) - year) * 12 + Number(today.slice(5, 7)) - m;
  if (back > MAX_REPORT_MONTHS_BACK) return null;
  const start = new Date(Date.UTC(year, m - 1, 1));
  const endExclusive = new Date(Date.UTC(year, m, 1));
  const monthEnd = new Date(endExclusive.getTime() - 86_400_000);
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  return { month, start, endExclusive, lastDay: monthEnd > todayDate ? todayDate : monthEnd };
}

export async function loadRepOrders(codes: string[], window: NonNullable<ReturnType<typeof reportMonth>>) {
  const [{ analysis, lastSync }, universe, roster] = await Promise.all([loadOrderDelivery(window.start, window.lastDay), universeReps(), loadRosterNames()]);
  const match = orderRepMatcher(universe, roster, codes);
  const mine = analysis.orders.filter((o) => match(o.source, o.repName, o.ref) !== null);
  // SAP's sales are only looked up when the orders themselves show no tie to SAP.
  const sapInvoiced = sapInvoicing(mine, false) || (await hasSapSales(codes, roster, window.start));
  const ids = mine.slice(0, MAX_REP_ORDERS).map((o) => o.id);
  const stored = ids.length ? await prisma.sfaOrder.findMany({ where: { id: { in: ids } }, select: { id: true, items: true } }) : [];
  const items = new Map(stored.map((o) => [o.id, Array.isArray(o.items) ? (o.items as unknown as SfaItem[]) : []]));
  return { month: window.month, lastSync, ...shapeRepOrders(mine, items, sapInvoiced) };
}

/** Whether SAP holds sales under the rep's codes, or under a name that is theirs alone, in the report's month or the two before it. */
async function hasSapSales(codes: string[], roster: RosterNames[], monthStart: Date): Promise<boolean> {
  const date = { gte: new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() - 2, 1)) };
  if (await prisma.dailySalesRepActual.findFirst({ where: { date, employeeCode: { in: codes } }, select: { id: true } })) return true;
  const names = [...new Set(roster.filter((e) => codes.includes(e.employeeCode)).flatMap((e) => [e.pineName, e.sapName]).map((n) => n?.trim() ?? "").filter(Boolean))];
  if (!names.length) return false;
  const rows = await prisma.dailySalesRepActual.groupBy({
    by: ["sapName", "principal"],
    where: { date, employeeCode: null, OR: names.map((name) => ({ sapName: { equals: name, mode: "insensitive" as const } })) },
  });
  return soldUnderOwnName(rows, roster, codes);
}

export async function loadRepStock(codes: string[]) {
  const [universe, assignments] = await Promise.all([
    universeReps(),
    prisma.teamLeaderAssignment.findMany({ where: { active: true, employeeCode: { in: codes } }, select: { employeeCode: true, principal: true } }),
  ]);
  const principals = repPrincipals(universe, assignments, codes);
  const wanted = new Set(principals.map(principalId));
  const stock = await prisma.stockActual.findMany({ select: { principal: true, itemCode: true, item: true, openingVolume: true, openingPcs: true, sourceDate: true } });
  return shapeRepStock(stock.filter((r) => wanted.has(principalId(r.principal))), principals);
}

/** The roster's names, plus the SAP salesperson each employee is linked to in the rep directory. */
async function sapRoster(): Promise<RosterNames[]> {
  const [roster, links] = await Promise.all([loadRosterNames(), prisma.employeeRepLink.findMany({ where: { source: "SAP" }, select: { employeeCode: true, sourceKey: true } })]);
  const entries = links.length
    ? await prisma.repDirectoryEntry.findMany({ where: { source: "SAP", sourceKey: { in: links.map((l) => l.sourceKey) } }, select: { sourceKey: true, displayName: true } })
    : [];
  const names = new Map(entries.map((e) => [e.sourceKey, e.displayName]));
  return [...roster, ...links.flatMap((l) => (names.has(l.sourceKey) ? [{ employeeCode: l.employeeCode, pineName: null, sapName: names.get(l.sourceKey)! }] : []))];
}

export async function loadRepCredits(codes: string[], window: NonNullable<ReturnType<typeof reportMonth>>) {
  const range = { gte: window.start, lt: window.endExclusive };
  const [held, pairs, roster, universe] = await Promise.all([
    prisma.salesLineMonth.findFirst({ where: { year: window.month.slice(0, 4), monthIndex: window.start.getUTCMonth() }, select: { syncedAt: true } }),
    prisma.salesLine.groupBy({ by: ["salesEmployee", "principal"], where: { docType: "CREDIT_NOTE", docDate: range } }),
    sapRoster(),
    universeReps(),
  ]);
  const asked = new Set(codes);
  const employeeFor = sapNameResolver(roster);
  const mine = pairs.filter((p) => asked.has(employeeFor(p.salesEmployee, p.principal) ?? ""));
  const lines = mine.length
    ? await prisma.salesLine.findMany({
        where: { docType: "CREDIT_NOTE", docDate: range, OR: mine.map((p) => ({ salesEmployee: p.salesEmployee, principal: p.principal })) },
        select: { docEntry: true, docNum: true, docDate: true, customerName: true, sfaName: true, principal: true, itemName: true, quantity: true, packSize: true, salesAmount: true, remarks: true },
      })
    : [];

  // Centegy's own returns, only for the codes that are Leverage reps (another system's code could repeat a Centegy one).
  const leverage = [...new Set(universe.filter((r) => r.source === "LEVERAGE" && r.repCode && asked.has(r.repCode)).map((r) => r.repCode as string))];
  const returns = leverage.length
    ? await prisma.salesReturnLine.findMany({
        where: { documentType: { in: ["18", "19"] }, deliveryDate: range, salesRepCode: { in: leverage } },
        select: { invoiceNo: true, deliveryDate: true, routeName: true, storageLocation: true, skuDesc: true, saleQtyPieces: true, piecesPerCase: true, netSale: true, documentTypeDesc: true },
      })
    : [];

  return {
    month: window.month,
    /** When SAP's lines for the month were last read; null when the month is not stored, so SAP credit notes cannot be shown. */
    dataAsOf: held?.syncedAt.toISOString() ?? null,
    creditNotes: held ? shapeRepCreditNotes(lines.map((l) => ({ ...l, date: l.docDate.toISOString().slice(0, 10) }))) : [],
    distributorReturns: shapeDistributorReturns(
      returns.map((r) => ({
        invoiceNo: r.invoiceNo,
        date: r.deliveryDate.toISOString().slice(0, 10),
        customerName: r.routeName,
        principal: `Unilever-${SALES_RETURNS_BRANCH_LABELS[r.storageLocation] ?? r.storageLocation}`,
        itemName: r.skuDesc,
        qtyPieces: r.saleQtyPieces,
        piecesPerCase: r.piecesPerCase,
        netSale: r.netSale,
        documentType: r.documentTypeDesc,
      })),
    ),
  };
}
