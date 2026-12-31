// Keeps the principal on stored invoice lines in step. A line is given its principal when it is read; Product Master or a warehouse can change
// afterwards, and the main sales table is then reloaded with the new principal while older lines keep the old one. So every run places the
// stored lines again, one month at a time, and keeps the result where it brings the month to the main table (SalesRecord) or leaves it as close.
import { prisma } from "@/lib/db";
import type { ProductRow } from "../reference/loadFromDb";
import type { WarehouseRow } from "../transform/buildMonthlySales";
import { resolveLinePrincipal } from "../transform/buildSfaSales";

export interface LineGroup {
  month: string; // YYYY-MM
  itemCode: string;
  itemName: string;
  whsCode: string | null;
  principal: string;
  sales: number;
}
export type LineMove = Omit<LineGroup, "sales"> & { to: string; sales: number };

/** How far a month's lines are from the main table, over the principals the main table has. */
function distance(lines: Map<string, number>, main: Map<string, number>): number {
  let total = 0;
  for (const [principal, revenue] of main) total += Math.abs((lines.get(principal) ?? 0) - revenue);
  return total;
}

export function planMoves(groups: LineGroup[], main: { month: string; principal: string; revenue: number }[], resolve: (line: LineGroup) => string): LineMove[] {
  const mainBy = new Map<string, Map<string, number>>();
  for (const row of main) {
    const month = mainBy.get(row.month) ?? new Map<string, number>();
    month.set(row.principal, (month.get(row.principal) ?? 0) + row.revenue);
    mainBy.set(row.month, month);
  }
  const byMonth = new Map<string, LineGroup[]>();
  for (const group of groups) {
    const list = byMonth.get(group.month);
    if (list) list.push(group);
    else byMonth.set(group.month, [group]);
  }
  const moves: LineMove[] = [];
  for (const [month, list] of byMonth) {
    const now = new Map<string, number>();
    const after = new Map<string, number>();
    const monthMoves: LineMove[] = [];
    for (const group of list) {
      const to = resolve(group);
      now.set(group.principal, (now.get(group.principal) ?? 0) + group.sales);
      after.set(to, (after.get(to) ?? 0) + group.sales);
      if (to !== group.principal) monthMoves.push({ ...group, to });
    }
    const against = mainBy.get(month);
    if (monthMoves.length > 0 && (!against || distance(after, against) <= distance(now, against) + 1)) moves.push(...monthMoves);
  }
  return moves;
}

export async function placeStoredLines(products: ProductRow[], warehouses: WarehouseRow[], dryRun: boolean): Promise<LineMove[]> {
  const [groups, records] = await Promise.all([
    prisma.$queryRaw<LineGroup[]>`
      SELECT to_char("docDate", 'YYYY-MM') AS month, "itemCode", "itemName", "whsCode", principal, sum("salesAmount")::float8 AS sales
      FROM "SalesLine" GROUP BY 1, 2, 3, 4, 5`,
    prisma.salesRecord.findMany({ select: { year: true, monthIndex: true, principal: true, revenue: true } }),
  ]);
  const productByItemNo = new Map(products.map((p) => [p.itemNo, p]));
  const warehouseByCode = new Map(warehouses.map((w) => [w.warehouseCode, w]));
  const main = records.map((r) => ({ month: `${r.year}-${String(r.monthIndex + 1).padStart(2, "0")}`, principal: r.principal, revenue: r.revenue }));
  const moves = planMoves(groups, main, (line) => resolveLinePrincipal(line, productByItemNo, warehouseByCode).principal);
  if (moves.length > 0 && !dryRun) {
    // One bound value, however many there are. "updatedAt" stays: it says when SAP was read.
    await prisma.$executeRaw`
      UPDATE "SalesLine" l SET principal = m."to"
      FROM jsonb_to_recordset(${JSON.stringify(moves)}::jsonb) AS m(month text, "itemCode" text, "itemName" text, "whsCode" text, principal text, "to" text)
      WHERE l."itemCode" = m."itemCode" AND l."itemName" = m."itemName" AND l."whsCode" IS NOT DISTINCT FROM m."whsCode" AND l.principal = m.principal
        AND l."docDate" >= (m.month || '-01')::date AND l."docDate" < (m.month || '-01')::date + interval '1 month'`;
  }
  return moves;
}
