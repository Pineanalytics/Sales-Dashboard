import { teamLeaderSupervisesName } from "./teamLeaderScope";
import { principalNameKey } from "./principalNames";

// Team Leader Ranking — MTD Target vs MTD Revenue per Team Leader, for the
// redesigned Executive Overview (/dashboard). Revenue is attributed by which
// PRINCIPAL a Team Leader heads (Principal.teamLeaderId — admin-editable, see
// app/(protected)/admin/principals), not by matching individual reps' SAP
// names to a roster. Rep-name attribution used to break down exactly where
// SAP's own bookkeeping didn't match the org roster — confirmed live: "Eabl
// Udv town NYH RT" was a real SAP name shared by one of Erick's reps on
// EABL-Nyahururu and one of Richard's on EABL-Nyeri, so rep-name matching
// mis-split revenue between them. Principal-level attribution sidesteps this
// entirely — a principal's whole MTD revenue counts for whoever heads it,
// regardless of which SAP rep name shows up on any given invoice. This also
// means one Team Leader who heads several principals (e.g. Josephat: Bic-
// Nairobi, Unilever-Nairobi, Ukl-Intl-Nairobi) correctly gets all of them
// summed, without needing a rep on their roster for each one.
//
// TeamLeaderAssignment (the rep roster) is untouched by this file — it still
// drives RepContribution/WeeklyTarget/DailyTarget and the reporting hierarchy
// (supervisorId/managerId) below, none of which is a revenue-attribution
// concern.

export interface PrincipalRevenueInput {
  principal: string;
  revenue: number;
}

/** Which Team Leader heads a principal — sourced from the admin-editable
 *  Principal table (Principal.teamLeaderId), filtered to Active by the
 *  caller. teamLeaderId is null for a "Past"/unowned principal. */
export interface PrincipalOwnershipInput {
  principal: string;
  teamLeaderId: string | null;
}

export interface UnattributedPrincipal {
  principal: string;
  revenue: number;
}

export interface TeamLeaderInput {
  id: string;
  name: string;
}

/** Pre-aggregated Target contribution per Team Leader — one row per Team
 *  Leader, already summed by the caller. In practice this is sourced from the
 *  Target x RepContribution cascade (lib/mtdTarget.ts) — the full month's
 *  figure, not pro-rated. Kept as a generic pair here so this function stays
 *  pure/testable regardless of where the caller sourced it from. */
export interface MtdTargetInput {
  teamLeaderId: string;
  targetValue: number;
}

export interface TlRankingRow {
  teamLeaderId: string;
  teamLeaderName: string;
  mtdTarget: number;
  mtdRevenue: number;
  achievedPct: number | null; // null when target is 0 (nothing to divide by)
  /** Every Active principal this Team Leader heads (Principal.teamLeaderId), sorted.
   *  Sourced from principalOwnership directly, not from principalRevenue — a
   *  principal this TL heads with zero revenue this period still counts as theirs. */
  principals: string[];
}

export interface TlRankingResult {
  rankings: TlRankingRow[]; // sorted by achievedPct desc, unranked (null pct) last
  unattributedPrincipals: UnattributedPrincipal[]; // revenue whose principal has no active owner
}

/** Pure derivation: attributes each principal's MTD revenue wholesale to whichever
 *  Team Leader heads it (principalOwnership, filtered to Active by the caller — see
 *  the Principal.teamLeaderId comment above), sums each Team Leader's MTD target (see
 *  MtdTargetInput — elapsed days only, not the whole month), and ranks by achievement
 *  %. A principal with revenue but no active owner is reported separately rather than
 *  silently dropped or silently misattributed — same pattern as the existing
 *  unassignedRevenueReps check on /weekly-targets/contribution. */
