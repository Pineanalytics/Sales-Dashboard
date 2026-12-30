"use client";

import { useMemo } from "react";
import { compact, count, kes, NameCell, Note, Panel, pct as pctText, SortableTable, type Column } from "@/components/performanceAnalysis/shared";
import { compareMetrics, coverageMetrics, measuredCases, measuredValue, pct, ratio, salesMetrics, sumCompare, sumTargets, type Pace } from "@/lib/repReport/metrics";
import { FIELD_SYSTEM_LABELS, type ClassSummary, type CompareRow, type CoverageRow, type DaySummary, type FocusRow, type MonthCalendar, type SalesRow } from "@/lib/repReport/types";

export type GroupBy = "rep" | "group" | "principal";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
const one = (value: number | null) => (value === null ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: 1 }));
const plus = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
const total = <T,>(rows: T[], pick: (row: T) => number | null) => rows.reduce<number | null>((sum, row) => plus(sum, pick(row)), null);
const tone = (good: boolean | null) => (good === null ? "" : good ? "text-emerald-600" : "text-red-600");

function text<T>(id: string, header: string, value: (row: T) => string): Column<T> {
  return { id, header, align: "left", render: (row) => <NameCell name={value(row)} />, sortValue: value };
}
function figure<T>(id: string, header: string, value: (row: T) => number | null, show: (value: number | null) => string): Column<T> {
  return { id, header, render: (row) => show(value(row)), sortValue: value };
}
/** An achievement percentage, coloured against the share of the month gone (or 100% once it is over). */
function achieved<T>(id: string, header: string, value: (row: T) => number | null, bar: (row: T) => number | null): Column<T> {
  return {
    id,
    header,
    sortValue: value,
    render: (row) => {
      const v = value(row);
      const against = bar(row);
      return <span className={tone(v === null || against === null ? null : v >= against)}>{pctText(v)}</span>;
    },
  };
}

type Named = Pick<SalesRow, "month" | "principal" | "salesRep" | "reps" | "group" | "mainLocation">;

/** Who the row is about: the month (when there are several), then the rep, group or principal. */
function leading<T extends Named>(by: GroupBy, months: number): Column<T>[] {
  const columns: Column<T>[] = [];
  if (by === "rep") columns.push({ id: "rep", header: "Sales rep", align: "left", sortValue: (r) => r.salesRep, render: (r) => <span title={r.reps.length ? `SFA: ${r.reps.join(", ")}` : undefined}><NameCell name={r.salesRep} tag={r.reps.length > 1 ? `${r.reps.length} reps` : undefined} /></span> });
  if (by !== "principal") columns.push(text("group", "Sales group", (r) => r.group));
  if (by !== "group") columns.push(text("principal", "Principal", (r) => r.principal));
  if (by === "rep") columns.push(text("location", "Main location", (r) => r.mainLocation));
  if (months > 1) columns.push(text("month", "Month", (r) => r.month));
  return columns;
}

const NUMERIC_SALES = ["targetCases", "targetValue", "dailyTargetCases", "dailyTargetValue", "actualCases", "actualValue", "targetedCases", "targetedValue"] as const;
const NUMERIC_COMPARE = ["sfaCases", "sfaValue", "vanValue", "indirectValue", "notInSapOrders", "notInSapValue", "invoicedCases", "invoicedValue", "creditCases", "creditValue", "sapCases", "sapValue", "comparedSapCases", "comparedSapValue"] as const;

/** `apart` keeps rows that may not be added together on lines of their own. */
function rollUp<T extends Named>(rows: T[], by: GroupBy, fields: readonly (keyof T)[], apart: (row: T) => string = () => ""): T[] {
  if (by === "rep") return rows;
  const out = new Map<string, T>();
  for (const row of rows) {
    const key = `${row.month}|${by === "group" ? row.group : row.principal}|${apart(row)}`;
    const known = out.get(key);
    if (!known) out.set(key, { ...row });
    else for (const field of fields) known[field] = plus(known[field] as number | null, row[field] as number | null) as T[keyof T];
  }
  return [...out.values()];
}

const PACE_TONE: Record<Pace, string> = { Achieved: "text-emerald-600", "On pace": "text-emerald-600", Behind: "text-red-600", "No target": "text-muted" };

