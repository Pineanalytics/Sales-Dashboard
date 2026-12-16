// Reads the four call systems for the rep feeds (lib/repUniverse/build.ts has the rules). One call is one rep at one outlet on one day,
// by the same rules the dashboard's Coverage & Productivity figures use (lib/callAnalysis/facts.ts):
//   - Pine (RepCall): every outlet visit; productive when it was a sale or order. Time In is the visit's check-in.
//   - EABL DMS (EablCall): every customer call, with the DMS's own productive flag, check-in and check-out.
//   - Upfield DataEdge (UpfieldTransaction): transactions only, so an outlet counts when it has any line that day and is productive with a
//     sale above zero. Time In and Out are the first and last transaction.
//   - Unilever Leverage (SalesReturnLine, invoice types 01 and 06): sales only, by delivery day, so every call is productive and has no time.
// Server only.
import { sinceWindow } from "@/lib/feedSince";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadRepDayFacts, loadTeamLeaderNames } from "@/lib/callAnalysis/facts";
import { CALL_SOURCES, NO_TEAM_LEADER, type CallSource } from "@/lib/callAnalysis/types";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { SALES_RETURNS_BRANCH_LABELS } from "@/lib/salesReturnsControl";
import { unmappedPrincipalsCte } from "@/lib/timestampSummary";
import {
  buildUniverse,
  indexUniverse,
  nairobiToday,
  PURCHASE_LOOKBACK_DAYS,
  resolveActivityPeriod,
  resolveCoveragePeriod,
  resolveUniversePeriod,
  rollupCoverageMonths,
  storedCoverageRow,
  type CoverageMonthRow,
  salesRole,
  type FeedPeriod,
  type OutletCall,
  type OutletInfo,
  type RepDayRow,
  type RepOutletPair,
  type UniverseIndex,
  type UniverseRow,
} from "./build";

const DAY_MS = 86_400_000;
const NAIROBI_OFFSET_MS = 3 * 3_600_000;
const UNIVERSE_CACHE_MS = 10 * 60_000;
const ACTIVITY_CACHE_MS = 3 * 60_000;

const nameKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const brandSql = (expr: Prisma.Sql) => Prisma.sql`BTRIM(split_part(${expr}, '-', 1))`;
const UPFIELD_REP = Prisma.sql`REGEXP_REPLACE(BTRIM(fsr), '\\s+', ' ', 'g')`;

