// The columns of the SAP vs SFA report, table by table: the Excel download and the SharePoint feeds both write these, so they always agree.
// Pure and client-safe (the feed definitions list the headers). Dates are given as YYYY-MM-DD and percentages in percent units (8.1 = 8.1%).
import type { Cell, Column } from "@/lib/excelTables";
import { compareMetrics, coverageMetrics, measuredValue, pct, ratio, salesMetrics } from "./metrics";
import { nameKey } from "./names";
import { FIELD_SYSTEM_LABELS, type ClassRow, type CompareRow, type CoverageRow, type DailyRow, type FocusRow, type MonthCalendar, type RepCoverageRow, type RepReport, type SalesRow } from "./types";

export type RepColumn<T> = Column<T>;

/** One line per month, principal and sales rep with the three reports joined. */
export interface Combined {
  key: string;
  sales: SalesRow | null;
  compare: CompareRow | null;
  coverage: CoverageRow[];
}

type Rep = Pick<SalesRow, "month" | "principal" | "salesRep" | "reps" | "userIds" | "group" | "mainLocation" | "teamLeader">;

/** What some columns need from the rest of the report. */
export interface ColumnContext {
  calendars: Map<string, MonthCalendar>;
  /** SAP sales by "month|principal". */
  principalSales: Map<string, number>;
  /** Calls by "date|sales rep". */
  calls: Map<string, number>;
}

export function columnContext(report: Pick<RepReport, "months" | "sales" | "dailyVisits">): ColumnContext {
  const principalSales = new Map<string, number>();
  for (const r of report.sales) principalSales.set(`${r.month}|${r.principal}`, (principalSales.get(`${r.month}|${r.principal}`) ?? 0) + r.actualValue);
  return {
    calendars: new Map(report.months.map((c) => [c.month, c])),
    principalSales,
    calls: new Map(report.dailyVisits.map((v) => [`${v.date}|${nameKey(v.salesRep)}`, v.visits])),
  };
}

const calendarOf = (context: ColumnContext, month: string): MonthCalendar => context.calendars.get(month)!;
const unitKey = (row: { month: string; principal: string; salesRep: string }) => `${row.month}|${row.principal.toLowerCase()}|${nameKey(row.salesRep)}`;
/** How a row is looked up from another table: UserID or sales rep, principal, month. */
export const mergeKey = (who: string | null, principal: string, month: string) => `${who ?? ""}|${principal}|${month}`;
export const sum = <T,>(rows: T[], pick: (row: T) => number | null): number | null => rows.reduce<number | null>((s, r) => { const v = pick(r); return v === null ? s : (s ?? 0) + v; }, null);

export function combine(report: Pick<RepReport, "sales" | "compare" | "coverage">): Combined[] {
  const out = new Map<string, Combined>();
  const at = (key: string) => out.get(key) ?? out.set(key, { key, sales: null, compare: null, coverage: [] }).get(key)!;
  for (const row of report.sales) at(unitKey(row)).sales = row;
  for (const row of report.compare) at(unitKey(row)).compare = row;
  for (const row of report.coverage) at(unitKey(row)).coverage.push(row);
  const base = (c: Combined) => (c.sales ?? c.compare ?? c.coverage[0])!;
  return [...out.values()].sort((a, b) => {
    const x = base(a);
    const y = base(b);
    return x.month.localeCompare(y.month) || x.principal.localeCompare(y.principal) || x.group.localeCompare(y.group) || x.salesRep.localeCompare(y.salesRep);
  });
}

/** The month, principal and rep a combined line is about. */
export function combinedRep(c: Combined): Rep {
  const row = c.sales ?? c.compare;
  if (row) return row;
  const r = c.coverage[0];
  return { month: r.month, principal: r.principal, salesRep: r.salesRep, reps: c.coverage.map((x) => x.rep), userIds: c.coverage.flatMap((x) => (x.userId ? [x.userId] : [])), group: r.group, mainLocation: r.mainLocation, teamLeader: r.teamLeader };
}

const leading = <T,>(of: (row: T) => Rep): Column<T>[] => [
  { header: "Month", fmt: "month", width: 11, value: (r) => `${of(r).month}-01` },
  { header: "Principal", width: 20, value: (r) => of(r).principal },
  { header: "Sales Group", width: 13, value: (r) => of(r).group },
  { header: "Sales Rep (SAP)", width: 26, value: (r) => of(r).salesRep },
  { header: "SFA Reps", width: 30, value: (r) => of(r).reps.join(", ") },
  { header: "UserID", width: 13, value: (r) => of(r).userIds.join(", ") },
  { header: "Main Location", width: 14, value: (r) => of(r).mainLocation },
  { header: "Team Leader", width: 18, value: (r) => of(r).teamLeader },
];
const salesKey = <T,>(of: (row: T) => Rep): Column<T> => ({ header: "Merge Key", width: 40, value: (r): Cell => mergeKey(of(r).salesRep, of(r).principal, of(r).month) });

