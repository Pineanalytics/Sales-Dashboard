// Performance Analysis refresh: builds the year's lines (PerformanceLine) from the stored SAP invoice lines (SalesLine), one calendar month at a
// time, and holds gross profit to the margin of the main sales table (SalesRecord). The page then aggregates those lines for whatever period and
// principals a viewer selects. It reads Postgres only, so its totals are those of the invoice lines and it puts no load on SAP.
//
// Runs every 30 minutes after the sales-lines job (scripts/continuous-sync-worker.ts, job "performance"). A month is built again only when its
// lines, its main figures or the principal list changed; writes are one transaction per month. In January the year before is kept up too.
//
//   npm run performance:sync                        this year (and last month's), the months that changed
//   npm run performance:sync -- --all --year=2026   every month of a year
//   npm run performance:sync -- --dry-run           build + tie-out, write nothing
try {
  process.loadEnvFile(process.env.PERFORMANCE_ENV_FILE ?? ".env");
} catch {
  // env vars may already be provided by the container
}

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { PerfLine } from "@/lib/performanceAnalysis/types";
import { loadPrincipals, loadWarehouses } from "../reference/loadFromDb";
import { buildPerformanceLines, holdMonthGp, storedTotalsKey, type StoredMonthTotals } from "../transform/buildPerformanceLines";
import { loadMonthRows, monthMarks } from "./lines";

const INSERT_CHUNK = 4000;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

/** The Nairobi calendar date (YYYY-MM-DD) of `instant`. */
function nairobiDate(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

interface MonthState {
  mark: string;
  lines: number;
  excludedSales: number;
  excludedLines: number;
}
type Payload = { excludedSales: number; excludedLines: number; months: Record<string, MonthState> };

/** Replaces one month's stored lines in a single transaction, so readers see the old month or the new one, never half. */
async function replaceMonth(year: number, monthIndex: number, lines: PerfLine[]): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await tx.performanceLine.deleteMany({ where: { year, monthIndex } });
      for (let start = 0; start < lines.length; start += INSERT_CHUNK) {
        // One bound value a batch (see app/api/sales/upload-sales-lines/route.ts).
        await tx.$executeRaw`
          INSERT INTO "PerformanceLine" (year, "monthIndex", doc, "customerCode", "customerName", rep, principal, "itemCode", "itemName", warehouse, cases, sales, gp)
          SELECT ${year}::int, ${monthIndex}::int, doc, "customerCode", "customerName", rep, principal, "itemCode", "itemName", warehouse, cases, sales, gp
          FROM jsonb_to_recordset(${JSON.stringify(lines.slice(start, start + INSERT_CHUNK))}::jsonb)
            AS l(doc text, "customerCode" text, "customerName" text, rep text, principal text, "itemCode" text, "itemName" text, warehouse text, cases float8, sales float8, gp float8)`;
      }
    },
    { timeout: 300_000, maxWait: 60_000 }
  );
}

async function buildYear(year: number, today: string, dryRun: boolean): Promise<void> {
  const [warehouses, principals, marks, records, snapshot] = await Promise.all([
    loadWarehouses(),
    loadPrincipals(),
    monthMarks(year),
    prisma.salesRecord.findMany({ where: { year: String(year) }, select: { monthIndex: true, principal: true, revenue: true, grossProfit: true } }),
    prisma.performanceAnalysisSnapshot.findUnique({ where: { year } }),
  ]);
  if (marks.size === 0) return console.log(`[performance] ${year}: no invoice lines held.`);

  const label = (monthIndex: number) => `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  const stored = new Map<string, StoredMonthTotals>();
  for (const record of records) {
    const key = storedTotalsKey(label(record.monthIndex), record.principal);
    const existing = stored.get(key) ?? { revenue: 0, grossProfit: 0 };
    stored.set(key, { revenue: existing.revenue + record.revenue, grossProfit: existing.grossProfit + record.grossProfit });
  }
  const names = createHash("sha256")
    .update(JSON.stringify([principals.map((p) => [p.principal, p.mainPrincipal, p.status]).sort(), warehouses.map((w) => [w.warehouseCode, w.warehouseName]).sort()]))
    .digest("hex")
    .slice(0, 12);
  const before = ((snapshot?.payload ?? {}) as Partial<Payload>).months ?? {};
  const months: Record<string, MonthState> = {};

  for (const monthIndex of [...marks.keys()].sort((a, b) => a - b)) {
    const month = label(monthIndex);
    const mark = `${marks.get(monthIndex)}|${names}`;
    if (!flag("all") && before[month]?.mark === mark) {
      months[month] = before[month];
      continue;
    }
    const built = buildPerformanceLines(await loadMonthRows(year, monthIndex), warehouses, principals, stored);
    const held = holdMonthGp(built, stored);
    const sales = built.lines.reduce((sum, line) => sum + line.sales, 0);
    const main = records.filter((r) => r.monthIndex === monthIndex).reduce((sum, r) => sum + r.revenue, 0);
    console.log(`[performance] ${month}: ${built.lines.length} lines, sales ${Math.round(sales)} against ${Math.round(main)} on the dashboard (${Math.round(sales - main)}), ${held} principals held to its margin, ${built.excludedLines} lines left out (${Math.round(built.excludedSales)}).`);
    if (!dryRun) await replaceMonth(year, monthIndex, built.lines);
    months[month] = { mark, lines: built.lines.length, excludedSales: built.excludedSales, excludedLines: built.excludedLines };
  }

  const total = (pick: (state: MonthState) => number) => Object.values(months).reduce((sum, state) => sum + pick(state), 0);
  const lineCount = total((state) => state.lines);
  if (dryRun) return console.log(`[performance] ${year}: dry run, nothing written.`);
  const payload: Payload = { excludedSales: Math.round(total((state) => state.excludedSales)), excludedLines: total((state) => state.excludedLines), months };
  const meta = { year, generatedAt: new Date(), asOf: today.startsWith(String(year)) ? today : `${year}-12-31`, lineCount, payload: payload as unknown as Prisma.InputJsonValue };
  await prisma.performanceAnalysisSnapshot.upsert({ where: { year }, create: meta, update: meta });
  console.log(`[performance] ${year}: ${lineCount} lines held.`);
}

async function main() {
  const now = new Date();
  const today = nairobiDate(now);
  const asked = option("year");
  if (asked !== undefined && !/^20\d{2}$/.test(asked)) throw new Error("--year must be a calendar year.");
  // Last month is still corrected this month, so in January that is a month of the year before.
  const lastMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
  const years = asked ? [Number(asked)] : [...new Set([lastMonth.getUTCFullYear(), Number(today.slice(0, 4))])];
  for (const year of years) await buildYear(year, today, flag("dry-run"));
}

main()
  .catch((err) => {
    console.error("[performance] FAILED:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
