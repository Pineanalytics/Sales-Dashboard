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
