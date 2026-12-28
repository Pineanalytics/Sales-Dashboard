"use server";

import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { parseRosterCsv, RosterParseError, upsertRosterRows } from "@/lib/rosterImport";
import { assignPrincipalRepsToTeamLeader, recomputeRosterDerived } from "@/lib/rosterAssignment";
import { parseSalesLeadershipCsv, SalesLeadershipParseError, upsertSalesLeadership } from "@/lib/salesLeadershipImport";
import { mergeTeamLeaders, mergeSupervisors } from "@/lib/rosterMerge";
import { resolveScopeForSession, type TeamLeaderScope } from "@/lib/teamLeaderScope";
import { isPageKey } from "@/lib/pageAccess";
import { isEmail, ownSalesPrincipals, parseReportsTo, parseSupervisorLine, type ReportingLine } from "@/lib/teamLeaderEntry";
import { normalizeTeamLeaderKind } from "@/lib/teamLeaderKind";
import { sharedPair } from "@/lib/sharedReps";
import type { TeamLeaderAssignment } from "@prisma/client";

async function requireAdmin() {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") {
    redirect("/");
  }
  return session.user;
}

/** A SUPERVISOR gets the same CRUD breadth ADMIN has on this page, restricted to
 *  their own Sales Supervisor group (scope.teamLeaderIds) — every mutating action
 *  below checks the target row's teamLeaderId against this list. scope is null for
 *  an unrestricted ADMIN. Entity-level actions (creating/renaming/deleting a Team
 *  Leader/Supervisor itself, not their rep assignments) stay requireAdmin()-only. */
async function requireAdminOrSupervisor(): Promise<{ user: Awaited<ReturnType<typeof requireAdmin>>; scope: TeamLeaderScope | null }> {
  const session = await auth();
  if (!session?.user || (session.user.role !== "ADMIN" && session.user.role !== "SUPERVISOR")) {
    redirect("/");
  }
  const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
  return { user: session.user, scope };
}

function assertOwnsTeamLeader(scope: TeamLeaderScope | null, teamLeaderId: string, redirectSuffix = "") {
  if (scope && !scope.teamLeaderIds.includes(teamLeaderId)) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("You can only edit your own Sales Supervisor group's reps.") + redirectSuffix);
  }
}

function str(formData: FormData, name: string): string {
  return String(formData.get(name) || "").trim();
}

function pct(formData: FormData, name: string): number | null {
  const raw = String(formData.get(name) || "").trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n / 100 : null; // form takes a whole-number percent, stored as a fraction
}

// A plain client useState for "which Team Leader row is expanded" does not survive this
// page's redirect-after-save (verified directly — see TeamLeaderRosterPanel.tsx's own
// comment on forceOpenId). Every action below that edits one existing Team Leader's row
// echoes that Team Leader's id back via ?expand=, which TeamLeaderRosterPanel uses to
// re-open exactly that row, mirroring Manage Users' identical fix.
function expandSuffix(teamLeaderId?: string): string {
  return teamLeaderId ? `&expand=${encodeURIComponent(teamLeaderId)}` : "";
}

// Carries the active hierarchy and roster filters through an edit/deactivate/delete round-trip,
// so acting on a row never drops the administrator back into the full assignment list.
function filterSuffix(formData: FormData): string {
  const filters = [
    "filterTeamLeader",
    "filterPrincipal",
    "filterSupervisor",
    "filterManager",
    "filterEmployee",
  ] as const;
  let suffix = "";
  for (const filter of filters) {
    const value = str(formData, filter);
    if (value) suffix += `&${filter}=${encodeURIComponent(value)}`;
  }
  return suffix;
}

// Roster edits (create/update/deactivate) recompute Contribution-by-Rep and Daily Projection
// immediately, rather than waiting for the next JP Adherence sync — an admin changing a declared
// Contribution % or deactivating a rep should see it reflected right away. Same work as
// lib/rosterAssignment.ts's recomputeRosterDerived, kept as a thin local alias since every other
// action on this page already calls it by this name.
const recomputeDerived = recomputeRosterDerived;

const ASSIGNMENT_AUDITED_FIELDS = ["channel", "contributionPct", "active", "salesRole"] as const;

async function logAssignmentAudit(
  userEmail: string,
  action: "CREATE" | "UPDATE" | "DEACTIVATE" | "REACTIVATE" | "DELETE",
  assignment: Pick<TeamLeaderAssignment, "teamLeaderId" | "principal" | "employeeCode">,
  before: Partial<Record<(typeof ASSIGNMENT_AUDITED_FIELDS)[number], string | number | boolean | null>>,
  after: Partial<Record<(typeof ASSIGNMENT_AUDITED_FIELDS)[number], string | number | boolean | null>>
) {
  const changes: Record<string, { old: string | number | boolean | null; new: string | number | boolean | null }> = {};
  for (const field of ASSIGNMENT_AUDITED_FIELDS) {
    const oldVal = before[field] ?? null;
    const newVal = after[field] ?? null;
    if (oldVal !== newVal) changes[field] = { old: oldVal, new: newVal };
  }
  if (Object.keys(changes).length === 0 && action === "UPDATE") return;

  await prisma.teamLeaderAssignmentAuditLog.create({
    data: {
      userEmail,
      action,
      teamLeaderId: assignment.teamLeaderId,
      principal: assignment.principal,
      employeeCode: assignment.employeeCode,
      changes,
    },
  });
}

/** Checks a Team Leader entry's links before saving: the Supervisor or Head of Sales exists, the Employee Roster profile exists, and the
 *  login is not already another Team Leader's. Returns an error message, or null when everything resolves. */
async function checkTeamLeaderLinks(input: { teamLeaderId?: string; line?: ReportingLine | null; employeeCode?: string | null; userId?: string | null }): Promise<string | null> {
  if (input.line === null) return "Choose who this Team Leader reports to from the list.";
  if (input.line?.supervisorId && !(await prisma.supervisor.findUnique({ where: { id: input.line.supervisorId }, select: { id: true } }))) {
    return "That Sales Supervisor no longer exists.";
  }
  if (input.line?.directHodId && !(await prisma.hod.findUnique({ where: { id: input.line.directHodId }, select: { id: true } }))) {
    return "That Head of Sales no longer exists.";
  }
  if (input.employeeCode && !(await prisma.employeeMaster.findUnique({ where: { employeeCode: input.employeeCode }, select: { id: true } }))) {
    return `Employee code "${input.employeeCode}" is not on the Employee Roster.`;
  }
  if (input.userId) {
    const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { teamLeaderId: true, email: true } });
    if (!user) return "That login no longer exists.";
    // A link to an entry that has since been removed does not count.
    const linkedElsewhere = user.teamLeaderId && user.teamLeaderId !== input.teamLeaderId && (await prisma.teamLeader.findUnique({ where: { id: user.teamLeaderId }, select: { id: true } }));
    if (linkedElsewhere) return `${user.email} is already linked to another Team Leader.`;
  }
  return null;
}

/** Links a login to a Team Leader (User.teamLeaderId, one login per Team Leader): unlinks whoever held it, then links the chosen login.
 *  An empty choice only unlinks. */
async function linkTeamLeaderLogin(teamLeaderId: string, userId: string | null) {
  await prisma.$transaction([
    prisma.user.updateMany({ where: { teamLeaderId, ...(userId ? { id: { not: userId } } : {}) }, data: { teamLeaderId: null } }),
    ...(userId ? [prisma.user.update({ where: { id: userId }, data: { teamLeaderId } })] : []),
  ]);
}

/** A login linked to a Team Leader only scopes the dashboard to that Team Leader when its role is TEAM_LEADER. With `makeTeamLeader`
 *  the login is switched to that role (their report access is kept as it is); otherwise the message says the role still needs changing. */
async function applyLoginRole(userId: string | null, makeTeamLeader: boolean): Promise<string> {
  if (!userId) return "";
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, email: true } });
  if (!user || user.role === "TEAM_LEADER") return "";
  if (makeTeamLeader) {
    await prisma.user.update({ where: { id: userId }, data: { role: "TEAM_LEADER", supervisorId: null } });
    return ` ${user.email} now has the Team Leader role (was ${user.role}).`;
  }
  return ` ${user.email} is a ${user.role} login: tick "Give this login the Team Leader view" (or change the role on Users & access) for their own scoped view.`;
}

/** Keeps every rep assignment of a roster entry tagged with the entry's Supervisor (TeamLeaderAssignment.supervisorId): that tag is
 *  what a Sales Supervisor's login is scoped by, so without it a Supervisor cannot see the reps of an entry moved under them. An
 *  entry reporting straight to a Head of Sales has no Supervisor (Heads of Sales see the whole company). */
