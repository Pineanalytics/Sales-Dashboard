import { describe, expect, it } from "vitest";
import { REP_CALL_COLUMNS, REP_DAY_COLUMNS, REP_UNIVERSE_COLUMNS, REP_UNIVERSE_FEED, powerQueryScript } from "@/lib/dataFeedScript";
import {
  buildUniverse,
  callBuilders,
  indexUniverse,
  isWinBack,
  outletStatus,
  repDayBuilders,
  resolveActivityPeriod,
  resolveUniversePeriod,
  salesRole,
  toCsv,
  universeKey,
  universeBuilders,
  weekStart,
  type OutletCall,
  type RepOutletPair,
} from "@/lib/repUniverse/build";

const now = new Date("2026-12-08T09:00:00Z");
const today = new Date("2026-12-08T00:00:00Z");

const pair = (over: Partial<RepOutletPair>): RepOutletPair => ({
  source: "pine", repKey: "pine:P1", repCode: "P1", repName: "Ann", principal: "Mars", role: "Secondary Sales", teamLeader: "Alice", rosterActive: true, basisRank: 1,
  outletId: "O1", outletName: "Shop 1", visits: 10, productiveVisits: 8, weeksVisited: 10, value: 8000, lines: 20, firstVisit: "2026-09-07", lastVisit: "2026-11-30",
  usualDay: 1, lastCall: "2026-12-07", lastPurchase: "2026-12-07", lastPurchaseBeforeWindow: "2026-08-31", ...over,
});

describe("periods", () => {
  it("takes the three full months before this one as the universe window, in Nairobi time", () => {
    const p = resolveUniversePeriod(null, now);
    expect([p.start.toISOString().slice(0, 10), p.end.toISOString().slice(0, 10)]).toEqual(["2026-09-01", "2026-12-01"]);
    // 22:00 UTC on 31 Dec is already 1 Jan in Nairobi.
    const jan = resolveUniversePeriod("last3m", new Date("2026-12-31T22:00:00Z"));
    expect(jan.start.toISOString().slice(0, 10)).toBe("2026-10-01");
    const rolling = resolveUniversePeriod("last90", now);
    expect([rolling.start.toISOString().slice(0, 10), rolling.end.toISOString().slice(0, 10)]).toEqual(["2026-09-09", "2026-12-08"]);
  });

  it("covers the activity periods up to and including today", () => {
    const range = (v: string) => { const p = resolveActivityPeriod(v, now); return [p.start, p.end].map((d) => d.toISOString().slice(0, 10)); };
    expect(range("month")).toEqual(["2026-12-01", "2026-12-09"]);
    expect(range("week")).toEqual(["2026-12-07", "2026-12-09"]);
    expect(range("lastmonth")).toEqual(["2026-11-01", "2026-12-01"]);
    expect(range("last30")).toEqual(["2026-11-09", "2026-12-09"]);
    expect(range("nonsense")).toEqual(range("month"));
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
  });
});

describe("outlet status and win-back", () => {
  it("bands days since the last purchase", () => {
    expect([0, 30, 31, 90, 91, 180, 181, null].map(outletStatus)).toEqual([
      "Active", "Active", "Dormant", "Dormant", "Lapsed", "Lapsed", "Not bought in 180 days", "Not bought in 180 days",
    ]);
  });

  it("counts a sale after more than 30 days without one as a win-back", () => {
    expect(isWinBack(true, 31)).toBe(true);
    expect(isWinBack(true, null)).toBe(true);
    expect(isWinBack(true, 30)).toBe(false);
    expect(isWinBack(false, 100)).toBe(false);
  });
});

