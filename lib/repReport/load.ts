// Loads the SAP vs SFA report for a session: which principals and reps it may see, the months' figures, the roster and the targets. Server only.
import { prisma } from "@/lib/db";
import { canSeeReport } from "@/lib/pageAccess";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { principalMatcher } from "@/lib/principalSelection";
import { resolveScopeForSession, type TeamLeaderScope } from "@/lib/teamLeaderScope";
import { buildRepReport } from "./build";
import { monthCalendar, monthStart } from "./calendar";
import { loadFacts, loadLastDays } from "./facts";
import type { RepFeedPeriod } from "./feed";
import { buildRoster, OFFICE_ACCOUNT } from "./names";
import type { RepReport, RepReportMeta, TargetLine } from "./types";

export interface RepReportUser {
  role: string;
  allowedPages?: string[] | null;
  teamLeaderId?: string | null;
  allowedPrincipals?: string[] | null;
  supervisorId?: string | null;
}

export const canSeeRepReport = (user: RepReportUser | null | undefined): boolean => Boolean(user) && canSeeReport(user!.role, user!.allowedPages ?? [], "sap-vs-sfa");

/** What a session may see. A principal-restricted login sees its principals whole. A Team Leader or Supervisor sees their own reps, and not the
 *  office account that many reps share in SAP. */
export function visibility(scope: TeamLeaderScope | null, principals: string[]): { keepPrincipal: (principal: string) => boolean; keepRep: (names: string[]) => boolean } {
  const chosen = principals.length > 0 ? principalMatcher(principals) : () => true;
  if (!scope) return { keepPrincipal: chosen, keepRep: () => true };
  const allowed = principalMatcher(scope.principals);
  const team = scope.teamLeaderId !== null || scope.supervisorId !== null;
  return {
    keepPrincipal: (principal) => allowed(principal) && chosen(principal),
    keepRep: (names) => !team || names.some((name) => !OFFICE_ACCOUNT.test(name) && scope.normalizedNames.has(name.trim().toLowerCase())),
  };
}

export async function loadTargets(months: string[]): Promise<TargetLine[]> {
  const rows = await prisma.repTarget.findMany({ where: { month: { in: months.map(monthStart) } } });
  return rows.map((r) => ({
    month: r.month.toISOString().slice(0, 7),
    userId: r.userId,
    repName: r.repName,
    principal: r.principal,
    lineItem: r.lineItem,
    volume: r.volume,
    value: r.value,
    lppc: r.lppc,
    dropSize: r.dropSize,
    coverage: r.coverage,
    productivity: r.productivity,
    inferred: r.inferred,
  }));
}

type Visibility = ReturnType<typeof visibility>;

export async function loadRepReport(user: RepReportUser, months: string[], principals: string[], now = new Date()): Promise<{ report: RepReport; meta: RepReportMeta }> {
  const scope = await resolveScopeForSession(user.role, user.teamLeaderId ?? null, user.allowedPrincipals ?? [], user.supervisorId ?? null);
  return buildFor(months, visibility(scope, principals), now);
}

async function buildFor(months: string[], visible: Visibility, now: Date): Promise<{ report: RepReport; meta: RepReportMeta }> {
  const ordered = [...new Set(months)].sort();
  const [employees, targets, meta] = await Promise.all([
    prisma.employeeMaster.findMany({
      select: { employeeCode: true, pineName: true, sapName: true, absolutePrincipal: true, salesRole: true, workGroup: true, region: true, teamLeader: true, active: true },
    }),
    loadTargets(ordered),
    loadLastDays(),
  ]);
  const facts = await loadFacts(ordered);
  const nairobiToday = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
  const report = buildRepReport({
    facts,
    calendars: ordered.map((month) => monthCalendar(month, meta.sapAsOf, nairobiToday)),
    targets,
    roster: buildRoster(employees),
    ...visible,
  });
  return { report, meta };
}

/** How long a feed's report is reused: a workbook refreshes its tables together, and they are one report. */
const FEED_CACHE_MS = 5 * 60_000;
const feedCache = new Map<string, { at: number; day: string; report: ReturnType<typeof buildFor> }>();

/** The whole company's report for the SharePoint feeds, which are opened by a feed key and not a login. The route applies the key's own
 *  principal limit. Built one at a time, and the two latest periods are kept. */
export function loadRepReportForFeed(period: RepFeedPeriod, now = new Date()): ReturnType<typeof buildFor> {
  const hit = feedCache.get(period.value);
  if (hit && hit.day === period.day && now.getTime() - hit.at < FEED_CACHE_MS) return hit.report;
  const report = oneAtATime(() => buildFor(period.months, visibility(null, []), now));
  feedCache.delete(period.value);
  feedCache.set(period.value, { at: now.getTime(), day: period.day, report });
  report.catch(() => feedCache.get(period.value)?.report === report && feedCache.delete(period.value));
  if (feedCache.size > 2) feedCache.delete(feedCache.keys().next().value!);
  return report;
}