const coverageOf = (c: Combined) => ({
  visited: sum(c.coverage, (r) => r.visited),
  visits: sum(c.coverage, (r) => r.visits),
  bought: sum(c.coverage, (r) => r.bought) ?? 0,
  buyingCalls: sum(c.coverage, (r) => r.buyingCalls) ?? 0,
  lines: sum(c.coverage, (r) => r.lines) ?? 0,
  cases: sum(c.coverage, (r) => r.cases),
  value: sum(c.coverage, (r) => r.value) ?? 0,
});

export const combinedColumns = (): Column<Combined>[] => [
  ...leading(combinedRep),
  { header: "Target Cases", fmt: "decimal", value: (c) => c.sales?.targetCases ?? null },
  { header: "SAP Actual Cases", fmt: "decimal", value: (c) => c.sales?.actualCases ?? null },
  { header: "Cases Achieved %", fmt: "pct", value: (c) => pct(c.sales?.targetedCases ?? null, c.sales?.targetCases ?? null) },
  { header: "Target Value", fmt: "money", value: (c) => c.sales?.targetValue ?? null },
  { header: "SAP Actual Value", fmt: "money", value: (c) => c.sales?.actualValue ?? null },
  { header: "Value Achieved %", fmt: "pct", value: (c) => pct(c.sales?.targetedValue ?? null, c.sales?.targetValue ?? null) },
  { header: "Target Measured On", width: 12, value: (c) => (c.sales?.targetValue || c.sales?.targetCases ? c.sales.targetBasis : null) },
  { header: "Value Counted To Target", fmt: "money", value: (c) => c.sales?.targetedValue ?? null },
  { header: "SFA Cases", fmt: "decimal", value: (c) => c.compare?.sfaCases ?? null },
  { header: "SFA Value", fmt: "money", value: (c) => c.compare?.sfaValue ?? null },
  { header: "SAP Less SFA", fmt: "money", value: (c) => (c.compare ? compareMetrics(c.compare).valueGap : null) },
  { header: "SAP As % Of SFA", fmt: "pct", value: (c) => (c.compare ? compareMetrics(c.compare).valuePct : null) },
  { header: "Coverage Target", fmt: "int", value: (c) => sum(c.coverage, (r) => r.targetCoverage) },
  { header: "Coverage", fmt: "int", value: (c) => coverageOf(c).visited },
  { header: "Productive Target", fmt: "int", value: (c) => sum(c.coverage, (r) => r.targetProductive) },
  { header: "Productive Outlets", fmt: "int", value: (c) => (c.coverage.length ? coverageOf(c).bought : null) },
  { header: "Productivity %", fmt: "pct", value: (c) => coverageMetrics(coverageOf(c)).productivityPct },
  { header: "Total Calls", fmt: "int", value: (c) => coverageOf(c).visits },
  { header: "Buying Calls", fmt: "int", value: (c) => (c.coverage.length ? coverageOf(c).buyingCalls : null) },
  { header: "Strike Rate", fmt: "pct", value: (c) => coverageMetrics(coverageOf(c)).strikePct },
  { header: "LPPC", fmt: "decimal", value: (c) => coverageMetrics(coverageOf(c)).lppc },
  { header: "Drop Size (Cases)", fmt: "decimal", value: (c) => coverageMetrics(coverageOf(c)).dropCases },
  { header: "Drop Size (Value)", fmt: "money", value: (c) => coverageMetrics(coverageOf(c)).dropValue },
  salesKey(combinedRep),
];

