// Loads what the Sales Performance extract (lib/salesRangeExport.ts) needs from the SAP daily feed, for app/api/sales/range/export. Server only.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getLiveDataset } from "@/lib/datasetStore";
import { normalizePrincipalKey } from "@/lib/normalize";
import { nairobiToday, previousPeriod, sameDatesLastYear, type RangeGroupBy } from "@/lib/salesRange";
import { RAW_ROW_LIMIT, type CustomerData, type ExportSection, type PrincipalTargetRow, type RangeExportInput, type RepItemData, type RepItemLine, type RepItemTotal } from "@/lib/salesRangeExport";
import type { TeamLeaderScope } from "@/lib/teamLeaderScope";

const startOf = (value: string) => new Date(`${value}T00:00:00Z`);

/** The range [from, to] inclusive, as a half-open Prisma date filter. */
function dateFilter(from: string, to: string) {
  const end = startOf(to);
  end.setUTCDate(end.getUTCDate() + 1);
  return { gte: startOf(from), lt: end };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/** The extract's input, scoped like the Date range view (app/api/sales/range): the principals asked for, else a scoped login's own, and a
 *  scoped login's own reps only. */
export async function loadRangeExport({ section, from, to, groupBy, requested, scope }: {
  section: ExportSection;
  from: string;
  to: string;
  groupBy: RangeGroupBy;
  requested: string[];
  scope: TeamLeaderScope | null;
}): Promise<RangeExportInput> {
  const principals = requested.length > 0 ? requested : scope ? scope.principals : null;
  const principalWhere = principals ? { principal: { in: principals } } : {};
  const repWhere = scope ? { ...principalWhere, employeeCode: { in: scope.employeeCodes } } : principalWhere;
  const previous = previousPeriod(from, to);
  const lastYear = sameDatesLastYear(from, to);
  const [current, prior, yearAgo, latest, dataset] = await Promise.all([
    prisma.dailySalesActual.groupBy({ by: ["date", "principal"], where: { ...principalWhere, date: dateFilter(from, to) }, _sum: { revenue: true, cogs: true, grossProfit: true } }),
    prisma.dailySalesActual.groupBy({ by: ["date", "principal"], where: { ...principalWhere, date: dateFilter(previous.from, previous.to) }, _sum: { revenue: true, cogs: true, grossProfit: true } }),
    prisma.dailySalesActual.groupBy({ by: ["date", "principal"], where: { ...principalWhere, date: dateFilter(lastYear.from, lastYear.to) }, _sum: { revenue: true, cogs: true, grossProfit: true } }),
    prisma.dailySalesActual.findFirst({ where: principalWhere, orderBy: { date: "desc" }, select: { date: true } }),
    getLiveDataset(),
  ]);
  const daily = (rows: typeof current) =>
    rows.map((row) => ({ date: day(row.date), principal: row.principal, revenue: row._sum.revenue ?? 0, cogs: row._sum.cogs ?? 0, grossProfit: row._sum.grossProfit ?? 0 }));

  // Targets as the page pro-rates them: the monthly targets of the principals in view (the selection, else the login's own).
  const targetKeys = principals ? new Set(principals.map(normalizePrincipalKey)) : null;
  const targets: PrincipalTargetRow[] = (dataset?.monthlySales ?? [])
    .filter((row) => !targetKeys || targetKeys.has(row.principalKey))
    .map((row) => ({ year: row.year, monthIndex: row.monthIndex, target: row.target, principal: row.principal }));

  const input: RangeExportInput = {
    section,
    from,
    to,
    groupBy,
    principalsLabel: requested.length > 0 ? requested.join(", ") : scope ? `Your principals (${scope.principals.join(", ")})` : "All principals",
    today: nairobiToday(),
    generatedAt: new Date().toLocaleString("en-GB", { timeZone: "Africa/Nairobi" }),
    latestDate: latest ? day(latest.date) : null,
    daily: daily(current),
    previous: { ...previous, daily: daily(prior) },
    lastYear: { ...lastYear, daily: daily(yearAgo) },
    targets,
  };

  if (section === "reps") {
    const [lines, priorReps] = await Promise.all([
      prisma.dailySalesRepActual.findMany({
        where: { ...repWhere, date: dateFilter(from, to) },
        select: { date: true, principal: true, location: true, sapName: true, employeeCode: true, employeeName: true, revenue: true, grossProfit: true, cases: true },
      }),
      prisma.dailySalesRepActual.groupBy({ by: ["sapName", "employeeCode"], where: { ...repWhere, date: dateFilter(previous.from, previous.to) }, _sum: { revenue: true } }),
    ]);
    input.repLines = lines.map((line) => ({ ...line, date: day(line.date) }));
    input.repPrevious = new Map(priorReps.map((row) => [`${row.employeeCode ?? ""}|${row.sapName}`, row._sum.revenue ?? 0]));
    input.repItems = await loadRepItems(from, to, previous, principals, scope);
  }

  if (section === "customers") {
    input.customers = await loadCustomers(from, to, principals);
    const earliest = await prisma.dailyBrandCustomerActual.findFirst({ orderBy: { date: "asc" }, select: { date: true } });
    input.customerDataFrom = earliest ? day(earliest.date) : null;
  }
  return input;
}

/** Customer and brand totals over the whole range, worked out by the database (a long range holds millions of daily lines), and the first
 *  RAW_ROW_LIMIT daily lines. */
async function loadCustomers(from: string, to: string, principals: string[] | null): Promise<CustomerData> {
  const range = dateFilter(from, to);
  const where = Prisma.sql`date >= ${range.gte}::date AND date < ${range.lt}::date ${principals ? Prisma.sql`AND principal IN (${Prisma.join(principals)})` : Prisma.empty}`;
  const [customers, brands, customerBrands, lines, count] = await Promise.all([
    prisma.$queryRaw<CustomerData["customers"]>(Prisma.sql`
      SELECT "customerName", "sapName", SUM(revenue)::float8 AS revenue, SUM("grossProfit")::float8 AS "grossProfit", SUM(cases)::float8 AS cases,
        COUNT(DISTINCT date)::int AS days, string_agg(DISTINCT principal, ', ' ORDER BY principal) AS principals, COUNT(DISTINCT (principal, brand))::int AS brands
      FROM "DailyBrandCustomerActual" WHERE ${where}
      GROUP BY "customerName", "sapName"
    `),
    prisma.$queryRaw<CustomerData["brands"]>(Prisma.sql`
      SELECT principal, brand, SUM(revenue)::float8 AS revenue, SUM("grossProfit")::float8 AS "grossProfit", SUM(cases)::float8 AS cases,
        COUNT(DISTINCT ("customerName", "sapName"))::int AS customers
      FROM "DailyBrandCustomerActual" WHERE ${where}
      GROUP BY principal, brand
    `),
    prisma.$queryRaw<CustomerData["customerBrands"]>(Prisma.sql`
      SELECT "customerName", "sapName", principal, brand, SUM(revenue)::float8 AS revenue, SUM("grossProfit")::float8 AS "grossProfit", SUM(cases)::float8 AS cases
      FROM "DailyBrandCustomerActual" WHERE ${where}
      GROUP BY "customerName", "sapName", principal, brand
    `),
    prisma.$queryRaw<(Omit<CustomerData["lines"][number], "date"> & { date: string })[]>(Prisma.sql`
      SELECT to_char(date, 'YYYY-MM-DD') AS date, principal, brand, "sapName", "customerName", revenue, "grossProfit", cases
      FROM "DailyBrandCustomerActual" WHERE ${where}
      ORDER BY date, "customerName", principal, brand
      LIMIT ${RAW_ROW_LIMIT}
    `),
    prisma.$queryRaw<{ count: number }[]>(Prisma.sql`SELECT COUNT(*)::int AS count FROM "DailyBrandCustomerActual" WHERE ${where}`),
  ]);
  return { customers, brands, customerBrands, lines, lineCount: count[0]?.count ?? 0 };
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The calendar months a range touches, as { year, monthIndex }. */
function monthsOf(from: string, to: string): { year: string; monthIndex: number }[] {
  const months: { year: string; monthIndex: number }[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7)) - 1;
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7)) - 1;
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push({ year: String(year), monthIndex: month });
    month += 1;
    if (month === 12) {
      month = 0;
      year += 1;
    }
  }
  return months;
}

