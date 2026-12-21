// Giving a registered Sales Supervisor their roster entry. A Supervisor row is what a supervisor login links to (User.supervisorId), what the
// reps' assignments and the principals point at, and what a Head of Sales sees the group through. They are normally created by the roster
// import, so a supervisor who is on the roster only as a "supervisor's direct team" Team Leader row (a stand-in named after them, as Sarah, Erick
// and Richard have) has no Supervisor row to pick on /admin/users, and any rep moved to that stand-in carries no supervisor at all.
// ensureSupervisorForLogin creates the missing row, links the stand-in to it and gives the stand-in's reps the supervisor they lacked.
import type { Prisma } from "@prisma/client";

/** The value of the "create one" choice in a Sales Supervisor picker. */
export const NEW_SUPERVISOR_VALUE = "__new__";

export interface SupervisorLinkFacts {
  login: { name: string; email: string };
  supervisors: { id: string; name: string; email: string | null; directHodId: string | null }[];
  teamLeaders: { id: string; name: string; email: string | null; kind: string; supervisorId: string | null; directHodId: string | null }[];
}

export interface SupervisorLinkPlan {
  /** The existing Supervisor row this login belongs to, or null when one must be created. */
  supervisorId: string | null;
  /** Name for a new Supervisor row: the roster's own spelling where the person is on it, else what the login says. */
  name: string;
  /** The Head of Sales the stand-in reported to directly, which the new Supervisor row takes over. */
  directHodId: string | null;
  /** The "supervisor's direct team" Team Leader row named after this person, if the roster has one; null means create one. */
  standIn: { id: string; name: string } | null;
}

const fold = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/** Works out what to create and what to link, without touching anything. Names and emails match whatever their case or spacing. */
export function planSupervisorLink(facts: SupervisorLinkFacts): SupervisorLinkPlan {
  const email = fold(facts.login.email);
  const name = facts.login.name.trim() || facts.login.email.split("@")[0];
  const sameName = (candidate: string) => fold(candidate) === fold(name);
  const standIn =
    facts.teamLeaders.find((tl) => tl.kind === "SUPERVISOR_TEAM" && ((tl.email && fold(tl.email) === email) || sameName(tl.name))) ?? null;
  const existing =
    facts.supervisors.find((s) => (s.email && fold(s.email) === email) || sameName(s.name) || (standIn && fold(s.name) === fold(standIn.name))) ?? null;
  return {
    supervisorId: existing?.id ?? null,
    name: existing?.name ?? standIn?.name ?? name,
    directHodId: existing?.directHodId ?? standIn?.directHodId ?? null,
    standIn: standIn ? { id: standIn.id, name: standIn.name } : null,
  };
}

export interface EnsureSupervisorResult {
  supervisorId: string;
  name: string;
  created: boolean;
  /** Assignments and roster entries of the stand-in that were given the supervisor they lacked. */
  assignmentsFixed: number;
  employeesFixed: number;
}

export async function ensureSupervisorForLogin(tx: Prisma.TransactionClient, login: { name: string | null; email: string }): Promise<EnsureSupervisorResult> {
  const [supervisors, teamLeaders] = await Promise.all([
    tx.supervisor.findMany({ select: { id: true, name: true, email: true, directHodId: true } }),
    tx.teamLeader.findMany({ select: { id: true, name: true, email: true, kind: true, supervisorId: true, directHodId: true } }),
  ]);
  const plan = planSupervisorLink({ login: { name: login.name ?? "", email: login.email }, supervisors, teamLeaders });

  let supervisorId = plan.supervisorId;
  let created = false;
  if (!supervisorId) {
    const row = await tx.supervisor.create({ data: { name: plan.name, email: login.email.toLowerCase(), directHodId: plan.directHodId } });
    supervisorId = row.id;
    created = true;
  } else {
    // An existing row keeps what it has; it only gains the login's email when it had none (the email is how /admin/users suggests a link).
    await tx.supervisor.updateMany({ where: { id: supervisorId, email: null }, data: { email: login.email.toLowerCase() } });
  }

  let assignmentsFixed = 0;
  let employeesFixed = 0;
  if (plan.standIn) {
    // The stand-in now sits under the supervisor, who answers to the Head of Sales in its place ("at most one of supervisorId/directHodId").
    await tx.teamLeader.update({ where: { id: plan.standIn.id }, data: { supervisorId, directHodId: null } });
    assignmentsFixed = (await tx.teamLeaderAssignment.updateMany({ where: { teamLeaderId: plan.standIn.id, OR: [{ supervisorId: null }, { supervisorId: { not: supervisorId } }] }, data: { supervisorId } })).count;
    employeesFixed = (await tx.employeeMaster.updateMany({ where: { teamLeaderId: plan.standIn.id, OR: [{ supervisorId: null }, { supervisorId: { not: supervisorId } }] }, data: { supervisorId, supervisor: plan.name } })).count;
  } else {
    await tx.teamLeader.create({ data: { name: plan.name, kind: "SUPERVISOR_TEAM", supervisorId } });
  }
  return { supervisorId, name: plan.name, created, assignmentsFixed, employeesFixed };
}
