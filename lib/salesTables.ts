// The dashboard keeps SAP's sales in several tables: per principal and month (SalesRecord, the main one), per day, per rep and per customer.
// They are views of the same sales, so their totals must agree. This keeps them so:
//   - a reload replaces a month: a row SAP no longer has, such as a rep's old name, goes (replaceMonths, replaceDays);
//   - a closed month's cost and profit follow the main table, whatever SAP's purchase prices are on the day of a reload (alignClosedMonths);
//   - the daily check compares every table with the main one (compareSalesTables), the stored invoice lines and SFA customer sales included.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { ReplacementPeriod } from "@/lib/salesReplacement";

type Db = Prisma.TransactionClient;

/** Day rows are complete from this month; earlier ones are partial windows kept for comparisons. */
const DAYS_FROM = "2026-01-01";

/** Sales loaded before a principal was switched off are kept: the syncs no longer read them, so a reload has nothing to put in their place. */
const switchedOff = Prisma.sql`SELECT principal FROM "Principal" WHERE status <> 'Active'`;
/** Everything the current transaction wrote carries its start time, so anything older was not in the reload. */
const notReloaded = Prisma.sql`"updatedAt" < now()::timestamp(3) AND principal NOT IN (${switchedOff})`;

const monthNo = (period: ReplacementPeriod) => Number(period.year) * 12 + period.monthIndex;
const firstDay = (month: number) => `${Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, "0")}-01`;
const inMonths = (months: number[]) => Prisma.sql`(year::int * 12 + "monthIndex") IN (${Prisma.join(months)})`;
const inDays = (months: number[]) => Prisma.join(months.map((m) => Prisma.sql`(date >= ${firstDay(m)}::date AND date < ${firstDay(m + 1)}::date)`), " OR ");

/** The months that may be cleared: asked for, and with rows to put in their place. An empty read never empties a month. */
export function replaceableMonths(periods: ReplacementPeriod[], loaded: ReplacementPeriod[]): number[] {
  const held = new Set(loaded.map(monthNo));
  return [...new Set(periods.map(monthNo))].filter((month) => held.has(month));
}

/** Call after the month's rows are written, in the same transaction. Returns how many leftover rows went. */
export const replaceMonths = (tx: Db, table: "SalesRecord" | "SalesRepActual", months: number[]): Promise<number> =>
  months.length === 0 ? Promise.resolve(0) : tx.$executeRaw`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE ${inMonths(months)} AND ${notReloaded}`;

export const replaceDays = (tx: Db, table: "DailySalesActual" | "DailySalesRepActual", months: number[]): Promise<number> =>
  months.length === 0 ? Promise.resolve(0) : tx.$executeRaw`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE (${inDays(months)}) AND ${notReloaded}`;

interface Follower {
  table: string;
  label: string;
  days: boolean;
  /** The table it follows: the month's main figures, or the day's. */
  main: "SalesRecord" | "DailySalesActual";
  fields: ("grossProfit" | "cogs")[];
  revenue: "revenue" | "netSales";
  /** SFA documents are placed by their largest principal, so only their margin can follow the main table, not their total. */
  marginOnly: boolean;
}

const follower = (table: string, label: string, days: boolean, over: Partial<Follower> = {}): Follower => ({
  table, label, days, main: days ? "DailySalesActual" : "SalesRecord", fields: ["grossProfit"], revenue: "revenue", marginOnly: false, ...over,
});

/** In order: the day table follows the month first, then the other day tables follow it. */
export const FOLLOWERS = [
  follower("DailySalesActual", "Daily sales", true, { main: "SalesRecord", fields: ["cogs", "grossProfit"] }),
  follower("SalesRepActual", "Rep sales", false, { fields: ["cogs", "grossProfit"] }),
  follower("DailySalesRepActual", "Daily rep sales", true, { fields: ["cogs", "grossProfit"] }),
  follower("BrandCustomerActual", "Customer sales", false),
  follower("DailyBrandCustomerActual", "Daily customer sales", true),
  follower("SfaCustomerActual", "SFA customer sales", false, { marginOnly: true }),
  follower("SalesDocument", "SFA documents", true, { main: "SalesRecord", revenue: "netSales", marginOnly: true }),
] as const;
export type FollowerTable = "DailySalesActual" | "SalesRepActual" | "DailySalesRepActual" | "BrandCustomerActual" | "DailyBrandCustomerActual" | "SfaCustomerActual" | "SalesDocument";