export function SalesTable({ rows, months, by }: { rows: SalesRow[]; months: MonthCalendar[]; by: GroupBy }) {
  const shown = useMemo(() => rollUp(rows, by, NUMERIC_SALES, (r) => r.targetBasis), [rows, by]);
  const targets = sumTargets(rows);
  const onSfa = sumTargets(rows, "SFA");
  const actual = (id: string, header: string, value: (row: SalesRow) => number | null, show: (value: number | null) => string): Column<SalesRow> => ({
    id, header, sortValue: value,
    render: (r) => (r.targetBasis === "SFA" ? <span title="SFA sales: this rep sells a distributor's stock">{show(value(r))} <span className="text-[10px] text-muted">SFA</span></span> : show(value(r))),
  });
  const calendars = new Map(months.map((m) => [m.month, m]));
  const m = (row: SalesRow) => salesMetrics(row, calendars.get(row.month)!);
  const open = months.some((c) => c.inProgress);
  const columns: Column<SalesRow>[] = [
    ...leading<SalesRow>(by, months.length),
    figure("targetCases", "Target cases", (r) => r.targetCases, one),
    actual("actualCases", "Actual cases", measuredCases, one),
    achieved("casesPct", "Cases %", (r) => m(r).casesPct, (r) => m(r).timePct),
    figure("targetValue", "Target value", (r) => r.targetValue, count),
    actual("actualValue", "Actual value", measuredValue, count),
    achieved("valuePct", "Value %", (r) => m(r).valuePct, (r) => m(r).timePct),
    figure("gap", "Gap", (r) => m(r).valueGap, count),
    ...(open ? [figure<SalesRow>("daily", "Daily target", (r) => r.dailyTargetValue, count), figure<SalesRow>("needed", "Needed per day", (r) => m(r).neededPerDay, count), figure<SalesRow>("projected", "Projected month end", (r) => m(r).projectedValue, count)] : []),
    { id: "pace", header: "Pace", align: "left", sortValue: (r) => m(r).pace, render: (r) => <span className={PACE_TONE[m(r).pace]}>{m(r).pace}</span> },
  ];
  return (
    <Panel title="Actual sales in SAP against target" hint="Invoices less credit notes, excluding VAT">
      <SortableTable
        columns={columns}
        rows={shown}
        rowKey={(r, i) => `${r.month}|${r.principal}|${r.salesRep}|${i}`}
        maxHeight={620}
        footer={[{ label: "Total", cells: {
          targetCases: one(targets.targetCases), actualCases: one(total(rows, (r) => r.actualCases)), targetValue: count(targets.targetValue), actualValue: count(total(rows, (r) => r.actualValue)),
          casesPct: pctText(targets.casesPct), valuePct: pctText(targets.valuePct),
        } }]}
      />
      <Note>Percentages and gaps count only the sales of reps who have a target, so a group or a total can sell more than its percentage suggests. Reps on one van share a line, because SAP books their sales under the van.</Note>
      {onSfa.targetValue ? <Note>Figures marked SFA belong to reps selling a distributor&apos;s stock, which SAP invoiced under another rep. They are measured on their own SFA sales: {count(onSfa.targetedValue)} against {count(onSfa.targetValue)} ({pctText(onSfa.valuePct)}). They are left out of the total, so that stock does not count twice.</Note> : null}
    </Panel>
  );
}

export function FocusTable({ rows, months }: { rows: FocusRow[]; months: number }) {
  if (rows.length === 0) return null;
  const columns: Column<FocusRow>[] = [
    text("line", "Line", (r) => r.lineItem),
    ...leading<FocusRow>("rep", months),
    figure("targetCases", "Target cases", (r) => r.targetCases, one),
    figure("actualCases", "Actual cases", (r) => r.actualCases, one),
    figure("casesPct", "Cases %", (r) => pct(r.actualCases, r.targetCases), pctText),
    figure("targetValue", "Target value", (r) => r.targetValue, count),
    figure("actualValue", "Actual value", (r) => r.actualValue, count),
    figure("valuePct", "Value %", (r) => pct(r.actualValue, r.targetValue), pctText),
    figure("bought", "Outlets that bought", (r) => r.bought, count),
  ];
  return (
    <Panel title="Focus products" hint="PET, Aroma Pouch and the other lines Product Master classifies">
      <SortableTable columns={columns} rows={rows} rowKey={(r, i) => `${r.month}|${r.principal}|${r.salesRep}|${r.lineItem}|${i}`} maxHeight={420} />
    </Panel>
  );
}

