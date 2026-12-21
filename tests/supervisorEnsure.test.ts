import { describe, expect, it } from "vitest";
import { planSupervisorLink, type SupervisorLinkFacts } from "@/lib/supervisorEnsure";

const facts = (over: Partial<SupervisorLinkFacts> = {}): SupervisorLinkFacts => ({
  login: { name: "Milkah wambui", email: "Milkah.Wambui@pinefrost.co.ke" },
  supervisors: [
    { id: "s-sarah", name: "Sarah", email: null, directHodId: "hod-alex" },
    { id: "s-eve", name: "Eve", email: "eve.theuri@pinefrost.co.ke", directHodId: "hod-mburu" },
  ],
  teamLeaders: [
    { id: "tl-sarah", name: "Sarah", email: null, kind: "SUPERVISOR_TEAM", supervisorId: "s-sarah", directHodId: null },
    { id: "tl-milkah", name: "Milkah Wambui", email: "milkah.wambui@pinefrost.co.ke", kind: "SUPERVISOR_TEAM", supervisorId: null, directHodId: "hod-alex" },
    { id: "tl-real", name: "Benson Mbivi", email: "benson.mbivi@pinefrost.co.ke", kind: "TEAM_LEADER", supervisorId: "s-lucy", directHodId: null },
  ],
  ...over,
});

describe("planSupervisorLink", () => {
  it("builds a missing supervisor from the roster's stand-in, keeping the roster spelling and the Head of Sales", () => {
    const plan = planSupervisorLink(facts());
    expect(plan).toEqual({ supervisorId: null, name: "Milkah Wambui", directHodId: "hod-alex", standIn: { id: "tl-milkah", name: "Milkah Wambui" } });
  });

  it("matches the login to an existing supervisor by email or by name, whatever the case", () => {
    expect(planSupervisorLink(facts({ login: { name: "EVE", email: "someone@pinefrost.co.ke" } })).supervisorId).toBe("s-eve");
    expect(planSupervisorLink(facts({ login: { name: "x", email: "EVE.THEURI@pinefrost.co.ke" } })).supervisorId).toBe("s-eve");
  });

  it("never turns a real team leader into a supervisor", () => {
    const plan = planSupervisorLink(facts({ login: { name: "Benson Mbivi", email: "benson.mbivi@pinefrost.co.ke" } }));
    expect(plan.standIn).toBeNull();
    expect(plan.supervisorId).toBeNull();
  });

  it("names a supervisor who is not on the roster at all from the login", () => {
    const plan = planSupervisorLink(facts({ login: { name: "", email: "new.person@pinefrost.co.ke" } }));
    expect(plan).toEqual({ supervisorId: null, name: "new.person", directHodId: null, standIn: null });
  });
});
