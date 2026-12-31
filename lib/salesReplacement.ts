/** A complete sales month supplied by SAP for replacement, not patching. */
export interface ReplacementPeriod {
  year: string;
  monthIndex: number;
}

export function isReplacementPeriod(value: unknown): value is ReplacementPeriod {
  if (typeof value !== "object" || value === null) return false;
  const { year, monthIndex } = value as Record<string, unknown>;
  return typeof year === "string" && /^\d{4}$/.test(year) && Number.isInteger(monthIndex) && (monthIndex as number) >= 0 && (monthIndex as number) <= 11;
}

/** The periods of an upload: none when it does not replace months, null when they are not valid. */
export function readReplacementPeriods(value: unknown): ReplacementPeriod[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every(isReplacementPeriod) ? value : null;
}

/** The months day rows ("2026-10-31") fall in. */
export const periodsOfDays = (rows: { date: string }[]): ReplacementPeriod[] =>
  [...new Set(rows.map((row) => row.date.slice(0, 7)))].map((month) => ({ year: month.slice(0, 4), monthIndex: Number(month.slice(5, 7)) - 1 }));

export function replacementPeriodsFromMonthlyRows(rows: { year: string; monthIndex: number }[]): ReplacementPeriod[] {
  return Array.from(new Map(rows.map((row) => [`${row.year}|${row.monthIndex}`, { year: row.year, monthIndex: row.monthIndex }])).values());
}

/** Every month touched by a day-grain extraction window. Passing this scope to
 * the API lets it delete a day that disappeared entirely from SAP after a
 * correction; a scope inferred only from returned rows cannot do that. */
export function replacementPeriodsFromDailyWindows(windows: { start: Date; end: Date }[]): ReplacementPeriod[] {
  const periods = new Map<string, ReplacementPeriod>();
  for (const window of windows) {
    const cursor = new Date(Date.UTC(window.start.getUTCFullYear(), window.start.getUTCMonth(), 1));
    const last = new Date(Date.UTC(window.end.getUTCFullYear(), window.end.getUTCMonth(), 1));
    while (cursor <= last) {
      const period = { year: String(cursor.getUTCFullYear()), monthIndex: cursor.getUTCMonth() };
      periods.set(`${period.year}|${period.monthIndex}`, period);
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  }
  return Array.from(periods.values());
}