export function CoverageTable({ rows, months }: { rows: CoverageRow[]; months: number }) {
  const m = (row: CoverageRow) => coverageMetrics(row);
  const columns: Column<CoverageRow>[] = [
    text("rep", "SFA rep", (r) => r.rep),
    text("principal", "Principal", (r) => r.principal),
    text("group", "Sales group", (r) => r.group),
    text("location", "Main location", (r) => r.mainLocation),
    ...(months > 1 ? [text<CoverageRow>("month", "Month", (r) => r.month)] : []),
    text("system", "System", (r) => FIELD_SYSTEM_LABELS[r.system]),
    figure("targetCoverage", "Coverage target", (r) => r.targetCoverage, count),
    { id: "visited", header: "Coverage", sortValue: (r) => r.visited, render: (r) => <span title={r.visitedEstimated ? "Estimated: this month's call log is no longer kept" : undefined}>{count(r.visited)}{r.visitedEstimated ? " est." : ""}</span> },
    figure("coveragePct", "Coverage %", (r) => pct(r.visited, r.targetCoverage), pctText),
    figure("targetProductive", "Productive target", (r) => r.targetProductive, count),
    figure("bought", "Productive", (r) => r.bought, count),
    figure("productivePct", "Productive %", (r) => pct(r.bought, r.targetProductive), pctText),
    figure("productivity", "Productivity", (r) => m(r).productivityPct, pctText),
    figure("visits", "Calls", (r) => r.visits, count),
    figure("calls", "Buying calls", (r) => r.buyingCalls, count),
    figure("strike", "Strike rate", (r) => m(r).strikePct, pctText),
    figure("targetLppc", "LPPC target", (r) => r.targetLppc, one),
    figure("lppc", "LPPC", (r) => m(r).lppc, one),
    figure("targetDrop", "Drop target", (r) => r.targetDropSize, one),
    figure("drop", "Drop size (cases)", (r) => m(r).dropCases, one),
    figure("dropValue", "Drop size (KES)", (r) => m(r).dropValue, count),
    figure("cases", "SFA cases", (r) => r.cases, one),
    figure("value", "SFA value", (r) => r.value, count),
  ];
  return (
    <Panel title="Coverage and productivity" hint="From the reps' own sales systems">
      <SortableTable columns={columns} rows={rows} rowKey={(r, i) => `${r.month}|${r.principal}|${r.rep}|${i}`} maxHeight={560} />
      <Note>Coverage is the different outlets a rep called on and Calls every call, both for everything they sell. Productive outlets are those that bought this principal. Productivity is productive outlets over coverage, and strike rate is buying calls over calls. LPPC and drop size are per productive outlet, as in the Suntory dashboard.</Note>
    </Panel>
  );
}

export function ClassTable({ rows, kind, months }: { rows: ClassSummary[]; kind: ClassSummary["kind"]; months: number }) {
  const shown = rows.filter((r) => r.kind === kind);
  const all = total(shown, (r) => r.value);
  const columns: Column<ClassSummary>[] = [
    text("first", kind === "class" ? "Channel" : "Region", (r) => r.first),
    text("second", kind === "class" ? "Outlet type" : "Territory", (r) => r.second),
    figure("outlets", months > 1 ? "Outlets a month" : "Outlets", (r) => r.outlets, count),
    figure("cases", "Cases", (r) => r.cases, one),
    figure("value", "Value", (r) => r.value, count),
    figure("share", "Share", (r) => pct(r.value, all), pctText),
    figure("lppc", "LPPC", (r) => ratio(r.lines, r.outlets * months), one),
    figure("drop", "Drop (KES)", (r) => ratio(r.value, r.outlets * months), count),
  ];
  return (
    <Panel title={kind === "class" ? "By customer class" : "By customer location"} hint="Outlets that bought">
      <SortableTable columns={columns} rows={shown} rowKey={(r) => `${r.first}|${r.second}`} maxHeight={420} />
    </Panel>
  );
}

