// The ratios of the SAP vs SFA report, in one place so the page and the workbook cannot differ. Percentages are in percent units. Pure.
import type { CompareRow, CoverageRow, MonthCalendar, SalesRow } from "./types";

export const ratio = (part: number | null, whole: number | null): number | null => (part === null || whole === null || whole === 0 ? null : part / whole);
export const pct = (part: number | null, whole: number | null): number | null => {
  const r = whole !== null && whole > 0 ? ratio(part, whole) : null;
  return r === null ? null : r * 100;
};

export type Pace = "Achieved" | "On pace" | "Behind" | "No target";

export interface SalesMetrics {
  casesPct: number | null;
  valuePct: number | null;
  valueGap: number | null;
  /** Share of the month's working days gone. */
  timePct: number | null;
  /** What each remaining day must bring to reach the target. Null once the month is over or the target is met. */
  neededPerDay: number | null;
  /** The month at today's average day. */
  projectedValue: number | null;
  pace: Pace;
}

/** The sales a rep is measured on: SAP's, or the SFA's for a rep selling a distributor's stock. */
export const measuredCases = (row: Pick<SalesRow, "targetBasis" | "targetedCases" | "actualCases">) => (row.targetBasis === "SFA" ? row.targetedCases : row.actualCases);
export const measuredValue = (row: Pick<SalesRow, "targetBasis" | "targetedValue" | "actualValue">) => (row.targetBasis === "SFA" ? (row.targetedValue ?? 0) : row.actualValue);

/** Targets and the sales that answer to them, added up for one basis. */
export function sumTargets(rows: SalesRow[], basis: SalesRow["targetBasis"] = "SAP") {
  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
  const total = { targetCases: null as number | null, targetValue: null as number | null, targetedCases: null as number | null, targetedValue: null as number | null };
  for (const row of rows) if (row.targetBasis === basis) for (const field of Object.keys(total) as (keyof typeof total)[]) total[field] = add(total[field], row[field]);
  return { ...total, casesPct: pct(total.targetedCases, total.targetCases), valuePct: pct(total.targetedValue, total.targetValue) };
}

export function salesMetrics(row: Pick<SalesRow, "targetCases" | "targetValue" | "targetedCases" | "targetedValue" | "actualValue" | "targetBasis">, calendar: MonthCalendar): SalesMetrics {
  const valuePct = pct(row.targetedValue, row.targetValue);
  const timePct = pct(calendar.worked, calendar.workingDays);
  const gap = row.targetValue && row.targetedValue !== null ? row.targetedValue - row.targetValue : null;
  return {
    casesPct: pct(row.targetedCases, row.targetCases),
    valuePct,
    valueGap: gap,
    timePct,
    neededPerDay: gap !== null && gap < 0 && calendar.toGo > 0 ? -gap / calendar.toGo : null,
    projectedValue: calendar.worked > 0 ? (measuredValue(row) / calendar.worked) * calendar.workingDays : null,
    pace: valuePct === null ? "No target" : valuePct >= 100 ? "Achieved" : timePct !== null && valuePct >= timePct ? "On pace" : "Behind",
  };
}

type CoverageFigures = Pick<CoverageRow, "visited" | "visits" | "bought" | "buyingCalls" | "lines" | "cases" | "value">;

/** Strike rate is buying calls over calls made, and productivity is outlets that bought over outlets called on, as on the dashboard's Coverage &
 *  Productivity. Lines and cases are per outlet that bought, as in the current template.
 *  The "per call" pair divides by buying calls, so an outlet served four times in a month does not swell them. */
export function coverageMetrics(row: CoverageFigures) {
  return {
    strikePct: row.visits === null ? null : pct(row.buyingCalls, row.visits),
    productivityPct: pct(row.bought, row.visited),
    lppc: ratio(row.lines, row.bought),
    lppcPerCall: ratio(row.lines, row.buyingCalls),
    dropCases: ratio(row.cases, row.bought),
    dropCasesPerCall: ratio(row.cases, row.buyingCalls),
    dropValue: ratio(row.value, row.bought),
  };
}

export type CompareStatus = "No SFA data" | "Aligned" | "SAP below SFA" | "SAP above SFA" | "SAP only" | "SFA only" | "Indirect only";
/** Within this many percent the two systems count as agreeing: orders cross a month end between the sale and its invoice. */
export const ALIGNED_WITHIN = 5;

/** Several rows as one, for a total. */
export function sumCompare(rows: CompareRow[]): Pick<CompareRow, "sfaCases" | "sfaValue" | "comparedSapCases" | "comparedSapValue" | "sapValue"> {
  const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
  return rows.reduce<ReturnType<typeof sumCompare>>(
    (t, r) => ({ sfaCases: add(t.sfaCases, r.sfaCases), sfaValue: t.sfaValue + r.sfaValue, comparedSapCases: add(t.comparedSapCases, r.comparedSapCases), comparedSapValue: add(t.comparedSapValue, r.comparedSapValue), sapValue: t.sapValue + r.sapValue }),
    { sfaCases: null, sfaValue: 0, comparedSapCases: null, comparedSapValue: null, sapValue: 0 },
  );
}

export function compareMetrics(row: Pick<CompareRow, "sfaCases" | "sfaValue" | "comparedSapCases" | "comparedSapValue" | "sapValue">) {
  const sap = row.comparedSapValue;
  const valuePct = pct(sap, row.sfaValue);
  const status: CompareStatus =
    row.sfaValue === 0 && row.sapValue === 0 ? "Indirect only"
    : sap === null ? "No SFA data"
    : row.sfaValue === 0 ? "SAP only"
    : sap === 0 ? "SFA only"
    : Math.abs(valuePct! - 100) <= ALIGNED_WITHIN ? "Aligned"
    : valuePct! < 100 ? "SAP below SFA"
    : "SAP above SFA";
  return {
    casesGap: row.sfaCases === null || row.comparedSapCases === null ? null : row.comparedSapCases - row.sfaCases,
    valueGap: sap === null ? null : sap - row.sfaValue,
    casesPct: pct(row.comparedSapCases, row.sfaCases),
    valuePct,
    status,
  };
}
