import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { daysToLoad, keptFrom, type DayTotals } from "../scripts/db-bridge/eabl-call-performance/days";

const db = vi.hoisted(() => ({ deleteMany: vi.fn(), createMany: vi.fn(), $queryRaw: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: db.$queryRaw, $transaction: (work: (tx: unknown) => unknown) => work({ eablCall: db }) } }));
import { GET, POST } from "@/app/api/eabl-call-performance/upload/route";

const day = (over: Partial<DayTotals>): DayTotals => ({ day: "2026-12-11", calls: 461, ids: 1000, netSales: 5000, ...over });

describe("days to load again", () => {
  it("loads a report that arrived late, however old its day is", () => {
    expect(daysToLoad([day({}), day({ day: "2026-08-29" })], [day({})])).toEqual(["2026-08-29"]);
  });
  it("loads a day with more calls, new call ids or other sales", () => {
    expect(daysToLoad([day({ calls: 462 })], [day({})])).toHaveLength(1);
    expect(daysToLoad([day({ ids: 1001 })], [day({})])).toHaveLength(1);
    expect(daysToLoad([day({ netSales: 5002 })], [day({})])).toHaveLength(1);
    expect(daysToLoad([day({ netSales: 5000.0004 })], [day({})])).toEqual([]);
  });
  it("leaves a day the source no longer holds", () => {
    expect(daysToLoad([], [day({})])).toEqual([]);
  });
  it("keeps this month and the five before", () => {
    expect(keptFrom(new Date("2026-12-30T10:00:00Z"))).toBe("2026-07-01");
    expect(keptFrom(new Date("2027-01-01T00:00:00Z"))).toBe("2026-08-01");
  });
});

describe("upload route", () => {
  const call = (callDate: string) => ({ sourceCallKey: "eabl:1", callDate, salesman: "A", agent: null, customerCode: null, customerName: "Bar", customerType: null, segment: null, timeIn: null, timeOut: null, durationMinutes: null, firstCallOfDay: null, lastCallOfDay: null, callsInDay: 1, productiveCallsInDay: 1, dayStrikeRatePct: 100, cashSales: 1, creditSales: 0, discounts: 0, netSales: 1, isProductive: true });
  const send = (body: unknown, key = "test-key") => POST(new NextRequest("https://example.test/api", { method: "POST", headers: { "x-upload-api-key": key }, body: JSON.stringify(body) }));
  beforeEach(() => { vi.stubEnv("UPLOAD_API_KEY", "test-key"); vi.clearAllMocks(); });
  afterEach(() => vi.unstubAllEnvs());

  it("replaces only the day it is sent", async () => {
    expect((await send({ day: "2026-12-11", calls: [call("2026-12-11T00:00:00.000Z")] })).status).toBe(200);
    expect(db.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.deleteMany.mock.calls[0][0].where.OR[0]).toEqual({ callDate: { gte: new Date("2026-12-11T00:00:00Z"), lt: new Date("2026-12-12T00:00:00Z") } });
    expect(db.createMany).toHaveBeenCalledTimes(1);
  });
  it("never empties a day or takes another day's calls", async () => {
    expect((await send({ day: "2026-12-11", calls: [] })).status).toBe(400);
    expect((await send({ day: "2026-12-11", calls: [call("2026-12-12T00:00:00.000Z")] })).status).toBe(400);
    expect((await send({ day: "11/12/2026", calls: [call("2026-12-11T00:00:00.000Z")] })).status).toBe(400);
    expect(db.deleteMany).not.toHaveBeenCalled();
  });
  it("needs the key and a date to give the stored days", async () => {
    const get = (url: string, key: string) => GET(new NextRequest(url, { headers: { "x-upload-api-key": key } }));
    expect((await get("https://example.test/api?from=2026-07-01", "wrong")).status).toBe(401);
    expect((await get("https://example.test/api", "test-key")).status).toBe(400);
    db.$queryRaw.mockResolvedValue([day({})]);
    expect(await (await get("https://example.test/api?from=2026-07-01", "test-key")).json()).toEqual({ days: [day({})] });
  });
});
