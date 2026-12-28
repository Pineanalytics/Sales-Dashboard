// Period aggregation over the monthly time-series arrays in Dataset. Nothing in
// lib/types.ts is pre-aggregated to a "current" period anymore — which period is
// "current" is a UI selection, resolved here on demand from raw monthly rows.
//
// Principal selection grain: the app-wide "selected principal" is the raw Principal
// string (e.g. "EABL-Nyeri"), not the normalized brand key — so same-brand,
// different-location principals (e.g. "EABL-Nyeri" vs "EABL-Nyahururu") list and
// filter as distinct entries on the sales side (Sales vs Target, Brand & Customer).
// Stock and Coverage & Productivity have no reliable location split in their source
// sheets, so they intentionally stay rolled up by normalized brand key — their
// summarize functions below normalize an incoming raw principal string before
// matching, so selecting either location still shows the same combined figures.
import type { CoverageDistinctRow, Dataset, MonthlySalesRow, MonthlyCoverageRow, MonthlyCoverageTargetRow, MonthlyPLRow } from "./types";
import { normalizePrincipalKey } from "./normalize";
import { getWeeksInMonth } from "./weeklyTargets";
import { principalMatcher } from "./principalSelection";

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export const CANONICAL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export type PeriodKind = "MTD" | "MONTH" | "QTD" | "YTD" | "H1" | "H2" | "Q1" | "Q2" | "Q3" | "Q4" | "CUSTOM";

export interface PeriodSelection {
  kind: PeriodKind;
  year: string;
  /** Reference "as of" month — required for MTD/MONTH/QTD/YTD, ignored for H1/H2/Q1-Q4.
   *  For CUSTOM, this is the range's "from" anchor. */
  month?: string;
  /** CUSTOM only — the range's "to" anchor (inclusive). Ignored by every other kind. */
  toYear?: string;
  toMonth?: string;
}

/** The MTD target must use the same calendar window as the actuals. We use the
 * Nairobi business date rather than the browser's locale so every viewer sees
 * the same pacing factor. Calendar days (not working days) are intentional:
 * sales can post on any day and the monthly commercial target is a calendar
 * commitment. */
export interface MtdTargetPacing {
  elapsedDays: number;
  daysInMonth: number;
  factor: number;
}

function nairobiDateParts(asOf: Date): { year: number; monthIndex: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(asOf);
  const part = (type: "year" | "month" | "day") => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return { year: part("year"), monthIndex: part("month") - 1, day: part("day") };
}

/** Returns the calendar-day pacing for an MTD selection. Past months are fully
 * elapsed, future months have no elapsed target, and the live month includes
 * today (for example, 9 September is 9/30 of September's target). */
export function getMtdTargetPacing(selection: PeriodSelection, asOf: Date = new Date()): MtdTargetPacing | null {
  if (selection.kind !== "MTD" || !selection.month) return null;
  const monthIndex = CANONICAL_MONTHS.indexOf(selection.month);
  const year = Number(selection.year);
  if (monthIndex < 0 || !Number.isInteger(year)) return null;

  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const today = nairobiDateParts(asOf);
  const selectedKey = year * 12 + monthIndex;
  const todayKey = today.year * 12 + today.monthIndex;
  const elapsedDays = selectedKey < todayKey ? daysInMonth : selectedKey > todayKey ? 0 : Math.min(Math.max(today.day, 0), daysInMonth);
  return { elapsedDays, daysInMonth, factor: elapsedDays / daysInMonth };
}

interface MonthRef {
  year: string;
  monthIndex: number;
}

function rowKey(year: string, monthIndex: number): string {
  return `${year}|${monthIndex}`;
}

function periodKeySet(months: MonthRef[]): Set<string> {
  return new Set(months.map((m) => rowKey(m.year, m.monthIndex)));
}

/** Resolves a PeriodSelection into the concrete (year, monthIndex) pairs it covers. */
export function resolvePeriodMonths(selection: PeriodSelection): MonthRef[] {
  const { kind, year } = selection;
  const monthIdx = selection.month !== undefined ? CANONICAL_MONTHS.indexOf(selection.month) : -1;

  switch (kind) {
    case "MTD":
    case "MONTH":
      return monthIdx < 0 ? [] : [{ year, monthIndex: monthIdx }];
    case "QTD": {
      if (monthIdx < 0) return [];
      const quarterStart = Math.floor(monthIdx / 3) * 3;
      const months: MonthRef[] = [];
      for (let m = quarterStart; m <= monthIdx; m++) months.push({ year, monthIndex: m });
      return months;
    }
    case "YTD": {
      if (monthIdx < 0) return [];
      const months: MonthRef[] = [];
      for (let m = 0; m <= monthIdx; m++) months.push({ year, monthIndex: m });
      return months;
    }
    case "H1":
      return [0, 1, 2, 3, 4, 5].map((m) => ({ year, monthIndex: m }));
    case "H2":
      return [6, 7, 8, 9, 10, 11].map((m) => ({ year, monthIndex: m }));
    case "Q1":
      return [0, 1, 2].map((m) => ({ year, monthIndex: m }));
    case "Q2":
      return [3, 4, 5].map((m) => ({ year, monthIndex: m }));
    case "Q3":
      return [6, 7, 8].map((m) => ({ year, monthIndex: m }));
    case "Q4":
      return [9, 10, 11].map((m) => ({ year, monthIndex: m }));
    case "CUSTOM": {
      if (monthIdx < 0 || !selection.toYear || !selection.toMonth) return [];
      const toMonthIdx = CANONICAL_MONTHS.indexOf(selection.toMonth);
      if (toMonthIdx < 0) return [];
      const fromYearNum = Number(year);
      const toYearNum = Number(selection.toYear);
      const months: MonthRef[] = [];
      for (let y = fromYearNum; y <= toYearNum; y++) {
        const startM = y === fromYearNum ? monthIdx : 0;
        const endM = y === toYearNum ? toMonthIdx : 11;
        for (let m = startM; m <= endM; m++) months.push({ year: String(y), monthIndex: m });
      }
      return months;
    }
    default:
      return [];
  }
}

