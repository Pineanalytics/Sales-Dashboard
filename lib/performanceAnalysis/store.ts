import { prisma } from "@/lib/db";
import { normalizePrincipalKey } from "@/lib/normalize";
import { principalMatcher } from "@/lib/principalSelection";
import { loadLineLocator } from "./lineLocation";
import { aggregatePerformance } from "./aggregate";
import { buildPerformanceDetail, type PerformanceDetail } from "./detail";
import { buildTargetComparison, type TargetInput } from "./targets";
import type { PerfLine, PerformanceMeta, PerformancePayload, PerformanceResponse } from "./types";

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 4;

interface CacheEntry {
  at: number;
  lines: PerfLine[];
}

// Reading ~200k lines is the slow part of a report, and the lines only change when the
// performance job runs, so recent reads are kept briefly. The key includes the run's
// generatedAt, so a fresh run is picked up immediately.
const cache = new Map<string, CacheEntry>();

function remember(key: string, lines: PerfLine[]): void {
  cache.set(key, { at: Date.now(), lines });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Run facts for a calendar year (or the latest year that has been built), or null before the first run. */
export async function getPerformanceMeta(year?: number): Promise<PerformanceMeta | null> {
  const row = year === undefined ? await prisma.performanceAnalysisSnapshot.findFirst({ orderBy: { year: "desc" } }) : await prisma.performanceAnalysisSnapshot.findUnique({ where: { year } });
  if (!row) return null;
  const payload = (row.payload ?? {}) as { excludedSales?: unknown; excludedLines?: unknown };
  return {
    year: row.year,
    generatedAt: row.generatedAt.toISOString(),
    asOf: row.asOf,
    lineCount: row.lineCount,
    excludedSales: typeof payload.excludedSales === "number" ? payload.excludedSales : 0,
    excludedLines: typeof payload.excludedLines === "number" ? payload.excludedLines : 0,
  };
}

const monthKey = (year: number, monthIndex: number) => `${year}-${String(monthIndex + 1).padStart(2, "0")}`;

/** The stored lines of a year, narrowed to the selected principals (an empty list means every principal). */
async function loadLines(meta: PerformanceMeta, selected: string[]): Promise<PerfLine[]> {
  const wanted = new Set(selected.map((key) => normalizePrincipalKey(key)).filter(Boolean));
  const stored = await prisma.performanceLine.groupBy({ by: ["principal"], where: { year: meta.year } });
  const labels = stored.map((row) => row.principal).filter((label) => wanted.size === 0 || wanted.has(normalizePrincipalKey(label)));
  if (labels.length === 0) return [];

  const key = `${meta.year}|${meta.generatedAt}|${wanted.size === 0 ? "ALL" : [...labels].sort().join(",")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.lines;

  const rows = await prisma.performanceLine.findMany({
    where: { year: meta.year, principal: { in: labels } },
    select: { monthIndex: true, doc: true, customerCode: true, customerName: true, rep: true, principal: true, itemCode: true, itemName: true, warehouse: true, cases: true, sales: true, gp: true },
  });
  const lines: PerfLine[] = rows.map((row) => ({
    month: monthKey(meta.year, row.monthIndex),
    doc: row.doc === "credit" ? "credit" : "invoice",
    customerCode: row.customerCode,
    customerName: row.customerName,
    rep: row.rep,
    principal: row.principal,
    itemCode: row.itemCode,
    itemName: row.itemName,
    warehouse: row.warehouse,
    cases: row.cases,
    sales: row.sales,
    gp: row.gp,
  }));
  remember(key, lines);
  return lines;
}

/** The brand's lines narrowed to the selected locations (lib/principalSelection.ts). */
async function atSelectedLocations(lines: PerfLine[], selected: string[]): Promise<PerfLine[]> {
  if (selected.length === 0) return lines;
  const [locate, matches] = [await loadLineLocator(), principalMatcher(selected)];
  return lines.filter((line) => matches(locate(line)));
}

/** Brand-level principal name, as the performance lines are labelled (scripts/db-bridge/transform/buildPerformanceLines.ts principalBrand). */
const principalBrand = (name: string) => (name.trim().toLowerCase() === "eabl" ? "EABL" : name.trim());

/** The year's monthly value targets, summed per brand-level principal (each target row is a principal branch, e.g. "Mars-Nairobi",
 *  whose brand is its Principal row's main principal), narrowed to the selected principals. */
async function loadTargets(year: number, selected: string[]): Promise<TargetInput[]> {
  const matches = principalMatcher(selected);
  const [targets, principals] = await Promise.all([
    prisma.target.findMany({ where: { year: String(year), valueTarget: { not: null } }, select: { principal: true, mainPrincipal: true, monthIndex: true, valueTarget: true } }),
    prisma.principal.findMany({ select: { principal: true, mainPrincipal: true } }),
  ]);
  const mainOf = new Map(principals.map((p) => [p.principal, p.mainPrincipal]));
  const out: TargetInput[] = [];
  for (const t of targets) {
    if (t.valueTarget === null || t.monthIndex < 0 || t.monthIndex > 11) continue;
    const brand = principalBrand(mainOf.get(t.principal) || t.mainPrincipal || t.principal.split("-")[0]);
    if (selected.length > 0 && !matches(t.principal)) continue;
    out.push({ month: monthKey(year, t.monthIndex), principal: brand, target: t.valueTarget });
  }
  return out;
}

export interface PerformanceReportRequest {
  /** YYYY-MM months of the selected period. Months outside the year of the last one are ignored. */
  months: string[];
  /** Selected principal names ("Bidco-Nyeri", that location only) or brands; empty = all. */
  principalKeys: string[];
}

/** The report for one period and principal selection, from the stored SAP lines. */
export async function buildPerformanceReport(request: PerformanceReportRequest): Promise<PerformanceResponse> {
  const data = await readPerformance(request);
  return { meta: data.meta, report: data.report };
}

/** The report and the full lists behind it (every item, customer, rep and branch of the period), for the Excel export. */
export async function buildPerformanceExportData(
  request: PerformanceReportRequest
): Promise<{ meta: PerformanceMeta | null; report: PerformancePayload | null; detail: PerformanceDetail | null; lines: PerfLine[]; scopeMonths: string[] }> {
  const data = await readPerformance(request);
  return { meta: data.meta, report: data.report, detail: data.report ? buildPerformanceDetail(data.lines, data.scopeMonths) : null, lines: data.lines, scopeMonths: data.scopeMonths };
}

async function readPerformance(request: PerformanceReportRequest): Promise<{ meta: PerformanceMeta | null; report: PerformancePayload | null; lines: PerfLine[]; scopeMonths: string[] }> {
  const months = Array.from(new Set(request.months)).sort();
  const year = months.length > 0 ? Number(months[months.length - 1].slice(0, 4)) : undefined;
  const meta = await getPerformanceMeta(year);
  if (!meta || months.length === 0) return { meta, report: null, lines: [], scopeMonths: [] };
  // Months after the SAP read (the rest of a quarter or half still to come) have no sales yet and must not
  // count as part of the period, or the latest month would be treated as complete-but-empty.
  const asOfMonth = meta.asOf.slice(0, 7);
  const scopeMonths = months.filter((month) => month.startsWith(`${meta.year}-`) && month <= asOfMonth);
  if (scopeMonths.length === 0) return { meta, report: null, lines: [], scopeMonths };

  const [lines, targets] = await Promise.all([loadLines(meta, request.principalKeys).then((lines) => atSelectedLocations(lines, request.principalKeys)), loadTargets(meta.year, request.principalKeys)]);
  const report = aggregatePerformance(lines, { asOf: meta.asOf, scopeMonths });
  report.targets = buildTargetComparison(lines, targets, { scope: report.scope, asOf: meta.asOf, mtd: report.mtd });
  return { meta, report, lines, scopeMonths };
}
