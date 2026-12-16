import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizePrincipalKey } from "@/lib/normalize";
import type { TeamLeaderScope } from "@/lib/teamLeaderScope";
import { employeeCodeClause, resolveEmployeeCodeFilter, statusFor, type JpAdherenceFilters } from "@/lib/jpAdherence";

/**
 * Route Plan Adherence: did each rep visit the outlets on their monthly route?
 *
 * The route is the uploaded Journey Plan (JourneyPlanRow) for the month. A
 * planned outlet counts as covered when that rep visits it on ANY day of the
 * month (up to today), not only on the exact planned day: primary reps work a
 * monthly route, and a planned-day-only match punished a visit made a day
 * early or late.
 *
 * A rep with no plan rows in the month falls back to their previous month's
 * visits as the route (each outlet due on the same day of the month it was
 * visited last month), labelled as such on every row.
 *
 * While the month is still running, only outlets due by today count as
 * planned (plus any already visited early), so mid-month adherence is not
 * dragged down by outlets that are not yet due.
 *
 * This replaces Pine's outlet owner (ActiveOutlet.pjpEmployeeCode) as the
 * headline measure: in November 2026 65% of visits went to outlets Pine lists
 * under another rep, so that owner field cannot say whether a rep kept to
 * their route. It stays on the page as a data-quality note only.
 */

export type RouteSource = "Uploaded plan" | "Previous month" | "No route";
export type RoutePlanStatus = "Excellent" | "Good" | "Below Target" | "No route";

export interface RoutePlanRepRow {
  employeeCode: string;
  employeeName: string;
  teamLeader: string;
  principal: string;
  salesRole: string;
  routeSource: RouteSource;
  /** Route outlets due so far (or already visited early). */
  plannedOutlets: number;
  /** Of those, visited by this rep at least once in the month. */
  coveredOutlets: number;
  missedOutlets: number;
  adherencePct: number;
  /** Route outlets where this rep made a sale. */
  productiveOutlets: number;
  /** productiveOutlets ÷ coveredOutlets. */
  strikeRatePct: number;
  /** Outlets this rep visited that are not on their route for the month. */
  outsidePlanOutlets: number;
  /** All distinct outlets this rep visited in the period. */
  visitedOutlets: number;
  status: RoutePlanStatus;
}

export interface RoutePlanKpis {
  plannedOutlets: number;
  coveredOutlets: number;
  missedOutlets: number;
  adherencePct: number;
  productiveOutlets: number;
  strikeRatePct: number;
  outsidePlanOutlets: number;
  repsOnUploadedPlan: number;
  repsOnPreviousMonth: number;
  repsWithoutRoute: number;
}

export interface RoutePlanAdherence {
  kpis: RoutePlanKpis;
  repRows: RoutePlanRepRow[];
  /** Last day counted (YYYY-MM-DD): today for the running month, else the period's last day. */
  measuredThrough: string;
  /** YYYY-MM-DD of the first day of the month the fallback route comes from. */
  previousMonthStart: string;
  /** Whether any plan rows exist for the period (for anyone in scope). */
  planUploaded: boolean;
}

export type RoutePlanOutletStatus = "Productive" | "Visited" | "Missed" | "Outside route";

export interface RoutePlanDetailRow {
  customerId: string;
  customerName: string;
  status: RoutePlanOutletStatus;
  routeSource: RouteSource | null;
  /** YYYY-MM-DD the outlet was due on the route, null for an outside-route visit. */
  dueDate: string | null;
  /** YYYY-MM-DD of the rep's last visit in the period, null when missed. */
  lastVisit: string | null;
}

const DAY_MS = 86_400_000;
const KENYA_OFFSET_MS = 3 * 60 * 60 * 1000;
const EMPTY_SQL = Prisma.sql``;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface RoutePlanWindow {
  start: Date;
  end: Date;
  /** Exclusive end of what is measured: tomorrow (Kenya time) for the running month, else end. */
  measuredEnd: Date;
  previousStart: Date;
  /** Days from start to measuredEnd: a route outlet with a smaller day offset is due. */
  dueDays: number;
  /** Days in the period, used to clamp a fallback route's due day. */
  periodDays: number;
}

/** Period arithmetic, kept pure so it can be tested without a database. */
export function routePlanWindow(range: { start: Date; end: Date }, now: Date = new Date()): RoutePlanWindow {
  const kenyaNow = new Date(now.getTime() + KENYA_OFFSET_MS);
  const tomorrow = new Date(Date.UTC(kenyaNow.getUTCFullYear(), kenyaNow.getUTCMonth(), kenyaNow.getUTCDate() + 1));
  const measuredEnd = new Date(Math.max(range.start.getTime(), Math.min(range.end.getTime(), tomorrow.getTime())));
  const previousStart = new Date(Date.UTC(range.start.getUTCFullYear(), range.start.getUTCMonth() - 1, range.start.getUTCDate()));
  return {
    start: range.start,
    end: range.end,
    measuredEnd,
    previousStart,
    dueDays: Math.round((measuredEnd.getTime() - range.start.getTime()) / DAY_MS),
    periodDays: Math.max(1, Math.round((range.end.getTime() - range.start.getTime()) / DAY_MS)),
  };
}