export function salesColumns(context: ColumnContext): Column<SalesRow>[] {
  const m = (r: SalesRow) => salesMetrics(r, calendarOf(context, r.month));
  return [
    ...leading((r: SalesRow) => r),
    { header: "Target Cases", fmt: "decimal", value: (r) => r.targetCases },
    { header: "Actual Cases", fmt: "decimal", value: (r) => r.actualCases },
    { header: "Cases Achieved %", fmt: "pct", value: (r) => m(r).casesPct },
    { header: "Target Value", fmt: "money", value: (r) => r.targetValue },
    { header: "Actual Value", fmt: "money", value: (r) => r.actualValue },
    { header: "Value Achieved %", fmt: "pct", value: (r) => m(r).valuePct },
    { header: "Value Gap", fmt: "money", value: (r) => m(r).valueGap },
    { header: "Contribution To Principal", fmt: "pct", value: (r) => pct(r.actualValue, context.principalSales.get(`${r.month}|${r.principal}`) ?? null) },
    { header: "Daily Target Cases", fmt: "decimal", value: (r) => r.dailyTargetCases },
    { header: "Daily Target Value", fmt: "money", value: (r) => r.dailyTargetValue },
    { header: "Average Per Day Worked", fmt: "money", value: (r) => ratio(measuredValue(r), calendarOf(context, r.month).worked) },
    { header: "Needed Per Day To Go", fmt: "money", value: (r) => m(r).neededPerDay },
    { header: "Projected Month End", fmt: "money", value: (r) => m(r).projectedValue },
    { header: "Time Lapse", fmt: "pct", value: (r) => m(r).timePct },
    { header: "Pace", width: 12, value: (r) => m(r).pace },
    { header: "Target Measured On", width: 12, value: (r) => (r.targetValue || r.targetCases ? r.targetBasis : null) },
    { header: "Cases Counted To Target", fmt: "decimal", value: (r) => r.targetedCases },
    { header: "Value Counted To Target", fmt: "money", value: (r) => r.targetedValue },
    salesKey((r: SalesRow) => r),
  ];
}

const coverageBasis = (r: Pick<CoverageRow, "visited" | "visitedEstimated" | "logGapDays">): string =>
  r.visited === null ? "Not recorded" : r.visitedEstimated ? "Estimated" : r.logGapDays > 0 ? `Call log (${r.logGapDays} ${r.logGapDays === 1 ? "day" : "days"} missing)` : "Call log";
const userIdCell = (id: string | null): Cell => (id && /^\d+$/.test(id) ? Number(id) : id);

export const coverageColumns = (): Column<CoverageRow>[] => [
  { header: "TargetMonth", fmt: "month", width: 12, value: (r: CoverageRow) => `${r.month}-01` },
  { header: "UserID", width: 10, value: (r) => userIdCell(r.userId) },
  { header: "SFA Rep", width: 26, value: (r) => r.rep },
  { header: "Principal", width: 20, value: (r) => r.principal },
  { header: "Sales Rep (SAP)", width: 24, value: (r) => r.salesRep },
  { header: "Sales Group", width: 13, value: (r) => r.group },
  { header: "Sales Role", width: 16, value: (r) => r.role },
  { header: "Main Location", width: 14, value: (r) => r.mainLocation },
  { header: "Team Leader", width: 18, value: (r) => r.teamLeader },
  { header: "System", width: 18, value: (r) => FIELD_SYSTEM_LABELS[r.system] },
  { header: "Coverage Target", fmt: "int", value: (r) => r.targetCoverage },
  { header: "Coverage", fmt: "int", value: (r) => r.visited },
  { header: "Coverage Achieved %", fmt: "pct", value: (r) => pct(r.visited, r.targetCoverage) },
  { header: "Coverage Basis", width: 14, value: coverageBasis },
  { header: "Total Calls", fmt: "int", value: (r) => r.visits },
  { header: "Productive Target", fmt: "int", value: (r) => r.targetProductive },
  { header: "Productive Outlets", fmt: "int", value: (r) => r.bought },
  { header: "Productive Achieved %", fmt: "pct", value: (r) => pct(r.bought, r.targetProductive) },
  { header: "Productivity %", fmt: "pct", value: (r) => coverageMetrics(r).productivityPct },
  { header: "Buying Calls", fmt: "int", value: (r) => r.buyingCalls },
  { header: "Strike Rate", fmt: "pct", value: (r) => coverageMetrics(r).strikePct },
  { header: "LPPC Target", fmt: "decimal", value: (r) => r.targetLppc },
  { header: "LPPC", fmt: "decimal", value: (r) => coverageMetrics(r).lppc },
  { header: "LPPC Per Call", fmt: "decimal", value: (r) => coverageMetrics(r).lppcPerCall },
  { header: "Drop Size Target", fmt: "decimal", value: (r) => r.targetDropSize },
  { header: "Drop Size (Cases)", fmt: "decimal", value: (r) => coverageMetrics(r).dropCases },
  { header: "Drop Size Per Call (Cases)", fmt: "decimal", value: (r) => coverageMetrics(r).dropCasesPerCall },
  { header: "Drop Size (Value)", fmt: "money", value: (r) => coverageMetrics(r).dropValue },
  { header: "Lines", fmt: "int", value: (r) => r.lines },
  { header: "SFA Cases", fmt: "decimal", value: (r) => r.cases },
  { header: "SFA Value", fmt: "money", value: (r) => r.value },
  { header: "Merge Key", width: 34, value: (r) => mergeKey(r.userId, r.principal, r.month) },
];