/** `WITH ..., calls AS (...)`: every call from [start, end), one row per rep, outlet and day, in one shape for all four systems. */
function callsCte(start: Date, end: Date): Prisma.Sql {
  // Pine: a visit counts for the rep's roster principal and for every principal their Team Leader is actively assigned (the dashboard's
  // own rule when a principal is chosen, lib/timestampSummary.ts teamLeaderPrincipalMatchClause), and a sale also for each brand
  // bought on it (RepCall.costCentresBought), so a rep rostered elsewhere who sells the principal is in its universe. basis_rank says
  // which: 1 roster (or a single-principal system), 2 Team Leader assignment, 3 sold on the visit. A visit's value and lines are not
  // split by principal, so a sold-on-the-visit row carries none.
  const key = (expr: Prisma.Sql) => Prisma.sql`lower(regexp_replace(split_part(BTRIM(${expr}), '-', 1), '[^a-zA-Z0-9]', '', 'g'))`;
  return Prisma.sql`
    WITH ${unmappedPrincipalsCte({ start, end }, null)},
    pine_raw AS (
      SELECT r.date::date AS day, 'pine:' || r."employeeCode" AS rep_key, r."employeeCode" AS rep_code, r."salesRep" AS rep_name,
        ${brandSql(Prisma.sql`COALESCE(NULLIF(BTRIM(em."absolutePrincipal"), ''), inferred.principal, 'Unmapped')`)} AS own_principal,
        CASE WHEN COALESCE(NULLIF(BTRIM(em."salesRole"), ''), r."salesRole") ILIKE '%secondary%' THEN 'Secondary Sales' ELSE 'Primary Sales' END AS role,
        COALESCE(tl.name, NULLIF(BTRIM(em."teamLeader"), '')) AS team_leader, em."teamLeaderId" AS tl_id, NULLIF(BTRIM(em."teamLeader"), '') AS tl_name,
        COALESCE(em.active, true) AS roster_active,
        r."outletId" AS outlet_id, r."outletName" AS outlet_name,
        to_char(r."callTime", 'HH24:MI:SS') AS time_in,
        r."callOutcome" = 'Sale' AS productive,
        CASE WHEN r."callOutcome" = 'Sale' THEN r.sales ELSE 0 END::double precision AS value,
        CASE WHEN r."callOutcome" = 'Sale' THEN COALESCE(r.lines, 0) ELSE 0 END::int AS lines,
        r."costCentresBought" AS bought
      FROM "RepCall" r
      LEFT JOIN "EmployeeMaster" em ON em."employeeCode" = r."employeeCode"
      LEFT JOIN "TeamLeader" tl ON tl.id = em."teamLeaderId"
      LEFT JOIN inferred ON em.id IS NULL AND inferred."employeeCode" = r."employeeCode"
      WHERE r.date >= ${start} AND r.date < ${end}
    ),
    tl_brands AS (
      SELECT DISTINCT tl.id AS tl_id, tl.name AS tl_name, BTRIM(split_part(BTRIM(tla.principal), '-', 1)) AS principal
      FROM "TeamLeaderAssignment" tla JOIN "TeamLeader" tl ON tl.id = tla."teamLeaderId"
      WHERE tla.active AND NULLIF(BTRIM(tla.principal), '') IS NOT NULL
    ),
    pine_principals AS (
      SELECT p.*, p.own_principal AS principal, 1 AS basis_rank FROM pine_raw p
      UNION ALL
      SELECT p.*, t.principal, 2 FROM pine_raw p JOIN tl_brands t ON t.tl_id = p.tl_id OR (p.tl_id IS NULL AND t.tl_name = p.tl_name)
      UNION ALL
      SELECT p.*, BTRIM(split_part(BTRIM(cc.value), '-', 1)), 3
      FROM pine_raw p CROSS JOIN LATERAL unnest(string_to_array(p.bought, ',')) AS cc(value)
      WHERE p.productive AND BTRIM(cc.value) <> ''
    ),
    pine AS (
      SELECT DISTINCT ON (day, rep_key, outlet_id, ${key(Prisma.sql`principal`)}) *
      FROM pine_principals
      ORDER BY day, rep_key, outlet_id, ${key(Prisma.sql`principal`)}, basis_rank
    ),
    calls AS (
      SELECT 'pine'::text AS source, day, rep_key, rep_code, rep_name, NULL::text AS branch, principal, role, team_leader, roster_active,
        outlet_id, outlet_name, time_in, NULL::text AS time_out, productive,
        CASE WHEN basis_rank = 3 THEN 0 ELSE value END::double precision AS value,
        CASE WHEN basis_rank = 3 THEN 0 ELSE lines END::int AS lines,
        basis_rank
      FROM pine
      UNION ALL
      SELECT 'eabl', "callDate"::date, 'eabl:' || salesman, salesman, salesman, NULL, 'EABL', 'Primary Sales', NULL, true,
        COALESCE(NULLIF(BTRIM("customerCode"), ''), "customerName"), MAX("customerName"),
        to_char(MIN("timeIn"), 'HH24:MI:SS'), to_char(MAX("timeOut"), 'HH24:MI:SS'),
        BOOL_OR("isProductive"),
        CASE WHEN BOOL_OR("isProductive") THEN COALESCE(SUM("netSales"), 0) ELSE 0 END::double precision, 0, 1
      FROM "EablCall"
      WHERE "callDate" >= ${start} AND "callDate" < ${end}
      GROUP BY "callDate", salesman, COALESCE(NULLIF(BTRIM("customerCode"), ''), "customerName")
      UNION ALL
      SELECT 'upfield', day, 'upfield:' || rep, rep, rep, NULL, 'Upfield', 'Primary Sales', NULL, true, outlet, outlet_name,
        to_char(first_at, 'HH24:MI:SS'), to_char(last_at, 'HH24:MI:SS'), lines > 0,
        CASE WHEN lines > 0 THEN value ELSE 0 END::double precision, lines, 1
      FROM (
        SELECT DATE("txnDate" + INTERVAL '3 hours') AS day, ${UPFIELD_REP} AS rep,
          COALESCE(NULLIF(BTRIM("custCode"), ''), NULLIF(BTRIM("custName"), ''), 'unknown') AS outlet, MAX(NULLIF(BTRIM("custName"), '')) AS outlet_name,
          MIN("txnDate" + INTERVAL '3 hours') AS first_at, MAX("txnDate" + INTERVAL '3 hours') AS last_at,
          COUNT(DISTINCT "itemCode") FILTER (WHERE type = 'sale' AND COALESCE("saleIncl", 0) > 0)::int AS lines,
          COALESCE(SUM("saleIncl") FILTER (WHERE type = 'sale' AND COALESCE("saleIncl", 0) > 0), 0) AS value
        FROM "UpfieldTransaction"
        WHERE "txnDate" >= ${new Date(start.getTime() - NAIROBI_OFFSET_MS)} AND "txnDate" < ${new Date(end.getTime() - NAIROBI_OFFSET_MS)}
          AND NULLIF(BTRIM(fsr), '') IS NOT NULL AND UPPER(BTRIM(fsr)) <> 'CONNECTIVITY TEST'
        GROUP BY 1, 2, 3
      ) upfield_day
      UNION ALL
      SELECT 'unilever', "deliveryDate"::date, 'unilever:' || "storageLocation" || ':' || "salesRepCode", "salesRepCode",
        MAX(REGEXP_REPLACE("salesRepName", '_[0-9]+$', '')), "storageLocation", 'Unilever', 'Primary Sales', NULL, true,
        "customerCode", NULL, NULL, NULL, true, COALESCE(SUM("netSale"), 0)::double precision, COUNT(DISTINCT sku)::int, 1
      FROM "SalesReturnLine"
      WHERE "deliveryDate" >= ${start} AND "deliveryDate" < ${end} AND "documentType" IN ('01', '06') AND "saleQtyPieces" > 0
      GROUP BY "deliveryDate", "storageLocation", "salesRepCode", "customerCode"
    )`;
}

