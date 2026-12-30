// Which days of the EABL call log to load again. EABL's daily reports are uploaded by hand, often days late and sometimes twice, so a day is
// compared with the source however old it is, and loaded when the two differ. Pure.
export interface DayTotals {
  day: string; // YYYY-MM-DD
  calls: number;
  /** Sum of the source's call ids: a report uploaded again gets new ids. */
  ids: number;
  netSales: number;
}

export function daysToLoad(source: DayTotals[], saved: DayTotals[]): string[] {
  const have = new Map(saved.map((d) => [d.day, d]));
  return source
    .filter((s) => {
      const own = have.get(s.day);
      return !own || own.calls !== s.calls || own.ids !== s.ids || Math.abs(own.netSales - s.netSales) >= 1;
    })
    .map((s) => s.day)
    .sort();
}

/** The first day kept: the start of the month five months back. */
export const keptFrom = (now: Date): string => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1)).toISOString().slice(0, 10);
