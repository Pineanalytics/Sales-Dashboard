import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { teamLeaderSharedRep: { findMany } } }));

const { sharedPair, sharedRepCodes, sharedTeamLeadersByRep } = await import("@/lib/sharedReps");

describe("shared reps", () => {
  beforeEach(() => findMany.mockReset());

  it("stores a pair of Team Leaders in one order, whichever is picked first", () => {
    expect(sharedPair("b", "a")).toEqual(sharedPair("a", "b"));
  });

  it("gives a Team Leader the reps of every link they are either side of, once each", async () => {
    findMany.mockResolvedValue([{ employeeCode: "1013" }, { employeeCode: "338" }, { employeeCode: "1013" }]);
    expect(await sharedRepCodes({ id: "eve" })).toEqual(["1013", "338"]);
    expect(findMany.mock.calls[0][0].where).toEqual({ OR: [{ firstTeamLeader: { id: "eve" } }, { secondTeamLeader: { id: "eve" } }] });
  });

  it("names both Team Leaders against a shared rep", async () => {
    findMany.mockResolvedValue([
      { employeeCode: "1013", firstTeamLeader: { name: "Eve Theuri" }, secondTeamLeader: { name: "Nickley" } },
      { employeeCode: "1013", firstTeamLeader: { name: "Eve Theuri" }, secondTeamLeader: { name: "Lydiah John" } },
    ]);
    expect((await sharedTeamLeadersByRep()).get("1013")).toEqual(["Eve Theuri", "Nickley", "Lydiah John"]);
  });
});
