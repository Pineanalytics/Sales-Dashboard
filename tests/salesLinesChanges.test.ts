import { describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  salesLineMonth: { findUnique: vi.fn(), upsert: vi.fn() },
  salesLine: { aggregate: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
  salesDocument: { count: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));

import { POST } from "@/app/api/sales/upload-sales-lines/route";
import { daysToRead, fullReadDue, readWindows } from "../scripts/db-bridge/sales-lines/changes";
import { planMoves, type LineGroup } from "../scripts/db-bridge/sales-lines/principals";

const at = (iso: string) => new Date(iso);
const december = { year: 2026, monthIndex: 11 };

describe("which days of invoice lines are read again", () => {
  it("reads consecutive days in one go", () => {
    expect(readWindows(["2026-12-31", "2026-12-28", "2026-12-30"]).map((w) => [w.start.toISOString().slice(0, 10), w.end.toISOString().slice(0, 10)])).toEqual([["2026-12-28", "2026-12-28"], ["2026-12-30", "2026-12-31"]]);
    expect(readWindows([])).toEqual([]);
  });

  it("reads a month whole once a day, from 21:30 Nairobi", () => {
    expect(fullReadDue(null, at("2026-12-31T12:00:00Z"))).toBe(true);
    expect(fullReadDue(at("2026-12-30T18:31:00Z"), at("2026-12-31T12:00:00Z"))).toBe(false);
    expect(fullReadDue(at("2026-12-30T18:31:00Z"), at("2026-12-31T18:31:00Z"))).toBe(true);
    expect(fullReadDue(at("2026-12-30T18:00:00Z"), at("2026-12-31T12:00:00Z"))).toBe(true);
  });

  it("asks for the changed days only, and for the whole month when it is not held or much of it changed", async () => {
    const now = at("2026-12-31T12:00:00Z");
    prismaMock.salesLineMonth.findUnique.mockResolvedValue({ lineCount: 9 });
    prismaMock.salesLine.aggregate.mockResolvedValue({ _min: { updatedAt: at("2026-12-30T18:40:00Z") } });
    prismaMock.$queryRaw.mockResolvedValue([{ day: "2026-12-31" }]);
    expect(await daysToRead(december, now)).toEqual(["2026-12-31"]);
    prismaMock.$queryRaw.mockResolvedValue([]);
    expect(await daysToRead(december, now)).toEqual([]);
    prismaMock.$queryRaw.mockResolvedValue(Array.from({ length: 11 }, (_, i) => ({ day: `2026-12-${10 + i}` })));
    expect(await daysToRead(december, now)).toBeNull();
    prismaMock.salesLineMonth.findUnique.mockResolvedValue(null);
    expect(await daysToRead(december, now)).toBeNull();
  });
});

describe("a run that read only some days", () => {
  const finalize = (over: object) =>
    POST(new Request("http://x/api/sales/upload-sales-lines", { method: "POST", headers: { "x-upload-api-key": "k" }, body: JSON.stringify({ mode: "finalize", syncToken: "t", period: { year: "2026", monthIndex: 11 }, lineCount: 5, days: ["2026-12-31"], ...over }) }) as never);

  it("clears old lines of those days alone and counts the whole month", async () => {
    process.env.UPLOAD_API_KEY = "k";
    prismaMock.salesLine.count.mockResolvedValueOnce(5).mockResolvedValueOnce(900);
    prismaMock.salesLine.deleteMany.mockResolvedValue({ count: 1 });
    expect((await finalize({})).status).toBe(200);
    expect(prismaMock.salesLine.deleteMany).toHaveBeenLastCalledWith({ where: { docDate: { in: [at("2026-12-31T00:00:00Z")] }, syncToken: { not: "t" } } });
    expect(prismaMock.salesLineMonth.upsert.mock.calls.at(-1)![0].update.lineCount).toBe(900);
  });

  it("never clears days that SAP has documents for", async () => {
    prismaMock.salesLine.deleteMany.mockClear();
    prismaMock.salesLine.count.mockResolvedValueOnce(0);
    prismaMock.salesDocument.count.mockResolvedValue(3);
    expect((await finalize({ lineCount: 0 })).status).toBe(409);
    expect(prismaMock.salesLine.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses days of another month", async () => {
    expect((await finalize({ days: ["2026-11-30"] })).status).toBe(400);
    expect((await finalize({ days: "2026-12-31" })).status).toBe(400);
  });
});

describe("the principal of stored lines", () => {
  const group = (over: Partial<LineGroup>): LineGroup => ({ month: "2026-10", itemCode: "TR1", itemName: "Tea", whsCode: "01", principal: "Unallocated", sales: 100, ...over });
  const toUkl = (line: LineGroup) => (line.itemCode === "TR1" ? "Ukl-Intl-Nairobi" : line.principal);

  it("follows a mapping change where the main table has followed it", () => {
    const moves = planMoves([group({}), group({ itemCode: "M1", principal: "Mars-Nairobi" })], [{ month: "2026-10", principal: "Ukl-Intl-Nairobi", revenue: 100 }, { month: "2026-10", principal: "Mars-Nairobi", revenue: 100 }], toUkl);
    expect(moves).toMatchObject([{ month: "2026-10", itemCode: "TR1", principal: "Unallocated", to: "Ukl-Intl-Nairobi" }]);
  });

  it("leaves a closed month the main table still holds under the old principal", () => {
    expect(planMoves([group({ principal: "Unilever-Nairobi" })], [{ month: "2026-10", principal: "Unilever-Nairobi", revenue: 100 }], toUkl)).toEqual([]);
  });
});
