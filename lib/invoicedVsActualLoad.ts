// Reads what lib/invoicedVsActual.ts sets side by side. Server only.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { splitCounted, type DashboardCheck, type DashboardSales, type InvoicedGroup } from "@/lib/invoicedVsActual";

/** The lines from `from` (first day) up to but not including `toExclusive`, grouped by month, principal and document type. */
async function loadInvoicedGroups(from: Date, toExclusive: Date): Promise<InvoicedGroup[]> {
  const rows = await prisma.$queryRaw<
    { month: string; principal: string; docType: string; lines: number; missing: number; lineTotal: number; vat: number; salesAmount: number; orderValue: number; orderLines: number }[]
  >(Prisma.sql`
    SELECT to_char("docDate", 'YYYY-MM') AS month, principal, "docType",
      COUNT(*)::int AS lines,
      COUNT(*) FILTER (WHERE "lineTotal" IS NULL)::int AS missing,
      COALESCE(SUM("lineTotal"), 0)::float8 AS "lineTotal",
      COALESCE(SUM("vatAmount"), 0)::float8 AS vat,
      COALESCE(SUM("salesAmount"), 0)::float8 AS "salesAmount",
      COALESCE(SUM("orderValue"), 0)::float8 AS "orderValue",
      COUNT("orderValue")::int AS "orderLines"
    FROM "SalesLine"
    WHERE "docDate" >= ${from} AND "docDate" < ${toExclusive}
    GROUP BY 1, 2, 3
  `);
  return rows.map((r) => ({ ...r, docType: r.docType === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE" }));
}

export interface CountedSales {
  groups: InvoicedGroup[];
  dashboard: DashboardCheck;
}

/** The lines the dashboard counts, for the principals in scope, with how they stand against its own total. */
export async function loadCountedSales(from: Date, toExclusive: Date, inScope: (principal: string) => boolean): Promise<CountedSales> {
  const monthNo = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
  const [first, end] = [monthNo(from), monthNo(toExclusive)];
  // One statement each, at the same moment: a refresh between them would read as a difference.
  const [all, main, principals, held] = await Promise.all([
    loadInvoicedGroups(from, toExclusive),
    prisma.$queryRaw<DashboardSales[]>`
      SELECT year || '-' || lpad(("monthIndex" + 1)::text, 2, '0') AS month, principal, sum(revenue)::float8 AS sales
      FROM "SalesRecord" WHERE year::int * 12 + "monthIndex" >= ${first} AND year::int * 12 + "monthIndex" < ${end} GROUP BY 1, 2`,
    prisma.principal.findMany({ where: { status: "Active" }, select: { principal: true } }),
    prisma.salesLineMonth.findMany(),
  ]);
  const dashboard = main.filter((row) => inScope(row.principal));
  const { counted, leftOut } = splitCounted(all.filter((g) => inScope(g.principal)), dashboard, new Set(principals.map((p) => p.principal)));
  // Months never read from SAP have no lines to set against the dashboard's.
  const months = new Set(all.map((g) => g.month));
  const sales = dashboard.filter((row) => months.has(row.month)).reduce((sum, row) => sum + row.sales, 0);
  const actual = counted.reduce((sum, g) => sum + g.salesAmount, 0);
  const reads = held.filter((m) => Number(m.year) * 12 + m.monthIndex >= first && Number(m.year) * 12 + m.monthIndex < end).map((m) => m.syncedAt.getTime());
  return {
    groups: counted,
    dashboard: { sales: Math.round(sales * 100) / 100, difference: Math.round((sales - actual) * 100) / 100, readAt: reads.length > 0 ? new Date(Math.max(...reads)).toISOString() : null, leftOut },
  };
}
