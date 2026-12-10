// The Team Leader roster entry on /admin/team-leaders: who a Team Leader reports to (a Sales Supervisor, or straight to a Head of Sales:
// the "direct assignment"), and the profiles it links to (their Employee Roster row and their dashboard login). Pure helpers for the
// admin actions.

export interface ReportingLine {
  supervisorId: string | null;
  directHodId: string | null;
}

/** The "Reports to" choice as the form sends it: "supervisor:<id>", "hod:<id>" or "" (no one yet). Exactly one side is ever set. */
export function parseReportsTo(value: string): ReportingLine | null {
  const raw = value.trim();
  if (!raw) return { supervisorId: null, directHodId: null };
  const [kind, ...rest] = raw.split(":");
  const id = rest.join(":").trim();
  if (!id) return null;
  if (kind === "supervisor") return { supervisorId: id, directHodId: null };
  if (kind === "hod") return { supervisorId: null, directHodId: id };
  return null;
}

/** The form value for a Team Leader's current line (supervisorId wins when, against convention, both are set). */
export function reportsToValue(line: ReportingLine): string {
  if (line.supervisorId) return `supervisor:${line.supervisorId}`;
  if (line.directHodId) return `hod:${line.directHodId}`;
  return "";
}

export const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

/** What a roster entry is (TeamLeader.kind, lib/teamLeaderKind.ts), as the entry form offers it. A key-accounts rep is an entry that
 *  represents themselves: their own sales sit on it, with no reps below them, and they report to a Supervisor or a Head of Sales. */
export const ENTRY_KIND_OPTIONS = [
  { value: "TEAM_LEADER", label: "Team Leader" },
  { value: "KEY_ACCOUNTS", label: "Key accounts rep (represents themselves)" },
  { value: "SUPERVISOR_TEAM", label: "Supervisor's direct team" },
  { value: "FORMER", label: "Former (has left)" },
] as const;

/** A Supervisor's line: a Manager, or a Head of Sales directly. Same form encoding as parseReportsTo. */
export function parseSupervisorLine(value: string): { managerId: string | null; directHodId: string | null } | null {
  const raw = value.trim();
  if (!raw) return { managerId: null, directHodId: null };
  const [kind, ...rest] = raw.split(":");
  const id = rest.join(":").trim();
  if (!id) return null;
  if (kind === "manager") return { managerId: id, directHodId: null };
  if (kind === "hod") return { managerId: null, directHodId: id };
  return null;
}

/** The principals a rep's own sales are assigned under when an entry represents themselves: their Employee Roster contribution
 *  principals, else their roster principal. */
export function ownSalesPrincipals(employee: { absolutePrincipal: string; contributions: { principal: string }[] }): string[] {
  const fromContributions = [...new Set(employee.contributions.map((c) => c.principal.trim()).filter(Boolean))].sort();
  if (fromContributions.length > 0) return fromContributions;
  const own = employee.absolutePrincipal.trim();
  return own ? [own] : [];
}