export function buildTlRanking(
  principalRevenue: PrincipalRevenueInput[],
  principalOwnership: PrincipalOwnershipInput[],
  teamLeaders: TeamLeaderInput[],
  mtdTargets: MtdTargetInput[]
): TlRankingResult {
  const teamLeaderNameById = new Map(teamLeaders.map((tl) => [tl.id, tl.name]));
  const teamLeaderIdByPrincipal = new Map(principalOwnership.map((p) => [p.principal, p.teamLeaderId]));

  // Listed once per principal even if the table ever holds two spellings of the same name.
  const principalsByTeamLeader = new Map<string, string[]>();
  for (const p of principalOwnership) {
    if (!p.teamLeaderId) continue;
    const list = principalsByTeamLeader.get(p.teamLeaderId) ?? [];
    if (!list.some((name) => principalNameKey(name) === principalNameKey(p.principal))) list.push(p.principal);
    principalsByTeamLeader.set(p.teamLeaderId, list);
  }

  const revenueByTeamLeader = new Map<string, number>();
  const unattributedPrincipals: UnattributedPrincipal[] = [];

  for (const row of principalRevenue) {
    if (row.revenue === 0) continue;
    const teamLeaderId = teamLeaderIdByPrincipal.get(row.principal);
    if (!teamLeaderId) {
      unattributedPrincipals.push({ principal: row.principal, revenue: row.revenue });
      continue;
    }
    revenueByTeamLeader.set(teamLeaderId, (revenueByTeamLeader.get(teamLeaderId) ?? 0) + row.revenue);
  }

  const targetByTeamLeader = new Map<string, number>();
  for (const mt of mtdTargets) {
    targetByTeamLeader.set(mt.teamLeaderId, (targetByTeamLeader.get(mt.teamLeaderId) ?? 0) + mt.targetValue);
  }

  const teamLeaderIds = new Set([...revenueByTeamLeader.keys(), ...targetByTeamLeader.keys()]);
  const rankings: TlRankingRow[] = Array.from(teamLeaderIds).map((teamLeaderId) => {
    const mtdTarget = targetByTeamLeader.get(teamLeaderId) ?? 0;
    const mtdRevenue = revenueByTeamLeader.get(teamLeaderId) ?? 0;
    return {
      teamLeaderId,
      teamLeaderName: teamLeaderNameById.get(teamLeaderId) ?? "—",
      mtdTarget,
      mtdRevenue,
      achievedPct: mtdTarget > 0 ? (mtdRevenue / mtdTarget) * 100 : null,
      principals: (principalsByTeamLeader.get(teamLeaderId) ?? []).slice().sort(),
    };
  });

  unattributedPrincipals.sort((a, b) => b.revenue - a.revenue);

  return { rankings: sortByAchievement(rankings), unattributedPrincipals };
}

/** Best-to-worst: highest achievedPct first, unranked (null — no target) rows last
 *  (tie-broken by raw revenue). Shared by every ranking level (Team Leader/
 *  Supervisor/Manager) so "best performed to poorest" means the same thing at
 *  every tier. */
function sortByAchievement<T extends { achievedPct: number | null; mtdRevenue: number }>(rows: T[]): T[] {
  return rows.slice().sort((a, b) => {
    if (a.achievedPct === null && b.achievedPct === null) return b.mtdRevenue - a.mtdRevenue;
    if (a.achievedPct === null) return 1;
    if (b.achievedPct === null) return -1;
    return b.achievedPct - a.achievedPct;
  });
}

// ---------------------------------------------------------------------------
// Composite score — folds Strike Rate, Distribution (LPPC), and JP Adherence
// in alongside target attainment, so ranking a Team Leader isn't revenue-vs-
// target alone. All three extra metrics are sourced from data already
// broadly visible elsewhere (lib/repPerformance.ts's RepPerformanceRow,
// lib/jpAdherence.ts's JpRepDaySummaryRow), rolled up by the same
// EmployeeMaster.teamLeader free-text join those reports already use — never
// the ADMIN-only PerformanceTracker scorecard.
// ---------------------------------------------------------------------------

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Per-Team-Leader rollup of the two rep-level metrics (lib/repPerformance.ts's
 *  RepPerformanceRow, grouped by .teamLeader) that computeTlCompositeScores
 *  needs. Plain arithmetic mean across that Team Leader's reps — good enough
 *  for an at-a-glance executive score, not a precision appraisal metric. */
