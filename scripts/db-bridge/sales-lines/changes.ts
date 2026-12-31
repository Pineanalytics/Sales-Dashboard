// Which days of invoice lines to read again. The SFA-outlet sync keeps every SAP document of the current and previous month (SalesDocument)
// and refreshes it every 30 minutes, so comparing the stored lines with it shows the days that changed without reading SAP for them.
import { prisma } from "@/lib/db";
import type { SfaMonth } from "../sfa/syncMonth";

/** More changed days than this in one month: read the month whole, one read instead of many. */
const MAX_DAYS = 10;
const DAY_MS = 86_400_000;
/** 21:30 Nairobi, after the day's invoicing: the time from which the daily full read is due. */
const FULL_READ_UTC = { hour: 18, minute: 30 };

const ymd = (date: Date) => date.toISOString().slice(0, 10);

/** The days on which a document is missing, gone, moved to another day or worth another amount. Line counts are not compared: the two count differently. */
export async function changedDays(start: Date, endExclusive: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ day: string }[]>`
    WITH lines AS (
      SELECT "docType", "docNum", "docDate", sum("salesAmount") AS amount FROM "SalesLine"
      WHERE "docDate" >= ${start}::date AND "docDate" < ${endExclusive}::date GROUP BY 1, 2, 3
    ), documents AS (
      SELECT "docType", "docNum", "docDate", "netSales" AS amount FROM "SalesDocument" WHERE "docDate" >= ${start}::date AND "docDate" < ${endExclusive}::date
    )
    SELECT DISTINCT to_char("docDate", 'YYYY-MM-DD') AS day
    FROM lines FULL JOIN documents USING ("docType", "docNum", "docDate")
    WHERE lines.amount IS NULL OR documents.amount IS NULL OR abs(lines.amount - documents.amount) > 0.05
    ORDER BY 1`;
  return rows.map((row) => row.day);
}

/** The days as reads: consecutive days are one read. */
export function readWindows(days: string[]): { start: Date; end: Date }[] {
  const windows: { start: Date; end: Date }[] = [];
  for (const day of [...days].sort()) {
    const at = new Date(`${day}T00:00:00Z`);
    const last = windows.at(-1);
    if (last && at.getTime() - last.end.getTime() <= DAY_MS) last.end = at;
    else windows.push({ start: at, end: at });
  }
  return windows;
}

/** A change to a document's header (its rep, remarks or payments) moves no amount, so each month is also read whole once a day. */
export function fullReadDue(oldestRead: Date | null, now: Date): boolean {
  if (!oldestRead) return true;
  const boundary = new Date(now);
  boundary.setUTCHours(FULL_READ_UTC.hour, FULL_READ_UTC.minute, 0, 0);
  if (boundary > now) boundary.setUTCDate(boundary.getUTCDate() - 1);
  return oldestRead < boundary;
}

/** What to read of a month: all of it (null), or these days, which may be none. */
export async function daysToRead(month: SfaMonth, now: Date): Promise<string[] | null> {
  const start = new Date(Date.UTC(month.year, month.monthIndex, 1));
  const endExclusive = new Date(Date.UTC(month.year, month.monthIndex + 1, 1));
  const [held, oldest] = await Promise.all([
    prisma.salesLineMonth.findUnique({ where: { year_monthIndex: { year: String(month.year), monthIndex: month.monthIndex } } }),
    prisma.salesLine.aggregate({ where: { docDate: { gte: start, lt: endExclusive } }, _min: { updatedAt: true } }),
  ]);
  if (!held || fullReadDue(oldest._min.updatedAt, now)) return null;
  // The documents run to today, and so do the lines: a later date belongs to neither.
  const tomorrow = new Date(`${ymd(new Date(now.getTime() + DAY_MS))}T00:00:00Z`);
  const days = await changedDays(start, endExclusive < tomorrow ? endExclusive : tomorrow);
  return days.length > MAX_DAYS ? null : days;
}