async function syncAssignmentSupervisor(teamLeaderId: string) {
  const teamLeader = await prisma.teamLeader.findUnique({ where: { id: teamLeaderId }, select: { supervisorId: true } });
  if (!teamLeader) return;
  await prisma.teamLeaderAssignment.updateMany({ where: { teamLeaderId }, data: { supervisorId: teamLeader.supervisorId } });
}

/** Puts a rep's own sales on a roster entry (the entry represents themselves, e.g. a key-accounts rep): an active assignment of their
 *  employee code under each of their principals. Returns what was done, for the success message. */
async function assignOwnSales(teamLeaderId: string, employeeCode: string, userEmail: string): Promise<string> {
  const employee = await prisma.employeeMaster.findUnique({
    where: { employeeCode },
    select: { pineName: true, sapName: true, salesRole: true, active: true, absolutePrincipal: true, contributions: { select: { principal: true } } },
  });
  if (!employee) return ` ${employeeCode} is not on the Employee Roster, so no sales were assigned.`;
  if (!employee.active) return ` ${employee.pineName} is inactive on the Employee Roster, so no sales were assigned.`;
  const principals = ownSalesPrincipals(employee);
  if (principals.length === 0) return ` ${employee.pineName} has no principal on the Employee Roster, so no sales were assigned.`;
  const teamLeader = await prisma.teamLeader.findUnique({ where: { id: teamLeaderId }, select: { supervisorId: true } });
  const salesRole = employee.salesRole === "Secondary Sales" ? "SECONDARY" : "PRIMARY";
  for (const principal of principals) {
    const key = { teamLeaderId_employeeCode_principal: { teamLeaderId, employeeCode, principal } };
    const existing = await prisma.teamLeaderAssignment.findUnique({ where: key });
    await prisma.teamLeaderAssignment.upsert({
      where: key,
      create: { teamLeaderId, employeeCode, employeeName: employee.pineName, sapName: employee.sapName, principal, active: true, salesRole, supervisorId: teamLeader?.supervisorId ?? null },
      update: { active: true, employeeName: employee.pineName, sapName: employee.sapName, salesRole, supervisorId: teamLeader?.supervisorId ?? null },
    });
    await logAssignmentAudit(
      userEmail,
      existing ? "REACTIVATE" : "CREATE",
      { teamLeaderId, principal, employeeCode },
      { channel: existing?.channel ?? null, contributionPct: existing?.contributionPct ?? null, active: existing?.active ?? false, salesRole: existing?.salesRole ?? "PRIMARY" },
      { channel: existing?.channel ?? null, contributionPct: existing?.contributionPct ?? null, active: true, salesRole }
    );
  }
  await recomputeDerived();
  return ` ${employee.pineName}'s own sales are on this entry for ${principals.join(", ")}.`;
}

/** The Team Leader roster entry: name, email, who they report to (a Sales Supervisor, or a Head of Sales directly), their Employee
 *  Roster profile and their login. Only the name is required. */
export async function createTeamLeaderAction(formData: FormData) {
  await requireAdmin();
  const name = str(formData, "name");
  const email = str(formData, "email").toLowerCase() || null;
  const line = parseReportsTo(str(formData, "reportsTo"));
  const employeeCode = str(formData, "employeeCode") || null;
  const userId = str(formData, "userId") || null;
  const kind = normalizeTeamLeaderKind(str(formData, "kind"));
  const ownSales = formData.get("assignOwnSales") === "on";
  const makeTeamLeaderLogin = formData.get("makeTeamLeaderLogin") === "on";
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader name is required."));
  }
  if (ownSales && !employeeCode) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose their Employee Roster profile to put their own sales on the entry."));
  }
  if (email && !isEmail(email)) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(`"${email}" is not an email address.`));
  }
  const problem = await checkTeamLeaderLinks({ line, employeeCode, userId });
  if (problem) redirect("/admin/team-leaders?error=" + encodeURIComponent(problem));

  let created: { id: string } | null = null;
  let message: string | null = null;
  try {
    created = await prisma.teamLeader.create({
      data: { name, email, kind, supervisorId: line!.supervisorId, directHodId: line!.directHodId, employeeCode },
      select: { id: true },
    });
    if (userId) await linkTeamLeaderLogin(created.id, userId);
  } catch (err: unknown) {
    const target = typeof err === "object" && err !== null && "meta" in err ? JSON.stringify((err as { meta?: unknown }).meta ?? "") : "";
    message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? target.includes("email")
          ? `Another Team Leader already uses ${email}.`
          : `A Team Leader named "${name}" already exists.`
        : "Failed to add the Team Leader.";
  }
  if (message || !created) redirect("/admin/team-leaders?error=" + encodeURIComponent(message ?? "Failed to add the Team Leader."));

  const user = await requireAdmin();
  const salesNote = ownSales && employeeCode ? await assignOwnSales(created.id, employeeCode, user.email ?? "admin") : "";
  const note = await applyLoginRole(userId, makeTeamLeaderLogin);
  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Added "${name}".${salesNote}${note}`) + expandSuffix(created.id));
}

/** Who a Team Leader reports to: a Sales Supervisor, or a Head of Sales directly (the direct assignment). Setting one clears the other. */
export async function updateTeamLeaderReportingLineAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const line = parseReportsTo(str(formData, "reportsTo"));
  const problem = await checkTeamLeaderLinks({ teamLeaderId: id, line });
  if (problem) redirect("/admin/team-leaders?error=" + encodeURIComponent(problem) + expandSuffix(id));
  let failed = false;
  try {
    await prisma.teamLeader.update({ where: { id }, data: { supervisorId: line!.supervisorId, directHodId: line!.directHodId } });
    await syncAssignmentSupervisor(id);
  } catch {
    failed = true;
  }
  if (failed) redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the reporting line.") + expandSuffix(id));
  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated.") + expandSuffix(id));
}

/** The Team Leader's profiles: their Employee Roster row and their dashboard login. */
export async function updateTeamLeaderProfileAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const employeeCode = str(formData, "employeeCode") || null;
  const userId = str(formData, "userId") || null;
  const makeTeamLeaderLogin = formData.get("makeTeamLeaderLogin") === "on";
  const problem = await checkTeamLeaderLinks({ teamLeaderId: id, employeeCode, userId });
  if (problem) redirect("/admin/team-leaders?error=" + encodeURIComponent(problem) + expandSuffix(id));
  let failed = false;
  try {
    await prisma.teamLeader.update({ where: { id }, data: { employeeCode } });
    await linkTeamLeaderLogin(id, userId);
  } catch {
    failed = true;
  }
  if (failed) redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Team Leader's profiles.") + expandSuffix(id));
  const note = await applyLoginRole(userId, makeTeamLeaderLogin);
  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Profiles updated.${note}`) + expandSuffix(id));
}

/** What a roster entry is: a Team Leader, a key-accounts rep who represents themselves, a Supervisor's direct team, or former. */
export async function updateTeamLeaderKindAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const kind = normalizeTeamLeaderKind(str(formData, "kind"));
  let failed = false;
  try {
    await prisma.teamLeader.update({ where: { id }, data: { kind } });
  } catch {
    failed = true;
  }
  if (failed) redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to change the entry type.") + expandSuffix(id));
  redirect("/admin/team-leaders?success=" + encodeURIComponent("Entry type updated.") + expandSuffix(id));
}

/** Puts the entry's own rep sales on it (the Employee Roster profile's principals), for an entry that represents themselves. */
export async function assignOwnSalesAction(formData: FormData) {
  const user = await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const teamLeader = await prisma.teamLeader.findUnique({ where: { id }, select: { employeeCode: true } });
  if (!teamLeader?.employeeCode) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Set their Employee Roster profile first.") + expandSuffix(id));
  }
  const message = await assignOwnSales(id, teamLeader.employeeCode, user.email ?? "admin");
  redirect("/admin/team-leaders?success=" + encodeURIComponent(message.trim()) + expandSuffix(id));
}

export async function renameTeamLeaderAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader name is required.") + expandSuffix(id));
  }

  try {
    await prisma.teamLeader.update({ where: { id }, data: { name } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Team Leader named "${name}" already exists.`
        : "Failed to rename the Team Leader.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message) + expandSuffix(id));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Team Leader renamed.") + expandSuffix(id));
}

export async function deleteTeamLeaderAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");

  const teamLeader = await prisma.teamLeader.findUnique({ where: { id } });
  if (!teamLeader) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader not found."));
  }

  // Cascade the fact-table rows too — an orphaned assignment pointing at a deleted
  // Team Leader would silently disappear from every Weekly Target grid anyway, so
  // there's nothing useful to keep. WeeklyTarget/DailyTarget history for this
  // teamLeaderId is left as-is (an audit/history record, not a live grid row).
  await prisma.teamLeaderAssignment.deleteMany({ where: { teamLeaderId: id } });
  // Its login stays, unlinked, rather than pointing at an entry that no longer exists.
  await prisma.user.updateMany({ where: { teamLeaderId: id }, data: { teamLeaderId: null } });
  await prisma.teamLeader.delete({ where: { id } });

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Removed Team Leader "${teamLeader.name}" and their assignments.`));
}