export function rollupRepMetricsByTeamLeader(
  repRows: { teamLeader: string | null; productivityPct: number | null; lppc: number | null }[]
): Map<string, { strikeRatePct: number | null; lppc: number | null }> {
  const byTeamLeader = new Map<string, { strikeRateSum: number; strikeRateCount: number; lppcSum: number; lppcCount: number }>();
  for (const row of repRows) {
    if (!row.teamLeader) continue;
    const bucket = byTeamLeader.get(row.teamLeader) ?? { strikeRateSum: 0, strikeRateCount: 0, lppcSum: 0, lppcCount: 0 };
    if (row.productivityPct !== null) {
      bucket.strikeRateSum += row.productivityPct;
      bucket.strikeRateCount += 1;
    }
    if (row.lppc !== null) {
      bucket.lppcSum += row.lppc;
      bucket.lppcCount += 1;
    }
    byTeamLeader.set(row.teamLeader, bucket);
  }
  return new Map(
    Array.from(byTeamLeader.entries()).map(([teamLeader, b]) => [
      teamLeader,
      {
        strikeRatePct: b.strikeRateCount > 0 ? round1(b.strikeRateSum / b.strikeRateCount) : null,
        lppc: b.lppcCount > 0 ? round1(b.lppcSum / b.lppcCount) : null,
      },
    ])
  );
}

/** Per-Team-Leader JP Adherence (lib/jpAdherence.ts's JpRepDaySummaryRow,
 *  grouped by .teamLeader), volume-weighted the same way the report's own
 *  top-level KPI is derived (aggregateKpis: outletsVisited / outletsPlanned),
 *  not a plain average of each day's percentage. */
export function rollupJpAdherenceByTeamLeader(
  repDayRows: { teamLeader: string; outletsPlanned: number; outletsVisited: number }[]
): Map<string, number | null> {
  const byTeamLeader = new Map<string, { planned: number; visited: number }>();
  for (const row of repDayRows) {
    const bucket = byTeamLeader.get(row.teamLeader) ?? { planned: 0, visited: 0 };
    bucket.planned += row.outletsPlanned;
    bucket.visited += row.outletsVisited;
    byTeamLeader.set(row.teamLeader, bucket);
  }
  return new Map(Array.from(byTeamLeader.entries()).map(([teamLeader, b]) => [teamLeader, b.planned > 0 ? round1((b.visited / b.planned) * 100) : null]));
}

/** Weights sum to 1. Target attainment stays the largest single factor (it's
 *  the number with a real, orderable target), the other three split the
 *  remainder roughly evenly. */
const COMPOSITE_WEIGHTS = { target: 0.35, strikeRate: 0.25, distribution: 0.2, jpAdherence: 0.2 } as const;

export interface TlCompositeRow extends TlRankingRow {
  compositeScore: number | null;
  strikeRatePct: number | null;
  /** LPPC (Lines Per Productive Call) has no live per-Team-Leader target to
   *  ratio against — the target-based version of this metric only exists in
   *  the ADMIN-only, manually-entered PerformanceTracker scorecard. Instead
   *  this is min-max normalized against every OTHER Team Leader in this same
   *  ranking (0 = lowest LPPC this period, 100 = highest) — a relative-to-
   *  peers score, not an absolute benchmark. Callers should label it as such. */
  distributionScore: number | null;
  jpAdherencePct: number | null;
}

/** Adds a compositeScore to every ranking row, folding in Strike Rate,
 *  Distribution, and JP Adherence alongside target attainment. Joined by
 *  teamLeaderName (TlRankingRow's identity) against the free-text
 *  EmployeeMaster.teamLeader value the other two rollups key by — both are
 *  sourced from the same TeamLeader/EmployeeMaster roster, so the names line
 *  up in practice; a Team Leader with no matching rep-level rows simply
 *  contributes fewer components rather than failing the whole score.
 *
 *  Components a Team Leader has no data for are dropped and the remaining
 *  weights re-normalized (proportional to COMPOSITE_WEIGHTS) rather than
 *  forcing the whole score to null — a Team Leader missing this month's JP
 *  Adherence rows shouldn't lose a ranking entirely over one gap. Only when
 *  NONE of the four resolve does compositeScore stay null. */