/** Gives a group's rows the main table's cost or profit. A small difference is spread over the rows by the size of their revenue. A large one
 *  means the rows were costed at wrong prices, so each takes the main margin instead. Groups whose sales differ from the main table are left
 *  alone: that is a missing or extra row, not a price. */
function alignField(tx: Db, f: Follower, field: "grossProfit" | "cogs", months: number[]): Promise<number> {
  const raw = Prisma.raw;
  const table = raw(`"${f.table}"`);
  const value = raw(`"${field}"`);
  const revenue = raw(`"${f.revenue}"`);
  const date = raw(f.table === "SalesDocument" ? '"docDate"' : "date");
  const byDay = f.main === "DailySalesActual";
  const monthOfDate = (column: Prisma.Sql) => Prisma.sql`(extract(year FROM ${column})::int * 12 + extract(month FROM ${column})::int - 1)`;
  const monthOfRow = raw(`(year::int * 12 + "monthIndex")`);
  const at = byDay ? Prisma.sql`${date}::date` : f.days ? monthOfDate(date) : monthOfRow;
  const mainAt = byDay ? Prisma.sql`date::date` : monthOfRow;
  const span = (column: Prisma.Sql) => Prisma.join(months.map((m) => Prisma.sql`(${column} >= ${firstDay(m)}::date AND ${column} < ${firstDay(m + 1)}::date)`), " OR ");
  const rows = f.days ? Prisma.sql`(${span(date)})` : inMonths(months);
  const mainRows = byDay ? Prisma.sql`(${inDays(months)})` : inMonths(months);
  const sameSales = f.marginOnly ? Prisma.sql`m.revenue <> 0 AND g.revenue / m.revenue BETWEEN 0.5 AND 1.5` : Prisma.sql`abs(g.revenue - m.revenue) < 1`;
  const target = f.marginOnly ? Prisma.sql`m.value * g.revenue / m.revenue` : Prisma.sql`m.value`;
  return tx.$executeRaw`
    WITH g AS (
      SELECT ${at} AS at, principal, sum(${revenue}) AS revenue, sum(abs(${revenue})) AS size, sum(${value}) AS value
      FROM ${table} WHERE ${rows} GROUP BY 1, 2
    ), m AS (
      SELECT ${mainAt} AS at, principal, sum(revenue) AS revenue, sum(${value}) AS value FROM ${raw(`"${f.main}"`)} WHERE ${mainRows} GROUP BY 1, 2
    ), change AS (
      SELECT g.at, g.principal, g.revenue, g.size, ${target} AS target, ${target} - g.value AS gap,
        abs(${target} - g.value) > 0.05 * g.size AND abs(g.revenue) >= 0.5 * g.size AS recost
      FROM g JOIN m ON m.at = g.at AND m.principal = g.principal
      WHERE g.size > 0 AND CASE WHEN ${sameSales} THEN abs(${target} - g.value) > 0.5 ELSE false END
    )
    UPDATE ${table} t
    SET ${value} = CASE
      WHEN c.recost THEN t.${revenue} * c.target / c.revenue
      ELSE t.${value} + c.gap * abs(t.${revenue}) / c.size END
    FROM change c
    WHERE ${raw(byDay ? "t.date::date" : f.days ? `(extract(year FROM t.${f.table === "SalesDocument" ? '"docDate"' : "date"})::int * 12 + extract(month FROM t.${f.table === "SalesDocument" ? '"docDate"' : "date"})::int - 1)` : '(t.year::int * 12 + t."monthIndex")')} = c.at
      AND t.principal = c.principal AND (c.recost OR t.${revenue} <> 0)`;
}

const nairobiMonth = (now: Date) => { const at = new Date(now.getTime() + 3 * 3_600_000); return at.getUTCFullYear() * 12 + at.getUTCMonth(); };

/** Brings closed months' cost and profit to the main table. The running month is left alone: it is still priced from SAP. Returns rows changed per table. */
export async function alignClosedMonths(tx: Db, periods: ReplacementPeriod[], tables?: FollowerTable[], now = new Date()): Promise<Record<string, number>> {
  const months = [...new Set(periods.map(monthNo))].filter((month) => month < nairobiMonth(now));
  const changed: Record<string, number> = {};
  for (const f of FOLLOWERS) {
    if (tables && !tables.includes(f.table as FollowerTable)) continue;
    const at = f.days && f.table !== "SalesDocument" ? months.filter((m) => firstDay(m) >= DAYS_FROM) : months;
    if (at.length === 0) continue;
    let rows = 0;
    for (const field of f.fields) rows = Math.max(rows, await alignField(tx, f, field, at));
    changed[f.table] = rows;
  }
  return changed;
}

