// Guided targets: a month's plan given by the business per principal, day by day (PrincipalDailyTarget).
//
// Weeks follow the Weekly Targets grid: a week row starts on a Sunday and covers the Monday to Sunday after it
// (weekdayDatesForWeek), so 1 to 6 December 2026 is the row starting 29 November. Pure: no I/O.
import { getWeeksInMonth } from "./weeklyTargets";
import type { CalculatedDailyTarget, CalculatedWeeklyTarget, TargetPacingPlan } from "./targetPacing";

const DAY_MS = 86_400_000;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface GuidedDay {
  /** YYYY-MM-DD */
  date: string;
  value: number;
}

/** The grid week (its Sunday start, YYYY-MM-DD) that a date of the month belongs to. A date whose Monday-to-Sunday week
 *  would start before the month's first grid week (a month opening on a Sunday) stays in that first week. */
export function guidedWeekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const sundayBefore = new Date(d.getTime() - (((d.getUTCDay() + 6) % 7) + 1) * DAY_MS);
  const first = getWeeksInMonth(d.getUTCFullYear(), d.getUTCMonth())[0].weekStartDate;
  return iso(sundayBefore < first ? first : sundayBefore);
}

/** The days a weekly row's value spreads over when the principal has a guided plan, with each day's share of it.
 *  Null when the plan has nothing in that week, so the caller keeps its own Monday-to-Friday spread. */
export function guidedDaysForWeek(weekStart: Date, guided: Map<string, number>): { date: Date; weight: number }[] | null {
  const days = Array.from({ length: 7 }, (_, i) => new Date(weekStart.getTime() + (i + 1) * DAY_MS))
    .map((date) => ({ date, value: Math.max(0, guided.get(iso(date)) ?? 0) }))
    .filter((day) => day.value > 0);
  const total = days.reduce((sum, day) => sum + day.value, 0);
  return total > 0 ? days.map((day) => ({ date: day.date, weight: day.value / total })) : null;
}

/** Replaces a pacing plan's even phasing with the principal's guided days. The plan's month-level figures (balance, run
 *  rate, working days) are kept.
 *   - daily target: the guided figure for the day;
 *   - weekly target: the guided figures of that week;
 *   - expected run rate: what is still to be sold, spread over the days from today on in the guided proportions.
 *  The guided days are scaled to the official monthly target, so a later change to that target carries through. */
export function applyGuidedDays(plan: TargetPacingPlan, year: number, monthIndex: number, guided: GuidedDay[]): TargetPacingPlan {
  const monthPrefix = `${year}-${String(monthIndex + 1).padStart(2, "0")}-`;
  const days = guided.filter((day) => day.date.startsWith(monthPrefix) && day.value > 0);
  const guidedTotal = days.reduce((sum, day) => sum + day.value, 0);
  const monthlyTarget = plan.metrics.fullMonthTarget;
  if (guidedTotal <= 0 || monthlyTarget <= 0) return plan;

  const scale = monthlyTarget / guidedTotal;
  const valueByDate = new Map<string, number>();
  for (const day of days) valueByDate.set(day.date, (valueByDate.get(day.date) ?? 0) + day.value * scale);

  const live = plan.isRebalanced;
  // The plan holds actuals on elapsed days (targetValue = actual there), which is what has been sold before today.
  const closedActual = live ? plan.dailyTargets.filter((d) => iso(d.date) < plan.asOfDate).reduce((sum, d) => sum + d.targetValue, 0) : 0;
  const toGo = Math.max(0, monthlyTarget - closedActual);
  const openGuided = [...valueByDate].filter(([date]) => date >= plan.asOfDate).reduce((sum, [, value]) => sum + value, 0);

  const dailyTargets: CalculatedDailyTarget[] = plan.dailyTargets.map((d) => {
    const value = valueByDate.get(iso(d.date)) ?? 0;
    return { date: d.date, targetValue: value, isWorkingDay: value > 0 };
  });

  const weeklyTargets: CalculatedWeeklyTarget[] = plan.weeklyTargets.map((week) => {
    const start = iso(week.weekStartDate);
    const inWeek = [...valueByDate].filter(([date]) => guidedWeekStart(date) === start);
    const targetValue = inWeek.reduce((sum, [, value]) => sum + value, 0);
    const openInWeek = inWeek.filter(([date]) => date >= plan.asOfDate).reduce((sum, [, value]) => sum + value, 0);
    return {
      weekLabel: week.weekLabel,
      weekStartDate: week.weekStartDate,
      targetValue,
      expectedRunRate: live ? (openGuided > 0 ? (toGo * openInWeek) / openGuided : 0) : targetValue,
      workingDays: inWeek.length,
    };
  });

  return { ...plan, dailyTargets, weeklyTargets };
}

