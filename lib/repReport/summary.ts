// Sums the SAP vs SFA report's customer classes and days for the page; the workbook carries every row. Pure.
import type { ClassRow, ClassSummary, DaySummary, RepReport } from "./types";

const add = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

export function summarizeClasses(rows: ClassRow[]): ClassSummary[] {
  const months = Math.max(1, new Set(rows.map((r) => r.month)).size);
  const out = new Map<string, ClassSummary>();
  for (const row of rows) {
    for (const [kind, first, second] of [["class", row.channel, row.segment], ["location", row.region, row.territory]] as const) {
      const key = `${kind}|${first}|${second}`;
      const s = out.get(key) ?? out.set(key, { kind, first, second, outlets: 0, buyingCalls: 0, lines: 0, cases: null, value: 0 }).get(key)!;
      s.outlets += row.outlets / months;
      s.buyingCalls += row.buyingCalls;
      s.lines += row.lines;
      s.cases = add(s.cases, row.cases);
      s.value += row.value;
    }
  }
  return [...out.values()].map((s) => ({ ...s, outlets: Math.round(s.outlets) })).sort((a, b) => b.value - a.value);
}

/** One row per day, for every sales rep or for one. A target measured on the SFA is shown for its own rep and is in no total. */
export function summarizeDays(report: RepReport, salesRep: string | null): DaySummary[] {
  const out = new Map<string, DaySummary>();
  const at = (date: string) => out.get(date) ?? out.set(date, { date, targetValue: null, targetedValue: null, sapCases: 0, sapValue: 0, sfaCases: null, sfaValue: 0, visits: null, buyingCalls: 0, lines: 0 }).get(date)!;
  for (const row of report.daily) {
    if (salesRep && row.salesRep !== salesRep) continue;
    const day = at(row.date);
    const onSfa = row.targetBasis === "SFA";
    if (row.targetValue !== null && (!onSfa || salesRep)) {
      day.targetValue = add(day.targetValue, row.targetValue);
      day.targetedValue = add(day.targetedValue, onSfa ? row.indirectValue : row.sapValue);
    }
    if (onSfa && salesRep) day.sfaValue += row.indirectValue;
    day.sapCases += row.sapCases;
    day.sapValue += row.sapValue;
    day.sfaCases = add(day.sfaCases, row.sfaCases);
    day.sfaValue += row.sfaValue;
    day.buyingCalls += row.buyingCalls;
    day.lines += row.lines;
  }
  for (const row of report.dailyVisits) {
    if (salesRep && row.salesRep !== salesRep) continue;
    const day = at(row.date);
    day.visits = add(day.visits, row.visits);
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}