describe("universe allocation", () => {
  it("allocates each outlet once per principal, to the active rep who served it most", () => {
    const rows = buildUniverse(
      [
        pair({}),
        pair({ repKey: "pine:P2", repName: "Ben", visits: 2, productiveVisits: 1 }),
        // Left the company: most visits but no call in the last 30 days.
        pair({ repKey: "pine:P4", repName: "Dan", visits: 20, lastCall: "2026-10-14", lastVisit: "2026-10-14", lastPurchase: "2026-10-14" }),
        // Another principal at the same outlet has its own universe.
        pair({ repKey: "pine:P3", repName: "Cat", principal: "Nestle", visits: 3 }),
      ],
      new Map(),
      today
    );
    const mars = rows.filter((r) => r.pair.principal === "Mars");
    expect(mars.map((r) => [r.pair.repName, r.allocated, r.allocatedTo.repName, r.repsServing])).toEqual([
      ["Ann", true, "Ann", 3],
      ["Ben", false, "Ann", 3],
      ["Dan", false, "Ann", 3],
    ]);
    expect(rows.find((r) => r.pair.principal === "Nestle")).toMatchObject({ allocated: true, type: "Core" });
    expect(rows.find((r) => r.pair.repName === "Dan")?.repActive).toBe(false);
  });

  it("keeps Primary and Secondary Sales apart: each profile has its own universe of the same outlet", () => {
    const rows = buildUniverse(
      [pair({}), pair({ repKey: "pine:P9", repName: "Pia", role: "Primary Sales", visits: 2, productiveVisits: 2 })],
      new Map(),
      today
    );
    expect(rows.map((r) => [r.pair.repName, r.pair.role, r.allocated, r.repsServing]).sort()).toEqual([
      ["Ann", "Secondary Sales", true, 1],
      ["Pia", "Primary Sales", true, 1],
    ]);
    expect(universeKey("pine", "Mars", "Secondary Sales", "O1")).toBe("pine|mars|secondary|O1");
    expect([salesRole("SECONDARY"), salesRole("Primary Sales"), salesRole(null)]).toEqual(["Secondary Sales", "Primary Sales", "Primary Sales"]);
  });

  it("puts outlets that bought before the window but were not worked in it into the win-back pool", () => {
    const rows = buildUniverse(
      [
        pair({ outletId: "O9", visits: 0, productiveVisits: 0, firstVisit: null, lastVisit: null, lastPurchase: "2026-07-13", lastPurchaseBeforeWindow: "2026-07-13", lastCall: "2026-07-13" }),
        pair({ outletId: "O1" }),
        // Never bought and not worked in the window: not in the universe.
        pair({ outletId: "O8", visits: 0, lastPurchase: null, lastPurchaseBeforeWindow: null }),
      ],
      new Map(),
      today
    );
    expect(rows.map((r) => [r.pair.outletId, r.type, r.status]).sort()).toEqual([
      ["O1", "Core", "Active"],
      ["O9", "Win-back pool", "Lapsed"],
    ]);
    const index = indexUniverse(rows, "window");
    expect([index.coreSize.get("pine:P1"), index.winBackSize.get("pine:P1")]).toEqual([1, 1]);
  });
});

