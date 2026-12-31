// The stored invoice lines (SalesLine) at the grain Performance Analysis keeps: document type x customer x item x warehouse x rep, per month.
// The rep is the document's salesperson, as Sales Performance counts it. Gross profit is the dashboard's measure: price before discount less
// the purchase price, and nothing on a line given away free. Postgres only.
import { prisma } from "@/lib/db";
import type { PerformanceLineRow } from "../transform/buildPerformanceLines";

const firstOfMonth = (year: number, monthIndex: number) => new Date(Date.UTC(year, monthIndex, 1));

export function loadMonthRows(year: number, monthIndex: number): Promise<PerformanceLineRow[]> {
  return prisma.$queryRaw<PerformanceLineRow[]>`
    SELECT ${year}::int AS year, ${monthIndex + 1}::int AS "monthNo",
      CASE WHEN l."docType" = 'CREDIT_NOTE' THEN 'Credit Note' ELSE 'Invoice' END AS "docType",
      l."cardCode" AS "customerCode", coalesce(nullif(trim(l."customerName"), ''), '(Unknown Customer)') AS "customerName",
      l."itemCode", max(l."itemName") AS "itemName", l."whsCode", l.principal,
      coalesce(nullif(trim(d."repName"), ''), nullif(trim(l."salesEmployee"), ''), '(Unassigned)') AS "sapName",
      sum(l.quantity)::float8 AS "qtySold", max(l."packSize")::float8 AS "packSize", sum(l."salesAmount")::float8 AS "salesAmount",
      sum(CASE WHEN l.quantity <> 0 AND abs(coalesce(l."priceBeforeDiscount", 0)) < 0.01 THEN 0
        ELSE l.quantity * (coalesce(l."priceBeforeDiscount", 0) - coalesce(l."unitCost", 0)) END)::float8 AS "grossMargin"
    FROM "SalesLine" l LEFT JOIN "SalesDocument" d ON d."docType" = l."docType" AND d."docNum" = l."docNum"
    WHERE l."docDate" >= ${firstOfMonth(year, monthIndex)}::date AND l."docDate" < ${firstOfMonth(year, monthIndex + 1)}::date
    GROUP BY 3, 4, 5, 6, 8, 9, 10`;
}

/** What each month's lines and main figures come to. A month is built again only when this changes. */
export async function monthMarks(year: number): Promise<Map<number, string>> {
  const rows = await prisma.$queryRaw<{ monthIndex: number; mark: string }[]>`
    WITH lines AS (
      SELECT extract(month FROM "docDate")::int - 1 AS "monthIndex",
        concat_ws('|', count(*), round(sum("salesAmount")::numeric, 2), round(sum(quantity)::numeric, 2), max("updatedAt"), sum(hashtext(principal)::bigint)) AS mark
      FROM "SalesLine" WHERE "docDate" >= ${firstOfMonth(year, 0)}::date AND "docDate" < ${firstOfMonth(year + 1, 0)}::date GROUP BY 1
    ), main AS (
      SELECT "monthIndex", concat_ws('|', round(sum(revenue)::numeric, 2), round(sum("grossProfit")::numeric, 2)) AS mark FROM "SalesRecord" WHERE year = ${String(year)} GROUP BY 1
    )
    SELECT "monthIndex", concat_ws('|', lines.mark, main.mark) AS mark FROM lines LEFT JOIN main USING ("monthIndex")`;
  return new Map(rows.map((row) => [row.monthIndex, row.mark]));
}
