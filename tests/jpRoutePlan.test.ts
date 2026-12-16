import { describe, expect, it } from "vitest";
import { routePlanRates, routePlanWindow, routeSourceLabel } from "@/lib/jpRoutePlan";
import { monthWindow } from "@/lib/jpAdherence";

describe("routePlanWindow", () => {
  it("measures the running month through today in Kenya time", () => {
    // 22:30 UTC on 15 Dec is already 16 Dec in Nairobi.
    const win = routePlanWindow(monthWindow("2026", 11), new Date("2026-12-15T22:30:00Z"));
    expect(win.measuredEnd.toISOString()).toBe("2026-12-17T00:00:00.000Z");
    expect(win.dueDays).toBe(16);
    expect(win.periodDays).toBe(31);
    expect(win.previousStart.toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });

  it("measures a finished month in full", () => {
    const win = routePlanWindow(monthWindow("2026", 10), new Date("2026-12-16T09:00:00Z"));
    expect(win.measuredEnd.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(win.dueDays).toBe(30);
    expect(win.previousStart.toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });

  it("counts nothing as due for a month that has not started", () => {
    const win = routePlanWindow(monthWindow("2027", 0), new Date("2026-12-16T09:00:00Z"));
    expect(win.measuredEnd.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(win.dueDays).toBe(0);
  });

  it("takes the fallback route from the previous calendar month across a year end", () => {
    expect(routePlanWindow(monthWindow("2027", 0)).previousStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("routePlanRates", () => {
  it("scores covered over due, and sold over covered", () => {
    expect(routePlanRates(3, 2, 1)).toEqual({ adherencePct: 66.7, strikeRatePct: 50, status: "Below Target" });
    expect(routePlanRates(10, 9, 9)).toEqual({ adherencePct: 90, strikeRatePct: 100, status: "Excellent" });
  });

  it("marks a rep with nothing due as having no route rather than 0%", () => {
    expect(routePlanRates(0, 0, 0)).toEqual({ adherencePct: 0, strikeRatePct: 0, status: "No route" });
  });
});

describe("routeSourceLabel", () => {
  it("labels where each rep's route came from", () => {
    expect(routeSourceLabel("plan")).toBe("Uploaded plan");
    expect(routeSourceLabel("previous")).toBe("Previous month");
    expect(routeSourceLabel("none")).toBe("No route");
  });
});