/** Rep names, codes and Team Leaders as the dashboard shows them: Unilever reps carry their branch, and the single-principal systems find
 *  their Team Leader by name on the roster. */
function identify(teamLeaders: Map<string, string>) {
  return (row: { source: CallSource; repName: string; repCode: string; branch: string | null; teamLeader: string | null }) => {
    if (row.source === "pine") return { repName: row.repName, repCode: row.repCode, teamLeader: row.teamLeader ?? NO_TEAM_LEADER };
    if (row.source === "unilever" && row.branch) {
      const name = row.repName.replace(new RegExp(`_${row.branch}$`), "").trim();
      const branch = SALES_RETURNS_BRANCH_LABELS[row.branch] ?? row.branch;
      return { repName: `${name} (${branch})`, repCode: row.repCode, teamLeader: teamLeaders.get(nameKey(name)) ?? NO_TEAM_LEADER };
    }
    return { repName: row.repName, repCode: row.repCode, teamLeader: teamLeaders.get(nameKey(row.repName)) ?? NO_TEAM_LEADER };
  };
}

const OUTLET_SOURCES: Record<string, CallSource> = { PINE: "pine", EABL: "eabl", UPFIELD: "upfield", LEVERAGE: "unilever" };

/** Outlet details from the compiled outlet universe (cleaned channel, territory, shop id, GPS), keyed "source|outletId". */
async function loadOutletInfo(): Promise<Map<string, OutletInfo>> {
  const rows = await prisma.$queryRaw<(OutletInfo & { source: string; outletKey: string })[]>(Prisma.sql`
    SELECT DISTINCT ON (source, "outletKey") source, "outletKey", "outletName", "shopId", channel, segment, region,
      COALESCE(NULLIF(BTRIM("territoryClean"), ''), territory) AS territory, route, latitude, longitude
    FROM "OutletUniverse"
    ORDER BY source, "outletKey", "lastPurchaseDate" DESC NULLS LAST
  `);
  const map = new Map<string, OutletInfo>();
  for (const { source, outletKey, ...info } of rows) {
    const call = OUTLET_SOURCES[source];
    if (call) map.set(`${call}|${outletKey}`, info);
  }
  return map;
}

