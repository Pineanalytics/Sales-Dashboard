import { describe, expect, it } from "vitest";
import { applyGuidedDays, checkGuidedLine, guidedDaysForWeek, guidedWeekStart, splitWeeksByLeader } from "../lib/guidedTargets";
import { buildTargetPacingPlan } from "../lib/targetPacing";

const day = (date: string) => new Date(`${date}T00:00:00Z`);

describe("grid week of a date", () => {
  it("runs Monday to Sunday, under the Sunday before", () => {
    expect(guidedWeekStart("2026-12-01")).toBe("2026-11-29");
    expect(guidedWeekStart("2026-12-06")).toBe("2026-11-29");
    expect(guidedWeekStart("2026-12-07")).toBe("2026-12-06");
    expect(guidedWeekStart("2026-12-31")).toBe("2026-12-27");
  });

  it("keeps a month that opens on a Sunday in its first week", () => {
    expect(guidedWeekStart("2026-11-01")).toBe("2026-11-01");
  });
});

describe("guidedDaysForWeek", () => {
  const guided = new Map([["2026-12-07", 30], ["2026-12-12", 10]]);

  it("gives the week's own days, Saturday included, with their shares", () => {
    const days = guidedDaysForWeek(day("2026-12-06"), guided)!;
    expect(days.map((d) => [d.date.toISOString().slice(0, 10), d.weight])).toEqual([["2026-12-07", 0.75], ["2026-12-12", 0.25]]);
  });

  it("says nothing for a week the plan does not cover", () => {
    expect(guidedDaysForWeek(day("2026-12-13"), guided)).toBeNull();
  });
});

describe("applyGuidedDays", () => {
  const guided = [
    { date: "2026-12-01", value: 100 },
    { date: "2026-12-07", value: 300 },
    { date: "2026-12-08", value: 400 },
    { date: "2026-12-14", value: 200 },
  ];
  const plan = (asOf: string, actuals: { date: string; revenue: number }[] = []) =>
    buildTargetPacingPlan({ year: 2026, monthIndex: 11, monthlyTarget: 1000, actuals, asOf: day(asOf) });

  it("shows the guided figure for each day and week", () => {
    const result = applyGuidedDays(plan("2026-12-08", [{ date: "2026-12-01", revenue: 250 }]), 2026, 11, guided);
    const on = (date: string) => result.dailyTargets.find((d) => d.date.toISOString().startsWith(date))!.targetValue;
    expect(on("2026-12-01")).toBe(100);
    expect(on("2026-12-08")).toBe(400);
    expect(on("2026-12-09")).toBe(0);
    expect(result.weeklyTargets.map((w) => w.targetValue)).toEqual([100, 700, 200, 0, 0]);
  });

  it("spreads what is left to sell over the days still open, in the guided proportions", () => {
    const result = applyGuidedDays(plan("2026-12-08", [{ date: "2026-12-01", revenue: 250 }]), 2026, 11, guided);
    // 750 to go over 400 (this week) + 200 (next week) of guided days from today
    expect(result.weeklyTargets.map((w) => Math.round(w.expectedRunRate))).toEqual([0, 500, 250, 0, 0]);
    expect(result.metrics.fullMonthBalance).toBe(750);
  });

  it("follows a later change to the monthly target", () => {
    const changed = buildTargetPacingPlan({ year: 2026, monthIndex: 11, monthlyTarget: 2000, actuals: [], asOf: day("2026-12-01") });
    expect(applyGuidedDays(changed, 2026, 11, guided).weeklyTargets.map((w) => w.targetValue)).toEqual([200, 1400, 400, 0, 0]);
  });

  it("leaves the plan alone without guided days", () => {
    const base = plan("2026-12-08");
    expect(applyGuidedDays(base, 2026, 11, [])).toBe(base);
  });
});

describe("splitWeeksByLeader", () => {
  it("gives key accounts their fixed amount, phased like the principal, and shares the rest by weight", () => {
    const split = splitWeeksByLeader([60, 40], [{ teamLeaderId: "key", weight: 1, fixedMonthly: 50 }, { teamLeaderId: "a", weight: 3 }, { teamLeaderId: "b", weight: 1 }]);
    expect(split.get("key")).toEqual([30, 20]);
    expect(split.get("a")).toEqual([22.5, 15]);
    expect(split.get("b")).toEqual([7.5, 5]);
  });

  it("adds up to each week to the cent", () => {
    const weeks = [100.01, 33.33];
    const split = splitWeeksByLeader(weeks, ["a", "b", "c"].map((id) => ({ teamLeaderId: id, weight: 1 })));
    weeks.forEach((week, i) => expect([...split.values()].reduce((s, v) => s + v[i], 0)).toBeCloseTo(week, 6));
  });
});

describe("checkGuidedLine", () => {
  const line = { principal: "X", mission: 300, weeks: [100, 200, 0, 0, 0], days: { "2026-12-01": 100, "2026-12-07": 200 } };

  it("passes a line whose days make up its weeks and month", () => {
    expect(checkGuidedLine(line, 2026, 11)).toEqual([]);
  });

  it("says which week does not match its days", () => {
    const problems = checkGuidedLine({ ...line, weeks: [200, 100, 0, 0, 0] }, 2026, 11);
    expect(problems.join(" ")).toContain("week 1");
  });
});
