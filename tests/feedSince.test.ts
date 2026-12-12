import { describe, expect, it } from "vitest";
import { MAX_SINCE_DAYS, parseSince, sinceWindow } from "@/lib/feedSince";
import { DATA_FEEDS, powerQueryScript } from "@/lib/dataFeedScript";

// 12 Dec 2026, 10:00 in Nairobi.
const now = new Date("2026-12-12T07:00:00Z");

describe("parseSince", () => {
  it("is optional", () => {
    expect(parseSince(null, now)).toEqual({ since: null, error: null });
    expect(parseSince("  ", now)).toEqual({ since: null, error: null });
  });
  it("reads a real day up to today", () => {
    expect(parseSince("2026-12-05", now).since?.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(parseSince("2026-12-12", now).error).toBeNull();
  });
  it("refuses bad, future and too-old days", () => {
    expect(parseSince("2026-02-30", now).error).toMatch(/date like/);
    expect(parseSince("12/05/2026", now).error).toMatch(/date like/);
    expect(parseSince("2026-12-13", now).error).toMatch(/after today/);
    expect(parseSince("2025-11-01", now).error).toMatch(`${MAX_SINCE_DAYS} days`);
  });
  it("covers since to today, in Nairobi days", () => {
    expect(sinceWindow(new Date("2026-12-05T00:00:00Z"), now)).toEqual({
      value: "since-2026-12-05",
      start: new Date("2026-12-05T00:00:00Z"),
      end: new Date("2026-12-13T00:00:00Z"),
      label: "Since 2026-12-05 (2026-12-05 to 2026-12-12)",
    });
  });
});

describe("incremental scripts", () => {
  it("are offered on the day-level feeds only", () => {
    expect(DATA_FEEDS.filter((f) => f.incremental).map((f) => f.id).sort()).toEqual(["eabl-timestamps", "principal-daily", "principal-outlets", "rep-calls", "rep-days"]);
  });
  it("keep the sheet's rows and ask only for the days since its latest date less RepullDays", () => {
    const feed = DATA_FEEDS.find((f) => f.id === "principal-outlets")!;
    const script = powerQueryScript({ feed, baseUrl: "https://example.test", key: "K" });
    expect(script).toContain(`HistoryTable = "Principal_Outlet_Sales",`);
    expect(script).toContain(`RepullDays = 7,`);
    expect(script).toContain(`& (if Since = null then [] else [since = SinceText])`);
    expect(script.trim().endsWith("Result")).toBe(true);
  });
  it("leave the other feeds' scripts as they were", () => {
    const feed = DATA_FEEDS.find((f) => f.id === "principal-skus")!;
    const script = powerQueryScript({ feed, baseUrl: "https://example.test", key: "K" });
    expect(script).not.toContain("Incremental");
    expect(script.trim().endsWith("Typed")).toBe(true);
  });
});
