// One-off clean-up of 31 December 2026: removes rows that were counted twice from the daily and rep sales tables, then brings every table's
// cost and profit to the main one for closed months.
//
// Uploads used to add and update rows but never clear them, so a rep renamed or moved in SAP kept a row under the old name. Such a row was
// last written before the month's latest load. It is removed only where a principal's old rows add up exactly to what the table holds above
// (or below) the main sales table; anything else is left and reported. Uploads now replace whole months, so this is not needed again.
//
//   npx tsx scripts/sales-tables-in-step-2026-12.ts            does everything on temporary copies and prints the result
//   npx tsx scripts/sales-tables-in-step-2026-12.ts --apply    keeps it
try {
  process.loadEnvFile(".env");
} catch {
  // env vars may already be provided by the container
}

import { Prisma } from "@prisma/client";
import { prisma } from "../lib/db";
import { alignClosedMonths, compareSalesTables, FOLLOWERS, type TableGap } from "../lib/salesTables";

const APPLY = process.argv.includes("--apply");
const TABLES = [
  { table: "DailySalesActual", month: `to_char(date, 'YYYY-MM')`, from: `date >= '2026-01-01'` },
  { table: "SalesRepActual", month: `year || '-' || lpad(("monthIndex" + 1)::text, 2, '0')`, from: "true" },
  { table: "DailySalesRepActual", month: `to_char(date, 'YYYY-MM')`, from: `date >= '2026-01-01'` },
] as const;

function removeLeftovers(tx: Prisma.TransactionClient, { table, month, from }: (typeof TABLES)[number]) {
  return tx.$queryRaw<{ month: string; principal: string; rows: number; sales: number }[]>(Prisma.raw(`
    WITH r AS (SELECT id, ${month} AS month, principal, revenue, "updatedAt"::date AS loaded FROM "${table}" WHERE ${from}),
    last AS (SELECT month, max(loaded) AS loaded FROM r GROUP BY 1),
    marked AS (SELECT r.*, r.loaded < last.loaded AS old FROM r JOIN last USING (month) WHERE principal NOT IN (SELECT principal FROM "Principal" WHERE status <> 'Active')),
    main AS (SELECT year || '-' || lpad(("monthIndex" + 1)::text, 2, '0') AS month, principal, sum(revenue) AS revenue FROM "SalesRecord" GROUP BY 1, 2),
    sums AS (SELECT month, principal, sum(revenue) AS total, coalesce(sum(revenue) FILTER (WHERE old), 0) AS old FROM marked GROUP BY 1, 2),
    exact AS (SELECT s.month, s.principal, s.old FROM sums s LEFT JOIN main m USING (month, principal) WHERE abs(s.total - coalesce(m.revenue, 0) - s.old) < 0.5),
    gone AS (
      DELETE FROM "${table}" t USING marked, exact
      WHERE t.id = marked.id AND marked.old AND exact.month = marked.month AND exact.principal = marked.principal AND (abs(exact.old) >= 0.5 OR marked.revenue = 0)
      RETURNING marked.month, marked.principal, marked.revenue
    )
    SELECT month, principal, count(*)::int AS rows, sum(revenue)::float8 AS sales FROM gone GROUP BY 1, 2 ORDER BY 1, 2`));
}

const money = (n: number) => Math.round(n).toLocaleString("en-KE");

function report(title: string, gaps: TableGap[]) {
  const sums = new Map<string, { n: number; sales: number; profit: number }>();
  for (const g of gaps) {
    const at = sums.get(g.table) ?? { n: 0, sales: 0, profit: 0 };
    sums.set(g.table, { n: at.n + 1, sales: at.sales + Math.abs(g.sales), profit: at.profit + Math.abs(g.profit) });
  }
  console.log(`${title}: ${gaps.length} differences from the main table`);
  for (const [table, s] of sums) console.log(`  ${table}: ${s.n}, sales out by ${money(s.sales)}, profit out by ${money(s.profit)}`);
  if (gaps.length <= 25) for (const g of gaps) console.log(`    ${g.month} ${g.table}, ${g.principal}: sales ${money(g.sales)}, profit ${money(g.profit)}`);
}

async function main() {
  await prisma.$transaction(
    async (tx) => {
      // Unqualified names find a temporary table first, so a rehearsal neither locks nor changes the live ones.
      if (!APPLY) for (const table of ["SalesRecord", ...FOLLOWERS.map((f) => f.table)]) await tx.$executeRaw(Prisma.raw(`CREATE TEMP TABLE "${table}" ON COMMIT DROP AS TABLE public."${table}"`));
      const mainSum = () => tx.$queryRaw<{ s: number; p: number; n: number }[]>`SELECT sum(revenue)::float8 AS s, sum("grossProfit")::float8 AS p, count(*)::int AS n FROM "SalesRecord"`;
      const [before] = await mainSum();
      report("Before", await compareSalesTables(tx));
      for (const source of TABLES) {
        const gone = await removeLeftovers(tx, source);
        console.log(`${source.table}: ${gone.reduce((s, g) => s + g.rows, 0)} leftover rows removed, ${money(gone.reduce((s, g) => s + g.sales, 0))}, in ${gone.length} principal-months`);
      }
      const periods = await tx.salesRecord.findMany({ distinct: ["year", "monthIndex"], select: { year: true, monthIndex: true } });
      console.log("Rows brought to the main table's cost and profit:", JSON.stringify(await alignClosedMonths(tx, periods)));
      console.log("The same again, which must change nothing:", JSON.stringify(await alignClosedMonths(tx, periods)));
      report("After", await compareSalesTables(tx));
      const [after] = await mainSum();
      if (after.n !== before.n || Math.abs(after.s - before.s) > 0.01 || Math.abs(after.p - before.p) > 0.01) throw new Error("The main table changed. Nothing was kept.");
    },
    { timeout: 300_000, maxWait: 10_000 }
  );
  console.log(APPLY ? "APPLIED." : "DRY RUN on temporary copies, nothing changed. Add --apply to do it.");
}

main()
  .catch((error) => {
    console.error("FAILED, nothing was kept:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