interface PairRow extends Omit<RepOutletPair, "teamLeader" | "repName" | "repCode"> {
  repName: string;
  repCode: string;
  branch: string | null;
  teamLeader: string | null;
}

export interface UniverseData {
  period: FeedPeriod;
  rows: UniverseRow[];
  index: UniverseIndex;
  outlets: Map<string, OutletInfo>;
  generatedAt: string;
}

async function buildUniverseData(period: FeedPeriod, now: Date): Promise<UniverseData> {
  const today = nairobiToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  // Far enough back for the win-back pool (three months before the window) and for the last purchase the status is read from.
  const historyStart = new Date(Math.min(period.start.getTime() - 92 * DAY_MS, today.getTime() - PURCHASE_LOOKBACK_DAYS * DAY_MS));
  const inWindow = Prisma.sql`day >= ${period.start}::date AND day < ${period.end}::date`;
  const [pairs, outlets, teamLeaders] = await Promise.all([
    prisma.$queryRaw<PairRow[]>(Prisma.sql`
      ${callsCte(historyStart, tomorrow)}
      SELECT source, rep_key AS "repKey", MAX(rep_code) AS "repCode", MAX(rep_name) AS "repName", MAX(branch) AS branch,
        MAX(principal) AS principal, role, MAX(team_leader) AS "teamLeader", BOOL_AND(roster_active) AS "rosterActive",
        outlet_id AS "outletId", MAX(outlet_name) AS "outletName",
        COUNT(*) FILTER (WHERE ${inWindow})::int AS visits,
        COUNT(*) FILTER (WHERE ${inWindow} AND productive)::int AS "productiveVisits",
        COUNT(DISTINCT date_trunc('week', day)) FILTER (WHERE ${inWindow})::int AS "weeksVisited",
        COALESCE(SUM(value) FILTER (WHERE ${inWindow}), 0)::double precision AS value,
        COALESCE(SUM(lines) FILTER (WHERE ${inWindow}), 0)::int AS lines,
        to_char(MIN(day) FILTER (WHERE ${inWindow}), 'YYYY-MM-DD') AS "firstVisit",
        to_char(MAX(day) FILTER (WHERE ${inWindow}), 'YYYY-MM-DD') AS "lastVisit",
        (MODE() WITHIN GROUP (ORDER BY EXTRACT(ISODOW FROM day)) FILTER (WHERE ${inWindow}))::int AS "usualDay",
        to_char(MAX(day), 'YYYY-MM-DD') AS "lastCall",
        to_char(MAX(day) FILTER (WHERE productive), 'YYYY-MM-DD') AS "lastPurchase",
        to_char(MAX(day) FILTER (WHERE productive AND day < ${period.start}::date), 'YYYY-MM-DD') AS "lastPurchaseBeforeWindow",
        MIN(basis_rank)::int AS "basisRank"
      FROM calls
      GROUP BY source, rep_key, role, outlet_id, lower(principal)
    `),
    loadOutletInfo(),
    loadTeamLeaderNames(),
  ]);
  const who = identify(teamLeaders);
  const rows = buildUniverse(
    pairs.map((p) => ({ ...p, ...who(p) })),
    outlets,
    today
  );
  return { period, rows, index: indexUniverse(rows, period.label), outlets, generatedAt: new Date().toISOString() };
}

const universeCache = new Map<string, { at: number; day: string; data: UniverseData }>();

/** The universe for a window, reused for ten minutes and never across a Nairobi day. */
export async function loadUniverse(periodValue: string | null, now: Date = new Date()): Promise<UniverseData> {
  const period = resolveUniversePeriod(periodValue, now);
  const day = nairobiToday(now).toISOString().slice(0, 10);
  const hit = universeCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < UNIVERSE_CACHE_MS) return hit.data;
  const data = await oneAtATime(() => buildUniverseData(period, now));
  universeCache.set(period.value, { at: Date.now(), day, data });
  return data;
}

interface CallRow extends Omit<OutletCall, "teamLeader"> {
  branch: string | null;
  teamLeader: string | null;
}