export function computeTlCompositeScores(
  rankings: TlRankingRow[],
  repMetricsByTeamLeader: Map<string, { strikeRatePct: number | null; lppc: number | null }>,
  jpAdherenceByTeamLeader: Map<string, number | null>
): TlCompositeRow[] {
  const lppcValues = rankings
    .map((row) => repMetricsByTeamLeader.get(row.teamLeaderName)?.lppc)
    .filter((value): value is number => value !== null && value !== undefined);
  const lppcMin = lppcValues.length > 0 ? Math.min(...lppcValues) : null;
  const lppcMax = lppcValues.length > 0 ? Math.max(...lppcValues) : null;

  return rankings.map((row) => {
    const rep = repMetricsByTeamLeader.get(row.teamLeaderName) ?? null;
    const strikeRatePct = rep?.strikeRatePct ?? null;
    const jpAdherencePct = jpAdherenceByTeamLeader.get(row.teamLeaderName) ?? null;
    const distributionScore =
      rep?.lppc != null && lppcMin !== null && lppcMax !== null
        ? lppcMax > lppcMin
          ? round1(((rep.lppc - lppcMin) / (lppcMax - lppcMin)) * 100)
          : 100 // every Team Leader tied on LPPC this period — treat as fully at par
        : null;

    const components: { value: number; weight: number }[] = [];
    if (row.achievedPct !== null) components.push({ value: Math.min(row.achievedPct, 100), weight: COMPOSITE_WEIGHTS.target });
    if (strikeRatePct !== null) components.push({ value: Math.min(strikeRatePct, 100), weight: COMPOSITE_WEIGHTS.strikeRate });
    if (distributionScore !== null) components.push({ value: distributionScore, weight: COMPOSITE_WEIGHTS.distribution });
    if (jpAdherencePct !== null) components.push({ value: Math.min(jpAdherencePct, 100), weight: COMPOSITE_WEIGHTS.jpAdherence });
    const totalWeight = components.reduce((sum, c) => sum + c.weight, 0);
    const compositeScore = totalWeight > 0 ? round1(components.reduce((sum, c) => sum + c.value * c.weight, 0) / totalWeight) : null;

    return { ...row, compositeScore, strikeRatePct, distributionScore, jpAdherencePct };
  });
}

/** Best-to-worst by compositeScore, unranked (null) rows last — same
 *  tie-break shape as sortByAchievement, just keyed on the composite. */
export function sortByCompositeScore(rows: TlCompositeRow[]): TlCompositeRow[] {
  return rows.slice().sort((a, b) => {
    if (a.compositeScore === null && b.compositeScore === null) return b.mtdRevenue - a.mtdRevenue;
    if (a.compositeScore === null) return 1;
    if (b.compositeScore === null) return -1;
    return b.compositeScore - a.compositeScore;
  });
}

export interface HierarchyEntity {
  id: string;
  name: string;
}

export interface SupervisorRankingRow {
  supervisorId: string;
  supervisorName: string;
  mtdTarget: number;
  mtdRevenue: number;
  achievedPct: number | null;
  /** Union of every nested Team Leader's principals, deduped and sorted — the
   *  set of principals this Supervisor's group covers. */
  principals: string[];
  teamLeaders: TlRankingRow[]; // drill-down, already sorted best-to-worst
}

export interface SupervisorRankingResult {
  rankings: SupervisorRankingRow[]; // sorted by achievedPct desc
  unassignedTeamLeaders: TlRankingRow[]; // Team Leaders with no resolvable Supervisor
}

/** A Team Leader's own reporting line — TeamLeader.supervisorId, admin-editable
 *  via app/(protected)/admin/team-leaders. Replaces resolving this from
 *  TeamLeaderAssignment rows (rep-level, array-order-dependent when a Team
 *  Leader's active rows disagreed — confirmed live for Erick, whose active
 *  rows split across two different managerIds, and the "first row wins" lookup
 *  picked arbitrarily). */