/** Collapses two Team Leader rows that represent the same real person — a
 *  repeat spelling variant from a CSV import (e.g. "Eve" / "Eve Theuri") —
 *  into one, via lib/rosterMerge.ts's mergeTeamLeaders. Admin-only, like
 *  every other entity-level action on this page. A genuine conflict (both
 *  sides have a real, different fact for the same rep/period/week, or both
 *  have their own login) is reported back rather than guessed at — the
 *  merge finishes everything it safely can and leaves the loser row in
 *  place until the admin resolves the conflict and runs it again. */
export async function mergeTeamLeadersAction(formData: FormData) {
  await requireAdmin();
  const winnerId = str(formData, "winnerTeamLeaderId");
  const loserId = str(formData, "loserTeamLeaderId");
  if (!winnerId || !loserId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose both the Team Leader to keep and the one to merge into it."));
  }

  let result;
  try {
    result = await mergeTeamLeaders(winnerId, loserId);
  } catch (err) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(err instanceof Error ? err.message : "Failed to merge Team Leaders."));
  }
  await recomputeRosterDerived();

  const moved = Object.entries(result.reassigned)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${count} ${key.replace(/([A-Z])/g, " $1").toLowerCase()}`)
    .join(", ");
  const message = result.loserDeleted
    ? `Merged "${result.loserName}" into "${result.winnerName}"${moved ? ` (moved ${moved})` : ""}.`
    : `Moved ${moved || "nothing"} from "${result.loserName}" into "${result.winnerName}", but couldn't finish — ${result.conflicts.length} conflict(s) left "${result.loserName}" in place. Resolve them, then merge again.`;
  const conflictSuffix = result.conflicts.length > 0 ? ` ${result.conflicts.join(" ")}` : "";
  redirect(`/admin/team-leaders?${result.conflicts.length > 0 ? "error" : "success"}=${encodeURIComponent(message + conflictSuffix)}`);
}

/** Sets which Supervisor a Team Leader reports to — TeamLeader.supervisorId, the
 *  reporting line lib/tlRanking.ts's buildSupervisorRanking resolves the TL
 *  Ranking Supervisor rollup from. Replaced resolving this from
 *  TeamLeaderAssignment rows (rep-level, confirmed unreliable when a Team
 *  Leader's own active rows disagreed on managerId/supervisorId). Empty value
 *  clears it (surfaces as "needs a Supervisor" in TL Ranking, not guessed at). */
export async function updateTeamLeaderSupervisorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const supervisorId = str(formData, "supervisorId") || null;

  try {
    // A Supervisor replaces any direct line to a Head of Sales.
    await prisma.teamLeader.update({ where: { id }, data: supervisorId ? { supervisorId, directHodId: null } : { supervisorId } });
    await syncAssignmentSupervisor(id);
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Team Leader's Supervisor.") + expandSuffix(id));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated.") + expandSuffix(id));
}

/** Admin-only override of which report pages this Team Leader's own User sees
 *  (TeamLeader.visiblePages), replacing their allowedPages while non-empty.
 *  An empty submission (no checkboxes ticked) clears the override, falling
 *  back to that person's own allowedPages. */
export async function updateTeamLeaderVisiblePagesAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const pages = formData.getAll("pages").map(String).filter(isPageKey);

  try {
    await prisma.teamLeader.update({ where: { id }, data: { visiblePages: pages } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update visible pages.") + expandSuffix(id));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Visible pages updated.") + expandSuffix(id));
}

/** Same override mechanism as updateTeamLeaderVisiblePagesAction, one tier up
 *  (Supervisor.visiblePages). */
export async function updateSupervisorVisiblePagesAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const pages = formData.getAll("pages").map(String).filter(isPageKey);

  try {
    await prisma.supervisor.update({ where: { id }, data: { visiblePages: pages } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update visible pages."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Visible pages updated."));
}

/** Admin-only grant letting this Team Leader edit the shared, principal-level
 *  Monthly Target (normally ADMIN-only — see targets-overview/actions.ts's
 *  updateTargetValueAction). Off by default; toggled per person as needed,
 *  not as a role-wide policy change. */
export async function updateTeamLeaderCanEditTargetsAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const canEditTargets = formData.get("canEditTargets") === "on";

  try {
    await prisma.teamLeader.update({ where: { id }, data: { canEditTargets } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update Monthly Target permission.") + expandSuffix(id));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Monthly Target permission updated.") + expandSuffix(id));
}

/** Same grant as updateTeamLeaderCanEditTargetsAction, one tier up
 *  (Supervisor.canEditTargets). */
export async function updateSupervisorCanEditTargetsAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const canEditTargets = formData.get("canEditTargets") === "on";

  try {
    await prisma.supervisor.update({ where: { id }, data: { canEditTargets } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update Monthly Target permission."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Monthly Target permission updated."));
}

/** Sets TeamLeader.email — the identifier /admin/users matches against
 *  registered logins to auto-suggest and label the right User link (see
 *  that model's own schema comment). Blank clears it. */
export async function updateTeamLeaderEmailAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "teamLeaderId");
  const email = str(formData, "email").toLowerCase() || null;

  try {
    await prisma.teamLeader.update({ where: { id }, data: { email } });
  } catch (err: unknown) {
    const code = typeof err === "object" && err !== null && "code" in err ? (err as { code?: string }).code : undefined;
    redirect(
      "/admin/team-leaders?error=" +
        encodeURIComponent(code === "P2002" ? "That email is already linked to a different Team Leader." : "Failed to update the email.") +
        expandSuffix(id)
    );
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Email updated.") + expandSuffix(id));
}

/** Same mechanism as updateTeamLeaderEmailAction, one tier up
 *  (Supervisor.email). */
export async function updateSupervisorEmailAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const email = str(formData, "email").toLowerCase() || null;

  try {
    await prisma.supervisor.update({ where: { id }, data: { email } });
  } catch (err: unknown) {
    const code = typeof err === "object" && err !== null && "code" in err ? (err as { code?: string }).code : undefined;
    redirect(
      "/admin/team-leaders?error=" +
        encodeURIComponent(code === "P2002" ? "That email is already linked to a different Sales Supervisor." : "Failed to update the email.")
    );
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Email updated."));
}

/** Sets which Manager a Supervisor reports to — Supervisor.managerId, same role
 *  one tier up as TeamLeader.supervisorId above. Setting a real Manager clears
 *  directHodId — a Supervisor reports through exactly one path at a time (see
 *  updateSupervisorDirectHodAction below and the Supervisor model's comment). */
