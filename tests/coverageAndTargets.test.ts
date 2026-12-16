import { describe, expect, it } from "vitest";
import { COVERAGE_MONTH_COLUMNS, COVERAGE_MONTHLY_FEED, PRINCIPAL_MONTHLY_COLUMNS, PRINCIPAL_SUMMARY_COLUMNS, dataFeedById, feedsForKey } from "@/lib/dataFeedScript";
import { coverageMonthBuilders, resolveCoveragePeriod, rollupCoverageMonths, storedCoverageRow, universeKey, type RepDayRow, type UniverseIndex } from "@/lib/repUniverse/build";
import { MONTHLY_TARGET_BUILDERS, monthlyVsTarget, periodTargets, resolveMonthlyPeriod, resolvePrincipalPeriod, summaryBuilders, withTargets, type SummaryRow } from "@/lib/principalPerformance/build";
import { isKenyaWorkingDay } from "@/lib/kenyaBusinessCalendar";

const NOW = new Date("2026-12-16T09:00:00Z"); // Wednesday 16 Dec 2026, Nairobi

const workingDays = (from: string, toInclusive: string) => {
  let n = 0;
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${toInclusive}T00:00:00Z`); d = new Date(d.getTime() + 86_400_000)) if (isKenyaWorkingDay(d.toISOString().slice(0, 10))) n += 1;
  return n;
};

describe("periodTargets", () => {
  const targets = [
    { principal: "Mars-Nairobi", month: "2026-12", target: 2_200_000 },
    { principal: "Mars-Nairobi", month: "2026-11", target: 1_000_000 },
    { principal: "Nestle-Nairobi", month: "2026-12", target: 500_000 },
  ];

  it("prorates the running month to date by working days and keeps the whole month as the full target", () => {
    const t = periodTargets(resolvePrincipalPeriod("month", NOW), targets, NOW).get("mars-nairobi")!;
    const share = workingDays("2026-12-01", "2026-12-16") / workingDays("2026-12-01", "2026-12-31");
    expect(t.toDate).toBeCloseTo(2_200_000 * share, 2);
    expect(t.full).toBeCloseTo(2_200_000, 2);
    expect(t.daysLeft).toBe(workingDays("2026-12-17", "2026-12-31"));
  });

  it("counts a finished month in full with no days left", () => {
    const t = periodTargets(resolvePrincipalPeriod("lastmonth", NOW), targets, NOW).get("mars-nairobi")!;
    expect(t).toMatchObject({ toDate: 1_000_000, full: 1_000_000, daysLeft: 0 });
  });

  it("takes each month's share of a rolling period", () => {
    const t = periodTargets(resolvePrincipalPeriod("last30", NOW), targets, NOW).get("mars-nairobi")!;
    const nov = (1_000_000 * workingDays("2026-11-17", "2026-11-30")) / workingDays("2026-11-01", "2026-11-30");
    const dec = (2_200_000 * workingDays("2026-12-01", "2026-12-16")) / workingDays("2026-12-01", "2026-12-31");
    expect(t.toDate).toBeCloseTo(nov + dec, 2);
  });

  it("puts targets on the summary, adds a row for a targeted principal with no sales, and fills the target columns", () => {
    const period = resolvePrincipalPeriod("lastmonth", NOW);
    const base = { sales: 0, grossProfit: 0, invoiced: 0, creditNotes: 0, collected: 0, invoices: 0, outlets: 0, purchasedQty: 0, purchasedValue: 0, soldQty: 0, skusSold: 0, goodSkus: 0, averageSkus: 0, badSkus: 0, stuckSkus: 0, topSku: null, topSkuSales: null, onHandValue: 0, totalDebts: 0, balanceDue: 0, debtOver3Months: 0, debtBasis: "No debt", target: null };
    const rows: SummaryRow[] = [{ ...base, principal: "MARS-Nairobi", sales: 1_100_000 }, { ...base, principal: "Weetabix-Nairobi", sales: 50 }];
    const out = withTargets(rows, periodTargets(period, [...targets, { principal: "Godrej-Nairobi", month: "2026-11", target: 300_000 }], NOW));
    const b = summaryBuilders(period, null);
    const mars = out.find((r) => r.principal === "MARS-Nairobi")!;
    expect(b.Target(mars)).toBe(1_000_000);
    expect(b["Achievement %"](mars)).toBe(110);
    expect(b["Variance To Target"](mars)).toBe(100_000);
    expect(b["Balance To Full Target"](mars)).toBe(0);
    expect(b["Required Sales Per Working Day"](mars)).toBeNull();
    expect(b.Target(out.find((r) => r.principal === "Weetabix-Nairobi")!)).toBeNull();
    const godrej = out.find((r) => r.principal === "Godrej-Nairobi")!;
    expect([godrej.sales, b.Target(godrej), b["Achievement %"](godrej)]).toEqual([0, 300_000, 0]);
  });

  it("serves the target columns next to Sales", () => {
    const i = PRINCIPAL_SUMMARY_COLUMNS.indexOf("Sales");
    expect(PRINCIPAL_SUMMARY_COLUMNS.slice(i, i + 4)).toEqual(["Sales", "Target", "Achievement %", "Variance To Target"]);
  });
});

describe("coverage-monthly feed", () => {
  const day = (over: Partial<RepDayRow>): RepDayRow => ({
    source: "pine", date: "2026-12-01", repKey: "pine:E1", repName: "Ann", principal: "Mars-Nairobi", teamLeader: "TL One", role: "Secondary Sales",
    firstMinutes: 480, lastMinutes: 960, calls: 3, productive: 2, outlets: ["A", "B", "C"], productiveOutlets: ["A", "B"], lines: 4, linesCalls: 2, value: 1000, intervalSum: 0, intervalCount: 0,
    ...over,
  });

  it("is registered with whole-month periods", () => {
    expect(dataFeedById("coverage-monthly")).toBe(COVERAGE_MONTHLY_FEED);
    expect(resolveCoveragePeriod("last3", NOW).start.toISOString().slice(0, 10)).toBe("2026-10-01");
    expect(resolveCoveragePeriod("lastmonth", NOW).end.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(resolveCoveragePeriod(null, NOW).value).toBe("last3");
  });

  it("counts each outlet once a month, per rep and principal, with productivity and the latest team leader", () => {
    const rows = rollupCoverageMonths([
      day({}),
      day({ date: "2026-12-02", outlets: ["A", "D"], productiveOutlets: ["D"], calls: 2, productive: 1, teamLeader: "TL Two", value: 500 }),
      day({ date: "2026-11-30", outlets: ["A"], productiveOutlets: [] }),
      day({ principal: "Nestle-Nairobi", outlets: ["A"], productiveOutlets: ["A"] }),
    ]);
    expect(rows).toHaveLength(3);
    const dec = rows.find((r) => r.month === "2026-12" && r.principal === "Mars-Nairobi")!;
    const universe: UniverseIndex = {
      allocatedRep: new Map([
        [universeKey("pine", "Mars-Nairobi", "Secondary Sales", "A"), { repKey: "pine:E1", repName: "Ann", type: "Core", status: "Active" }],
        [universeKey("pine", "Mars-Nairobi", "Secondary Sales", "Z"), { repKey: "pine:E1", repName: "Ann", type: "Core", status: "Active" }],
        [universeKey("pine", "Mars-Nairobi", "Secondary Sales", "B"), { repKey: "pine:E2", repName: "Bob", type: "Core", status: "Active" }],
      ]),
      coreSize: new Map([["pine:E1", 2]]),
      winBackSize: new Map(),
      windowLabel: "Last 3 full months",
    };
    const b = coverageMonthBuilders(universe);
    const cells = Object.fromEntries(COVERAGE_MONTH_COLUMNS.map((c) => [c, b[c](dec)]));
    expect(cells).toMatchObject({
      Month: "2026-12", "Month Start": "2026-12-01", System: "Pine SalesEdge", "Principal Brand": "Mars", "Team Leader": "TL Two", "Rep Code": "E1", "Sales Role": "Secondary Sales",
      "Days Worked": 2, Calls: 5, "Productive Calls": 3, "Strike Rate %": 60, "Coverage (Outlets Visited)": 4, "Productive Outlets": 3, "Productivity %": 75,
      "Avg Outlets Per Day": 2.5, "Sales Value": 1500, "Sales Per Productive Outlet": 500, "Universe Size": 2, "Universe Outlets Visited": 1, "Universe Coverage %": 50,
      "Universe Outlets Productive": 1, "Universe Productivity %": 100,
    });
    for (const column of COVERAGE_MONTH_COLUMNS) expect(b[column], column).toBeTypeOf("function");
    expect(cells["Data Source"]).toBe("Visits");
  });

  it("serves a Pine month older than the visits kept from the monthly coverage table, leaving visit-only columns empty", () => {
    const row = storedCoverageRow({ month: "2026-07", principal: "Mars-Nairobi", role: "Primary Sales", repKey: "pine:E9", repName: "Zed", teamLeader: "TL One", coverage: 120, productive: 90 });
    const empty: UniverseIndex = { allocatedRep: new Map(), coreSize: new Map([["pine:E9", 50]]), winBackSize: new Map(), windowLabel: "w" };
    const b = coverageMonthBuilders(empty);
    const cells = Object.fromEntries(COVERAGE_MONTH_COLUMNS.map((c) => [c, b[c](row)]));
    expect(cells).toMatchObject({ Month: "2026-07", "Data Source": "Monthly coverage table", "Team Leader": "TL One", "Coverage (Outlets Visited)": 120, "Productive Outlets": 90, "Productivity %": 75 });
    for (const c of ["Days Worked", "Calls", "Strike Rate %", "Sales Value", "Universe Size", "Universe Coverage %", "Universe Window"]) expect(cells[c], c).toBeNull();
  });
});

describe("principal-monthly feed", () => {
  it("is in the Principal Performance pack, so an existing pack key reads it", () => {
    expect(feedsForKey("principal-pack")).toContain("principal-monthly");
  });

  it("covers whole months up to this one", () => {
    expect(resolveMonthlyPeriod("ytd", NOW).months).toHaveLength(12);
    expect(resolveMonthlyPeriod("last3", NOW).months).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(resolveMonthlyPeriod("last6", NOW).start.toISOString().slice(0, 10)).toBe("2026-07-01");
    expect(resolveMonthlyPeriod(null, NOW).value).toBe("ytd");
  });

  it("puts each month against its own target, with the running month to date", () => {
    const months = ["2026-11", "2026-12"];
    const rows = monthlyVsTarget(
      [
        { month: "2026-11", principal: "Mars-Nairobi", sales: 1_100_000, grossProfit: 220_000 },
        { month: "2026-12", principal: "Mars-Nairobi", sales: 600_000, grossProfit: 90_000 },
        { month: "2026-12", principal: "Weetabix-Nairobi", sales: 40_000, grossProfit: 4_000 },
        { month: "2026-08", principal: "Mars-Nairobi", sales: 999, grossProfit: 1 },
      ],
      [
        { principal: "MARS-Nairobi", month: "2026-11", target: 1_000_000 },
        { principal: "Mars-Nairobi", month: "2026-12", target: 2_200_000 },
        { principal: "Godrej-Nairobi", month: "2026-12", target: 300_000 },
      ],
      months,
      NOW
    );
    expect(rows.map((r) => [r.month, r.principal])).toEqual([
      ["2026-11", "Mars-Nairobi"],
      ["2026-12", "Godrej-Nairobi"],
      ["2026-12", "Mars-Nairobi"],
      ["2026-12", "Weetabix-Nairobi"],
    ]);
    const cells = (r: (typeof rows)[number]) => Object.fromEntries(PRINCIPAL_MONTHLY_COLUMNS.map((c) => [c, MONTHLY_TARGET_BUILDERS[c](r)]));
    expect(cells(rows[0])).toMatchObject({ "Month Status": "Complete", Sales: 1_100_000, Target: 1_000_000, "Achievement %": 110, "Variance To Target": 100_000, "Target To Date": 1_000_000, "GP %": 20, "Working Days Elapsed": workingDays("2026-11-01", "2026-11-30") });
    const dec = cells(rows[2]);
    const total = workingDays("2026-12-01", "2026-12-31");
    const elapsed = workingDays("2026-12-01", "2026-12-16");
    expect(dec).toMatchObject({ "Month Status": "In progress", Target: 2_200_000, "Achievement %": 27.3, "Working Days": total, "Working Days Elapsed": elapsed });
    expect(dec["Target To Date"]).toBeCloseTo((2_200_000 * elapsed) / total, 2);
    expect(cells(rows[1])).toMatchObject({ Sales: 0, Target: 300_000, "Achievement %": 0 });
    expect(cells(rows[3])).toMatchObject({ Sales: 40_000, Target: null, "Achievement %": null, "Variance To Target": null });
  });
});