export interface CallData {
  period: FeedPeriod;
  calls: OutletCall[];
  universe: UniverseData;
}

const callCache = new Map<string, { at: number; day: string; data: CallData }>();

/** Every call in the period, each with the outlet's previous purchase of the principal in the rep's sales profile (any rep of that profile,
 *  within the look-back) for the win-back flag,
 *  and the default universe (last three full months) it is measured against. */
export async function loadCalls(periodValue: string | null, now: Date = new Date(), since: Date | null = null): Promise<CallData> {
  const period = since ? sinceWindow(since, now) : resolveActivityPeriod(periodValue, now);
  const day = nairobiToday(now).toISOString().slice(0, 10);
  const hit = callCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < ACTIVITY_CACHE_MS) return hit.data;
  const universe = await loadUniverse(null, now);
  const data = await oneAtATime(async () => {
    const lookbackStart = new Date(period.start.getTime() - PURCHASE_LOOKBACK_DAYS * DAY_MS);
    const [rows, teamLeaders] = await Promise.all([
      prisma.$queryRaw<CallRow[]>(Prisma.sql`
        ${callsCte(lookbackStart, period.end)},
        dated AS (
          SELECT calls.*, MAX(CASE WHEN productive THEN day END) OVER (
            PARTITION BY source, lower(principal), role, outlet_id ORDER BY day RANGE BETWEEN UNBOUNDED PRECEDING AND INTERVAL '1 day' PRECEDING
          ) AS previous_purchase
          FROM calls
        )
        SELECT source, to_char(day, 'YYYY-MM-DD') AS date, rep_key AS "repKey", rep_code AS "repCode", rep_name AS "repName", branch,
          principal, role, team_leader AS "teamLeader", outlet_id AS "outletId", outlet_name AS "outletName",
          time_in AS "timeIn", time_out AS "timeOut", productive, value, lines, basis_rank AS "basisRank",
          to_char(previous_purchase, 'YYYY-MM-DD') AS "previousPurchase"
        FROM dated
        WHERE day >= ${period.start}::date
        ORDER BY day, source, rep_name, time_in NULLS LAST, outlet_id
      `),
      loadTeamLeaderNames(),
    ]);
    const who = identify(teamLeaders);
    return { period, universe, calls: rows.map(({ branch: _branch, ...row }) => ({ ...row, ...who({ ...row, branch: _branch }) })) };
  });
  callCache.set(period.value, { at: Date.now(), day, data });
  return data;
}

export interface RepDayData {
  period: FeedPeriod;
  rows: RepDayRow[];
  universe: UniverseData;
}

const repDayCache = new Map<string, { at: number; day: string; data: RepDayData }>();

/** The dashboard's own rep-day figures (lib/callAnalysis) for the period, with Pine Team Leaders read from the roster's home Team Leader. */
/** Every rep-day of [start, end) across the four systems, with Pine Team Leaders read from the roster's home Team Leader. */
async function repDayRows(period: FeedPeriod): Promise<RepDayRow[]> {
  const [facts, roster] = await Promise.all([
    loadRepDayFacts({ start: period.start, end: period.end, principals: [], sources: CALL_SOURCES, scope: null }),
    prisma.$queryRaw<{ employeeCode: string; teamLeader: string | null }[]>(Prisma.sql`
      SELECT em."employeeCode" AS "employeeCode", COALESCE(tl.name, NULLIF(BTRIM(em."teamLeader"), '')) AS "teamLeader"
      FROM "EmployeeMaster" em LEFT JOIN "TeamLeader" tl ON tl.id = em."teamLeaderId"
    `),
  ]);
  const home = new Map(roster.filter((r) => r.teamLeader).map((r) => [`pine:${r.employeeCode}`, r.teamLeader!]));
  return facts
    .map((f) => ({ ...f, role: salesRole(f.role), teamLeader: (f.source === "pine" ? home.get(f.repKey) : null) ?? f.teamLeader }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.teamLeader.localeCompare(b.teamLeader) || a.repName.localeCompare(b.repName));
}

export async function loadRepDays(periodValue: string | null, now: Date = new Date(), since: Date | null = null): Promise<RepDayData> {
  const period = since ? sinceWindow(since, now) : resolveActivityPeriod(periodValue, now);
  const day = nairobiToday(now).toISOString().slice(0, 10);
  const hit = repDayCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < ACTIVITY_CACHE_MS) return hit.data;
  const universe = await loadUniverse(null, now);
  const data = await oneAtATime(async () => ({ period, rows: await repDayRows(period), universe }));
  repDayCache.set(period.value, { at: Date.now(), day, data });
  return data;
}