export interface GuidedLine {
  principal: string;
  mission: number;
  /** One figure per grid week of the month, in order. */
  weeks: number[];
  days: Record<string, number>;
}

export interface LeaderWeight {
  teamLeaderId: string;
  weight: number;
  /** A fixed monthly amount taken off the top before the rest is shared by weight (key accounts). */
  fixedMonthly?: number;
}

/** What is wrong with a guided line, as plain sentences; empty when it adds up. */
export function checkGuidedLine(line: GuidedLine, year: number, monthIndex: number): string[] {
  const problems: string[] = [];
  const starts = getWeeksInMonth(year, monthIndex).map((w) => iso(w.weekStartDate));
  const dayEntries = Object.entries(line.days);
  const daySum = dayEntries.reduce((sum, [, value]) => sum + value, 0);
  const weekSum = line.weeks.reduce((sum, value) => sum + value, 0);
  if (line.weeks.length !== starts.length) problems.push(`${line.principal}: ${line.weeks.length} weeks given, the month has ${starts.length}.`);
  if (Math.abs(weekSum - line.mission) > 1) problems.push(`${line.principal}: weeks add to ${r2(weekSum)}, not ${line.mission}.`);
  if (Math.abs(daySum - line.mission) > 1) problems.push(`${line.principal}: days add to ${r2(daySum)}, not ${line.mission}.`);
  starts.forEach((start, i) => {
    const sum = dayEntries.filter(([date]) => guidedWeekStart(date) === start).reduce((total, [, value]) => total + value, 0);
    if (Math.abs(sum - (line.weeks[i] ?? 0)) > 1) problems.push(`${line.principal}: week ${i + 1} is ${r2(line.weeks[i] ?? 0)} but its days add to ${r2(sum)}.`);
  });
  if (dayEntries.some(([, value]) => !(value >= 0))) problems.push(`${line.principal}: a day is negative or not a number.`);
  return problems;
}

/** Splits a principal's weekly figures over its team leaders. Result: one array per leader, a value per week, adding up
 *  to each week's figure (rounding goes to the largest leader). */
export function splitWeeksByLeader(weeks: number[], leaders: LeaderWeight[]): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const month = weeks.reduce((sum, value) => sum + value, 0);
  if (leaders.length === 0) return result;

  const fixed = leaders.filter((l) => l.fixedMonthly !== undefined);
  const weighted = leaders.filter((l) => l.fixedMonthly === undefined);
  const fixedAsked = fixed.reduce((sum, l) => sum + Math.max(0, l.fixedMonthly ?? 0), 0);
  const fixedTotal = weighted.length === 0 ? month : Math.min(month, fixedAsked);
  const weightTotal = weighted.reduce((sum, l) => sum + Math.max(0, l.weight), 0);

  const monthShare = new Map<string, number>();
  for (const l of fixed) monthShare.set(l.teamLeaderId, fixedAsked > 0 ? (Math.max(0, l.fixedMonthly ?? 0) / fixedAsked) * fixedTotal : fixedTotal / fixed.length);
  for (const l of weighted) monthShare.set(l.teamLeaderId, (month - fixedTotal) * (weightTotal > 0 ? Math.max(0, l.weight) / weightTotal : 1 / weighted.length));

  for (const [teamLeaderId, amount] of monthShare) result.set(teamLeaderId, weeks.map((week) => (month > 0 ? r2((amount * week) / month) : 0)));
  const largest = [...monthShare].sort((a, b) => b[1] - a[1])[0][0];
  weeks.forEach((week, i) => {
    const sum = [...result.values()].reduce((total, values) => total + values[i], 0);
    result.get(largest)![i] = r2(result.get(largest)![i] + r2(week) - sum);
  });
  return result;
}
