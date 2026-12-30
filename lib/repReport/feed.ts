// Turns the SAP vs SFA report into the CSV of one SharePoint feed. Pure: load.ts builds the report.
import type { Column } from "@/lib/excelTables";
import { toCsv, type Cell } from "@/lib/repUniverse/build";
import { classColumns, columnContext, combine, combinedColumns, combinedRep, compareColumns, coverageColumns, coverageOldColumns, dailyColumns, focusColumns, repCoverageColumns, salesColumns } from "./columns";
import { REP_CLASS_FEED, REP_COMBINED_FEED, REP_COMPARE_FEED, REP_COVERAGE_FEED, REP_COVERAGE_REPS_FEED, REP_DAILY_FEED, REP_FEED_PERIODS, REP_FOCUS_FEED, REP_SALES_FEED } from "./feedDefinitions";
import { coverageByRep } from "./repCoverage";
import type { RepReport } from "./types";

export interface RepFeedPeriod {
  value: string;
  label: string;
  months: string[];
  /** The Nairobi day it was worked out on: a period moves with the date. */
  day: string;
}

export function resolveRepFeedPeriod(value: string, now = new Date()): RepFeedPeriod {
  const day = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
  const [year, month] = day.split("-").map(Number);
  const counts: Record<string, number> = { month: 1, last3: 3, last6: 6, last12: 12, ytd: month };
  const back = value === "lastmonth" ? 1 : 0;
  const count = counts[value] ?? 1;
  const months = Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1 - back - (count - 1 - i), 1)).toISOString().slice(0, 7));
  const label = REP_FEED_PERIODS.find((p) => p.value === value)?.label ?? value;
  return { value, label: `${label}: ${months[0]}${months.length > 1 ? ` to ${months[months.length - 1]}` : ""}`, months, day };
}

const round = (value: Cell): Cell => (typeof value === "number" ? Math.round(value * 1e4) / 1e4 || 0 : value);

/** One feed's CSV, or null when the id is not one of this report's. `keep` is the feed key's principal limit. */
export function repFeedCsv(feedId: string, report: RepReport, columns: string[], keep: (principal: string) => boolean): { csv: string; rows: number } | null {
  const table = <T,>(rows: T[], principalOf: (row: T) => string, defined: Column<T>[]) => {
    const kept = rows.filter((row) => keep(principalOf(row)));
    const builders = Object.fromEntries(defined.map((column) => [column.header, (row: T) => round(column.value(row, 0))]));
    return { csv: toCsv(kept, columns, builders), rows: kept.length };
  };
  const context = columnContext(report);
  const own = (row: { principal: string }) => row.principal;
  switch (feedId) {
    case REP_COMBINED_FEED.id:
      return table(combine(report), (row) => combinedRep(row).principal, combinedColumns());
    case REP_SALES_FEED.id:
      return table(report.sales, own, salesColumns(context));
    case REP_COVERAGE_FEED.id:
      return table(report.coverage, own, [...coverageColumns(), ...coverageOldColumns()]);
    case REP_COVERAGE_REPS_FEED.id:
      // Counted from the key's principals alone.
      return table(coverageByRep(report, keep), (row) => row.principals[0], repCoverageColumns());
    case REP_COMPARE_FEED.id:
      return table(report.compare, own, compareColumns());
    case REP_DAILY_FEED.id:
      return table(report.daily, own, dailyColumns(context));
    case REP_CLASS_FEED.id:
      return table(report.classes, own, classColumns());
    case REP_FOCUS_FEED.id:
      return table(report.focus, own, focusColumns());
    default:
      return null;
  }
}