/** What a script made before "SFA Rep" was named still asks for. */
export const coverageOldColumns = (): Column<CoverageRow>[] => [{ header: "Name", width: 26, value: (r: CoverageRow) => r.rep }];

export const repCoverageColumns = (): Column<RepCoverageRow>[] => [
  { header: "TargetMonth", fmt: "month", width: 12, value: (r: RepCoverageRow) => `${r.month}-01` },
  { header: "UserID", width: 10, value: (r) => userIdCell(r.userId) },
  { header: "SFA Rep", width: 26, value: (r) => r.rep },
  { header: "Sales Rep (SAP)", width: 24, value: (r) => r.salesRep },
  { header: "Principals", width: 40, value: (r) => r.principals.join(", ") },
  { header: "Sales Group", width: 13, value: (r) => r.group },
  { header: "Sales Role", width: 16, value: (r) => r.role },
  { header: "Main Location", width: 14, value: (r) => r.mainLocation },
  { header: "Team Leader", width: 18, value: (r) => r.teamLeader },
  { header: "System", width: 18, value: (r) => FIELD_SYSTEM_LABELS[r.system] },
  { header: "Coverage Basis", width: 24, value: coverageBasis },
  { header: "Total Calls", fmt: "int", value: (r) => r.visits },
  { header: "Buying Calls", fmt: "int", value: (r) => r.buyingCalls },
  { header: "Strike Rate", fmt: "pct", value: (r) => coverageMetrics(r).strikePct },
  { header: "Coverage", fmt: "int", value: (r) => r.visited },
  { header: "Productive Outlets", fmt: "int", value: (r) => r.bought },
  { header: "Productivity %", fmt: "pct", value: (r) => coverageMetrics(r).productivityPct },
  { header: "LPPC", fmt: "decimal", value: (r) => coverageMetrics(r).lppc },
  { header: "LPPC Per Call", fmt: "decimal", value: (r) => coverageMetrics(r).lppcPerCall },
  { header: "Drop Size (Cases)", fmt: "decimal", value: (r) => coverageMetrics(r).dropCases },
  { header: "Drop Size (Value)", fmt: "money", value: (r) => coverageMetrics(r).dropValue },
  { header: "Lines", fmt: "int", value: (r) => r.lines },
  { header: "SFA Cases", fmt: "decimal", value: (r) => r.cases },
  { header: "SFA Value", fmt: "money", value: (r) => r.value },
];

export const compareColumns = (): Column<CompareRow>[] => [
  ...leading((r: CompareRow) => r),
  { header: "SFA Cases", fmt: "decimal", value: (r) => r.sfaCases },
  { header: "SAP Actual Cases", fmt: "decimal", value: (r) => r.sapCases },
  { header: "Cases Difference", fmt: "decimal", value: (r) => compareMetrics(r).casesGap },
  { header: "Cases SAP As % Of SFA", fmt: "pct", value: (r) => compareMetrics(r).casesPct },
  { header: "SFA Value", fmt: "money", value: (r) => r.sfaValue },
  { header: "Of Which Van Sales", fmt: "money", value: (r) => r.vanValue },
  { header: "SAP Invoiced", fmt: "money", value: (r) => r.invoicedValue },
  { header: "SAP Credit Notes", fmt: "money", value: (r) => r.creditValue },
  { header: "SAP Actual Value", fmt: "money", value: (r) => r.sapValue },
  { header: "Value Difference", fmt: "money", value: (r) => compareMetrics(r).valueGap },
  { header: "SAP As % Of SFA", fmt: "pct", value: (r) => compareMetrics(r).valuePct },
  { header: "Status", width: 16, value: (r) => compareMetrics(r).status },
  { header: "Orders Not In SAP", fmt: "int", value: (r) => r.notInSapOrders },
  { header: "Value Not In SAP", fmt: "money", value: (r) => r.notInSapValue },
  { header: "Indirect SFA Sales (Not Compared)", fmt: "money", width: 18, value: (r) => r.indirectValue },
  salesKey((r: CompareRow) => r),
];

