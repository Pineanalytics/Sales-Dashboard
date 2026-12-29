// The sales calendar of the targets workbook: Monday to Saturday, public holidays out. Pure.
import { kenyaPublicHolidayKeys } from "@/lib/kenyaBusinessCalendar";
import type { MonthCalendar } from "./types";

export function daysOfMonth(month: string): string[] {
  const [year, m] = month.split("-").map(Number);
  const count = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

export function isSellingDay(day: string): boolean {
  return new Date(`${day}T00:00:00Z`).getUTCDay() !== 0 && !kenyaPublicHolidayKeys(Number(day.slice(0, 4))).includes(day);
}

export const workingDaysOf = (month: string): number => daysOfMonth(month).filter(isSellingDay).length;

/** `asOf` is the last day SAP holds; `today` decides whether the month is still open. */
export function monthCalendar(month: string, asOf: string | null, today: string): MonthCalendar {
  const selling = daysOfMonth(month).filter(isSellingDay);
  const inProgress = month === today.slice(0, 7);
  const worked = inProgress ? selling.filter((day) => asOf !== null && day <= asOf).length : month < today.slice(0, 7) ? selling.length : 0;
  return { month, workingDays: selling.length, worked, toGo: selling.length - worked, inProgress };
}

export function nextMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 7);
}

export const monthStart = (month: string): Date => new Date(`${month}-01T00:00:00.000Z`);
