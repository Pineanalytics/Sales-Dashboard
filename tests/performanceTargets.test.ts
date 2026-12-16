import { describe, expect, it } from "vitest";
import { buildTargetComparison, targetShare } from "@/lib/performanceAnalysis/targets";
import type { PerfLine } from "@/lib/performanceAnalysis/types";

const line = (month: string, principal: string, sales: number, gp = sales * 0.1): PerfLine => ({
  month, doc: "invoice", customerCode: "C1", customerName: "Shop", rep: "Rep", principal, itemCode: "I1", itemName: "Item", warehouse: "Main", cases: 1, sales, gp,
});

describe("targetShare", () => {
  it("is the whole target for a finished month", () => {
    expect(targetShare("2026-11", "2026-12-16", false).share).toBe(1);
  });
  it("pro-rates the month in progress by Kenyan working days", () => {
    // December 2026 in the dashboard's Kenyan calendar: 12 working days from 1 to 16 Dec (Jamhuri Day falls on a Saturday) and 22 in
    // the month (23 weekdays less Christmas Day; Boxing Day is a Saturday).
    const s = targetShare("2026-12", "2026-12-16", true);
    expect(s.elapsed).toBe(12);
    expect(s.total).toBe(22);
    expect(s.share).toBeCloseTo(12 / 22);
  });
});

describe("buildTargetComparison", () => {
  const lines = [line("2026-11", "Mars", 900), line("2026-11", "EABL", 500), line("2026-12", "Mars", 300), line("2026-10", "Mars", 999)];
  const targets = [
    { month: "2026-11", principal: "Mars", target: 1000 },
    { month: "2026-12", principal: "Mars", target: 700 },
    { month: "2026-12", principal: "Mars", target: 350 }, // a second branch of the same brand
    { month: "2026-11", principal: "Nestle", target: 200 },
  ];
  const t = buildTargetComparison(lines, targets, { scope: ["2026-11", "2026-12"], asOf: "2026-12-16", mtd: true });

  it("compares each month, summing branch targets to the principal", () => {
    const nov = t.months[0];
    expect(nov).toMatchObject({ month: "2026-11", inProgress: false, target: 1200, targetToDate: 1200, sales: 1400 });
    expect(nov.principals.find((r) => r.principal === "Mars")).toMatchObject({ target: 1000, sales: 900, achievement: 90, gap: -100 });
    expect(nov.principals.find((r) => r.principal === "EABL")).toMatchObject({ target: null, achievement: null, gap: null, sales: 500 });
    expect(nov.principals.find((r) => r.principal === "Nestle")).toMatchObject({ target: 200, sales: 0, achievement: 0, gap: -200 });
  });
  it("pro-rates the month in progress and leaves months outside the period out", () => {
    const dec = t.months[1];
    expect(dec.inProgress).toBe(true);
    expect(dec.target).toBe(1050);
    expect(dec.targetToDate).toBeCloseTo((1050 * 12) / 22);
    expect(dec.achievement).toBe(52.4);
    expect(t.total.sales).toBe(1700);
    expect(t.total.targetToDate).toBeCloseTo(1200 + (1050 * 12) / 22);
    expect(t.progress).toEqual({ month: "2026-12", elapsed: 12, total: 22 });
    expect(t.principals.find((r) => r.principal === "Mars")).toMatchObject({ sales: 1200, target: 2050 });
  });
  it("says when there is nothing to compare against", () => {
    expect(buildTargetComparison(lines, [], { scope: ["2026-11"], asOf: "2026-12-16", mtd: false }).hasTargets).toBe(false);
  });
});