export async function updateSupervisorManagerAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const managerId = str(formData, "managerId") || null;

  try {
    await prisma.supervisor.update({ where: { id }, data: { managerId, ...(managerId ? { directHodId: null } : {}) } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Supervisor's Manager."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated."));
}

/** "Direct assignment" — lets a Supervisor report straight to a Head of Sales,
 *  bypassing Manager entirely (e.g. a Supervisor whose group has no Manager
 *  tier at all). Setting a real Head of Sales here clears managerId, the same
 *  mutual-exclusivity updateSupervisorManagerAction enforces the other way. */
export async function updateSupervisorDirectHodAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const directHodId = str(formData, "directHodId") || null;

  try {
    await prisma.supervisor.update({ where: { id }, data: { directHodId, ...(directHodId ? { managerId: null } : {}) } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Supervisor's Head of Sales."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated."));
}

// Sales Supervisor entity CRUD — mirrors createTeamLeaderAction/
// renameTeamLeaderAction/deleteTeamLeaderAction exactly, one tier up.
// Previously a Supervisor only ever came into existence via a V18 Roster CSV
// upload (upsertRosterRows' find-or-create-by-name); this is the direct
// admin-only equivalent for when there's no CSV to hand, e.g. standing up a
// brand-new Supervisor before any rep roster names them.
export async function createSupervisorAction(formData: FormData) {
  await requireAdmin();
  const name = str(formData, "name");
  const line = parseSupervisorLine(str(formData, "reportsTo"));
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Supervisor name is required."));
  }
  if (!line) redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose who this Supervisor reports to from the list."));

  try {
    await prisma.supervisor.create({ data: { name, email: str(formData, "email").toLowerCase() || null, managerId: line.managerId, directHodId: line.directHodId } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Supervisor named "${name}" already exists.`
        : "Failed to add the Supervisor.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Added Supervisor "${name}".`));
}

export async function renameSupervisorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Supervisor name is required."));
  }

  try {
    await prisma.supervisor.update({ where: { id }, data: { name } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Supervisor named "${name}" already exists.`
        : "Failed to rename the Supervisor.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Supervisor renamed."));
}

export async function deleteSupervisorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "supervisorId");

  const supervisor = await prisma.supervisor.findUnique({ where: { id } });
  if (!supervisor) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Supervisor not found."));
  }

  // Same reject-deletes-that-orphan-history stance as deleteTeamLeaderAction,
  // one tier up: clear the reporting line on every Team Leader who pointed at
  // this Supervisor rather than leaving a dangling supervisorId, but keep
  // those Team Leaders and their own assignment history intact.
  await prisma.teamLeader.updateMany({ where: { supervisorId: id }, data: { supervisorId: null } });
  await prisma.teamLeaderAssignment.updateMany({ where: { supervisorId: id }, data: { supervisorId: null } });
  await prisma.supervisor.delete({ where: { id } });

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Removed Supervisor "${supervisor.name}". Their Team Leaders now need a new Supervisor.`));
}

/** Same merge as mergeTeamLeadersAction, one tier up — see
 *  lib/rosterMerge.ts's mergeSupervisors. */
export async function mergeSupervisorsAction(formData: FormData) {
  await requireAdmin();
  const winnerId = str(formData, "winnerSupervisorId");
  const loserId = str(formData, "loserSupervisorId");
  if (!winnerId || !loserId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose both the Supervisor to keep and the one to merge into it."));
  }

  let result;
  try {
    result = await mergeSupervisors(winnerId, loserId);
  } catch (err) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(err instanceof Error ? err.message : "Failed to merge Supervisors."));
  }
  await recomputeRosterDerived();

  const moved = Object.entries(result.reassigned)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${count} ${key.replace(/([A-Z])/g, " $1").toLowerCase()}`)
    .join(", ");
  const message = result.loserDeleted
    ? `Merged "${result.loserName}" into "${result.winnerName}"${moved ? ` (moved ${moved})` : ""}.`
    : `Moved ${moved || "nothing"} from "${result.loserName}" into "${result.winnerName}", but couldn't finish — ${result.conflicts.length} conflict(s) left "${result.loserName}" in place. Resolve them, then merge again.`;
  const conflictSuffix = result.conflicts.length > 0 ? ` ${result.conflicts.join(" ")}` : "";
  redirect(`/admin/team-leaders?${result.conflicts.length > 0 ? "error" : "success"}=${encodeURIComponent(message + conflictSuffix)}`);
}

// Head of Sales (org-entity) CRUD — one tier above Manager, same pattern as
// Supervisor above. Deliberately distinct from the HOD Role a User account can
// hold (Admin -> Users) — see prisma/schema.prisma's Hod model comment for why
// both can name the same real person without either implying the other.
/** A Manager (between Head of Sales and Sales Supervisor), with the Head of Sales they report to. */
export async function createManagerAction(formData: FormData) {
  await requireAdmin();
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Manager name is required."));
  }
  let message: string | null = null;
  try {
    await prisma.manager.create({ data: { name, hodId: str(formData, "hodId") || null } });
  } catch (err: unknown) {
    message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Manager named "${name}" already exists.`
        : "Failed to add the Manager.";
  }
  if (message) redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Added Manager "${name}".`));
}

export async function createHodAction(formData: FormData) {
  await requireAdmin();
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Head of Sales name is required."));
  }

  try {
    await prisma.hod.create({ data: { name, directorId: str(formData, "directorId") || null } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Head of Sales named "${name}" already exists.`
        : "Failed to add the Head of Sales.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Added Head of Sales "${name}".`));
}

export async function renameHodAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "hodId");
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Head of Sales name is required."));
  }

  try {
    await prisma.hod.update({ where: { id }, data: { name } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Head of Sales named "${name}" already exists.`
        : "Failed to rename the Head of Sales.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Head of Sales renamed."));
}

export async function deleteHodAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "hodId");

  const hod = await prisma.hod.findUnique({ where: { id } });
  if (!hod) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Head of Sales not found."));
  }

  await prisma.manager.updateMany({ where: { hodId: id }, data: { hodId: null } });
  await prisma.supervisor.updateMany({ where: { directHodId: id }, data: { directHodId: null } });
  await prisma.hod.delete({ where: { id } });

  redirect(
    "/admin/team-leaders?success=" +
      encodeURIComponent(`Removed Head of Sales "${hod.name}". Their Managers and directly-reporting Supervisors now need a new Head of Sales.`)
  );
}

/** Sets which Head of Sales a Manager reports to — Manager.hodId. */
export async function updateManagerHodAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "managerId");
  const hodId = str(formData, "hodId") || null;

  try {
    await prisma.manager.update({ where: { id }, data: { hodId } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Manager's Head of Sales."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated."));
}

// Director (org-entity) CRUD — one tier above Head of Sales, same pattern.
export async function createDirectorAction(formData: FormData) {
  await requireAdmin();
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Director name is required."));
  }

  try {
    await prisma.director.create({ data: { name } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Director named "${name}" already exists.`
        : "Failed to add the Director.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Added Director "${name}".`));
}

export async function renameDirectorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "directorId");
  const name = str(formData, "name");
  if (!name) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Director name is required."));
  }

  try {
    await prisma.director.update({ where: { id }, data: { name } });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? `A Director named "${name}" already exists.`
        : "Failed to rename the Director.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Director renamed."));
}

export async function deleteDirectorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "directorId");

  const director = await prisma.director.findUnique({ where: { id } });
  if (!director) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Director not found."));
  }

  await prisma.hod.updateMany({ where: { directorId: id }, data: { directorId: null } });
  await prisma.director.delete({ where: { id } });

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Removed Director "${director.name}". Their Heads of Sales now need a new Director.`));
}

/** Sets which Director a Head of Sales reports to — Hod.directorId. */
export async function updateHodDirectorAction(formData: FormData) {
  await requireAdmin();
  const id = str(formData, "hodId");
  const directorId = str(formData, "directorId") || null;

  try {
    await prisma.hod.update({ where: { id }, data: { directorId } });
  } catch {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Failed to update the Head of Sales' Director."));
  }

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Reporting line updated."));
}

/** Establishes/corrects the org chart from a Sales Leadership CSV — Principal
 *  x Sales Supervisor x Team Leader x Head of Sales, a different shape from
 *  the rep-roster CSV below (see lib/salesLeadershipImport.ts's header
 *  comment for the full semantics, including why a Principal shared by
 *  several Team Leaders in the file is left untouched at the rep level).
 *  Admin-only — this can create a brand-new Principal and touches the
 *  Head-of-Sales tier, unlike the rep-roster upload below. */
export async function uploadSalesLeadershipCsvAction(formData: FormData) {
  const user = await requireAdmin();

  const file = formData.get("file");
  if (!file || !(file instanceof File) || file.size === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Attach a Sales Leadership CSV file to upload."));
  }

  let rows;
  try {
    const buffer = Buffer.from(await (file as File).arrayBuffer());
    rows = parseSalesLeadershipCsv(buffer);
  } catch (err) {
    const message = err instanceof SalesLeadershipParseError ? err.message : "Failed to read the uploaded CSV file.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  const result = await upsertSalesLeadership(rows, user.email!);

  const totalAdded = result.assignments.reduce((sum, a) => sum + a.added, 0);
  const totalReactivated = result.assignments.reduce((sum, a) => sum + a.reactivated, 0);
  const parts = [
    `${result.hods} Head(s) of Sales`,
    `${result.supervisors} Supervisor(s)`,
    `${result.teamLeaders} Team Leader(s)`,
    result.principalsCreated > 0 ? `${result.principalsCreated} new Principal(s)` : null,
    `${totalAdded} rep assignment(s) added`,
    totalReactivated > 0 ? `${totalReactivated} reactivated` : null,
    result.multiTeamLeaderPrincipals.length > 0
      ? `${result.multiTeamLeaderPrincipals.length} Principal(s) shared by multiple Team Leaders left unchanged at the rep level (${result.multiTeamLeaderPrincipals.join(", ")}) — use Assignments below to (re)split those`
      : null,
    result.emailConflicts.length > 0
      ? `${result.emailConflicts.length} email(s) could not be linked — already in use by a different entity: ${result.emailConflicts.join("; ")}`
      : null,
  ].filter(Boolean);
  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Sales Leadership import: ${parts.join(", ")}.`));
}

/** Browser-based alternative to running scripts/target-management/import.ts locally —
 *  accepts a plain CSV export of the Roster sheet (either format, see
 *  lib/rosterImport.ts) and upserts it through the exact same shared logic the
 *  API-key-gated upload route uses. Lets an admin refresh the whole Roster from a
 *  CSV without a local script run. A SUPERVISOR can also use this, but only rows
 *  whose CSV "Sales Supervisor" column matches their own name are kept — everything
 *  else in the file is silently dropped rather than erroring the whole upload, since
 *  a Supervisor's own roster export naturally also lists rows outside their group. */