export function getAvailableYears(dataset: Dataset): string[] {
  return Array.from(new Set(dataset.monthlySales.map((r) => r.year))).sort();
}

export function getAvailableMonths(dataset: Dataset, year: string): string[] {
  const indices = new Set(dataset.monthlySales.filter((r) => r.year === year).map((r) => r.monthIndex));
  return CANONICAL_MONTHS.filter((_, i) => indices.has(i));
}

/** MTD anchored to the real calendar month (not just whatever month the data happens to end
 *  on — the sheet can carry future months that already have a target populated, e.g. December
 *  entered ahead of time in July). Falls back to the latest month actually present in the
 *  dataset if today's real year/month isn't there yet. */
export function getCurrentMonthPeriod(dataset: Dataset): PeriodSelection {
  const years = getAvailableYears(dataset);
  if (years.length === 0) return { kind: "MTD", year: "", month: undefined };

  const now = new Date();
  const realYear = String(now.getFullYear());
  const realMonth = CANONICAL_MONTHS[now.getMonth()];

  if (years.includes(realYear) && getAvailableMonths(dataset, realYear).includes(realMonth)) {
    return { kind: "MTD", year: realYear, month: realMonth };
  }

  const year = years[years.length - 1];
  const months = getAvailableMonths(dataset, year);
  const month = months[months.length - 1];
  return { kind: "MTD", year, month };
}

/** Default selection for a freshly-loaded dataset. */
export function getDefaultPeriod(dataset: Dataset): PeriodSelection {
  return getCurrentMonthPeriod(dataset);
}

/** The same period one year earlier, for year-over-year comparisons. Valid for
 *  any PeriodKind (MONTH/QTD/YTD/H1/H2/Q1-Q4) — only the year changes, so a
 *  YTD selection compares against last year's YTD through the same month, a
 *  Q2 selection compares against last year's Q2, etc. */
export function getPriorYearPeriod(period: PeriodSelection): PeriodSelection {
  return { ...period, year: String(Number(period.year) - 1) };
}

/** The single calendar month immediately before the given period's "as of"
 *  month, for month-over-month comparisons — handles year rollover (January
 *  rolls back to the prior December). Always resolves to a MONTH-kind period
 *  anchored on a single month, regardless of the input's own kind (a YTD
 *  selection's MoM comparison is still "this month vs last month", not
 *  "this YTD vs last YTD" — that's what getPriorYearPeriod is for). Returns
 *  null if the period has no anchor month (H1/H2/Q1-Q4 have none). */
export function getPreviousMonthPeriod(period: PeriodSelection): PeriodSelection | null {
  if (!period.month) return null;
  const idx = CANONICAL_MONTHS.indexOf(period.month);
  if (idx < 0) return null;
  if (idx === 0) return { kind: "MONTH", year: String(Number(period.year) - 1), month: "December" };
  return { kind: "MONTH", year: period.year, month: CANONICAL_MONTHS[idx - 1] };
}

// ---------------------------------------------------------------------------
// Sales vs Target
// ---------------------------------------------------------------------------

export interface PeriodSalesSummary {
  revenue: number;
  target: number | null;
  cogs: number;
  grossProfit: number;
  grossMarginPct: number | null;
  achievementPct: number | null;
  monthsIncluded: number;
  /** Present only for MTD, so UI can explain the live target's day pacing. */
  mtdTargetPacing: MtdTargetPacing | null;
}

function summarizeSalesRows(rows: MonthlySalesRow[], months: MonthRef[], selection: PeriodSelection, asOf?: Date): PeriodSalesSummary {
  const keys = periodKeySet(months);
  const matched = rows.filter((r) => keys.has(rowKey(r.year, r.monthIndex)));
  const monthsWithData = new Set(matched.map((r) => rowKey(r.year, r.monthIndex)));

  let revenue = 0;
  let cogs = 0;
  let grossProfit = 0;
  let targetSum = 0;
  let hasAnyTarget = false;

  for (const r of matched) {
    revenue += r.revenue;
    cogs += r.cogs;
    grossProfit += r.grossProfit;
    if (r.target !== null) {
      targetSum += r.target;
      hasAnyTarget = true;
    }
  }

  // Target is null only when there is truly zero target data anywhere in the
  // matched rows (e.g. all of 2025) — the invariant that must never be broken is
  // "never fabricate a number when there's no data at all." It deliberately does
  // NOT go back to null just because one row among many (e.g. a single principal
  // not yet targeted for a given month) lacks one; summing whatever targets exist
  // is far more useful than blanking the whole period over one row's gap.
  //
  // Deliberately NOT pro-rated by elapsed days (it used to be, via
  // mtdTargetPacing.factor) — Achievement % is always actuals-so-far vs. the
  // full month's commitment, not vs. a shrinking slice of it; a rep isn't
  // "on track" just because day 5's actuals happen to clear day-5-of-30 of the
  // target. mtdTargetPacing itself is kept and still returned below - Run Rate
  // (lib/executiveSummary.ts) still needs elapsedDays/daysInMonth to pace
  // actuals forward, which is a different, legitimate use of the same figures.
  const mtdTargetPacing = getMtdTargetPacing(selection, asOf);
  const target = hasAnyTarget ? targetSum : null;

  const grossMarginPct = revenue > 0 ? round1((grossProfit / revenue) * 100) : null;
  const achievementPct = target !== null && target > 0 ? round1((revenue / target) * 100) : null;

  return { revenue, target, cogs, grossProfit, grossMarginPct, achievementPct, monthsIncluded: monthsWithData.size, mtdTargetPacing };
}