export interface CoverageMonthData {
  period: FeedPeriod;
  rows: CoverageMonthRow[];
  universe: UniverseData;
}

const coverageCache = new Map<string, { at: number; day: string; data: CoverageMonthData }>();

/** The coverage-monthly feed: the rep-days of whole months, rolled up per rep, principal and month. */
export async function loadCoverageMonths(periodValue: string | null, now: Date = new Date()): Promise<CoverageMonthData> {
  const period = resolveCoveragePeriod(periodValue, now);
  const day = nairobiToday(now).toISOString().slice(0, 10);
  const hit = coverageCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < ACTIVITY_CACHE_MS) return hit.data;
  const universe = await loadUniverse(null, now);
  const data = await oneAtATime(async () => {
    const [visits, stored] = await Promise.all([repDayRows(period), storedPineMonths(period)]);
    const rows = [...stored, ...rollupCoverageMonths(visits)].sort(
      (a, b) => a.month.localeCompare(b.month) || a.principal.localeCompare(b.principal) || a.teamLeader.localeCompare(b.teamLeader) || a.repName.localeCompare(b.repName)
    );
    return { period, rows, universe };
  });
  coverageCache.set(period.value, { at: Date.now(), day, data });
  return data;
}

/** Pine months of the period with no visits in Timestamps (it keeps 3 months), from the monthly coverage table (CoverageActual), with
 *  each rep's roster Team Leader and employee code found by their Pine name. */
async function storedPineMonths(period: FeedPeriod): Promise<CoverageMonthRow[]> {
  const heldRows = await prisma.$queryRaw<{ month: string }[]>(Prisma.sql`
    SELECT DISTINCT to_char(date, 'YYYY-MM') AS month FROM "RepCall" WHERE date >= ${period.start} AND date < ${period.end}
  `);
  const held = new Set(heldRows.map((r) => r.month));
  const months: { year: string; monthIndex: number; key: string }[] = [];
  for (let d = new Date(Date.UTC(period.start.getUTCFullYear(), period.start.getUTCMonth(), 1)); d < period.end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    const key = d.toISOString().slice(0, 7);
    if (!held.has(key)) months.push({ year: String(d.getUTCFullYear()), monthIndex: d.getUTCMonth(), key });
  }
  if (months.length === 0) return [];
  const [rows, roster] = await Promise.all([
    prisma.coverageActual.findMany({
      where: { OR: months.map((m) => ({ year: m.year, monthIndex: m.monthIndex })) },
      select: { year: true, monthIndex: true, salesRole: true, employeeName: true, principal: true, coverage: true, productiveCalls: true },
    }),
    prisma.$queryRaw<{ employeeCode: string; pineName: string; teamLeader: string | null }[]>(Prisma.sql`
      SELECT em."employeeCode" AS "employeeCode", em."pineName" AS "pineName", COALESCE(tl.name, NULLIF(BTRIM(em."teamLeader"), '')) AS "teamLeader"
      FROM "EmployeeMaster" em LEFT JOIN "TeamLeader" tl ON tl.id = em."teamLeaderId"
    `),
  ]);
  const byName = new Map(roster.map((r) => [nameKey(r.pineName), r]));
  return rows.map((r) => {
    const who = byName.get(nameKey(r.employeeName));
    return storedCoverageRow({
      month: `${r.year}-${String(r.monthIndex + 1).padStart(2, "0")}`,
      principal: r.principal,
      role: salesRole(r.salesRole),
      repKey: who ? `pine:${who.employeeCode}` : `pine:${r.employeeName}`,
      repName: r.employeeName,
      teamLeader: who?.teamLeader ?? NO_TEAM_LEADER,
      coverage: r.coverage,
      productive: r.productiveCalls,
    });
  });
}
