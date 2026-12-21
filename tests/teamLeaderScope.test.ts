import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { leverageRosterName, leverageScopeClause, restrictToPrincipal, scopeNameClause, teamLeaderSupervisesName, UNILEVER_PRINCIPAL, UPFIELD_PRINCIPAL, type TeamLeaderScope } from "@/lib/teamLeaderScope";

describe("teamLeaderSupervisesName", () => {
  it("matches a short TeamLeader name against the Roster's full Supervisor name", () => {
    expect(teamLeaderSupervisesName("Lucy", "Lucy Githinji")).toBe(true);
  });

  it("matches when both sides are already the same full name", () => {
    expect(teamLeaderSupervisesName("Calvince Onditi", "Calvince Onditi")).toBe(true);
  });

  it("does not confuse two people with similar but distinct first names", () => {
    expect(teamLeaderSupervisesName("Eve", "Eva Gachoki")).toBe(false);
  });

  it("does not match unrelated names", () => {
    expect(teamLeaderSupervisesName("Richard", "Lucy Githinji")).toBe(false);
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(teamLeaderSupervisesName("  lucy  ", "LUCY GITHINJI")).toBe(true);
  });

  it("returns false for empty input", () => {
    expect(teamLeaderSupervisesName("", "Lucy Githinji")).toBe(false);
    expect(teamLeaderSupervisesName("Lucy", "")).toBe(false);
  });
});

describe("restrictToPrincipal", () => {
  const scope = (principals: string[]): TeamLeaderScope => ({ teamLeaderId: null, supervisorId: "s1", teamLeaderIds: ["t1"], principals, employeeCodes: ["1013"], normalizedNames: new Set(["joel weru"]) });

  it("leaves an unrestricted session alone", () => {
    expect(restrictToPrincipal(null, UPFIELD_PRINCIPAL)).toBeNull();
  });

  it("keeps the scope for a session that has an Upfield principal", () => {
    const s = scope(["Suntory-Nairobi", "Upfield-Nairobi"]);
    expect(restrictToPrincipal(s, UPFIELD_PRINCIPAL)).toBe(s);
  });

  it("leaves a Suntory-only session with no reps, so Upfield rows are filtered out, even for a rep it shares with Upfield", () => {
    const restricted = restrictToPrincipal(scope(["Suntory-Nairobi"]), UPFIELD_PRINCIPAL);
    expect(restricted?.normalizedNames.size).toBe(0);
    expect(restricted?.employeeCodes).toEqual([]);
    expect(restricted?.principals).toEqual(["Suntory-Nairobi"]);
    expect(scopeNameClause(restricted, Prisma.sql`fsr`).sql).toContain("false");
  });
});

describe("Leverage vans", () => {
  const scope = (principals: string[], names: string[]): TeamLeaderScope => ({ teamLeaderId: null, supervisorId: "s1", teamLeaderIds: ["t1"], principals, employeeCodes: [], normalizedNames: new Set(names) });

  it("names a van the way the roster and SAP do, adding the distributor only when it is missing", () => {
    expect(leverageRosterName("NY_VAN_A_OB", "18058585")).toBe("NY_VAN_A_OB_18058585");
    expect(leverageRosterName(" NY_VAN_A_OB_18058585 ", "18058585")).toBe("NY_VAN_A_OB_18058585");
    expect(leverageRosterName("VAN B1_OB (TOTAL)", "18048241")).toBe("VAN B1_OB (TOTAL)_18048241");
  });

  it("matches the roster's suffixed name against a feed that leaves the suffix off, and against one that keeps it", () => {
    const clause = leverageScopeClause(scope(["Unilever-Nyeri"], ["ny_van_a_ob_18058585"]), Prisma.sql`"dsrName"`, Prisma.sql`distributor`);
    expect(clause.sql).toContain(`LOWER("dsrName" || '_' || distributor) IN`);
    expect(clause.sql).toContain(`LOWER("dsrName") IN`);
    expect(clause.values).toEqual(["ny_van_a_ob_18058585", "ny_van_a_ob_18058585"]);
  });

  it("leaves everything alone for an unscoped session and shows nothing to a scope with no vans", () => {
    expect(leverageScopeClause(null, Prisma.sql`n`, Prisma.sql`d`).sql.trim()).toBe("");
    expect(leverageScopeClause(scope(["Unilever-Nyeri"], []), Prisma.sql`n`, Prisma.sql`d`).sql).toContain("false");
  });

  it("gives a Team Leader with no Unilever principal no Leverage vans, even if a name happens to match", () => {
    const restricted = restrictToPrincipal(scope(["Suntory-Nairobi"], ["ny_van_a_ob_18058585"]), UNILEVER_PRINCIPAL);
    expect(leverageScopeClause(restricted, Prisma.sql`n`, Prisma.sql`d`).sql).toContain("false");
  });
});