export function CompareTable({ rows, months, by }: { rows: CompareRow[]; months: number; by: GroupBy }) {
  const shown = useMemo(() => rollUp(rows, by, NUMERIC_COMPARE), [rows, by]);
  const m = (row: CompareRow) => compareMetrics(row);
  const columns: Column<CompareRow>[] = [
    ...leading<CompareRow>(by, months),
    figure("sfaCases", "SFA cases", (r) => r.sfaCases, one),
    figure("sapCases", "SAP cases", (r) => r.sapCases, one),
    figure("casesPct", "Cases SAP/SFA", (r) => m(r).casesPct, pctText),
    figure("sfaValue", "SFA value", (r) => r.sfaValue, count),
    figure("sapValue", "SAP actual", (r) => r.sapValue, count),
    figure("gap", "Difference", (r) => m(r).valueGap, count),
    figure("valuePct", "SAP/SFA", (r) => m(r).valuePct, pctText),
    { id: "status", header: "Status", align: "left", sortValue: (r) => m(r).status, render: (r) => <span className={m(r).status === "Aligned" ? "text-emerald-600" : m(r).status === "SAP below SFA" || m(r).status === "SFA only" ? "text-red-600" : "text-muted-strong"}>{m(r).status}</span> },
    figure("credit", "Credit notes", (r) => r.creditValue, count),
    figure("missing", "Orders not in SAP", (r) => r.notInSapOrders, count),
    figure("missingValue", "Value not in SAP", (r) => r.notInSapValue, count),
    figure("van", "Of which van sales", (r) => r.vanValue, count),
    figure("indirect", "Indirect (not compared)", (r) => r.indirectValue, count),
  ];
  const sum = (field: (typeof NUMERIC_COMPARE)[number]) => total(rows, (r) => r[field]);
  const all = compareMetrics(sumCompare(rows));
  return (
    <Panel title="Actual sales in SAP against SFA sales">
      <SortableTable
        columns={columns}
        rows={shown}
        rowKey={(r, i) => `${r.month}|${r.principal}|${r.salesRep}|${i}`}
        maxHeight={620}
        footer={[{ label: "Total", cells: {
          sfaCases: one(sum("sfaCases")), sapCases: one(sum("sapCases")), sfaValue: count(sum("sfaValue")), sapValue: count(sum("sapValue")), casesPct: pctText(all.casesPct), gap: count(all.valueGap), valuePct: pctText(all.valuePct),
          credit: count(sum("creditValue")), missing: count(sum("notInSapOrders")), missingValue: count(sum("notInSapValue")), van: count(sum("vanValue")), indirect: count(sum("indirectValue")),
        } }]}
      />
      <Note>Vans are compared as a whole: SAP invoices the stock issued to a van, not each of its sales. Indirect sales come from stock already invoiced to a distributor, so they stay out of the comparison. The total percentage leaves out principals with no SFA data for the period: EABL DMS, Leverage and DataEdge start in October 2026.</Note>
    </Panel>
  );
}

/** `Value %` sets the day's target against the sales of the reps who have one, not everyone's. */
export function DailyTable({ rows }: { rows: DaySummary[] }) {
  const columns: Column<DaySummary>[] = [
    { id: "date", header: "Date", align: "left", sortValue: (r) => r.date, render: (r) => dayName(r.date) },
    figure("target", "Daily target", (r) => r.targetValue, count),
    figure("sapCases", "SAP cases", (r) => r.sapCases, one),
    figure("sapValue", "SAP actual", (r) => r.sapValue, count),
    figure("pct", "Value %", (r) => pct(r.targetedValue, r.targetValue), pctText),
    figure("sfaCases", "SFA cases", (r) => r.sfaCases, one),
    figure("sfaValue", "SFA value", (r) => r.sfaValue, count),
    figure("visits", "Calls made", (r) => r.visits, count),
    figure("buying", "Buying calls", (r) => r.buyingCalls, count),
    figure("lines", "Lines", (r) => r.lines, count),
  ];
  return (
    <SortableTable
      columns={columns}
      rows={rows}
      rowKey={(r) => r.date}
      maxHeight={620}
      footer={[{ label: "Total", cells: { target: count(total(rows, (r) => r.targetValue)), sapCases: one(total(rows, (r) => r.sapCases)), sapValue: count(total(rows, (r) => r.sapValue)), pct: pctText(pct(total(rows, (r) => r.targetedValue), total(rows, (r) => r.targetValue))), sfaCases: one(total(rows, (r) => r.sfaCases)), sfaValue: count(total(rows, (r) => r.sfaValue)), visits: count(total(rows, (r) => r.visits)), buying: count(total(rows, (r) => r.buyingCalls)), lines: count(total(rows, (r) => r.lines)) } }]}
    />
  );
}

export { compact, kes, total };