/** Each rep's item sales from the SAP product lines (SalesLine), over the range and the previous period, worked out by the database, and the
 *  first RAW_ROW_LIMIT daily lines. Scoped like the rep sheets: the principals in view, and a scoped login's own reps only. */
async function loadRepItems(from: string, to: string, previous: { from: string; to: string }, principals: string[] | null, scope: TeamLeaderScope | null): Promise<RepItemData> {
  let repNames: string[] | null = null;
  if (scope) {
    const rows = await prisma.dailySalesRepActual.groupBy({ by: ["sapName"], where: { employeeCode: { in: scope.employeeCodes } } });
    repNames = rows.map((row) => row.sapName);
  }
  const filters = (range: { from: string; to: string }) => {
    const dates = dateFilter(range.from, range.to);
    return Prisma.sql`"docDate" >= ${dates.gte}::date AND "docDate" < ${dates.lt}::date${principals ? Prisma.sql` AND principal IN (${Prisma.join(principals)})` : Prisma.empty}${repNames ? (repNames.length > 0 ? Prisma.sql` AND "salesEmployee" IN (${Prisma.join(repNames)})` : Prisma.sql` AND FALSE`) : Prisma.empty}`;
  };
  const measures = Prisma.sql`SUM(quantity)::float8 AS quantity, SUM(CASE WHEN "packSize" > 0 THEN quantity / "packSize" ELSE 0 END)::float8 AS cases, SUM("salesAmount")::float8 AS revenue`;
  const totals = (range: { from: string; to: string }) =>
    prisma.$queryRaw<RepItemTotal[]>(Prisma.sql`
      SELECT "salesEmployee" AS "sapName", principal, "itemCode", MAX("itemName") AS "itemName", ${measures}
      FROM "SalesLine" WHERE ${filters(range)}
      GROUP BY "salesEmployee", principal, "itemCode"
    `);
  const current = { from, to };
  const [currentTotals, previousTotals, lines, count, held] = await Promise.all([
    totals(current),
    totals(previous),
    prisma.$queryRaw<RepItemLine[]>(Prisma.sql`
      SELECT to_char("docDate", 'YYYY-MM-DD') AS date, "salesEmployee" AS "sapName", principal, "itemCode", MAX("itemName") AS "itemName", ${measures}
      FROM "SalesLine" WHERE ${filters(current)}
      GROUP BY "docDate", "salesEmployee", principal, "itemCode"
      ORDER BY "docDate", "salesEmployee", principal, "itemCode"
      LIMIT ${RAW_ROW_LIMIT}
    `),
    prisma.$queryRaw<{ count: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS count FROM (SELECT 1 FROM "SalesLine" WHERE ${filters(current)} GROUP BY "docDate", "salesEmployee", principal, "itemCode") grouped
    `),
    prisma.salesLineMonth.findMany({ select: { year: true, monthIndex: true } }),
  ]);
  const heldKeys = new Set(held.map((month) => `${month.year}-${month.monthIndex}`));
  const missingMonths = monthsOf(from, to)
    .filter((month) => !heldKeys.has(`${month.year}-${month.monthIndex}`))
    .map((month) => `${MONTH_NAMES[month.monthIndex]} ${month.year}`);
  return { totals: currentTotals, previous: previousTotals, lines, lineCount: count[0]?.count ?? 0, missingMonths };
}