const LINES = "Invoice lines";
const SFA = "SFA customer sales";
/** Sales of an item no rule places (UNALLOCATED_PRINCIPAL of the SFA sync). */
const UNALLOCATED = "Unallocated";

export interface TableGap {
  month: string; // YYYY-MM
  table: string;
  principal: string;
  /** The table less the main one. */
  sales: number;
  profit: number;
}

/** Every principal and month where a table differs from the main one. One statement, so all tables are read at the same moment. */
export async function compareSalesTables(tx: Db = prisma, now = new Date()): Promise<TableGap[]> {
  const compared = FOLLOWERS.filter((f) => !f.marginOnly);
  const sources = compared.map((f) => f.days
    ? Prisma.sql`SELECT ${f.label} AS "table", to_char(date, 'YYYY-MM') AS month, principal, sum(revenue) AS sales, sum("grossProfit") AS profit FROM ${Prisma.raw(`"${f.table}"`)} WHERE date >= ${DAYS_FROM}::date GROUP BY 2, 3`
    : Prisma.sql`SELECT ${f.label} AS "table", year || '-' || lpad(("monthIndex" + 1)::text, 2, '0') AS month, principal, sum(revenue) AS sales, sum("grossProfit") AS profit FROM ${Prisma.raw(`"${f.table}"`)} GROUP BY 2, 3`);
  // These two carry their own costs, so only their sales are compared (profit null). They also hold principals the dashboard does not count.
  const from = DAYS_FROM.slice(0, 7);
  sources.push(
    Prisma.sql`SELECT ${LINES} AS "table", to_char("docDate", 'YYYY-MM') AS month, principal, sum("salesAmount") AS sales, NULL::float8 AS profit FROM "SalesLine" WHERE "docDate" >= ${DAYS_FROM}::date GROUP BY 2, 3`,
    Prisma.sql`SELECT ${SFA} AS "table", year || '-' || lpad(("monthIndex" + 1)::text, 2, '0') AS month, principal, sum(revenue) AS sales, NULL::float8 AS profit FROM "SfaCustomerActual" WHERE year >= ${from.slice(0, 4)} GROUP BY 2, 3`
  );
  const labels = Prisma.join([
    ...compared.map((f) => Prisma.sql`(${f.label}, ${f.days ? from : "0000-00"}, true)`),
    ...[LINES, SFA].map((label) => Prisma.sql`(${label}, ${from}, false)`),
  ]);
  const gaps = await tx.$queryRaw<TableGap[]>`
    WITH main AS (
      SELECT year || '-' || lpad(("monthIndex" + 1)::text, 2, '0') AS month, principal, sum(revenue) AS sales, sum("grossProfit") AS profit FROM "SalesRecord" GROUP BY 1, 2
    ), expected AS (
      SELECT t.label AS "table", main.month, main.principal, main.sales, CASE WHEN t.costed THEN main.profit END AS profit
      FROM main JOIN (VALUES ${labels}) AS t(label, since, costed) ON main.month >= t.since
    ), held AS (
      SELECT h.* FROM (${Prisma.join(sources, " UNION ALL ")}) h
      WHERE h."table" NOT IN (${LINES}, ${SFA}) OR h.principal = ${UNALLOCATED} OR h.principal NOT IN (${switchedOff})
        OR EXISTS (SELECT 1 FROM main WHERE main.month = h.month AND main.principal = h.principal)
    )
    SELECT coalesce(e.month, h.month) AS month, coalesce(e."table", h."table") AS "table", coalesce(e.principal, h.principal) AS principal,
      (coalesce(h.sales, 0) - coalesce(e.sales, 0))::float8 AS sales, (coalesce(h.profit, 0) - coalesce(e.profit, 0))::float8 AS profit
    FROM expected e FULL JOIN held h ON h."table" = e."table" AND h.month = e.month AND h.principal = e.principal`;
  const month = nairobiMonth(now);
  const running = firstDay(month).slice(0, 7);
  // The running month is reloaded table by table, so a small difference there is a refresh under way.
  const limit = (gap: TableGap) => (gap.month === running ? 10_000 : 100);
  return gaps.filter((gap) => Math.abs(gap.sales) > limit(gap) || Math.abs(gap.profit) > limit(gap)).sort((a, b) => b.month.localeCompare(a.month) || Math.abs(b.sales) - Math.abs(a.sales) || Math.abs(b.profit) - Math.abs(a.profit));
}