export interface TeamLeaderHierarchyInput {
  id: string;
  name: string;
  supervisorId: string | null;
  /** "Direct assignment": reports straight to a Head of Sales with no Supervisor (TeamLeader.directHodId). */
  directHodId?: string | null;
}

/** A Head of Sales' Team Leaders who report to them directly are grouped in one Supervisor-level row with this id prefix, so every
 *  consumer of the Supervisor rollup keeps working and buildHodRanking files the row under that Head of Sales. */
export const DIRECT_HOD_GROUP_PREFIX = "direct-hod:";

const LEGACY_ROLE_ALIASES = new Set(["bdm"]);

function normalizedHierarchyName(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

/** Resolves a legacy role label such as "BDM" to the real named Team Leader
 *  when both rows report to the same Supervisor and that Supervisor has one
 *  exact-name Team Leader row. The legacy row remains in the database for
 *  historical target/audit references, but it must not split current revenue
 *  or appear as a second person in hierarchy reports. */
export function canonicalTeamLeaderIdMap(
  teamLeaders: TeamLeaderHierarchyInput[],
  supervisors: HierarchyEntity[]
): Map<string, string> {
  const supervisorNameById = new Map(supervisors.map((supervisor) => [supervisor.id, normalizedHierarchyName(supervisor.name)]));
  const result = new Map(teamLeaders.map((teamLeader) => [teamLeader.id, teamLeader.id]));

  for (const alias of teamLeaders) {
    if (!LEGACY_ROLE_ALIASES.has(normalizedHierarchyName(alias.name)) || !alias.supervisorId) continue;
    const supervisorName = supervisorNameById.get(alias.supervisorId);
    if (!supervisorName) continue;
    const canonicalMatches = teamLeaders.filter(
      (candidate) => candidate.id !== alias.id && candidate.supervisorId === alias.supervisorId && normalizedHierarchyName(candidate.name) === supervisorName
    );
    if (canonicalMatches.length === 1) result.set(alias.id, canonicalMatches[0].id);
  }

  return result;
}

/** Rolls Team-Leader-level ranking rows up to Sales Supervisor level — the primary
 *  ranking grouping (several Team Leaders can share one Supervisor, e.g. Mars-
 *  Nairobi's 5 Team Leaders all under Lucy Githinji). Team Leader detail nests
 *  underneath each Supervisor row rather than disappearing, matching "team leaders
 *  can then be tracked based on the teams and regions they head." */
export function buildSupervisorRanking(
  tlRanking: TlRankingRow[],
  teamLeaders: TeamLeaderHierarchyInput[],
  supervisors: HierarchyEntity[],
  hods: HierarchyEntity[] = []
): SupervisorRankingResult {
  const supervisorIdByTeamLeader = new Map(teamLeaders.map((tl) => [tl.id, tl.supervisorId]));
  const directHodByTeamLeader = new Map(teamLeaders.map((tl) => [tl.id, tl.directHodId ?? null]));
  const supervisorNameById = new Map(supervisors.map((s) => [s.id, s.name]));
  for (const hod of hods) supervisorNameById.set(`${DIRECT_HOD_GROUP_PREFIX}${hod.id}`, `${hod.name} (direct Team Leaders)`);
  const hodIds = new Set(hods.map((h) => h.id));

  const bySupervisor = new Map<string, TlRankingRow[]>();
  const unassignedTeamLeaders: TlRankingRow[] = [];
  for (const tl of tlRanking) {
    let supervisorId = supervisorIdByTeamLeader.get(tl.teamLeaderId);
    if (!supervisorId) {
      // Legacy fallback: a Team Leader row with no TeamLeader.supervisorId set
      // yet - e.g. an old monolithic "Lucy" team-leader identity carrying
      // pre-restructuring WeeklyTarget history from before the account was
      // split into named sub-team-leaders under Supervisor "Lucy Githinji" -
      // still rolls up correctly when its own name matches a Supervisor's, via
      // the exact same fuzzy rule lib/teamLeaderScope.ts's TEAM_LEADER scope
      // expansion already uses for this "coarser old identity vs newer
      // structured hierarchy" reconciliation. Only applied when exactly one
      // Supervisor matches, so a genuinely ambiguous/unrelated stray name
      // stays correctly unassigned rather than guessed at.
      const matches = supervisors.filter((s) => teamLeaderSupervisesName(tl.teamLeaderName, s.name));
      if (matches.length === 1) supervisorId = matches[0].id;
    }
    if (!supervisorId) {
      // Direct assignment: no Supervisor, but a Head of Sales they report to straight.
      const directHodId = directHodByTeamLeader.get(tl.teamLeaderId);
      if (directHodId && hodIds.has(directHodId)) supervisorId = `${DIRECT_HOD_GROUP_PREFIX}${directHodId}`;
    }
    if (!supervisorId) {
      // A real, currently-attributed-revenue Team Leader with no resolvable
      // Supervisor is a genuine, actionable gap - surface it, never drop it.
      // (Previously this dropped a Team Leader with zero active
      // TeamLeaderAssignment rows entirely - confirmed wrong once revenue
      // became principal-based: Christine had real revenue via principal
      // ownership despite having no active reps left on her roster, and was
      // being silently discarded from every rollup along with her ~10.6M.)
      unassignedTeamLeaders.push(tl);
      continue;
    }
    const list = bySupervisor.get(supervisorId) ?? [];
    list.push(tl);
    bySupervisor.set(supervisorId, list);
  }

  const rankings: SupervisorRankingRow[] = Array.from(bySupervisor.entries()).map(([supervisorId, teamLeaders]) => {
    const mtdTarget = teamLeaders.reduce((s, tl) => s + tl.mtdTarget, 0);
    const mtdRevenue = teamLeaders.reduce((s, tl) => s + tl.mtdRevenue, 0);
    return {
      supervisorId,
      supervisorName: supervisorNameById.get(supervisorId) ?? "—",
      mtdTarget,
      mtdRevenue,
      achievedPct: mtdTarget > 0 ? (mtdRevenue / mtdTarget) * 100 : null,
      principals: Array.from(new Set(teamLeaders.flatMap((tl) => tl.principals))).sort(),
      teamLeaders: sortByAchievement(teamLeaders),
    };
  });

  return { rankings: sortByAchievement(rankings), unassignedTeamLeaders: sortByAchievement(unassignedTeamLeaders) };
}

export interface ManagerRankingRow {
  managerId: string;
  managerName: string;
  mtdTarget: number;
  mtdRevenue: number;
  achievedPct: number | null;
  supervisors: SupervisorRankingRow[]; // drill-down, already sorted best-to-worst
}

export interface ManagerRankingResult {
  rankings: ManagerRankingRow[]; // sorted by achievedPct desc
  unassignedSupervisors: SupervisorRankingRow[]; // Supervisors with no resolvable Manager
}

/** A Supervisor's own reporting line — Supervisor.managerId, admin-editable via
 *  app/(protected)/admin/team-leaders. Same reasoning as
 *  TeamLeaderHierarchyInput above. */
export interface SupervisorHierarchyInput {
  id: string;
  name: string;
  managerId: string | null;
}

/** Rolls Supervisor-level rows up to Manager level — one tier further up (a Manager
 *  can span several Supervisors and even several principals, e.g. Mburu Kinyanjui
 *  (Head of Sales for the Nairobi teams, who took over from Angela Sitati) over Lucy Githinji's Mars-Nairobi group plus Suntory/Upfield/Tropikal/Weetabix).
 *  Reporting/ranking dimension only — no Manager login. */
export function buildManagerRanking(supervisorRanking: SupervisorRankingRow[], supervisorHierarchy: SupervisorHierarchyInput[], managers: HierarchyEntity[]): ManagerRankingResult {
  const managerIdBySupervisor = new Map(supervisorHierarchy.map((s) => [s.id, s.managerId]));
  const managerNameById = new Map(managers.map((m) => [m.id, m.name]));

  const byManager = new Map<string, SupervisorRankingRow[]>();
  const unassignedSupervisors: SupervisorRankingRow[] = [];
  for (const sup of supervisorRanking) {
    let managerId = managerIdBySupervisor.get(sup.supervisorId);
    if (!managerId) {
      const matches = managers.filter((m) => teamLeaderSupervisesName(sup.supervisorName, m.name));
      if (matches.length === 1) managerId = matches[0].id;
    }
    if (!managerId) {
      unassignedSupervisors.push(sup);
      continue;
    }
    const list = byManager.get(managerId) ?? [];
    list.push(sup);
    byManager.set(managerId, list);
  }

  const rankings: ManagerRankingRow[] = Array.from(byManager.entries()).map(([managerId, supervisors]) => {
    const mtdTarget = supervisors.reduce((s, sup) => s + sup.mtdTarget, 0);
    const mtdRevenue = supervisors.reduce((s, sup) => s + sup.mtdRevenue, 0);
    return {
      managerId,
      managerName: managerNameById.get(managerId) ?? "—",
      mtdTarget,
      mtdRevenue,
      achievedPct: mtdTarget > 0 ? (mtdRevenue / mtdTarget) * 100 : null,
      supervisors: sortByAchievement(supervisors),
    };
  });

  return { rankings: sortByAchievement(rankings), unassignedSupervisors: sortByAchievement(unassignedSupervisors) };
}

export interface HodHierarchyInput {
  id: string;
  name: string;
  managerId: string | null;
  directHodId: string | null;
}

/** Rolls Supervisor-level rows up to Head of Sales: Mburu Kinyanjui (Nairobi teams) and Alexander Muhoro are the heads, the supervisors
 *  (and, below them, the team leaders) report to them. A supervisor's Head of Sales is Supervisor.directHodId, or the
 *  Head of Sales of their Manager (Manager.hodId) when only that is set. The result reuses the Manager-level shape
 *  (managerId / managerName hold the Head of Sales' id and name) so every consumer keeps working; supervisors with no
 *  resolvable Head of Sales come back in unassignedSupervisors, never dropped. */
export function buildHodRanking(
  supervisorRanking: SupervisorRankingRow[],
  supervisors: HodHierarchyInput[],
  managers: { id: string; hodId: string | null }[],
  hods: HierarchyEntity[]
): ManagerRankingResult {
  const hodIdByManager = new Map(managers.map((m) => [m.id, m.hodId]));
  const hierarchyBySupervisor = new Map(supervisors.map((s) => [s.id, s]));
  const hodNameById = new Map(hods.map((h) => [h.id, h.name]));

  const byHod = new Map<string, SupervisorRankingRow[]>();
  const unassignedSupervisors: SupervisorRankingRow[] = [];
  for (const sup of supervisorRanking) {
    const own = hierarchyBySupervisor.get(sup.supervisorId);
    const hodId = sup.supervisorId.startsWith(DIRECT_HOD_GROUP_PREFIX)
      ? sup.supervisorId.slice(DIRECT_HOD_GROUP_PREFIX.length)
      : (own?.directHodId ?? (own?.managerId ? hodIdByManager.get(own.managerId) : null) ?? null);
    if (!hodId || !hodNameById.has(hodId)) {
      unassignedSupervisors.push(sup);
      continue;
    }
    const list = byHod.get(hodId) ?? [];
    list.push(sup);
    byHod.set(hodId, list);
  }

  const rankings: ManagerRankingRow[] = Array.from(byHod.entries()).map(([hodId, rows]) => {
    const mtdTarget = rows.reduce((sum, row) => sum + row.mtdTarget, 0);
    const mtdRevenue = rows.reduce((sum, row) => sum + row.mtdRevenue, 0);
    return {
      managerId: hodId,
      managerName: hodNameById.get(hodId) ?? "—",
      mtdTarget,
      mtdRevenue,
      achievedPct: mtdTarget > 0 ? (mtdRevenue / mtdTarget) * 100 : null,
      supervisors: sortByAchievement(rows),
    };
  });

  return { rankings: sortByAchievement(rankings), unassignedSupervisors: sortByAchievement(unassignedSupervisors) };
}