export async function uploadRosterCsvAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();

  const file = formData.get("file");
  if (!file || !(file instanceof File) || file.size === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Attach a Roster CSV file to upload."));
  }

  let rows, format;
  try {
    const buffer = Buffer.from(await (file as File).arrayBuffer());
    ({ rows, format } = parseRosterCsv(buffer));
  } catch (err) {
    const message = err instanceof RosterParseError ? err.message : "Failed to read the uploaded CSV file.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  if (user.role === "SUPERVISOR") {
    const supervisor = scope?.supervisorId ? await prisma.supervisor.findUnique({ where: { id: scope.supervisorId }, select: { name: true } }) : null;
    const ownName = supervisor?.name.trim().toLowerCase();
    const filtered = rows.filter((r) => r.supervisorName?.trim().toLowerCase() === ownName);
    if (filtered.length === 0) {
      redirect(
        "/admin/team-leaders?error=" +
          encodeURIComponent('None of these rows have a "Sales Supervisor" column matching your own name — nothing to import.')
      );
    }
    rows = filtered;
  }

  let result;
  try {
    result = await upsertRosterRows(rows, format);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save the Roster import.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message));
  }

  redirect(
    "/admin/team-leaders?success=" +
      encodeURIComponent(
        `Imported ${result.assignments} Roster row(s) across ${result.teamLeaders} Team Leader(s). ${result.reportingLineUpdates} reporting-line link(s), ${result.principalOwnershipUpdates} Principal ownership link(s), and ${result.employeeMasterUpserts} Employee Master row(s) refreshed.`
      )
  );
}