describe("csv", () => {
  const period = resolveUniversePeriod(null, now);
  const rows = buildUniverse([pair({})], new Map(), today);
  const index = indexUniverse(rows, period.label);

  it("serves every column the feeds list", () => {
    const call: OutletCall = {
      source: "pine", date: "2026-12-07", repKey: "pine:P2", repCode: "P2", repName: "Ben", principal: "Mars", role: "Secondary Sales", teamLeader: "Alice",
      outletId: "O1", outletName: "=Shop", timeIn: "08:20:00", timeOut: null, productive: true, value: 1000, lines: 3, previousPurchase: "2026-10-01", basisRank: 3,
    };
    for (const [columns, builders] of [
      [REP_UNIVERSE_COLUMNS, universeBuilders(period)],
      [REP_CALL_COLUMNS, callBuilders(index, new Map())],
      [REP_DAY_COLUMNS, repDayBuilders(index)],
    ] as const) {
      expect(columns.filter((c) => !(c in builders))).toEqual([]);
    }
    const csv = toCsv([call], ["Outlet", "Win-back", "In Universe", "Allocated Rep", "Own Universe", "Days Since Previous Purchase"], callBuilders(index, new Map()));
    expect(csv).toBe("Outlet,Win-back,In Universe,Allocated Rep,Own Universe,Days Since Previous Purchase\r\n'=Shop,Yes,Yes,Ann,No,67\r\n");
  });

  it("measures a rep-day against the rep's own universe", () => {
    const builders = repDayBuilders(index);
    const day = {
      source: "pine" as const, date: "2026-12-07", repKey: "pine:P1", repName: "Ann", principal: "Mars", teamLeader: "Alice", role: "Secondary Sales",
      firstMinutes: 8 * 60 + 20, lastMinutes: 16 * 60 + 45, calls: 4, productive: 3, outlets: ["O1", "O1", "O2", "O3"], productiveOutlets: ["O1", "O2"],
      lines: 6, linesCalls: 3, value: 3000, intervalSum: 60, intervalCount: 3,
    };
    expect(["First Call", "Hours Worked", "Start Band", "Close Band", "Strike Rate %", "Outlets Visited", "Universe Size", "Universe Outlets Visited", "Universe Outlets Productive"].map((c) => builders[c](day)))
      .toEqual(["08:20:00", 8.42, "8:00 - 8:30", "4:30 - 5:00 pm", 75, 3, 1, 1, 1]);
    expect(["Working Day", "Late Start (after 9:30)"].map((c) => builders[c](day))).toEqual(["Yes", "No"]);
    // 12 Dec 2026 is Jamhuri Day (and a Saturday); 25 Dec is Christmas. 9:31 is a late start, 9:30 is not.
    expect(builders["Working Day"]({ ...day, date: "2026-12-12" })).toBe("No");
    expect(builders["Working Day"]({ ...day, date: "2026-12-25" })).toBe("No");
    expect(builders["Late Start (after 9:30)"]({ ...day, firstMinutes: 9 * 60 + 31 })).toBe("Yes");
    expect(builders["Late Start (after 9:30)"]({ ...day, firstMinutes: 9 * 60 + 30 })).toBe("No");
    expect(builders["Late Start (after 9:30)"]({ ...day, firstMinutes: null })).toBeNull();
  });

  it("writes a Power Query script with the universe period", () => {
    const script = powerQueryScript({ baseUrl: "https://example.test", feed: REP_UNIVERSE_FEED, key: "pfk_x" });
    expect(script).toContain('Period = "last3m"');
    expect(script).toContain('RelativePath = "api/feeds/rep-universe"');
    expect(script).toContain('{"Last Purchase", type date}');
  });
});

describe("principal basis (Pine reps under several principals)", () => {
  it("names why a rep's visits count for a principal", async () => {
    const { principalBasis } = await import("@/lib/repUniverse/build");
    expect([1, 2, 3].map((rank) => principalBasis("pine", rank))).toEqual(["Roster principal", "Team Leader assignment", "Sold on the visit"]);
    expect(principalBasis("eabl", 1)).toBe("System principal");
  });

  it("keeps one universe per principal when the same rep works an outlet for two of them", () => {
    const rows = buildUniverse(
      [
        pair({ principal: "Mars", repKey: "pine:P1", visits: 10 }),
        pair({ principal: "Weetabix", repKey: "pine:P1", visits: 2, productiveVisits: 2, value: 0, lines: 0, basisRank: 3 }),
        pair({ principal: "Weetabix", repKey: "pine:W1", repName: "Wendy", visits: 6 }),
      ],
      new Map(),
      today
    );
    const weetabix = rows.filter((r) => r.pair.principal === "Weetabix");
    expect(rows.filter((r) => r.pair.principal === "Mars").map((r) => r.allocated)).toEqual([true]);
    expect(weetabix.find((r) => r.allocated)?.pair.repName).toBe("Wendy");
    expect(weetabix.map((r) => r.pair.repKey).sort()).toEqual(["pine:P1", "pine:W1"]);
  });
});