export function routeSourceLabel(raw: string): RouteSource {
  if (raw === "plan") return "Uploaded plan";
  if (raw === "previous") return "Previous month";
  return "No route";
}

/** Adherence, strike rate and status for one rep's counts. */
export function routePlanRates(planned: number, covered: number, productive: number): { adherencePct: number; strikeRatePct: number; status: RoutePlanStatus } {
  const adherencePct = planned > 0 ? round1((covered / planned) * 100) : 0;
  return {
    adherencePct,
    strikeRatePct: covered > 0 ? round1((productive / covered) * 100) : 0,
    status: planned > 0 ? statusFor(adherencePct) : "No route",
  };
}

/** English day name for a timestamp column, independent of the database locale. */
function dayNameExpr(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE EXTRACT(DOW FROM ${column})::int
    WHEN 0 THEN 'Sunday' WHEN 1 THEN 'Monday' WHEN 2 THEN 'Tuesday' WHEN 3 THEN 'Wednesday'
    WHEN 4 THEN 'Thursday' WHEN 5 THEN 'Friday' ELSE 'Saturday' END)`;
}

/**
 * The shared CTEs. outlet_rows has one row per (rep, outlet): kind 'route'
 * for a due route outlet (covered / productive flags), kind 'outside' for an
 * outlet visited in the period that is not on the rep's route at all.
 *
 * Filters: a Day filter narrows the route to outlets planned on those days
 * (any visit in the month still covers them) and the outside-route visits to
 * those days. A single-date filter is strict: outlets planned that date,
 * covered only by a visit that same date.
 */
function routePlanCtes(win: RoutePlanWindow, codes: string[] | "ALL", filters: JpAdherenceFilters): Prisma.Sql {
  const startStr = isoDate(win.start);
  const prevStr = isoDate(win.previousStart);
  const dayNames = filters.dayNames && filters.dayNames.length > 0 ? filters.dayNames : null;
  const dateOff = filters.date ? Math.round((filters.date.getTime() - win.start.getTime()) / DAY_MS) : null;
  const dayClause = dayNames ? Prisma.sql`AND dn = ANY(${dayNames})` : EMPTY_SQL;
  const offClause = dateOff !== null ? Prisma.sql`AND off = ${dateOff}` : EMPTY_SQL;

  return Prisma.sql`
    WITH visits AS (
      SELECT r."employeeCode" AS emp, r."outletId" AS o, r."outletName" AS oname,
             (r.date::date - ${startStr}::date) AS off, ${dayNameExpr(Prisma.sql`r.date`)} AS dn,
             r."callOutcome" = 'Sale' AS sale, r."salesRep" AS name, r."salesRole" AS role
      FROM "RepCall" r
      WHERE r.date >= ${win.start} AND r.date < ${win.measuredEnd}
      ${employeeCodeClause(Prisma.sql`r."employeeCode"`, codes)}
    ),
    plan_all AS (
      SELECT p."employeeCode" AS emp, p."customerId" AS o, p."customerName" AS oname,
             (p.date::date - ${startStr}::date) AS off, p.day AS dn,
             p."employeeName" AS name, p."salesRole" AS role, p."teamLeader" AS tl
      FROM "JourneyPlanRow" p
      WHERE p.date >= ${win.start} AND p.date < ${win.end}
      ${employeeCodeClause(Prisma.sql`p."employeeCode"`, codes)}
    ),
    plan_reps AS (SELECT DISTINCT emp FROM plan_all),
    prev_all AS (
      SELECT r."employeeCode" AS emp, r."outletId" AS o, MAX(r."outletName") AS oname,
             LEAST(MIN(r.date::date - ${prevStr}::date), ${win.periodDays - 1}) AS off,
             (array_agg(${dayNameExpr(Prisma.sql`r.date`)} ORDER BY r.date))[1] AS dn,
             MAX(r."salesRep") AS name, MAX(r."salesRole") AS role
      FROM "RepCall" r
      WHERE r.date >= ${win.previousStart} AND r.date < ${win.start}
      ${employeeCodeClause(Prisma.sql`r."employeeCode"`, codes)}
        AND NOT EXISTS (SELECT 1 FROM plan_reps pr WHERE pr.emp = r."employeeCode")
      GROUP BY r."employeeCode", r."outletId"
    ),
    full_route AS (
      SELECT emp, o FROM plan_all
      UNION
      SELECT emp, o FROM prev_all
    ),
    route AS (
      SELECT emp, o, MAX(oname) AS oname, MIN(off) AS off, 'plan' AS src
      FROM plan_all WHERE true ${dayClause} ${offClause}
      GROUP BY emp, o
      UNION ALL
      SELECT emp, o, oname, off, 'previous' AS src
      FROM prev_all WHERE true ${dayClause} ${offClause}
    ),
    window_visits AS (SELECT * FROM visits WHERE true ${dayClause} ${offClause}),
    cover AS (
      SELECT emp, o, bool_or(sale) AS sale, MAX(off) AS last_off
      FROM ${dateOff !== null ? Prisma.sql`window_visits` : Prisma.sql`visits`}
      GROUP BY emp, o
    ),
    seen AS (
      SELECT emp, o, MAX(oname) AS oname, bool_or(sale) AS sale, MAX(off) AS last_off
      FROM window_visits GROUP BY emp, o
    ),
    outlet_rows AS (
      SELECT r.emp, r.o, r.oname, r.src, r.off, 'route' AS kind,
             (c.emp IS NOT NULL) AS covered, COALESCE(c.sale, false) AS productive, c.last_off
      FROM route r
      LEFT JOIN cover c ON c.emp = r.emp AND c.o = r.o
      WHERE r.off < ${win.dueDays} OR c.emp IS NOT NULL
      UNION ALL
      SELECT s.emp, s.o, s.oname, NULL AS src, NULL AS off, 'outside' AS kind,
             true AS covered, s.sale AS productive, s.last_off
      FROM seen s
      WHERE NOT EXISTS (SELECT 1 FROM full_route f WHERE f.emp = s.emp AND f.o = s.o)
    ),
    names AS (
      SELECT emp, MAX(name) AS name, MAX(role) AS role, MAX(tl) AS tl
      FROM (
        SELECT emp, name, role, tl FROM plan_all
        UNION ALL SELECT emp, name, role, NULL FROM visits
        UNION ALL SELECT emp, name, role, NULL FROM prev_all
      ) n
      GROUP BY emp
    )
  `;
}

interface RepAggRaw {
  employeeCode: string;
  employeeName: string | null;
  teamLeader: string | null;
  principal: string | null;
  salesRole: string | null;
  routeSource: string;
  planned: number;
  covered: number;
  productive: number;
  outside: number;
  visited: number;
}

async function resolveCodes(scope: TeamLeaderScope | null, filters: JpAdherenceFilters): Promise<string[] | "ALL"> {
  const principalKey = filters.principalKey ? normalizePrincipalKey(filters.principalKey) : null;
  return resolveEmployeeCodeFilter(scope, principalKey, filters.employeeCode, filters.teamLeader);
}

export async function getRoutePlanAdherence(
  range: { start: Date; end: Date },
  scope: TeamLeaderScope | null,
  filters: JpAdherenceFilters,
  now: Date = new Date()
): Promise<RoutePlanAdherence> {
  const win = routePlanWindow(range, now);
  const codes = await resolveCodes(scope, filters);
  const roleClause =
    filters.roleFilter === "all" ? EMPTY_SQL : Prisma.sql`AND COALESCE(e."salesRole", n.role) = ${filters.roleFilter}`;

  const rows = await prisma.$queryRaw<RepAggRaw[]>(Prisma.sql`
    ${routePlanCtes(win, codes, filters)},
    rep_agg AS (
      SELECT emp,
        COUNT(*) FILTER (WHERE kind = 'route')::int AS planned,
        COUNT(*) FILTER (WHERE kind = 'route' AND covered)::int AS covered,
        COUNT(*) FILTER (WHERE kind = 'route' AND productive)::int AS productive,
        COUNT(*) FILTER (WHERE kind = 'outside')::int AS outside
      FROM outlet_rows GROUP BY emp
    ),
    seen_count AS (SELECT emp, COUNT(*)::int AS n FROM seen GROUP BY emp)
    SELECT
      a.emp AS "employeeCode",
      COALESCE(e."pineName", n.name) AS "employeeName",
      COALESCE(e."teamLeader", n.tl) AS "teamLeader",
      e."absolutePrincipal" AS principal,
      COALESCE(e."salesRole", n.role) AS "salesRole",
      CASE
        WHEN EXISTS (SELECT 1 FROM plan_reps pr WHERE pr.emp = a.emp) THEN 'plan'
        WHEN EXISTS (SELECT 1 FROM prev_all pa WHERE pa.emp = a.emp) THEN 'previous'
        ELSE 'none'
      END AS "routeSource",
      a.planned, a.covered, a.productive, a.outside,
      COALESCE(sc.n, 0)::int AS visited
    FROM rep_agg a
    LEFT JOIN names n ON n.emp = a.emp
    LEFT JOIN "EmployeeMaster" e ON e."employeeCode" = a.emp
    LEFT JOIN seen_count sc ON sc.emp = a.emp
    WHERE true ${roleClause}
  `);

  // A rep who has left (inactive on the roster) has no uploaded plan and is
  // only on the fallback route through last month's visits: leave them out
  // rather than scoring them 0% for a month they are not working.
  const inactive = new Set(
    (await prisma.employeeMaster.findMany({ where: { active: false }, select: { employeeCode: true } })).map((e) => e.employeeCode)
  );

  const repRows: RoutePlanRepRow[] = rows
    .filter((r) => !(r.routeSource === "previous" && inactive.has(r.employeeCode) && Number(r.visited) === 0))
    .map((r) => {
      const planned = Number(r.planned);
      const covered = Number(r.covered);
      const productive = Number(r.productive);
      return {
        employeeCode: r.employeeCode,
        employeeName: r.employeeName ?? r.employeeCode,
        teamLeader: r.teamLeader ?? "Unassigned",
        principal: r.principal ?? "Unassigned",
        salesRole: r.salesRole ?? "Unassigned",
        routeSource: routeSourceLabel(r.routeSource),
        plannedOutlets: planned,
        coveredOutlets: covered,
        missedOutlets: planned - covered,
        productiveOutlets: productive,
        outsidePlanOutlets: Number(r.outside),
        visitedOutlets: Number(r.visited),
        ...routePlanRates(planned, covered, productive),
      };
    })
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName));

  const sum = (pick: (r: RoutePlanRepRow) => number) => repRows.reduce((s, r) => s + pick(r), 0);
  const plannedOutlets = sum((r) => r.plannedOutlets);
  const coveredOutlets = sum((r) => r.coveredOutlets);
  const productiveOutlets = sum((r) => r.productiveOutlets);
  const rates = routePlanRates(plannedOutlets, coveredOutlets, productiveOutlets);

  const planCount = await prisma.journeyPlanRow.count({
    where: { date: { gte: win.start, lt: win.end }, ...(codes === "ALL" ? {} : { employeeCode: { in: codes } }) },
  });

  return {
    kpis: {
      plannedOutlets,
      coveredOutlets,
      missedOutlets: plannedOutlets - coveredOutlets,
      adherencePct: rates.adherencePct,
      productiveOutlets,
      strikeRatePct: rates.strikeRatePct,
      outsidePlanOutlets: sum((r) => r.outsidePlanOutlets),
      repsOnUploadedPlan: repRows.filter((r) => r.routeSource === "Uploaded plan").length,
      repsOnPreviousMonth: repRows.filter((r) => r.routeSource === "Previous month").length,
      repsWithoutRoute: repRows.filter((r) => r.routeSource === "No route").length,
    },
    repRows,
    measuredThrough: isoDate(new Date(win.measuredEnd.getTime() - DAY_MS)),
    previousMonthStart: isoDate(win.previousStart),
    planUploaded: planCount > 0,
  };
}

interface DetailRaw {
  o: string;
  oname: string | null;
  src: string | null;
  off: number | null;
  kind: string;
  covered: boolean;
  productive: boolean;
  last_off: number | null;
}

/** One rep's route, outlet by outlet: what was due, what was visited, what was missed. */
export async function getRoutePlanDetail(
  range: { start: Date; end: Date },
  employeeCode: string,
  filters: JpAdherenceFilters,
  now: Date = new Date()
): Promise<RoutePlanDetailRow[]> {
  const win = routePlanWindow(range, now);
  const rows = await prisma.$queryRaw<DetailRaw[]>(Prisma.sql`
    ${routePlanCtes(win, [employeeCode], filters)}
    SELECT o, oname, src, off, kind, covered, productive, last_off FROM outlet_rows
  `);
  const dayOf = (off: number | null) => (off === null ? null : isoDate(new Date(win.start.getTime() + Number(off) * DAY_MS)));
  const rank: Record<RoutePlanOutletStatus, number> = { Missed: 0, Visited: 1, Productive: 2, "Outside route": 3 };

  return rows
    .map((r): RoutePlanDetailRow => {
      const status: RoutePlanOutletStatus =
        r.kind === "outside" ? "Outside route" : !r.covered ? "Missed" : r.productive ? "Productive" : "Visited";
      return {
        customerId: r.o,
        customerName: r.oname ?? r.o,
        status,
        routeSource: r.src ? routeSourceLabel(r.src) : null,
        dueDate: dayOf(r.off),
        lastVisit: dayOf(r.last_off),
      };
    })
    .sort((a, b) => rank[a.status] - rank[b.status] || (a.dueDate ?? "").localeCompare(b.dueDate ?? "") || a.customerName.localeCompare(b.customerName));
}