export async function createAssignmentAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const teamLeaderId = str(formData, "teamLeaderId");
  const employeeCode = str(formData, "employeeCode");
  let employeeName = str(formData, "employeeName");
  // A typed "new Principal" wins over the dropdown pick — lets a genuinely new
  // Principal (not yet in Target/JP data) be assigned without blocking on it existing.
  const principal = str(formData, "newPrincipal") || str(formData, "principal");
  const channel = str(formData, "channel") || null;
  let contributionPct = pct(formData, "contributionPct");
  let salesRole = str(formData, "salesRole") || "PRIMARY";

  // Carries the just-used Team Leader + Principal back into the form (see the redirects
  // below) so adding several reps in a row to the same Team Leader × Principal doesn't
  // require reselecting them each time — only Employee Code/Name change per row.
  const carryForward = `&teamLeaderId=${encodeURIComponent(teamLeaderId)}&principal=${encodeURIComponent(principal)}`;

  if (!teamLeaderId || !employeeCode || !principal) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader, Employee Code, and Principal are required.") + carryForward);
  }
  assertOwnsTeamLeader(scope, teamLeaderId, carryForward);

  const master = await prisma.employeeMaster.findUnique({
    where: { employeeCode },
    include: { contributions: { where: { principal }, select: { principal: true } } },
  });
  if (master) {
    if (!master.active) {
      redirect(
        "/admin/team-leaders?error=" +
          encodeURIComponent(`${master.pineName} is inactive in Employee Roster. Activate the rep there before making them visible to a Team Leader.`) +
          carryForward
      );
    }
    if (master.contributions.length === 0) {
      redirect(
        "/admin/team-leaders?error=" +
          encodeURIComponent(`${master.pineName} is not assigned to ${principal} in the Employee Roaster Contribution sheet.`) +
          carryForward
      );
    }
    employeeName = master.pineName;
    salesRole = master.salesRole === "Primary Sales" ? "PRIMARY" : "SECONDARY";
    // Source Contribution is role-normalized; it is not the Team Leader's
    // optional target allocation, so a manual value is left as entered.
    contributionPct = contributionPct ?? null;
  }

  const existing = await prisma.teamLeaderAssignment.findUnique({
    where: { teamLeaderId_employeeCode_principal: { teamLeaderId, employeeCode, principal } },
  });

  // An inactive row means the rep has been deliberately hidden from this Team
  // Leader's scope, not that the relationship has disappeared. Treat a new
  // assignment of that same rep/principal as a reactivation, so "Assign & make
  // visible" does what an administrator expects instead of returning a duplicate
  // error. The unique key includes teamLeaderId, so this never interferes with a
  // valid shared assignment under another Team Leader.
  if (existing) {
    if (existing.active) {
      redirect(
        "/admin/team-leaders?success=" +
          encodeURIComponent(`${existing.employeeName} is already visible to this Team Leader for ${principal}.`) +
          carryForward
      );
    }

    const nextEmployeeName = employeeName || master?.pineName || employeeCode;
    await prisma.teamLeaderAssignment.update({
      where: { id: existing.id },
      data: {
        employeeName: nextEmployeeName,
        sapName: master?.sapName ?? existing.sapName,
        channel,
        contributionPct,
        active: true,
        salesRole,
        supervisorId: (await prisma.teamLeader.findUnique({ where: { id: teamLeaderId }, select: { supervisorId: true } }))?.supervisorId ?? existing.supervisorId,
      },
    });
    await logAssignmentAudit(
      user.email!,
      "REACTIVATE",
      existing,
      { channel: existing.channel, contributionPct: existing.contributionPct, active: false, salesRole: existing.salesRole },
      { channel, contributionPct, active: true, salesRole }
    );
    await recomputeDerived();
    redirect(
      "/admin/team-leaders?success=" +
        encodeURIComponent(`Reactivated ${nextEmployeeName} — ${principal}. The rep is now visible to this Team Leader.`) +
        carryForward
    );
  }

  try {
    await prisma.teamLeaderAssignment.create({
      data: {
        teamLeaderId,
        employeeCode,
        employeeName: employeeName || employeeCode,
        sapName: master?.sapName ?? null,
        principal,
        channel,
        contributionPct,
        // A newly saved Team Leader assignment is immediately visible. A globally
        // inactive Employee Master rep was rejected above rather than being added
        // as another invisible row.
        active: true,
        salesRole,
        // Tagged with the Team Leader's Supervisor, which is what that Supervisor's login is scoped by.
        supervisorId: (await prisma.teamLeader.findUnique({ where: { id: teamLeaderId }, select: { supervisorId: true } }))?.supervisorId ?? null,
      },
    });
  } catch (err: unknown) {
    const message =
      typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002"
        ? "That rep is already assigned to this Team Leader for this Principal."
        : "Failed to add the assignment.";
    redirect("/admin/team-leaders?error=" + encodeURIComponent(message) + carryForward);
  }

  await logAssignmentAudit(
    user.email!,
    "CREATE",
    { teamLeaderId, principal, employeeCode },
    { channel: null, contributionPct: null, active: true, salesRole: "PRIMARY" },
    { channel, contributionPct, active: true, salesRole }
  );
  await recomputeDerived();

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Assigned ${employeeName || employeeCode} — ${principal}.`) + carryForward);
}

/** Reconciles the Team Leader visibility gate with active Employee Master rows.
 * This is deliberately per-Team-Leader: a shared rep remains visible to every
 * Team Leader whose own assignment is active, while an inactive Employee Master
 * record is never silently exposed. */
export async function syncTeamLeaderVisibilityAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const teamLeaderId = str(formData, "teamLeaderId");
  if (!teamLeaderId) redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader is required."));
  assertOwnsTeamLeader(scope, teamLeaderId);

  const inactiveAssignments = await prisma.teamLeaderAssignment.findMany({
    where: { teamLeaderId, active: false },
    select: { id: true, employeeCode: true, principal: true },
  });
  if (inactiveAssignments.length === 0) {
    redirect("/admin/team-leaders?success=" + encodeURIComponent("Every assignment is already visible.") + `&filterTeamLeader=${encodeURIComponent(teamLeaderId)}`);
  }

  const activeEmployeeCodes = new Set(
    (
      await prisma.employeeMaster.findMany({
        where: { employeeCode: { in: inactiveAssignments.map((assignment) => assignment.employeeCode) }, active: true },
        select: { employeeCode: true },
      })
    ).map((employee) => employee.employeeCode)
  );
  const toReactivate = inactiveAssignments.filter((assignment) => activeEmployeeCodes.has(assignment.employeeCode));
  if (toReactivate.length > 0) {
    await prisma.$transaction([
      prisma.teamLeaderAssignment.updateMany({ where: { id: { in: toReactivate.map((assignment) => assignment.id) } }, data: { active: true } }),
      prisma.teamLeaderAssignmentAuditLog.createMany({
        data: toReactivate.map((assignment) => ({
          userEmail: user.email!,
          action: "REACTIVATE",
          teamLeaderId,
          principal: assignment.principal,
          employeeCode: assignment.employeeCode,
          changes: { active: { old: false, new: true } },
        })),
      }),
    ]);
    await recomputeDerived();
  }

  const skipped = inactiveAssignments.length - toReactivate.length;
  redirect(
    "/admin/team-leaders?success=" +
      encodeURIComponent(
        `Made ${toReactivate.length} rep assignment(s) visible.${skipped ? ` ${skipped} inactive Employee Roster rep(s) were left hidden.` : ""}`
      ) +
      `&filterTeamLeader=${encodeURIComponent(teamLeaderId)}`
  );
}

export async function updateAssignmentAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const id = str(formData, "assignmentId");
  const suffix = filterSuffix(formData);

  const existing = await prisma.teamLeaderAssignment.findUnique({ where: { id } });
  if (!existing) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Assignment not found.") + suffix);
  }
  assertOwnsTeamLeader(scope, existing.teamLeaderId, suffix);

  const channel = str(formData, "channel") || null;
  const contributionPct = pct(formData, "contributionPct");
  let salesRole = str(formData, "salesRole") || "PRIMARY";
  const master = await prisma.employeeMaster.findUnique({ where: { employeeCode: existing.employeeCode }, select: { salesRole: true } });
  if (master) salesRole = master.salesRole === "Primary Sales" ? "PRIMARY" : "SECONDARY";

  await prisma.teamLeaderAssignment.update({
    where: { id },
    data: { channel, contributionPct, salesRole },
  });

  await logAssignmentAudit(
    user.email!,
    "UPDATE",
    existing,
    { channel: existing.channel, contributionPct: existing.contributionPct, active: existing.active, salesRole: existing.salesRole },
    { channel, contributionPct, active: existing.active, salesRole }
  );
  await recomputeDerived();

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`Updated ${existing.employeeName} — ${existing.principal}.`) + suffix);
}

// The primary "remove a rep" action — preserves WeeklyTarget/DailyTarget/RepContribution
// history and this row's own audit trail (matches Target_Management_System.xlsm's Active Y/N
// Roster flag). deleteAssignmentAction below (hard delete) stays for genuine mistakes.
export async function deactivateAssignmentAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const id = str(formData, "assignmentId");
  const suffix = filterSuffix(formData);

  const existing = await prisma.teamLeaderAssignment.findUnique({ where: { id } });
  if (!existing) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Assignment not found.") + suffix);
  }
  assertOwnsTeamLeader(scope, existing.teamLeaderId, suffix);

  const nextActive = !existing.active;
  await prisma.teamLeaderAssignment.update({ where: { id }, data: { active: nextActive } });

  await logAssignmentAudit(
    user.email!,
    nextActive ? "REACTIVATE" : "DEACTIVATE",
    existing,
    { channel: existing.channel, contributionPct: existing.contributionPct, active: existing.active, salesRole: existing.salesRole },
    { channel: existing.channel, contributionPct: existing.contributionPct, active: nextActive, salesRole: existing.salesRole }
  );
  await recomputeDerived();

  redirect(
    "/admin/team-leaders?success=" +
      encodeURIComponent(`${nextActive ? "Reactivated" : "Deactivated"} ${existing.employeeName} — ${existing.principal}.`) +
      suffix
  );
}

export async function deleteAssignmentAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const id = str(formData, "assignmentId");
  const suffix = filterSuffix(formData);

  const existing = await prisma.teamLeaderAssignment.findUnique({ where: { id } });
  if (!existing) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Assignment not found.") + suffix);
  }
  assertOwnsTeamLeader(scope, existing.teamLeaderId, suffix);

  await prisma.teamLeaderAssignment.delete({ where: { id } });

  await logAssignmentAudit(
    user.email!,
    "DELETE",
    existing,
    { channel: existing.channel, contributionPct: existing.contributionPct, active: existing.active, salesRole: existing.salesRole },
    { channel: null, contributionPct: null, active: false, salesRole: existing.salesRole }
  );
  await recomputeDerived();

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Assignment removed.") + suffix);
}

/** "Benson relieves Calvince" / "holding fort" — a peer Team Leader granted
 *  temporary access to another Team Leader's own scope. A SUPERVISOR may
 *  only set this up within their own group (both sides checked against
 *  scope.teamLeaderIds) — same breadth as every other action on this page. */
export async function saveSharedRepsAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const firstId = str(formData, "firstTeamLeaderId");
  const secondId = str(formData, "secondTeamLeaderId");
  if (!firstId || !secondId || firstId === secondId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose two different Team Leaders."));
  }
  assertOwnsTeamLeader(scope, firstId);
  assertOwnsTeamLeader(scope, secondId);

  const teamLeaders = await prisma.teamLeader.findMany({ where: { id: { in: [firstId, secondId] } }, select: { name: true } });
  if (teamLeaders.length !== 2) redirect("/admin/team-leaders?error=" + encodeURIComponent("Unknown Team Leader."));

  const employeeCodes = Array.from(new Set(formData.getAll("employeeCode").map(String).filter(Boolean)));
  // A Supervisor can only share reps who are already in their group.
  if (scope) {
    const own = await prisma.employeeMaster.findMany({ where: { teamLeader: { in: teamLeaders.map((tl) => tl.name) } }, select: { employeeCode: true } });
    const allowed = new Set([...scope.employeeCodes, ...own.map((rep) => rep.employeeCode)]);
    if (employeeCodes.some((code) => !allowed.has(code))) {
      redirect("/admin/team-leaders?error=" + encodeURIComponent("You can only share your own Sales Supervisor group's reps."));
    }
  }

  const pair = sharedPair(firstId, secondId);
  await prisma.$transaction([
    prisma.teamLeaderSharedRep.deleteMany({ where: pair }),
    prisma.teamLeaderSharedRep.createMany({ data: employeeCodes.map((employeeCode) => ({ ...pair, employeeCode, createdByUserId: user.id })) }),
  ]);

  const names = teamLeaders.map((tl) => tl.name).join(" and ");
  redirect("/admin/team-leaders?success=" + encodeURIComponent(employeeCodes.length > 0 ? `${names} now share ${employeeCodes.length} rep(s).` : `${names} no longer share any reps.`));
}

export async function createReliefAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const coveringTeamLeaderId = str(formData, "coveringTeamLeaderId");
  const coveredTeamLeaderId = str(formData, "coveredTeamLeaderId");
  const startDateRaw = str(formData, "startDate");
  const endDateRaw = str(formData, "endDate");
  const notes = str(formData, "notes") || null;

  if (!coveringTeamLeaderId || !coveredTeamLeaderId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Both the covering and covered Team Leader are required."));
  }
  if (coveringTeamLeaderId === coveredTeamLeaderId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("A Team Leader can't relieve themselves."));
  }
  assertOwnsTeamLeader(scope, coveringTeamLeaderId);
  assertOwnsTeamLeader(scope, coveredTeamLeaderId);

  const startDate = startDateRaw ? new Date(startDateRaw) : new Date();
  const endDate = endDateRaw ? new Date(endDateRaw) : null;
  if (endDate && endDate < startDate) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("End date can't be before the start date."));
  }

  const [covering, covered] = await Promise.all([
    prisma.teamLeader.findUnique({ where: { id: coveringTeamLeaderId }, select: { name: true } }),
    prisma.teamLeader.findUnique({ where: { id: coveredTeamLeaderId }, select: { name: true } }),
  ]);
  if (!covering || !covered) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Unknown Team Leader."));
  }

  await prisma.teamLeaderRelief.create({
    data: { coveringTeamLeaderId, coveredTeamLeaderId, startDate, endDate, notes, createdByUserId: user.id },
  });

  redirect("/admin/team-leaders?success=" + encodeURIComponent(`${covering.name} is now covering ${covered.name}.`));
}

/** Ends a relief immediately (revokedAt), independent of any planned endDate —
 *  the everyday "they're back" action. History is kept, not deleted. */
export async function endReliefAction(formData: FormData) {
  const { scope } = await requireAdminOrSupervisor();
  const id = str(formData, "reliefId");

  const existing = await prisma.teamLeaderRelief.findUnique({ where: { id } });
  if (!existing) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Relief assignment not found."));
  }
  assertOwnsTeamLeader(scope, existing.coveringTeamLeaderId);
  assertOwnsTeamLeader(scope, existing.coveredTeamLeaderId);

  await prisma.teamLeaderRelief.update({ where: { id }, data: { revokedAt: new Date() } });

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Relief ended."));
}

/** Removes a relief record entirely — for correcting a mistaken entry, not the
 *  everyday "relief is over" action (use endReliefAction for that; it keeps
 *  history). */
export async function deleteReliefAction(formData: FormData) {
  const { scope } = await requireAdminOrSupervisor();
  const id = str(formData, "reliefId");

  const existing = await prisma.teamLeaderRelief.findUnique({ where: { id } });
  if (!existing) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Relief assignment not found."));
  }
  assertOwnsTeamLeader(scope, existing.coveringTeamLeaderId);
  assertOwnsTeamLeader(scope, existing.coveredTeamLeaderId);

  await prisma.teamLeaderRelief.delete({ where: { id } });

  redirect("/admin/team-leaders?success=" + encodeURIComponent("Relief assignment removed."));
}

/** Bulk book-transfer: moves every active rep a Team Leader has on one
 *  Principal to a different Team Leader in one action — for a handover
 *  between two specific Team Leaders, not a company-wide reassignment (a
 *  Principal can legitimately have several Team Leaders sharing it at
 *  once, e.g. one Principal split across 5 Team Leaders in Nairobi; this
 *  only touches the source Team Leader's own rows on that Principal).
 *  Preserves each row's own channel/contributionPct/salesRole/id — only
 *  teamLeaderId changes, so history and audit trail stay attached to the
 *  same assignment rather than a delete+recreate. A rep the destination
 *  Team Leader already has on this Principal is left alone (not
 *  overwritten) and reported back as skipped, so an admin resolves that
 *  one by hand instead of silently losing either row. */
export async function transferPrincipalAssignmentsAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const fromTeamLeaderId = str(formData, "fromTeamLeaderId");
  const toTeamLeaderId = str(formData, "toTeamLeaderId");
  const principal = str(formData, "principal");
  const backSuffix = `&filterTeamLeader=${encodeURIComponent(fromTeamLeaderId)}&filterPrincipal=${encodeURIComponent(principal)}`;

  if (!fromTeamLeaderId || !toTeamLeaderId || !principal) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a destination Team Leader.") + backSuffix);
  }
  if (fromTeamLeaderId === toTeamLeaderId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a different Team Leader to transfer to.") + backSuffix);
  }
  assertOwnsTeamLeader(scope, fromTeamLeaderId, backSuffix);
  assertOwnsTeamLeader(scope, toTeamLeaderId, backSuffix);

  const [fromTeamLeader, toTeamLeader] = await Promise.all([
    prisma.teamLeader.findUnique({ where: { id: fromTeamLeaderId }, select: { name: true } }),
    prisma.teamLeader.findUnique({ where: { id: toTeamLeaderId }, select: { name: true } }),
  ]);
  if (!fromTeamLeader || !toTeamLeader) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader not found.") + backSuffix);
  }

  const rows = await prisma.teamLeaderAssignment.findMany({ where: { teamLeaderId: fromTeamLeaderId, principal, active: true } });
  if (rows.length === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(`${fromTeamLeader.name} has no active reps on ${principal} to transfer.`) + backSuffix);
  }

  const conflicting = await prisma.teamLeaderAssignment.findMany({
    where: { teamLeaderId: toTeamLeaderId, principal, employeeCode: { in: rows.map((r) => r.employeeCode) } },
    select: { employeeCode: true },
  });
  const blockedCodes = new Set(conflicting.map((r) => r.employeeCode));

  let transferred = 0;
  for (const row of rows) {
    if (blockedCodes.has(row.employeeCode)) continue;
    await prisma.teamLeaderAssignment.update({ where: { id: row.id }, data: { teamLeaderId: toTeamLeaderId } });
    await prisma.teamLeaderAssignmentAuditLog.create({
      data: {
        userEmail: user.email!,
        action: "UPDATE",
        teamLeaderId: toTeamLeaderId,
        principal,
        employeeCode: row.employeeCode,
        changes: { teamLeaderId: { old: fromTeamLeaderId, new: toTeamLeaderId } },
      },
    });
    transferred += 1;
  }
  await recomputeDerived();

  const skipped = rows.length - transferred;
  const message =
    skipped > 0
      ? `Transferred ${transferred} rep(s) from ${fromTeamLeader.name} to ${toTeamLeader.name} on ${principal}. Skipped ${skipped} rep(s) already assigned to ${toTeamLeader.name} on this Principal — resolve those manually.`
      : `Transferred ${transferred} rep(s) from ${fromTeamLeader.name} to ${toTeamLeader.name} on ${principal}.`;
  redirect(`/admin/team-leaders?success=${encodeURIComponent(message)}${backSuffix}`);
}

/** Central multi-add point for a rep who serves more than one Principal:
 *  given a rep already on the roster, checks off any of their recognized
 *  EmployeePrincipalContribution principals (the same source-of-truth
 *  createAssignmentAction already validates a single addition against)
 *  they don't yet have an active assignment for, and creates/reactivates
 *  all of them under one chosen Team Leader in one submission — instead of
 *  repeating the single "Assign a rep" form once per Principal. */
export async function addRepPrincipalsAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const employeeCode = str(formData, "employeeCode");
  const teamLeaderId = str(formData, "teamLeaderId");
  const principals = formData.getAll("principals").map(String).filter(Boolean);

  if (!employeeCode || !teamLeaderId || principals.length === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a Team Leader and at least one Principal."));
  }
  assertOwnsTeamLeader(scope, teamLeaderId);

  const master = await prisma.employeeMaster.findUnique({
    where: { employeeCode },
    include: { contributions: { select: { principal: true } } },
  });
  if (!master) redirect("/admin/team-leaders?error=" + encodeURIComponent("Employee not found on the Employee Master roster."));
  if (!master.active) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(`${master.pineName} is inactive in Employee Roster. Activate the rep there first.`));
  }

  const recognizedPrincipals = new Set(master.contributions.map((c) => c.principal));
  const validPrincipals = principals.filter((p) => recognizedPrincipals.has(p));
  if (validPrincipals.length === 0) {
    redirect(
      "/admin/team-leaders?error=" +
        encodeURIComponent(`None of the selected Principals are recognized for ${master.pineName} in the Employee Roster Contribution sheet.`)
    );
  }

  const salesRole = master.salesRole === "Primary Sales" ? "PRIMARY" : "SECONDARY";
  let added = 0;
  let reactivated = 0;
  for (const principal of validPrincipals) {
    const existing = await prisma.teamLeaderAssignment.findUnique({
      where: { teamLeaderId_employeeCode_principal: { teamLeaderId, employeeCode, principal } },
    });
    if (existing) {
      if (!existing.active) {
        await prisma.teamLeaderAssignment.update({
          where: { id: existing.id },
          data: { active: true, employeeName: master.pineName, sapName: master.sapName },
        });
        await logAssignmentAudit(user.email!, "REACTIVATE", existing, { active: false }, { active: true });
        reactivated += 1;
      }
      continue; // already active — nothing to do
    }
    await prisma.teamLeaderAssignment.create({
      data: { teamLeaderId, employeeCode, employeeName: master.pineName, sapName: master.sapName, principal, active: true, salesRole },
    });
    added += 1;
  }
  await recomputeDerived();

  const parts = [added > 0 ? `added ${added}` : null, reactivated > 0 ? `reactivated ${reactivated}` : null].filter(Boolean);
  const message = parts.length > 0 ? `${master.pineName}: ${parts.join(", ")} Principal assignment(s).` : `${master.pineName} already has all selected Principals.`;
  redirect(`/admin/team-leaders?success=${encodeURIComponent(message)}&filterTeamLeader=${encodeURIComponent(teamLeaderId)}#assignments`);
}