export const focusColumns = (): Column<FocusRow>[] => [
  { header: "Month", fmt: "month", width: 11, value: (r: FocusRow) => `${r.month}-01` },
  { header: "Principal", width: 20, value: (r) => r.principal },
  { header: "Line", width: 16, value: (r) => r.lineItem },
  { header: "Sales Group", width: 13, value: (r) => r.group },
  { header: "Sales Rep (SAP)", width: 26, value: (r) => r.salesRep },
  { header: "UserID", width: 13, value: (r) => r.userIds.join(", ") },
  { header: "Target Cases", fmt: "decimal", value: (r) => r.targetCases },
  { header: "Actual Cases", fmt: "decimal", value: (r) => r.actualCases },
  { header: "Cases Achieved %", fmt: "pct", value: (r) => pct(r.actualCases, r.targetCases) },
  { header: "Target Value", fmt: "money", value: (r) => r.targetValue },
  { header: "Actual Value", fmt: "money", value: (r) => r.actualValue },
  { header: "Value Achieved %", fmt: "pct", value: (r) => pct(r.actualValue, r.targetValue) },
  { header: "Productive Outlets (SFA)", fmt: "int", value: (r) => r.bought },
];

export const classColumns = (): Column<ClassRow>[] => [
  { header: "Month", fmt: "month", width: 11, value: (r: ClassRow) => `${r.month}-01` },
  { header: "Principal", width: 20, value: (r) => r.principal },
  { header: "SFA Rep", width: 26, value: (r) => r.rep },
  { header: "UserID", width: 10, value: (r) => r.userId },
  { header: "Main Location", width: 14, value: (r) => r.mainLocation },
  { header: "Channel", width: 14, value: (r) => r.channel },
  { header: "Outlet Type", width: 18, value: (r) => r.segment },
  { header: "Customer Region", width: 18, value: (r) => r.region },
  { header: "Territory", width: 22, value: (r) => r.territory },
  { header: "Productive Outlets", fmt: "int", value: (r) => r.outlets },
  { header: "Buying Calls", fmt: "int", value: (r) => r.buyingCalls },
  { header: "Lines", fmt: "int", value: (r) => r.lines },
  { header: "SFA Cases", fmt: "decimal", value: (r) => r.cases },
  { header: "SFA Value", fmt: "money", value: (r) => r.value },
  { header: "LPPC", fmt: "decimal", value: (r) => ratio(r.lines, r.outlets) },
  { header: "Drop Size (Cases)", fmt: "decimal", value: (r) => ratio(r.cases, r.outlets) },
  { header: "Drop Size (Value)", fmt: "money", value: (r) => ratio(r.value, r.outlets) },
];

const countedOn = (r: DailyRow) => (r.targetBasis === "SFA" ? r.indirectValue : r.sapValue);

export const dailyColumns = (context: ColumnContext): Column<DailyRow>[] => [
  { header: "Date", fmt: "date", width: 13, value: (r: DailyRow) => r.date },
  { header: "Month", fmt: "month", width: 11, value: (r) => `${r.date.slice(0, 7)}-01` },
  { header: "Principal", width: 20, value: (r) => r.principal },
  { header: "Sales Rep (SAP)", width: 26, value: (r) => r.salesRep },
  { header: "Daily Target Value", fmt: "money", value: (r) => r.targetValue },
  { header: "SAP Actual Cases", fmt: "decimal", value: (r) => r.sapCases },
  { header: "SAP Actual Value", fmt: "money", value: (r) => r.sapValue },
  { header: "Value Achieved %", fmt: "pct", value: (r) => pct(countedOn(r), r.targetValue) },
  { header: "Target Measured On", width: 12, value: (r) => (r.targetValue ? r.targetBasis : null) },
  { header: "Value Counted To Target", fmt: "money", value: (r) => (r.targetValue ? countedOn(r) : null) },
  { header: "SFA Cases", fmt: "decimal", value: (r) => r.sfaCases },
  { header: "SFA Value", fmt: "money", value: (r) => r.sfaValue },
  { header: "Buying Calls", fmt: "int", value: (r) => r.buyingCalls },
  { header: "Lines", fmt: "int", value: (r) => r.lines },
  { header: "Calls Made (Rep's Day)", fmt: "int", value: (r) => context.calls.get(`${r.date}|${nameKey(r.salesRep)}`) ?? null },
];
