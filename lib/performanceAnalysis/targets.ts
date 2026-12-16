// Sales vs target for Performance Analysis: the monthly value targets (Admin > Targets, one per principal branch and month) summed to the
// brand-level principals the module reports on, set against the module's own net sales. A month still in progress is judged against
// its target pro-rated by the working days elapsed (Mon–Fri, not a Kenyan public holiday), the rule Sales Performance uses. Pure.
import { isKenyaWorkingDay } from "@/lib/kenyaBusinessCalendar";
import type { PerfLine } from "./types";

export interface TargetInput {
  /** YYYY-MM */
  month: string;
  /** Brand-level principal, as PerfLine.principal names it. */
  principal: string;
  target: number;
}

export interface TargetFigures {
  /** The month's full target; null when none is set. */
  target: number | null;
  /** The target the sales so far are measured against: the full target for a finished month, pro-rated for the month in progress. */
  targetToDate: number | null;
  sales: number;
  gp: number;
  /** Sales as a % of the target to date; null without a target. */
  achievement: number | null;
  /** Sales less the target to date (negative = short); null without a target. */
  gap: number | null;
}

export interface TargetMonth extends TargetFigures {
  month: string;
  /** True for the month in progress, whose target is pro-rated. */
  inProgress: boolean;
  principals: (TargetFigures & { principal: string })[];
}

export interface TargetSummary {
  months: TargetMonth[];
  /** Per principal over the whole period. */
  principals: (TargetFigures & { principal: string })[];
  total: TargetFigures;
  /** Whether any month of the period has a target at all. */
  hasTargets: boolean;
  /** Working days of the month in progress elapsed / in the month, for the note; null when every month is complete. */
  progress: { month: string; elapsed: number; total: number } | null;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function figures(target: number | null, targetToDate: number | null, sales: number, gp: number): TargetFigures {
  const has = targetToDate !== null && targetToDate > 0;
  return {
    target: target === null ? null : round2(target),
    targetToDate: targetToDate === null ? null : round2(targetToDate),
    sales: round2(sales),
    gp: round2(gp),
    achievement: has ? Math.round((sales / targetToDate) * 1000) / 10 : null,
    gap: targetToDate === null ? null : round2(sales - targetToDate),
  };
}

/** Every calendar date of a month up to and including `until` (YYYY-MM-DD). */
function datesUpTo(month: string, until: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: string[] = [];
  for (let day = 1; day <= last; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    if (date > until) break;
    out.push(date);
  }
  return out;
}

/** The share of a month's target that applies up to `asOf`: 1 for a finished month, working days elapsed / working days for the
 *  month in progress. */
export function targetShare(month: string, asOf: string, inProgress: boolean): { share: number; elapsed: number; total: number } {
  const total = datesUpTo(month, "9999-12-31").filter((date) => isKenyaWorkingDay(date)).length;
  if (!inProgress) return { share: 1, elapsed: total, total };
  const elapsed = datesUpTo(month, asOf).filter((date) => isKenyaWorkingDay(date)).length;
  return { share: total > 0 ? elapsed / total : 0, elapsed, total };
}

/** Sales vs target for the months of the period, per month and principal, per principal and in total. */
export function buildTargetComparison(lines: PerfLine[], targets: TargetInput[], options: { scope: string[]; asOf: string; mtd: boolean }): TargetSummary {
  const { scope, asOf, mtd } = options;
  const inScope = new Set(scope);
  const lastMonth = scope[scope.length - 1];
  const salesBy = new Map<string, { sales: number; gp: number }>();
  for (const line of lines) {
    if (!inScope.has(line.month)) continue;
    const key = `${line.month}|${line.principal}`;
    const acc = salesBy.get(key) ?? { sales: 0, gp: 0 };
    acc.sales += line.sales;
    acc.gp += line.gp;
    salesBy.set(key, acc);
  }
  const targetBy = new Map<string, number>();
  for (const t of targets) {
    if (!inScope.has(t.month) || !Number.isFinite(t.target)) continue;
    const key = `${t.month}|${t.principal}`;
    targetBy.set(key, (targetBy.get(key) ?? 0) + t.target);
  }

  let progress: TargetSummary["progress"] = null;
  const byPrincipal = new Map<string, { target: number | null; toDate: number | null; sales: number; gp: number }>();
  const total = { target: null as number | null, toDate: null as number | null, sales: 0, gp: 0 };
  const add = (acc: { target: number | null; toDate: number | null; sales: number; gp: number }, target: number | null, toDate: number | null, sales: number, gp: number) => {
    if (target !== null) acc.target = (acc.target ?? 0) + target;
    if (toDate !== null) acc.toDate = (acc.toDate ?? 0) + toDate;
    acc.sales += sales;
    acc.gp += gp;
  };

  const months: TargetMonth[] = scope.map((month) => {
    const inProgress = mtd && month === lastMonth;
    const { share, elapsed, total: workingDays } = targetShare(month, asOf, inProgress);
    if (inProgress) progress = { month, elapsed, total: workingDays };
    const principals = new Set<string>();
    for (const key of [...salesBy.keys(), ...targetBy.keys()]) if (key.startsWith(`${month}|`)) principals.add(key.slice(month.length + 1));
    const monthAcc = { target: null as number | null, toDate: null as number | null, sales: 0, gp: 0 };
    const rows = [...principals]
      .map((principal) => {
        const key = `${month}|${principal}`;
        const target = targetBy.has(key) ? targetBy.get(key)! : null;
        const toDate = target === null ? null : target * share;
        const { sales, gp } = salesBy.get(key) ?? { sales: 0, gp: 0 };
        add(monthAcc, target, toDate, sales, gp);
        add(byPrincipal.get(principal) ?? byPrincipal.set(principal, { target: null, toDate: null, sales: 0, gp: 0 }).get(principal)!, target, toDate, sales, gp);
        return { principal, ...figures(target, toDate, sales, gp) };
      })
      .sort((a, b) => b.sales - a.sales || a.principal.localeCompare(b.principal));
    add(total, monthAcc.target, monthAcc.toDate, monthAcc.sales, monthAcc.gp);
    return { month, inProgress, ...figures(monthAcc.target, monthAcc.toDate, monthAcc.sales, monthAcc.gp), principals: rows };
  });

  return {
    months,
    principals: [...byPrincipal]
      .map(([principal, acc]) => ({ principal, ...figures(acc.target, acc.toDate, acc.sales, acc.gp) }))
      .sort((a, b) => b.sales - a.sales || a.principal.localeCompare(b.principal)),
    total: figures(total.target, total.toDate, total.sales, total.gp),
    hasTargets: targetBy.size > 0,
    progress,
  };
}