/** The actual fix for "I assigned a Team Leader to a Principal but they can't
 *  see its data": that assignment almost always happened on /admin/principals
 *  (Principal.teamLeaderId), a ranking-only field lib/teamLeaderScope.ts never
 *  reads — dashboard visibility comes exclusively from TeamLeaderAssignment
 *  rows (rep-grain). This is the inverse of addRepPrincipalsAction above (one
 *  rep, many Principals) — one Principal, every rep currently recognized
 *  under it (EmployeePrincipalContribution, the same source of truth
 *  createAssignmentAction validates a single addition against), all under one
 *  Team Leader in one submission. Re-run it after new reps are onboarded onto
 *  a Principal a Team Leader already owns — it's idempotent (skips reps
 *  already visible, reactivates ones that were deliberately hidden). */
export async function assignPrincipalToTeamLeaderAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const teamLeaderId = str(formData, "teamLeaderId");
  const principal = str(formData, "newPrincipal") || str(formData, "principal");

  if (!teamLeaderId || !principal) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a Team Leader and a Principal."));
  }
  assertOwnsTeamLeader(scope, teamLeaderId);

  const teamLeader = await prisma.teamLeader.findUnique({ where: { id: teamLeaderId }, select: { name: true, supervisorId: true } });
  if (!teamLeader) redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader not found."));

  const { added, reactivated, alreadyVisible } = await assignPrincipalRepsToTeamLeader(teamLeaderId, principal, teamLeader!.supervisorId, user.email!);
  if (added === 0 && reactivated === 0 && alreadyVisible === 0) {
    redirect(
      "/admin/team-leaders?error=" +
        encodeURIComponent(`No active rep is recognized under ${principal} in the Employee Roster Contribution sheet yet.`)
    );
  }
  await recomputeRosterDerived();

  const parts = [
    added > 0 ? `added ${added}` : null,
    reactivated > 0 ? `reactivated ${reactivated}` : null,
    alreadyVisible > 0 ? `${alreadyVisible} already visible` : null,
  ].filter(Boolean);
  const message = `${teamLeader!.name} — ${principal}: ${parts.join(", ")}.`;
  redirect(`/admin/team-leaders?success=${encodeURIComponent(message)}&filterTeamLeader=${encodeURIComponent(teamLeaderId)}&filterPrincipal=${encodeURIComponent(principal)}#assignments`);
}

