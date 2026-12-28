import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { getKnownReps, getKnownPrincipals } from "@/lib/adminReference";
import { validateContributionTotals } from "@/lib/repContribution";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";
import { canEditMonthlyTarget } from "@/lib/targetPermission";
import { CANONICAL_MONTHS } from "@/lib/timeIntelligence";
import { ensureWeeklyTargetGrid, getWeeksInMonth } from "@/lib/weeklyTargets";
import { summarizeSupervisorPrincipalContribution } from "@/lib/supervisorContribution";
import { computeAmbiguousNames, labelForName } from "@/lib/rosterHierarchy";
import {
  createAssignmentAction,
  assignPrincipalToTeamLeaderAction,
  uploadRosterCsvAction,
  uploadSalesLeadershipCsvAction,
  mergeTeamLeadersAction,
  mergeSupervisorsAction,
  createReliefAction,
  endReliefAction,
  deleteReliefAction,
  saveSharedRepsAction,
} from "./actions";
import { SharedRepsPanel, type SharedRepCandidate } from "./SharedRepsPanel";
import { RosterAssignmentsCascade } from "./RosterAssignmentsCascade";
import { RosterHierarchyTree } from "./RosterHierarchyTree";
import { RosterTargetsPanel } from "./RosterTargetsPanel";
import { TeamLeaderOptions } from "@/components/admin/TeamLeaderOptions";
import { AdminBadge, AdminDisclosure, AdminNotices, AdminPage } from "@/components/admin/AdminPage";
import { UploadFormatGuide } from "@/components/admin/UploadFormatGuide";
import { loadExampleTable } from "@/lib/uploadExamplesServer";

export const dynamic = "force-dynamic";

const inputClass =
  "rounded-full border border-border bg-surface px-4 py-2 text-sm text-foreground outline-none focus:border-secondary-blue";
const labelClass = "text-[13px] font-medium text-muted-strong";

