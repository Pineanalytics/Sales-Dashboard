import { describe, expect, it } from "vitest";
import { isEmail, parseReportsTo, reportsToValue } from "@/lib/teamLeaderEntry";
import { buildRosterHierarchy } from "@/lib/rosterHierarchy";
import { buildHodRanking, buildSupervisorRanking, DIRECT_HOD_GROUP_PREFIX, type TlRankingRow } from "@/lib/tlRanking";

describe("team leader entry", () => {
  it("reads the Reports to choice: a Supervisor or a Head of Sales directly, never both", () => {
    expect(parseReportsTo("supervisor:s1")).toEqual({ supervisorId: "s1", directHodId: null });
    expect(parseReportsTo("hod:h1")).toEqual({ supervisorId: null, directHodId: "h1" });
    expect(parseReportsTo("")).toEqual({ supervisorId: null, directHodId: null });
    expect(parseReportsTo("manager:m1")).toBeNull();
    expect(parseReportsTo("hod:")).toBeNull();
    expect(reportsToValue({ supervisorId: "s1", directHodId: "h1" })).toBe("supervisor:s1");
    expect(reportsToValue({ supervisorId: null, directHodId: "h1" })).toBe("hod:h1");
    expect([isEmail("a@pinefrost.co.ke"), isEmail("not an email")]).toEqual([true, false]);
  });

  it("places a Team Leader with no Supervisor under the Head of Sales they report to directly", () => {
    const tree = buildRosterHierarchy(
      [
        { id: "tl-a", name: "Ann", supervisorId: "sup-1" },
        { id: "tl-b", name: "Ben", supervisorId: null, directHodId: "hod-1" },
        // A Supervisor that resolves wins over a direct line.
        { id: "tl-c", name: "Cat", supervisorId: "sup-1", directHodId: "hod-1" },
        { id: "tl-d", name: "Dan", supervisorId: null, directHodId: "hod-gone" },
      ],
      [{ id: "sup-1", name: "Lucy", managerId: null, directHodId: "hod-1" }],
      [],
      [{ id: "hod-1", name: "Mburu", directorId: null }],
      []
    );
    const hod = tree.unassignedHods[0];
    expect(hod.directTeamLeaders.map((tl) => tl.name)).toEqual(["Ben"]);
    expect(hod.directSupervisors[0].teamLeaders.map((tl) => tl.name)).toEqual(["Ann", "Cat"]);
    expect(tree.unassignedTeamLeaders.map((tl) => tl.name)).toEqual(["Dan"]);
  });

  it("rolls a directly-reporting Team Leader up to their Head of Sales in TL Ranking", () => {
    const row = (id: string, name: string, target: number, revenue: number): TlRankingRow => ({
      teamLeaderId: id, teamLeaderName: name, mtdTarget: target, mtdRevenue: revenue, achievedPct: (revenue / target) * 100, principals: [name],
    });
    const hods = [{ id: "hod-1", name: "Mburu" }];
    const supervisorRanking = buildSupervisorRanking(
      [row("tl-a", "Ann", 100, 50), row("tl-b", "Ben", 200, 150), row("tl-z", "Zed", 10, 1)],
      [
        { id: "tl-a", name: "Ann", supervisorId: "sup-1" },
        { id: "tl-b", name: "Ben", supervisorId: null, directHodId: "hod-1" },
        { id: "tl-z", name: "Zed", supervisorId: null, directHodId: null },
      ],
      [{ id: "sup-1", name: "Lucy" }],
      hods
    );
    const direct = supervisorRanking.rankings.find((r) => r.supervisorId === `${DIRECT_HOD_GROUP_PREFIX}hod-1`)!;
    expect(direct.supervisorName).toBe("Mburu (direct Team Leaders)");
    expect(direct.teamLeaders.map((tl) => tl.teamLeaderName)).toEqual(["Ben"]);
    expect(supervisorRanking.unassignedTeamLeaders.map((tl) => tl.teamLeaderName)).toEqual(["Zed"]);

    const hodRanking = buildHodRanking(supervisorRanking.rankings, [{ id: "sup-1", name: "Lucy", managerId: null, directHodId: "hod-1" }], [], hods);
    expect(hodRanking.rankings).toHaveLength(1);
    expect(hodRanking.rankings[0]).toMatchObject({ managerName: "Mburu", mtdTarget: 300, mtdRevenue: 200 });
    expect(hodRanking.unassignedSupervisors).toEqual([]);
  });
});