/** Bulk book-transfer, one tier up from transferPrincipalAssignmentsAction:
 *  moves every active rep a Team Leader has across EVERY Principal to a
 *  different Team Leader in one action — the "this Team Leader is retiring,
 *  hand everything to their replacement" case, rather than repeating the
 *  per-Principal transfer once per Principal. Same conflict handling: a rep
 *  the destination already has on a given Principal is left alone and
 *  reported back as skipped, never overwritten. Also moves the outgoing Team
 *  Leader's own manually-entered WeeklyTarget rows (unlike DailyTarget, which
 *  is fully re-derived by recomputeDerived() below from the now-transferred
 *  roster, WeeklyTarget has no such auto-recovery — a figure left behind here
 *  is a figure lost) — same per-(principal, weekStartDate) conflict handling,
 *  never overwriting a week the destination already has a real entry for.
 *  Does not delete the outgoing Team Leader — review what (if anything) was
 *  skipped, then use the existing Remove action once satisfied everything
 *  real has moved. */
export async function retireAndReplaceTeamLeaderAction(formData: FormData) {
  const { user, scope } = await requireAdminOrSupervisor();
  const fromTeamLeaderId = str(formData, "fromTeamLeaderId");
  const toTeamLeaderId = str(formData, "toTeamLeaderId");

  if (!fromTeamLeaderId || !toTeamLeaderId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a replacement Team Leader."));
  }
  if (fromTeamLeaderId === toTeamLeaderId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a different Team Leader to transfer to."));
  }
  assertOwnsTeamLeader(scope, fromTeamLeaderId);
  assertOwnsTeamLeader(scope, toTeamLeaderId);

  const [fromTeamLeader, toTeamLeader] = await Promise.all([
    prisma.teamLeader.findUnique({ where: { id: fromTeamLeaderId }, select: { name: true } }),
    prisma.teamLeader.findUnique({ where: { id: toTeamLeaderId }, select: { name: true } }),
  ]);
  if (!fromTeamLeader || !toTeamLeader) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Team Leader not found."));
  }

  const rows = await prisma.teamLeaderAssignment.findMany({ where: { teamLeaderId: fromTeamLeaderId, active: true } });
  const weeklyRows = await prisma.weeklyTarget.findMany({ where: { teamLeaderId: fromTeamLeaderId } });
  if (rows.length === 0 && weeklyRows.length === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(`${fromTeamLeader.name} has no active reps or Weekly Targets to transfer.`));
  }

  const principals = Array.from(new Set(rows.map((r) => r.principal)));
  const conflicting = await prisma.teamLeaderAssignment.findMany({
    where: { teamLeaderId: toTeamLeaderId, principal: { in: principals }, employeeCode: { in: rows.map((r) => r.employeeCode) } },
    select: { employeeCode: true, principal: true },
  });
  const blockedKeys = new Set(conflicting.map((r) => `${r.principal}|${r.employeeCode}`));

  let transferred = 0;
  for (const row of rows) {
    if (blockedKeys.has(`${row.principal}|${row.employeeCode}`)) continue;
    await prisma.teamLeaderAssignment.update({ where: { id: row.id }, data: { teamLeaderId: toTeamLeaderId } });
    await prisma.teamLeaderAssignmentAuditLog.create({
      data: {
        userEmail: user.email!,
        action: "UPDATE",
        teamLeaderId: toTeamLeaderId,
        principal: row.principal,
        employeeCode: row.employeeCode,
        changes: { teamLeaderId: { old: fromTeamLeaderId, new: toTeamLeaderId } },
      },
    });
    transferred += 1;
  }

  const weeklyConflicting = await prisma.weeklyTarget.findMany({
    where: { teamLeaderId: toTeamLeaderId, weekStartDate: { in: weeklyRows.map((r) => r.weekStartDate) } },
    select: { principal: true, weekStartDate: true },
  });
  const blockedWeekKeys = new Set(weeklyConflicting.map((r) => `${r.principal}|${r.weekStartDate.toISOString()}`));

  let weeklyTransferred = 0;
  for (const row of weeklyRows) {
    if (blockedWeekKeys.has(`${row.principal}|${row.weekStartDate.toISOString()}`)) continue;
    await prisma.weeklyTarget.update({ where: { id: row.id }, data: { teamLeaderId: toTeamLeaderId } });
    await prisma.weeklyTargetAuditLog.create({
      data: {
        userEmail: user.email!,
        action: "UPDATE",
        teamLeaderId: toTeamLeaderId,
        principal: row.principal,
        weekStartDate: row.weekStartDate,
        changes: { teamLeaderId: { old: fromTeamLeaderId, new: toTeamLeaderId } },
      },
    });
    weeklyTransferred += 1;
  }

  await recomputeDerived();

  const skipped = rows.length - transferred;
  const weeklySkipped = weeklyRows.length - weeklyTransferred;
  const repPart =
    skipped > 0
      ? `${transferred} rep(s) across ${principals.length} Principal(s) (skipped ${skipped} already assigned to ${toTeamLeader.name} on their own Principal)`
      : `${transferred} rep(s) across ${principals.length} Principal(s)`;
  const weeklyPart =
    weeklyRows.length === 0
      ? null
      : weeklySkipped > 0
        ? `${weeklyTransferred} Weekly Target week(s) (skipped ${weeklySkipped} where ${toTeamLeader.name} already had a figure for that Principal/week)`
        : `${weeklyTransferred} Weekly Target week(s)`;
  const message = `Transferred ${repPart}${weeklyPart ? ` and ${weeklyPart}` : ""} from ${fromTeamLeader.name} to ${toTeamLeader.name}.${
    skipped === 0 && weeklySkipped === 0 ? ` Nothing left behind — safe to remove ${fromTeamLeader.name} now.` : ` Resolve the skipped item(s) manually before removing ${fromTeamLeader.name}.`
  }`;
  redirect(`/admin/team-leaders?success=${encodeURIComponent(message)}`);
}

/** Same "retiring, hand everything to their replacement" bulk transfer, one
 *  tier up: reassigns every Team Leader's reporting line (TeamLeader.supervisorId)
 *  and every rep-level supervisorId (TeamLeaderAssignment.supervisorId — kept in
 *  sync with the former for lib/teamLeaderScope.ts's Supervisor scoping) from the
 *  outgoing Supervisor to the replacement, in one action. Admin-only, matching
 *  every other entity-level reporting-line action on this page. Unlike
 *  deleteSupervisorAction (which orphans these same fields to null), this hands
 *  them to a real replacement — use this instead of Remove when a Supervisor is
 *  retiring but their group should keep a home. */
export async function retireAndReplaceSupervisorAction(formData: FormData) {
  await requireAdmin();
  const fromSupervisorId = str(formData, "fromSupervisorId");
  const toSupervisorId = str(formData, "toSupervisorId");

  if (!fromSupervisorId || !toSupervisorId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a replacement Supervisor."));
  }
  if (fromSupervisorId === toSupervisorId) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Choose a different Supervisor to transfer to."));
  }

  const [fromSupervisor, toSupervisor] = await Promise.all([
    prisma.supervisor.findUnique({ where: { id: fromSupervisorId }, select: { name: true } }),
    prisma.supervisor.findUnique({ where: { id: toSupervisorId }, select: { name: true } }),
  ]);
  if (!fromSupervisor || !toSupervisor) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent("Supervisor not found."));
  }

  const [teamLeaderResult, assignmentResult] = await Promise.all([
    prisma.teamLeader.updateMany({ where: { supervisorId: fromSupervisorId }, data: { supervisorId: toSupervisorId } }),
    prisma.teamLeaderAssignment.updateMany({ where: { supervisorId: fromSupervisorId }, data: { supervisorId: toSupervisorId } }),
  ]);

  if (teamLeaderResult.count === 0 && assignmentResult.count === 0) {
    redirect("/admin/team-leaders?error=" + encodeURIComponent(`${fromSupervisor!.name} has no Team Leaders or reps to transfer.`));
  }

  redirect(
    "/admin/team-leaders?success=" +
      encodeURIComponent(
        `Transferred ${teamLeaderResult.count} Team Leader(s) and ${assignmentResult.count} rep assignment row(s) from ${fromSupervisor!.name} to ${toSupervisor!.name}.`
      )
  );
}