/** `principalKey` here is the raw Principal string (e.g. "EABL-Nyeri"), matched exactly —
 *  sales are location-granular, not rolled up by brand. */
export function summarizeSalesForPeriod(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null,
  asOf?: Date,
): PeriodSalesSummary {
  const months = resolvePeriodMonths(selection);
  const rows = principalKey ? dataset.monthlySales.filter((r) => r.principal === principalKey) : dataset.monthlySales;
  return summarizeSalesRows(rows, months, selection, asOf);
}

/** Groups by the raw Principal string, not the normalized brand key, so same-brand
 *  different-location principals (e.g. "EABL-Nyeri"/"EABL-Nyahururu") list separately. */
export function summarizeSalesByPrincipal(
  dataset: Dataset,
  selection: PeriodSelection,
  asOf?: Date,
): Map<string, PeriodSalesSummary & { principal: string; principalKey: string }> {
  const months = resolvePeriodMonths(selection);
  const keys = periodKeySet(months);
  const byKey = new Map<string, MonthlySalesRow[]>();

  for (const r of dataset.monthlySales) {
    if (!keys.has(rowKey(r.year, r.monthIndex))) continue;
    if (!byKey.has(r.principal)) byKey.set(r.principal, []);
    byKey.get(r.principal)!.push(r);
  }

  const result = new Map<string, PeriodSalesSummary & { principal: string; principalKey: string }>();
  for (const [principal, rows] of byKey) {
    result.set(principal, { ...summarizeSalesRows(rows, months, selection, asOf), principal, principalKey: principal });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Coverage & Productivity
// ---------------------------------------------------------------------------

export interface PeriodCoverageSummary {
  coverage: number;
  productiveCalls: number;
  productivityPct: number;
  monthsIncluded: number;
  /** How the figure was counted: "distinct" = every customer once per month (CoverageDistinctMonthly); "rep-sum" = each rep's outlets added up
   *  (a shop two reps call on counts twice); "mixed" = distinct customers for the Pine principals plus rep sums for principals with no customer data. */
  basis: "distinct" | "mixed" | "rep-sum";
}

/** The source sheet's SalesRole values are "Primary Sales"/"Secondary Sales" (plus
 *  blank-employee "*Average" pivot rows already filtered out at parse time) — classify
 *  by substring rather than exact match so casing/wording drift doesn't silently drop rows. */
export type RoleCategory = "primary" | "secondary" | "other";

export function classifyRole(salesRole: string): RoleCategory {
  const lower = salesRole.toLowerCase();
  if (lower.includes("primary")) return "primary";
  if (lower.includes("secondary")) return "secondary";
  return "other";
}

/** Sums the coverage/productiveCalls of a row set into per-month totals — summing across
 *  reps within the same month is valid (each rep's outlets are additive to the team's
 *  monthly reach), but the month totals themselves must never be summed together, since
 *  coverage counts unique outlets and the same outlets get revisited every month. */
function monthlyCoverageTotals(rows: MonthlyCoverageRow[]): Map<string, { coverage: number; productiveCalls: number }> {
  const byMonth = new Map<string, { coverage: number; productiveCalls: number }>();
  for (const r of rows) {
    const key = rowKey(r.year, r.monthIndex);
    const existing = byMonth.get(key);
    if (existing) {
      existing.coverage += r.coverage;
      existing.productiveCalls += r.productiveCalls;
    } else {
      byMonth.set(key, { coverage: r.coverage, productiveCalls: r.productiveCalls });
    }
  }
  return byMonth;
}

function averageMonthlyTotals(byMonth: Map<string, { coverage: number; productiveCalls: number }>): { coverage: number; productiveCalls: number; monthsIncluded: number } {
  const monthTotals = Array.from(byMonth.values());
  const n = monthTotals.length;
  return {
    coverage: n > 0 ? Math.round(monthTotals.reduce((s, m) => s + m.coverage, 0) / n) : 0,
    productiveCalls: n > 0 ? Math.round(monthTotals.reduce((s, m) => s + m.productiveCalls, 0) / n) : 0,
    monthsIncluded: n,
  };
}

/** One month's coverage for a scope, counting every customer once when the month has customer-level data (CoverageDistinctMonthly) and adding up the
 *  reps' own counts otherwise. `rows` are that month's coverage rows already narrowed to the scope; `brandKey` null = every principal.
 *  - A named principal uses its distinct row when the month has one (a missing role row then means no customer of that role: zero); a principal
 *    with no distinct row (EABL, Upfield, earlier years) keeps its rep sum.
 *  - Every principal: the all-principals distinct count, plus the rep sums of any principal that has no distinct row (counted as "mixed"). A month
 *    with no all-principals row (or a dataset narrowed to several principals) is the plain rep sum. */
function monthCoverageFigures(
  rows: MonthlyCoverageRow[],
  distinct: CoverageDistinctRow[],
  brandKey: string | null,
  role: RoleCategory | undefined
): { coverage: number; productiveCalls: number; basis: PeriodCoverageSummary["basis"] } {
  const repSum = { coverage: rows.reduce((s, r) => s + r.coverage, 0), productiveCalls: rows.reduce((s, r) => s + r.productiveCalls, 0), basis: "rep-sum" as const };
  const roleKey = role ?? "*";
  const find = (principalKey: string, roleCategory: string) => distinct.find((d) => d.principalKey === principalKey && d.roleCategory === roleCategory);
  if (brandKey) {
    if (!find(brandKey, "*")) return repSum;
    const d = find(brandKey, roleKey);
    return { coverage: d?.customers ?? 0, productiveCalls: d?.productiveCustomers ?? 0, basis: "distinct" };
  }
  if (!find("*", "*")) return repSum;
  const all = find("*", roleKey);
  const covered = new Set(distinct.filter((d) => d.principalKey !== "*" && d.roleCategory === "*").map((d) => d.principalKey));
  const rest = rows.filter((r) => !covered.has(r.principalKey));
  const extraCoverage = rest.reduce((s, r) => s + r.coverage, 0);
  const extraProductive = rest.reduce((s, r) => s + r.productiveCalls, 0);
  return {
    coverage: (all?.customers ?? 0) + extraCoverage,
    productiveCalls: (all?.productiveCustomers ?? 0) + extraProductive,
    basis: extraCoverage > 0 || extraProductive > 0 ? "mixed" : "distinct",
  };
}

/** Coverage measures unique outlets, not repeated visits — a multi-month period (YTD, H1,
 *  a quarter) reports the AVERAGE of each month's total, not a running sum across months.
 *  Each month's total counts every customer once where customer-level data exists
 *  (monthCoverageFigures); the reps' own counts are only added up for months and principals
 *  without it. Matches how the source "Sales Update" workbook averages its period totals. */
function summarizeCoverageRows(
  rows: MonthlyCoverageRow[],
  months: MonthRef[],
  distinct: CoverageDistinctRow[] = [],
  brandKey: string | null = null,
  role?: RoleCategory
): PeriodCoverageSummary {
  const keys = periodKeySet(months);
  const matched = rows.filter((r) => keys.has(rowKey(r.year, r.monthIndex)));
  const distinctInPeriod = distinct.filter((d) => keys.has(rowKey(d.year, d.monthIndex)));

  const monthKeys = new Set([...matched.map((r) => rowKey(r.year, r.monthIndex)), ...distinctInPeriod.map((d) => rowKey(d.year, d.monthIndex))]);
  const byMonth = new Map<string, { coverage: number; productiveCalls: number }>();
  const bases = new Set<PeriodCoverageSummary["basis"]>();
  for (const key of monthKeys) {
    const figures = monthCoverageFigures(
      matched.filter((r) => rowKey(r.year, r.monthIndex) === key),
      distinctInPeriod.filter((d) => rowKey(d.year, d.monthIndex) === key),
      brandKey,
      role
    );
    // A distinct-only month (no coverage rows at all for this scope) would read zero; it still counts as a month with data.
    byMonth.set(key, { coverage: figures.coverage, productiveCalls: figures.productiveCalls });
    bases.add(figures.basis);
  }

  const { coverage, productiveCalls, monthsIncluded } = averageMonthlyTotals(byMonth);
  const productivityPct = coverage > 0 ? round1((productiveCalls / coverage) * 100) : 0;
  const basis: PeriodCoverageSummary["basis"] = bases.size === 0 || (bases.size === 1 && bases.has("rep-sum")) ? "rep-sum" : bases.size === 1 && bases.has("distinct") ? "distinct" : "mixed";

  return { coverage, productiveCalls, productivityPct, monthsIncluded, basis };
}

/** `principalKey` may be a raw Principal string (e.g. "EABL-Nyeri") or an already-normalized
 *  brand key — normalized either way before matching, since coverage has no reliable
 *  location split and stays rolled up by brand regardless of which location was selected. */
export function summarizeCoverageForPeriod(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null,
  roleCategory?: RoleCategory
): PeriodCoverageSummary {
  const months = resolvePeriodMonths(selection);
  const brandKey = principalKey ? normalizePrincipalKey(principalKey) : null;
  const matches = principalMatcher(principalKey ? [principalKey] : []);
  const rows = dataset.monthlyCoverage.filter(
    (r) => (!principalKey || matches(r.principal)) && (!roleCategory || classifyRole(r.salesRole) === roleCategory)
  );
  // Customers counted once are counted per brand: not usable for one location of a brand the data holds in several.
  const partOfBrand = dataset.monthlyCoverage.some((r) => r.principalKey === brandKey && !matches(r.principal));
  return summarizeCoverageRows(rows, months, partOfBrand ? undefined : dataset.monthlyCoverageDistinct, brandKey, roleCategory);
}

export interface PeriodCoverageTargetSummary {
  coverageTarget: number | null;
  productivityTarget: number | null;
  monthsTargeted: number;
}

/** Primary Sales is the only target-bearing operating scope. Both Coverage and
 * Productivity targets are counts, so period values are average monthly targets.
 * A selected location takes its own target rows only. */
export function summarizeCoverageTargetsForPeriod(
  dataset: Dataset,
  selection: PeriodSelection,
  principal: string | null
): PeriodCoverageTargetSummary {
  const rows = dataset.monthlyCoverageTargets ?? [];
  const months = resolvePeriodMonths(selection);
  const keys = periodKeySet(months);
  const matches = principalMatcher(principal ? [principal] : []);
  const matched = rows.filter((row) => keys.has(rowKey(row.year, row.monthIndex)) && (!principal || matches(row.principal)));
  const byMonth = new Map<string, MonthlyCoverageTargetRow[]>();
  for (const row of matched) {
    const key = rowKey(row.year, row.monthIndex);
    const existing = byMonth.get(key);
    if (existing) existing.push(row);
    else byMonth.set(key, [row]);
  }

  const monthlyTargets = Array.from(byMonth.values())
    .map((monthRows) => {
      const coverageValues = monthRows.map((row) => row.coverageTarget).filter((target): target is number => target !== null);
      const productivityValues = monthRows.map((row) => row.productivityTarget).filter((target): target is number => target !== null);
      return {
        coverageTarget: coverageValues.length > 0 ? coverageValues.reduce((sum, target) => sum + target, 0) : null,
        productivityTarget: productivityValues.length > 0 ? productivityValues.reduce((sum, target) => sum + target, 0) : null,
      };
    })
    .filter((row) => row.coverageTarget !== null || row.productivityTarget !== null);

  if (monthlyTargets.length === 0) return { coverageTarget: null, productivityTarget: null, monthsTargeted: 0 };
  const coverageTargetValues = monthlyTargets.map((row) => row.coverageTarget).filter((target): target is number => target !== null);
  const productivityTargetValues = monthlyTargets.map((row) => row.productivityTarget).filter((target): target is number => target !== null);
  return {
    coverageTarget: coverageTargetValues.length > 0
      ? Math.round(coverageTargetValues.reduce((sum, target) => sum + target, 0) / coverageTargetValues.length)
      : null,
    productivityTarget: productivityTargetValues.length > 0
      ? Math.round(productivityTargetValues.reduce((sum, target) => sum + target, 0) / productivityTargetValues.length)
      : null,
    monthsTargeted: monthlyTargets.length,
  };
}

export interface RepCoverageSummary {
  employeeName: string;
  salesRole: string;
  coverage: number;
  productiveCalls: number;
  productivityPct: number;
}

/** Same "average the months, not sum" rule as summarizeCoverageRows, applied per rep —
 *  a rep's own YTD coverage is the average of their monthly totals (summed across any
 *  principals collapsed into the same month), not a running sum across months. This
 *  counts a rep's own outlets once, so the reps overlap: the team total (every customer
 *  once, see summarizeCoverageForPeriod) is lower than the sum of the rep rows. */
export function summarizeCoverageByRep(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null,
  roleCategory?: RoleCategory
): RepCoverageSummary[] {
  const keys = periodKeySet(resolvePeriodMonths(selection));
  const matches = principalMatcher(principalKey ? [principalKey] : []);
  const filtered = dataset.monthlyCoverage.filter(
    (r) =>
      keys.has(rowKey(r.year, r.monthIndex)) &&
      (!principalKey || matches(r.principal)) &&
      (!roleCategory || classifyRole(r.salesRole) === roleCategory)
  );

  const byRep = new Map<string, { employeeName: string; salesRole: string; rows: MonthlyCoverageRow[] }>();
  for (const r of filtered) {
    const existing = byRep.get(r.employeeName);
    if (existing) existing.rows.push(r);
    else byRep.set(r.employeeName, { employeeName: r.employeeName, salesRole: r.salesRole, rows: [r] });
  }

  return Array.from(byRep.values()).map((rep) => {
    const { coverage, productiveCalls } = averageMonthlyTotals(monthlyCoverageTotals(rep.rows));
    return {
      employeeName: rep.employeeName,
      salesRole: rep.salesRole,
      coverage,
      productiveCalls,
      productivityPct: coverage > 0 ? round1((productiveCalls / coverage) * 100) : 0,
    };
  });
}

export interface RepPrincipalCoverageSummary {
  principal: string;
  principalKey: string;
  coverage: number;
  productiveCalls: number;
  productivityPct: number;
}

/** One rep's coverage broken down by principal, ignoring any principal-filter scope —
 *  used to answer "how is this specific rep doing across every brand they serve." */
export function summarizeCoverageByRepAcrossPrincipals(
  dataset: Dataset,
  selection: PeriodSelection,
  employeeName: string
): RepPrincipalCoverageSummary[] {
  const keys = periodKeySet(resolvePeriodMonths(selection));
  const filtered = dataset.monthlyCoverage.filter((r) => keys.has(rowKey(r.year, r.monthIndex)) && r.employeeName === employeeName);

  const byPrincipal = new Map<string, { principal: string; principalKey: string; rows: MonthlyCoverageRow[] }>();
  for (const r of filtered) {
    const existing = byPrincipal.get(r.principalKey);
    if (existing) existing.rows.push(r);
    else byPrincipal.set(r.principalKey, { principal: r.principal, principalKey: r.principalKey, rows: [r] });
  }

  return Array.from(byPrincipal.values()).map((p) => {
    const { coverage, productiveCalls } = averageMonthlyTotals(monthlyCoverageTotals(p.rows));
    return {
      principal: p.principal,
      principalKey: p.principalKey,
      coverage,
      productiveCalls,
      productivityPct: coverage > 0 ? round1((productiveCalls / coverage) * 100) : 0,
    };
  });
}

// ---------------------------------------------------------------------------
// Brand & Customer
// ---------------------------------------------------------------------------

function marginFrom(revenue: number, grossProfit: number): number | null {
  return revenue > 0 ? round1((grossProfit / revenue) * 100) : null;
}

/** `principalKey` is the raw Principal string, matched exactly — Brand & Customer is
 *  location-granular like Sales vs Target, not rolled up by brand. */
function filterBrandCustomer(dataset: Dataset, selection: PeriodSelection, principalKey: string | null) {
  const keys = periodKeySet(resolvePeriodMonths(selection));
  return dataset.monthlyBrandCustomer.filter(
    (r) => keys.has(rowKey(r.year, r.monthIndex)) && (!principalKey || r.principal === principalKey)
  );
}

export interface CustomerSummary {
  customerName: string;
  cases: number;
  revenue: number;
  grossProfit: number;
  grossMarginPct: number | null;
}

export function summarizeBrandCustomerByCustomer(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null
): CustomerSummary[] {
  const rows = filterBrandCustomer(dataset, selection, principalKey);
  const byCustomer = new Map<string, { customerName: string; cases: number; revenue: number; grossProfit: number }>();
  for (const r of rows) {
    const existing = byCustomer.get(r.customerName);
    if (existing) {
      existing.cases += r.cases;
      existing.revenue += r.revenue;
      existing.grossProfit += r.grossProfit;
    } else {
      byCustomer.set(r.customerName, { customerName: r.customerName, cases: r.cases, revenue: r.revenue, grossProfit: r.grossProfit });
    }
  }
  return Array.from(byCustomer.values()).map((c) => ({ ...c, grossMarginPct: marginFrom(c.revenue, c.grossProfit) }));
}

export interface RepBrandCustomerSummary {
  salesEmployee: string;
  cases: number;
  revenue: number;
  grossProfit: number;
  grossMarginPct: number | null;
}

export function summarizeBrandCustomerByRep(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null
): RepBrandCustomerSummary[] {
  const rows = filterBrandCustomer(dataset, selection, principalKey);
  const byRep = new Map<string, { salesEmployee: string; cases: number; revenue: number; grossProfit: number }>();
  for (const r of rows) {
    const existing = byRep.get(r.salesEmployee);
    if (existing) {
      existing.cases += r.cases;
      existing.revenue += r.revenue;
      existing.grossProfit += r.grossProfit;
    } else {
      byRep.set(r.salesEmployee, { salesEmployee: r.salesEmployee, cases: r.cases, revenue: r.revenue, grossProfit: r.grossProfit });
    }
  }
  return Array.from(byRep.values()).map((rep) => ({ ...rep, grossMarginPct: marginFrom(rep.revenue, rep.grossProfit) }));
}

export interface RepPrincipalBrandCustomerSummary {
  salesEmployee: string;
  principal: string;
  cases: number;
  revenue: number;
  grossProfit: number;
  grossMarginPct: number | null;
}

/** Same as summarizeBrandCustomerByRep, but keeps each principal as its own row
 *  instead of collapsing a rep's revenue across every principal they sold under.
 *  Needed wherever a rep's name alone isn't a safe join key — a sapName/
 *  employeeName is only guaranteed unique within one principal (confirmed live:
 *  two different people sharing a route/counter-style SAP name on two different
 *  principals). Not used by TL Ranking (lib/tlRanking.ts) — that attributes by
 *  principal ownership now, not rep name, precisely to avoid this class of
 *  problem entirely; still used by rep-level views that genuinely need a rep
 *  dimension. */
export function summarizeBrandCustomerByRepAndPrincipal(dataset: Dataset, selection: PeriodSelection, principalKey: string | null): RepPrincipalBrandCustomerSummary[] {
  const rows = filterBrandCustomer(dataset, selection, principalKey);
  const byRepPrincipal = new Map<string, { salesEmployee: string; principal: string; cases: number; revenue: number; grossProfit: number }>();
  for (const r of rows) {
    const key = `${r.salesEmployee}|${r.principal}`;
    const existing = byRepPrincipal.get(key);
    if (existing) {
      existing.cases += r.cases;
      existing.revenue += r.revenue;
      existing.grossProfit += r.grossProfit;
    } else {
      byRepPrincipal.set(key, { salesEmployee: r.salesEmployee, principal: r.principal, cases: r.cases, revenue: r.revenue, grossProfit: r.grossProfit });
    }
  }
  return Array.from(byRepPrincipal.values()).map((rep) => ({ ...rep, grossMarginPct: marginFrom(rep.revenue, rep.grossProfit) }));
}

export interface PrincipalBrandCustomerSummary {
  principal: string;
  principalKey: string;
  cases: number;
  revenue: number;
  grossProfit: number;
  grossMarginPct: number | null;
}

export interface BrandCustomerSummary {
  brand: string;
  cases: number;
  revenue: number;
  grossProfit: number;
  grossMarginPct: number | null;
}

/** Groups the live sales feed by its retained SAP item label. A principal is a
 * filter for this view, never a stand-in for an actual brand/product. */
export function summarizeBrandCustomerByBrand(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null
): BrandCustomerSummary[] {
  const rows = filterBrandCustomer(dataset, selection, principalKey);
  const byBrand = new Map<string, { brand: string; cases: number; revenue: number; grossProfit: number }>();
  for (const r of rows) {
    const brand = r.brand?.trim() || "Unspecified product";
    const existing = byBrand.get(brand);
    if (existing) {
      existing.cases += r.cases;
      existing.revenue += r.revenue;
      existing.grossProfit += r.grossProfit;
    } else {
      byBrand.set(brand, { brand, cases: r.cases, revenue: r.revenue, grossProfit: r.grossProfit });
    }
  }
  return Array.from(byBrand.values()).map((brand) => ({ ...brand, grossMarginPct: marginFrom(brand.revenue, brand.grossProfit) }));
}

/** Groups by the raw Principal string so same-brand different-location principals
 *  show as distinct slices/rows, matching the rest of the sales side. */
export function summarizeBrandCustomerByPrincipal(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null = null
): PrincipalBrandCustomerSummary[] {
  const rows = filterBrandCustomer(dataset, selection, principalKey);
  const byPrincipal = new Map<string, { principal: string; principalKey: string; cases: number; revenue: number; grossProfit: number }>();
  for (const r of rows) {
    const existing = byPrincipal.get(r.principal);
    if (existing) {
      existing.cases += r.cases;
      existing.revenue += r.revenue;
      existing.grossProfit += r.grossProfit;
    } else {
      byPrincipal.set(r.principal, {
        principal: r.principal,
        principalKey: r.principal,
        cases: r.cases,
        revenue: r.revenue,
        grossProfit: r.grossProfit,
      });
    }
  }
  return Array.from(byPrincipal.values()).map((p) => ({ ...p, grossMarginPct: marginFrom(p.revenue, p.grossProfit) }));
}

/** Monday of the calendar week containing `date`, UTC midnight — matches the
 *  Monday-anchored week convention lib/weeklyTargets.ts already uses for
 *  WeeklyTarget. Computed directly from `date` rather than searched out of a
 *  single month's week list, since the week containing today can have its
 *  Monday in the *previous* month (e.g. the 1st of the month is a Wednesday). */
function sundayOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  return new Date(d.getTime() - d.getUTCDay() * 86400000);
}

export interface BrandCustomerWeekSummary {
  weekStartDate: Date;
  year: string;
  monthLabel: string;
  /** "<Mon> Week <n>" — matches WeeklyTarget.weekLabel's own numbering exactly
   *  (via getWeeksInMonth, resolved against whichever month this week's Monday
   *  actually falls in), so this can be joined against a WeeklyTarget fetch for
   *  the same week without a separate lookup. Empty if getWeeksInMonth somehow
   *  didn't generate this exact Monday (shouldn't happen — defensive only). */
  weekLabel: string;
  revenue: number;
  cases: number;
  grossProfit: number;
}

/** Sums dataset.monthlyBrandCustomer's real per-day rows (MonthlyBrandCustomerRow
 *  .date) that fall within the current calendar week (Monday-Sunday), for the
 *  Weekly Revenue KPI now that the Weekly Projection sheet is retired. Only
 *  meaningful for the current month — the only one the source pivot gives real
 *  per-day dates for as of a given upload. A historical month's rows are all
 *  dated the 1st, so a week that isn't the 1st's naturally sums to 0 here,
 *  which is correct: there's no way to recover a historical month's true
 *  within-month weekly split without real day-level source data. */
export function summarizeBrandCustomerForCurrentWeek(dataset: Dataset, principalKey: string | null, today: Date = new Date()): BrandCustomerWeekSummary {
  const sunday = sundayOf(today);
  const weekEnd = new Date(sunday.getTime() + 6 * 86400000);
  const year = String(today.getUTCFullYear());
  const monthLabel = CANONICAL_MONTHS[today.getUTCMonth()];
  const weeksInMonth = getWeeksInMonth(today.getUTCFullYear(), today.getUTCMonth());
  const matched = weeksInMonth.find((w) => w.weekStartDate.getTime() === sunday.getTime());

  let revenue = 0;
  let cases = 0;
  let grossProfit = 0;
  for (const r of dataset.monthlyBrandCustomer) {
    if (principalKey && r.principal !== principalKey) continue;
    const d = new Date(`${r.date}T00:00:00Z`).getTime();
    if (d >= sunday.getTime() && d <= weekEnd.getTime()) {
      revenue += r.revenue;
      cases += r.cases;
      grossProfit += r.grossProfit;
    }
  }
  return { weekStartDate: sunday, year, monthLabel, weekLabel: matched?.weekLabel ?? "", revenue, cases, grossProfit };
}

// ---------------------------------------------------------------------------
// P&L by Cost Centre
// ---------------------------------------------------------------------------

export interface PeriodPLSummary {
  revenue: number;
  cogs: number;
  grossProfit: number;
  otherIncome: number;
  totalIncome: number;
  expenses: number;
  netProfit: number;
  netMarginPct: number | null;
  monthsIncluded: number;
}

function summarizePLRows(rows: MonthlyPLRow[], months: MonthRef[]): PeriodPLSummary {
  const keys = periodKeySet(months);
  const matched = rows.filter((r) => keys.has(rowKey(r.year, r.monthIndex)));
  const monthsWithData = new Set(matched.map((r) => rowKey(r.year, r.monthIndex)));

  let revenue = 0;
  let cogs = 0;
  let otherIncome = 0;
  let expenses = 0;

  for (const r of matched) {
    if (r.lineType === "REVENUE") revenue += r.amount;
    else if (r.lineType === "COGS") cogs += r.amount;
    else if (r.lineType === "OTHER_INCOME") otherIncome += r.amount;
    else if (r.lineType === "EXPENSE") expenses += r.amount;
  }

  const grossProfit = revenue - cogs;
  const totalIncome = grossProfit + otherIncome;
  const netProfit = totalIncome - expenses;
  const netMarginPct = totalIncome > 0 ? round1((netProfit / totalIncome) * 100) : null;

  return { revenue, cogs, grossProfit, otherIncome, totalIncome, expenses, netProfit, netMarginPct, monthsIncluded: monthsWithData.size };
}

/** Whether a P&L row belongs to the selected principal. The ledger is by brand (lib/plAllocation.ts), so the selection is
 *  read as a brand: the filter's normalized key ("mars"), a brand name ("Mars") or a location-suffixed principal
 *  ("Mars-Nairobi") all select the same rows. (This used to compare the raw ledger string with the key, so "Mars" never
 *  matched "mars" and a filtered P&L came out blank.) */
export function plRowMatchesPrincipal(row: MonthlyPLRow, principalKey: string | null): boolean {
  if (!principalKey) return true;
  // A ledger row has no location, so any location of its brand selects it.
  return principalMatcher([principalKey])(row.principal);
}

/** `principalKey` is the selected brand (see plRowMatchesPrincipal); null means every principal. */
export function summarizePLForPeriod(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null
): PeriodPLSummary {
  const months = resolvePeriodMonths(selection);
  const rows = principalKey ? dataset.monthlyPL.filter((r) => plRowMatchesPrincipal(r, principalKey)) : dataset.monthlyPL;
  return summarizePLRows(rows, months);
}

/** A period's P&L with the expenses split into what SAP booked to the brand itself and its share of the costs booked to no
 *  brand (see lib/plAllocation.ts), and the revenue share that share was worked out from. */
export interface PLWithAllocation extends PeriodPLSummary {
  directExpenses: number;
  allocatedExpenses: number;
  /** Allocated amounts of every kind, net (income less costs): what the sharing out added to this selection's profit. */
  allocatedNet: number;
  /** The selection's share of all revenue in the period, in percent; null when there is none. */
  revenueSharePct: number | null;
}

function splitByBasis(rows: MonthlyPLRow[], months: MonthRef[]): { directExpenses: number; allocatedExpenses: number; allocatedNet: number } {
  const keys = periodKeySet(months);
  let directExpenses = 0, allocatedExpenses = 0, allocatedNet = 0;
  for (const r of rows) {
    if (!keys.has(rowKey(r.year, r.monthIndex))) continue;
    if (r.basis === "ALLOCATED") {
      const income = r.lineType === "REVENUE" || r.lineType === "OTHER_INCOME";
      const cogs = r.lineType === "COGS";
      allocatedNet += income ? r.amount : -r.amount;
      if (!income && !cogs) allocatedExpenses += r.amount;
    } else if (r.lineType === "EXPENSE") {
      directExpenses += r.amount;
    }
  }
  return { directExpenses, allocatedExpenses, allocatedNet };
}

export function summarizePLWithAllocation(dataset: Dataset, selection: PeriodSelection, principalKey: string | null): PLWithAllocation {
  const months = resolvePeriodMonths(selection);
  const rows = principalKey ? dataset.monthlyPL.filter((r) => plRowMatchesPrincipal(r, principalKey)) : dataset.monthlyPL;
  const summary = summarizePLRows(rows, months);
  const all = principalKey ? summarizePLRows(dataset.monthlyPL, months) : summary;
  return {
    ...summary,
    ...splitByBasis(rows, months),
    revenueSharePct: all.revenue > 0 ? round1((summary.revenue / all.revenue) * 100) : null,
  };
}

export interface PLPrincipalRow extends PLWithAllocation {
  principal: string;
  principalKey: string;
}

/** One P&L per principal (brand) for the period, largest revenue first: direct and shared-out costs side by side. */
export function summarizePLPrincipalTable(dataset: Dataset, selection: PeriodSelection): PLPrincipalRow[] {
  const months = resolvePeriodMonths(selection);
  const keys = periodKeySet(months);
  const total = summarizePLRows(dataset.monthlyPL, months);
  const byBrand = new Map<string, { principal: string; rows: MonthlyPLRow[] }>();
  for (const r of dataset.monthlyPL) {
    if (!keys.has(rowKey(r.year, r.monthIndex))) continue;
    const entry = byBrand.get(r.principalKey) ?? { principal: r.principal, rows: [] };
    entry.rows.push(r);
    byBrand.set(r.principalKey, entry);
  }
  return Array.from(byBrand, ([principalKey, { principal, rows }]) => {
    const summary = summarizePLRows(rows, months);
    return {
      ...summary,
      ...splitByBasis(rows, months),
      revenueSharePct: total.revenue > 0 ? round1((summary.revenue / total.revenue) * 100) : null,
      principal,
      principalKey,
    };
  }).sort((a, b) => b.revenue - a.revenue || a.principal.localeCompare(b.principal));
}

/** Groups by the raw Principal string (Cost Centre) so same-brand different-location
 *  principals list separately, matching the rest of the sales side. */
export function summarizePLByPrincipal(
  dataset: Dataset,
  selection: PeriodSelection
): Map<string, PeriodPLSummary & { principal: string; principalKey: string }> {
  const months = resolvePeriodMonths(selection);
  const keys = periodKeySet(months);
  const byKey = new Map<string, MonthlyPLRow[]>();

  for (const r of dataset.monthlyPL) {
    if (!keys.has(rowKey(r.year, r.monthIndex))) continue;
    if (!byKey.has(r.principal)) byKey.set(r.principal, []);
    byKey.get(r.principal)!.push(r);
  }

  const result = new Map<string, PeriodPLSummary & { principal: string; principalKey: string }>();
  for (const [principal, rows] of byKey) {
    result.set(principal, { ...summarizePLRows(rows, months), principal, principalKey: principal });
  }
  return result;
}

export interface AccountPLSummary {
  accountCode: string;
  accountName: string;
  lineType: MonthlyPLRow["lineType"];
  /** Whether SAP booked it to the brand itself or it is the brand's share of a cost booked to no brand. */
  basis: "DIRECT" | "ALLOCATED";
  amount: number;
}

/** Account-level breakdown for the selected period/principal — one row per
 *  distinct Account+LineType+basis (direct or allocated), summed across the matched months. */
export function summarizePLByAccount(
  dataset: Dataset,
  selection: PeriodSelection,
  principalKey: string | null
): AccountPLSummary[] {
  const keys = periodKeySet(resolvePeriodMonths(selection));
  const rows = dataset.monthlyPL.filter(
    (r) => keys.has(rowKey(r.year, r.monthIndex)) && plRowMatchesPrincipal(r, principalKey)
  );

  const byAccount = new Map<string, AccountPLSummary>();
  for (const r of rows) {
    const basis = r.basis === "ALLOCATED" ? "ALLOCATED" : "DIRECT";
    const key = `${r.accountCode}|${r.lineType}|${basis}`;
    const existing = byAccount.get(key);
    if (existing) {
      existing.amount += r.amount;
    } else {
      byAccount.set(key, { accountCode: r.accountCode, accountName: r.accountName, lineType: r.lineType, basis, amount: r.amount });
    }
  }
  return Array.from(byAccount.values());
}