export default async function AdminTeamLeadersPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    success?: string;
    rename?: string;
    expand?: string;
    renameSupervisor?: string;
    renameHod?: string;
    renameDirector?: string;
    edit?: string;
    teamLeaderId?: string;
    principal?: string;
    filterTeamLeader?: string;
    filterEmployee?: string;
    filterPrincipal?: string;
    /** "team-leader" opens the Add a Team Leader entry (the Team Leader roster link on Admin). */
    add?: string;
  }>;
}) {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPERVISOR")) {
    redirect("/");
  }
  const isAdmin = session.user.role === "ADMIN";
  const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);

  const {
    error,
    success,
    rename,
    expand,
    renameSupervisor,
    renameHod,
    renameDirector,
    edit,
    teamLeaderId: lastTeamLeaderId,
    principal: lastPrincipal,
    filterTeamLeader,
    filterEmployee,
    filterPrincipal,
    add,
  } = await searchParams;

  const [rosterExample, leadershipExample] = await Promise.all([
    loadExampleTable("roster", scope ? { teamLeaderIds: scope.teamLeaderIds } : null),
    isAdmin ? loadExampleTable("sales-leadership") : Promise.resolve(null),
  ]);

  const [teamLeaders, assignments, knownReps, knownPrincipals, supervisors, managers, hods, directors, reliefs] = await Promise.all([
    prisma.teamLeader.findMany({ where: scope ? { id: { in: scope.teamLeaderIds } } : {}, orderBy: { name: "asc" } }),
    prisma.teamLeaderAssignment.findMany({
      where: scope ? { teamLeaderId: { in: scope.teamLeaderIds } } : {},
      orderBy: [{ teamLeaderId: "asc" }, { principal: "asc" }, { employeeName: "asc" }],
    }),
    getKnownReps(),
    getKnownPrincipals(),
    prisma.supervisor.findMany({ orderBy: { name: "asc" } }),
    prisma.manager.findMany({ orderBy: { name: "asc" } }),
    prisma.hod.findMany({ orderBy: { name: "asc" } }),
    prisma.director.findMany({ orderBy: { name: "asc" } }),
    // "Currently active" mirrors lib/teamLeaderScope.ts's getActiveReliefCoverage
    // exactly (revokedAt null, within any start/end window) — both sides scoped
    // to a Supervisor's own group the same way teamLeaders/assignments above are.
    prisma.teamLeaderRelief.findMany({
      where: scope
        ? { coveringTeamLeaderId: { in: scope.teamLeaderIds }, coveredTeamLeaderId: { in: scope.teamLeaderIds } }
        : {},
      orderBy: [{ createdAt: "desc" }],
    }),
  ]);

  const contributionWarnings = validateContributionTotals(assignments);

  const [sharedLinks, rosterReps] = await Promise.all([
    prisma.teamLeaderSharedRep.findMany({
      where: scope ? { firstTeamLeaderId: { in: scope.teamLeaderIds }, secondTeamLeaderId: { in: scope.teamLeaderIds } } : {},
      select: { employeeCode: true, firstTeamLeaderId: true, secondTeamLeaderId: true },
    }),
    prisma.employeeMaster.findMany({
      where: { active: true },
      select: { employeeCode: true, pineName: true, sapName: true, teamLeader: true, teamLeaderId: true, absolutePrincipal: true },
    }),
  ]);
  // Who each rep is with today: the Team Leader on their roster row, and any holding an active assignment of theirs.
  const teamLeaderIdByName = new Map(teamLeaders.map((tl) => [tl.name.trim().toLowerCase(), tl.id]));
  const linkedCodes = new Set(sharedLinks.map((link) => link.employeeCode));
  const sharedRepCandidates: SharedRepCandidate[] = rosterReps
    .map((rep) => {
      const mine = assignments.filter((a) => a.active && a.employeeCode === rep.employeeCode);
      const home = teamLeaderIdByName.get((rep.teamLeader ?? "").trim().toLowerCase()) ?? rep.teamLeaderId;
      const ids = [home, ...mine.map((a) => a.teamLeaderId)].filter((id): id is string => Boolean(id));
      return {
        employeeCode: rep.employeeCode,
        name: rep.pineName || rep.sapName,
        homeTeamLeader: rep.teamLeader?.trim() ?? "",
        teamLeaderIds: Array.from(new Set(ids)),
        principals: Array.from(new Set([rep.absolutePrincipal, ...mine.map((a) => a.principal)].filter(Boolean))).sort(),
      };
    })
    .filter((rep) => linkedCodes.has(rep.employeeCode) || rep.teamLeaderIds.some((id) => teamLeaders.some((tl) => tl.id === id)));

  // What a Team Leader entry links to (admin only): Employee Roster profiles and dashboard logins.
  const [rosterProfiles, logins] = isAdmin
    ? await Promise.all([
        prisma.employeeMaster.findMany({ select: { employeeCode: true, pineName: true, sapName: true, active: true }, orderBy: { pineName: "asc" } }),
        prisma.user.findMany({ where: { status: "APPROVED" }, select: { id: true, name: true, email: true, role: true, teamLeaderId: true }, orderBy: { email: "asc" } }),
      ])
    : [[], []];
  const allTeamLeaderIds = new Set(isAdmin ? (await prisma.teamLeader.findMany({ select: { id: true } })).map((tl) => tl.id) : []);
  const loginByTeamLeader = new Map(logins.filter((u) => u.teamLeaderId).map((u) => [u.teamLeaderId!, u.id]));
  const entryOptions = {
    employees: rosterProfiles.map((e) => ({ employeeCode: e.employeeCode, name: e.pineName || e.sapName, active: e.active })),
    // A login linked to an entry that no longer exists is free to link again.
    logins: logins.map((u) => ({
      id: u.id,
      label: `${u.name ? `${u.name} · ` : ""}${u.email} (${u.role.replace("_", " ").toLowerCase()})`,
      teamLeaderId: u.teamLeaderId && allTeamLeaderIds.has(u.teamLeaderId) ? u.teamLeaderId : null,
    })),
  };

  // A real person can hold two tiers at once (a self-represented Supervisor
  // who's also their own Team Leader — see lib/salesLeadershipImport.ts),
  // sharing one name across two distinct rows. Tag only the names that
  // actually collide wherever a Supervisor name is shown near its own Team
  // Leader entity, so "Reports to Emmy" doesn't read as circular.
  const ambiguousNames = computeAmbiguousNames(
    teamLeaders.map((tl) => ({ id: tl.id, name: tl.name, supervisorId: tl.supervisorId })),
    supervisors.map((s) => ({ id: s.id, name: s.name, managerId: s.managerId, directHodId: s.directHodId })),
    managers.map((m) => ({ id: m.id, name: m.name, hodId: m.hodId })),
    hods.map((h) => ({ id: h.id, name: h.name, directorId: h.directorId })),
    directors
  );

  const teamLeaderNameById = new Map(teamLeaders.map((tl) => [tl.id, tl.name]));
  const teamLeaderById = new Map(teamLeaders.map((tl) => [tl.id, tl]));
  const assignmentsByTeamLeader = new Map<string, typeof assignments>();
  for (const a of assignments) {
    const list = assignmentsByTeamLeader.get(a.teamLeaderId) ?? [];
    list.push(a);
    assignmentsByTeamLeader.set(a.teamLeaderId, list);
  }

  // Rep-detail drawer data: this session's own scope-filtered assignments
  // already tell us every employeeCode that could be opened, so these two
  // queries stay just as scoped as everything else on this page.
  const drawerEmployeeCodes = Array.from(new Set(assignments.map((a) => a.employeeCode)));
  const [employeeIdentities, repContributions] = await Promise.all([
    prisma.employeeMaster.findMany({
      where: { employeeCode: { in: drawerEmployeeCodes } },
      select: {
        employeeCode: true,
        pineName: true,
        sapName: true,
        absolutePrincipal: true,
        salesRole: true,
        region: true,
        subRegion: true,
        active: true,
        teamLeaderId: true,
        supervisorId: true,
        contributions: { select: { principal: true } },
      },
    }),
    prisma.repContribution.findMany({
      where: { employeeCode: { in: drawerEmployeeCodes } },
      select: { employeeCode: true, principal: true, teamLeaderId: true, quarterRevenue: true, sharePct: true },
    }),
  ]);

  // Targets context for whichever Team Leader x Principal is currently
  // selected in the Assignments cascade — only when both are set, and only
  // for a Team Leader within this session's own scope (teamLeaderNameById is
  // already scope-filtered above, same guarantee the rest of this page relies on).
  let targetsPanelData = null;
  if (filterTeamLeader && filterPrincipal && teamLeaderNameById.has(filterTeamLeader)) {
    const today = new Date();
    const year = String(today.getUTCFullYear());
    const month = CANONICAL_MONTHS[today.getUTCMonth()];
    await ensureWeeklyTargetGrid([{ teamLeaderId: filterTeamLeader, principal: filterPrincipal }]);
    const weeks = getWeeksInMonth(Number(year), CANONICAL_MONTHS.indexOf(month));
    const weekStartDates = weeks.map((w) => w.weekStartDate);
    const [monthlyTarget, sharedAssignments, weeklyRows, canEdit] = await Promise.all([
      prisma.target.findUnique({ where: { year_month_principal: { year, month, principal: filterPrincipal } } }),
      prisma.teamLeaderAssignment.findMany({ where: { principal: filterPrincipal, active: true }, distinct: ["teamLeaderId"], select: { teamLeaderId: true } }),
      prisma.weeklyTarget.findMany({ where: { teamLeaderId: filterTeamLeader, principal: filterPrincipal, weekStartDate: { in: weekStartDates } } }),
      canEditMonthlyTarget(session.user),
    ]);
    const weeklyRowByWeekStart = new Map(weeklyRows.map((r) => [r.weekStartDate.getTime(), r]));

    // Point 3 of the Team Leader / Sales Supervisor hierarchy redesign: Team
    // Leaders sharing this Principal under the same Supervisor split the
    // shared Monthly Target by their own reps' declared Contribution % —
    // computed live from the assignments this page already fetched (no new
    // schema; see lib/supervisorContribution.ts's own header comment).
    const selectedSupervisorId = teamLeaderById.get(filterTeamLeader)?.supervisorId ?? null;
    const supervisorContribution =
      selectedSupervisorId && monthlyTarget?.valueTarget != null
        ? (() => {
            const summary = summarizeSupervisorPrincipalContribution(assignments, selectedSupervisorId, filterPrincipal);
            if (summary.shares.length < 2) return null; // nothing to show one Team Leader alone can't already see
            return {
              supervisorName: supervisors.find((s) => s.id === selectedSupervisorId)?.name ?? selectedSupervisorId,
              reconciled: summary.reconciled,
              totalPct: summary.totalPct,
              shares: summary.shares.map((s) => ({
                teamLeaderId: s.teamLeaderId,
                teamLeaderName: teamLeaderNameById.get(s.teamLeaderId) ?? s.teamLeaderId,
                pct: s.totalPct,
                valueShare: monthlyTarget.valueTarget! * s.totalPct,
                hasUndeclared: s.hasUndeclared,
              })),
            };
          })()
        : null;

    targetsPanelData = {
      teamLeaderId: filterTeamLeader,
      teamLeaderName: teamLeaderNameById.get(filterTeamLeader) ?? filterTeamLeader,
      principal: filterPrincipal,
      year,
      month,
      monthlyTarget: monthlyTarget ? { valueTarget: monthlyTarget.valueTarget, volumeTarget: monthlyTarget.volumeTarget } : null,
      sharedWithCount: sharedAssignments.length,
      canEditMonthlyTarget: canEdit,
      weeklyRows: weeks.map((w) => {
        const row = weeklyRowByWeekStart.get(w.weekStartDate.getTime());
        return { weekLabel: w.weekLabel, id: row?.id ?? null, targetValue: row?.targetValue ?? 0 };
      }),
      supervisorContribution,
    };
  }

  const now = new Date();
  const activeReliefCount = reliefs.filter((r) => !r.revokedAt && r.startDate <= now && (!r.endDate || r.endDate >= now)).length;
  const activeAssignmentCount = assignments.filter((a) => a.active).length;

  return (
    <AdminPage
      title="Team Leaders"
      description="The roster is the editable rep/principal allocation and activity source for executive target attribution. Active Primary assignments and Contribution % determine how the full-month mission is allocated to Team Leaders and sales reps."
      back={isAdmin ? { href: "/admin", label: "Back to admin" } : { href: "/dashboard", label: "Back to dashboard" }}
      stats={[
        { label: "team leaders", value: teamLeaders.length },
        { label: "supervisors", value: supervisors.length },
        { label: "active assignments", value: activeAssignmentCount },
        ...(activeReliefCount > 0 ? [{ label: "active relief", value: activeReliefCount }] : []),
        ...(contributionWarnings.length > 0 ? [{ label: "contribution warnings", value: contributionWarnings.length, tone: "attention" as const }] : []),
      ]}
    >
        <AdminNotices error={error} success={success} />

        {contributionWarnings.length > 0 ? (
          <div className="rounded-xl border-l-4 border-l-accent-amber bg-surface px-4 py-3 text-sm text-accent-amber shadow-[0_1px_3px_rgba(0,0,0,0.08)]">
            Declared Contribution % doesn&apos;t sum to 100% for:{" "}
            {contributionWarnings.map((w, i) => (
              <span key={w.principal}>
                {i > 0 ? ", " : ""}
                {w.principal} ({w.totalPct.toFixed(1)}%)
              </span>
            ))}
            .
          </div>
        ) : null}

        <div className={`grid grid-cols-1 items-start gap-4 ${isAdmin ? "xl:grid-cols-3" : ""}`}>
        <AdminDisclosure title="Upload Roster (CSV)" description="Bulk-update rep allocation from the workbook's Roster sheet.">
          <a
            href="/api/team-leaders/export-roster"
            className="inline-flex rounded-full border border-border px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft"
          >
            Download current roster (CSV)
          </a>
          <p className="mt-3 text-[13px] text-muted">
            Expects the Target_Management_System.xlsm workbook&apos;s own Roster sheet, exported as CSV (a single header row —
            Employee Code, Employee (Sales Edge Name), SAP Name, Channel, Team Leader, Principal, * Contribution %, Active
            (Y/N), and the rest of the reference columns). Every row is upserted; nothing is auto-deactivated. The download
            above produces the same 18-column shape this upload expects (Sales Supervisor/Manager format), pre-filled with
            every current assignment — edit Active, Primary/Secondary role, Principal, or Contribution % here to update allocation and re-upload in bulk.
          </p>
          <form action={uploadRosterCsvAction} className="mt-4 flex flex-wrap items-center gap-4">
            <input
              type="file"
              name="file"
              accept=".csv"
              required
              className="text-sm text-foreground file:mr-4 file:rounded-full file:border-0 file:bg-background-elevated file:px-4 file:py-2 file:text-sm file:font-medium file:text-primary-blue hover:file:bg-accent-blue-soft"
            />
            <button
              type="submit"
              className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
            >
              Upload
            </button>
          </form>
          <UploadFormatGuide kind="roster" example={rosterExample} />
        </AdminDisclosure>

        {isAdmin ? (
          <AdminDisclosure title="Upload Sales Leadership (CSV)" description="Create and link Heads of Sales, Supervisors and Team Leaders per principal.">
            <p className="text-[13px] text-muted">
              A different shape from the Roster upload above — no rep data, one row per Principal × Team Leader:
              Principal, Sales Supervisor, Sales Supervisor Email, Team Leader, Team Leader Email, Head Of Sales, Head
              Of Sales Email. Creates any Head of Sales/Supervisor/Team Leader not yet on file, links each Supervisor
              directly to its Head of Sales (no Manager column, so this always clears any existing Manager link), and
              links each Team Leader to its Supervisor. Also creates a Principal reference row if it doesn&apos;t exist
              yet, and grants a Team Leader real dashboard visibility into a Principal it&apos;s the only Team Leader
              on in the file. A Principal shared by several Team Leaders in the file (e.g. one split across a
              Supervisor&apos;s whole team) is left unchanged at the rep level — this file has no rep-level split
              information; use the Assignments table below to (re)split those.
            </p>
            <form action={uploadSalesLeadershipCsvAction} className="mt-4 flex flex-wrap items-center gap-4">
              <input
                type="file"
                name="file"
                accept=".csv"
                required
                className="text-sm text-foreground file:mr-4 file:rounded-full file:border-0 file:bg-background-elevated file:px-4 file:py-2 file:text-sm file:font-medium file:text-primary-blue hover:file:bg-accent-blue-soft"
              />
              <button
                type="submit"
                className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
              >
                Upload
              </button>
            </form>
            <UploadFormatGuide kind="sales-leadership" example={leadershipExample} />
          </AdminDisclosure>
        ) : null}

        {isAdmin && (teamLeaders.length > 1 || supervisors.length > 1) ? (
          <AdminDisclosure title="Merge duplicate names" description="Fold a misspelt duplicate Team Leader or Supervisor into the real one.">
            <div className="flex flex-col gap-5">
            <div>
              <p className="text-[13px] text-muted">
                When a CSV import spells the same person differently (e.g. &quot;Eve&quot; and &quot;Eve Theuri&quot;), it creates a
                second row instead of recognizing the same person. Pick the one to keep and the one to merge away —
                every rep assignment, target, and reporting line moves to the one you keep, then the other is removed.
              </p>
            </div>
            {teamLeaders.length > 1 ? (
              <form action={mergeTeamLeadersAction} className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <label className={labelClass}>Keep this Team Leader</label>
                  <select name="winnerTeamLeaderId" required defaultValue="" className={inputClass}>
                    <option value="" disabled>
                      Select
                    </option>
                    <TeamLeaderOptions teamLeaders={teamLeaders} includeFormer labelFor={(tl) => labelForName(tl.name, "Team Leader", ambiguousNames)} />
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className={labelClass}>Merge this one into it</label>
                  <select name="loserTeamLeaderId" required defaultValue="" className={inputClass}>
                    <option value="" disabled>
                      Select
                    </option>
                    <TeamLeaderOptions teamLeaders={teamLeaders} includeFormer labelFor={(tl) => labelForName(tl.name, "Team Leader", ambiguousNames)} />
                  </select>
                </div>
                <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white">
                  Merge Team Leaders
                </button>
              </form>
            ) : null}
            {supervisors.length > 1 ? (
              <form action={mergeSupervisorsAction} className="flex flex-wrap items-end gap-3 border-t border-border/60 pt-4">
                <div className="flex flex-col gap-1">
                  <label className={labelClass}>Keep this Supervisor</label>
                  <select name="winnerSupervisorId" required defaultValue="" className={inputClass}>
                    <option value="" disabled>
                      Select
                    </option>
                    {supervisors.map((s) => (
                      <option key={s.id} value={s.id}>
                        {labelForName(s.name, "Supervisor", ambiguousNames)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className={labelClass}>Merge this one into it</label>
                  <select name="loserSupervisorId" required defaultValue="" className={inputClass}>
                    <option value="" disabled>
                      Select
                    </option>
                    {supervisors.map((s) => (
                      <option key={s.id} value={s.id}>
                        {labelForName(s.name, "Supervisor", ambiguousNames)}
                      </option>
                    ))}
                  </select>
                </div>
                <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white">
                  Merge Supervisors
                </button>
              </form>
            ) : null}
            </div>
          </AdminDisclosure>
        ) : null}
        </div>

        {isAdmin ? (
          <RosterHierarchyTree
            teamLeaders={teamLeaders.map((tl) => ({
              id: tl.id,
              name: tl.name,
              email: tl.email,
              supervisorId: tl.supervisorId,
              directHodId: tl.directHodId,
              employeeCode: tl.employeeCode,
              loginUserId: loginByTeamLeader.get(tl.id) ?? null,
              kind: tl.kind,
              assignmentCount: (assignmentsByTeamLeader.get(tl.id) ?? []).length,
              activeAssignmentCount: (assignmentsByTeamLeader.get(tl.id) ?? []).filter((assignment) => assignment.active).length,
              inactiveAssignmentCount: (assignmentsByTeamLeader.get(tl.id) ?? []).filter((assignment) => !assignment.active).length,
              visiblePages: tl.visiblePages,
              canEditTargets: tl.canEditTargets,
            }))}
            supervisors={supervisors.map((s) => ({
              id: s.id,
              name: s.name,
              email: s.email,
              managerId: s.managerId,
              directHodId: s.directHodId,
              visiblePages: s.visiblePages,
              canEditTargets: s.canEditTargets,
            }))}
            managers={managers.map((m) => ({ id: m.id, name: m.name, hodId: m.hodId }))}
            hods={hods.map((h) => ({ id: h.id, name: h.name, directorId: h.directorId }))}
            directors={directors.map((d) => ({ id: d.id, name: d.name }))}
            entryOptions={entryOptions}
            openNewTeamLeader={add === "team-leader"}
            renamingTeamLeaderId={rename}
            expandTeamLeaderId={expand}
            renamingSupervisorId={renameSupervisor}
            renamingHodId={renameHod}
            renamingDirectorId={renameDirector}
            inputClass={inputClass}
            labelClass={labelClass}
          />
        ) : null}

        <AdminDisclosure
          title="Shared reps"
          badge={linkedCodes.size > 0 ? <AdminBadge tone="good">{linkedCodes.size} shared</AdminBadge> : null}
          description="Link two Team Leaders who share sales reps, and pick the reps they share."
        >
          <p className="mb-4 text-[13px] text-muted">
            A rep shows under their own Team Leader only. Tick them here and both Team Leaders see them in Timestamps,
            JP Adherence, Rep Performance and their own login. Principal and location filters still apply, and their
            assignments and targets don&apos;t change.
          </p>
          <SharedRepsPanel
            teamLeaders={teamLeaders.map((tl) => ({ id: tl.id, name: tl.name, kind: tl.kind }))}
            reps={sharedRepCandidates}
            links={sharedLinks}
            saveAction={saveSharedRepsAction}
            inputClass={inputClass}
            labelClass={labelClass}
          />
        </AdminDisclosure>

        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        <AdminDisclosure
          title="Relief / Holding Fort"
          badge={activeReliefCount > 0 ? <AdminBadge tone="good">{activeReliefCount} active</AdminBadge> : null}
          description="Temporary peer-to-peer cover for a Team Leader on leave."
          defaultOpen={activeReliefCount > 0}
        >
          <p className="text-[13px] text-muted">
            Grant one Team Leader temporary access to another&apos;s own scope — principals, reps, coverage —
            while relieving or holding fort for them (e.g. annual leave). This is peer-to-peer, separate from
            the permanent &quot;Reports to&quot; reporting line above. Access takes effect immediately and clears
            automatically once ended or an optional end date passes.
          </p>
          <form action={createReliefAction} className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Covering (e.g. Benson)</label>
              <select name="coveringTeamLeaderId" required defaultValue="" className={inputClass}>
                <option value="" disabled>
                  Select
                </option>
                <TeamLeaderOptions teamLeaders={teamLeaders} />
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Covered (e.g. Calvince)</label>
              <select name="coveredTeamLeaderId" required defaultValue="" className={inputClass}>
                <option value="" disabled>
                  Select
                </option>
                <TeamLeaderOptions teamLeaders={teamLeaders} />
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Start date (optional — default now)</label>
              <input name="startDate" type="date" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>End date (optional — indefinite)</label>
              <input name="endDate" type="date" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <label className={labelClass}>Notes (optional)</label>
              <input name="notes" placeholder="e.g. Calvince on annual leave" className={inputClass} />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
              >
                Start relief
              </button>
            </div>
          </form>

          <div className="mt-5 flex flex-col gap-2">
            {reliefs.map((r) => {
              const isActive = !r.revokedAt && r.startDate <= now && (!r.endDate || r.endDate >= now);
              return (
                <div key={r.id} className={`flex items-center justify-between gap-3 flex-wrap rounded-xl bg-background-elevated px-4 py-2.5 ${isActive ? "" : "opacity-50"}`}>
                  <span className="text-sm font-medium text-foreground">
                    {teamLeaderNameById.get(r.coveringTeamLeaderId) ?? "—"} covers {teamLeaderNameById.get(r.coveredTeamLeaderId) ?? "—"}
                    <span className="ml-2 text-[13px] text-muted">
                      {r.startDate.toISOString().slice(0, 10)}
                      {r.endDate ? ` – ${r.endDate.toISOString().slice(0, 10)}` : " – indefinite"}
                      {r.notes ? ` · ${r.notes}` : ""}
                    </span>
                    <span className={`ml-2 text-[13px] ${isActive ? "text-accent-green" : "text-accent-red"}`}>
                      {r.revokedAt ? "Ended" : isActive ? "Active" : r.startDate > now ? "Scheduled" : "Expired"}
                    </span>
                  </span>
                  <div className="flex items-center gap-3 flex-wrap">
                    {isActive ? (
                      <form action={endReliefAction} className="inline">
                        <input type="hidden" name="reliefId" value={r.id} />
                        <button type="submit" className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-amber hover:bg-accent-amber-soft transition-colors duration-300">
                          End now
                        </button>
                      </form>
                    ) : null}
                    <form action={deleteReliefAction} className="inline">
                      <input type="hidden" name="reliefId" value={r.id} />
                      <button type="submit" className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft transition-colors duration-300">
                        Remove
                      </button>
                    </form>
                  </div>
                </div>
              );
            })}
            {reliefs.length === 0 ? <p className="text-sm text-muted">No relief assignments yet.</p> : null}
          </div>
        </AdminDisclosure>

        <AdminDisclosure title="Assign a Principal to a Team Leader" description="Grant a Team Leader visibility of every recognized rep on a Principal.">
          <p className="text-[13px] text-muted">
            The normal way to give a Team Leader (or, once they have reps here, their Supervisor) visibility into a whole
            Principal — this is what actually grants dashboard access, unlike &quot;Team Leader (ranking)&quot; on{" "}
            <Link href="/admin/principals" className="text-primary-blue hover:underline">
              Principals
            </Link>
            , which only credits MTD revenue for TL Ranking. Creates one visibility assignment for every rep currently
            recognized under this Principal (Employee Roster Contribution sheet). Re-run it after new reps are
            onboarded onto a Principal a Team Leader already owns — already-visible reps are skipped, hidden ones are
            reactivated.
          </p>
          <form action={assignPrincipalToTeamLeaderAction} className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Team Leader</label>
              <select name="teamLeaderId" required defaultValue="" className={inputClass}>
                <option value="" disabled>
                  Select
                </option>
                <TeamLeaderOptions teamLeaders={teamLeaders} />
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Principal</label>
              <select name="principal" defaultValue="" className={inputClass}>
                <option value="">— choose existing —</option>
                {knownPrincipals.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Or a new Principal</label>
              <input name="newPrincipal" placeholder="Bic-Nairobi" className={inputClass} />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
              >
                Assign every recognized rep &amp; make visible
              </button>
            </div>
          </form>
        </AdminDisclosure>

        <AdminDisclosure
          title="Assign a rep to a Team Leader × Principal"
          description="One-off: a single rep on a single Principal."
          defaultOpen={Boolean(lastTeamLeaderId)}
        >
          <p className="text-[13px] text-muted">
            For one-off additions — a single rep on a single Principal. Saving creates an active visibility assignment
            immediately. A rep can be shared across multiple Team Leaders and principals; each Team Leader has their
            own visibility assignment.
          </p>
          <form action={createAssignmentAction} className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Team Leader</label>
              <select name="teamLeaderId" required defaultValue={lastTeamLeaderId ?? ""} className={inputClass}>
                <option value="" disabled>
                  Select
                </option>
                <TeamLeaderOptions teamLeaders={teamLeaders} />
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Employee code</label>
              <input name="employeeCode" required list="known-reps-codes" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Employee name</label>
              <input name="employeeName" list="known-reps-names" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Principal</label>
              <select name="principal" defaultValue={lastPrincipal ?? ""} className={inputClass}>
                <option value="">— choose existing —</option>
                {knownPrincipals.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Or a new Principal</label>
              <input name="newPrincipal" placeholder="Bic-Nairobi" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Channel</label>
              <input name="channel" placeholder="KA" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Contribution % (optional)</label>
              <input name="contributionPct" type="number" min="0" max="100" step="0.01" placeholder="e.g. 30.5" className={inputClass} />
            </div>
            <div className="flex flex-col gap-2">
              <label className={labelClass}>Sales role</label>
              <select name="salesRole" defaultValue="PRIMARY" className={inputClass}>
                <option value="PRIMARY">Primary</option>
                <option value="SECONDARY">Secondary</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
              >
                Assign &amp; make visible
              </button>
            </div>
          </form>
          <p className="mt-2 text-[13px] text-muted">
            Contribution % is the admin-declared share of this rep&apos;s Team Leader&apos;s Weekly Target — leave blank to keep using the
            computed share (each rep&apos;s actual trailing-revenue share) until you&apos;re ready to declare one. Declared %s should sum to
            100% across a Principal&apos;s active reps. Saving an existing inactive assignment reactivates it; globally inactive Employee Roster reps must be activated there first.
          </p>

          <datalist id="known-reps-codes">
            {knownReps.map((r) => (
              <option key={r.employeeCode} value={r.employeeCode}>
                {r.employeeName}
              </option>
            ))}
          </datalist>
          <datalist id="known-reps-names">
            {knownReps.map((r) => (
              <option key={r.employeeCode} value={r.employeeName} />
            ))}
          </datalist>
        </AdminDisclosure>
        </div>

        {targetsPanelData ? <RosterTargetsPanel data={targetsPanelData} inputClass={inputClass} /> : null}

        <RosterAssignmentsCascade
          assignments={assignments.map((a) => ({
            id: a.id,
            teamLeaderId: a.teamLeaderId,
            employeeCode: a.employeeCode,
            employeeName: a.employeeName,
            principal: a.principal,
            channel: a.channel,
            contributionPct: a.contributionPct,
            salesRole: a.salesRole,
            active: a.active,
          }))}
          teamLeaders={teamLeaders.map((tl) => ({ id: tl.id, name: tl.name, supervisorId: tl.supervisorId }))}
          supervisors={supervisors.map((s) => ({ id: s.id, name: s.name, label: labelForName(s.name, "Supervisor", ambiguousNames) }))}
          knownPrincipals={knownPrincipals}
          employeeIdentities={employeeIdentities.map((e) => ({ ...e, contributionPrincipals: e.contributions.map((c) => c.principal) }))}
          repContributions={repContributions}
          initialTeamLeaderId={filterTeamLeader ?? ""}
          initialPrincipal={filterPrincipal ?? ""}
          initialEmployeeSearch={filterEmployee ?? ""}
          editingId={edit}
          inputClass={inputClass}
          labelClass={labelClass}
        />
    </AdminPage>
  );
}
