import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { periodsOfDays, readReplacementPeriods } from "@/lib/salesReplacement";

const { tx, prisma } = vi.hoisted(() => {
  const tx = { $executeRaw: vi.fn(async () => 0), brandCustomerActual: { deleteMany: vi.fn() }, dailyBrandCustomerActual: { deleteMany: vi.fn() }, principal: { findMany: vi.fn(async () => [{ principal: "Promasidor-Nairobi" }]) } };
  return { tx, prisma: { $queryRaw: vi.fn(), $transaction: vi.fn(async (run: (db: unknown) => unknown) => run(tx)) } };
});
vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/datasetStore", () => ({ invalidateDatasetCache: vi.fn() }));
vi.mock("@/auth", () => ({ auth: vi.fn(async () => null) }));

import { alignClosedMonths, compareSalesTables, replaceableMonths } from "@/lib/salesTables";
import { POST as uploadReps } from "@/app/api/sales/upload-reps/route";
import { POST as uploadCustomers } from "@/app/api/sales/upload-brand-customer/route";
import { POST as uploadDaily } from "@/app/api/sales/upload-daily/route";

type Call = [TemplateStringsArray | { strings: string[] }, ...{ strings?: string[] }[]];
const text = (part: unknown): string => {
  const sql = part as { strings?: readonly string[]; values?: unknown[] };
  return sql?.strings ? sql.strings.join("?") : "";
};
const statements = () => (tx.$executeRaw.mock.calls as unknown as Call[]).map(([strings, ...values]) => (strings as readonly string[]).reduce((sql, s, i) => sql + (i ? text(values[i - 1]) : "") + s, ""));
const deletes = () => statements().filter((sql) => sql.startsWith("DELETE"));

const october = { year: "2026", monthIndex: 9 };
const money = { cases: 1, revenue: 100, cogs: 80, grossProfit: 20 };
const rep = { location: "Nyahururu", principal: "EABL-Nyahururu", sapName: "PFL022-PETER NJENGA-NGARUA", employeeCode: "PFL022", employeeName: null, ...money };
const send = (body: unknown) => new NextRequest("http://x/api", { method: "POST", headers: { "x-upload-api-key": "k" }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.stubEnv("UPLOAD_API_KEY", "k");
  tx.$executeRaw.mockClear();
  tx.brandCustomerActual.deleteMany.mockClear();
  prisma.$transaction.mockClear();
});

describe("replacing a month of sales", () => {
  it("reads periods, and refuses a bad one", () => {
    expect(readReplacementPeriods(undefined)).toEqual([]);
    expect(readReplacementPeriods([october])).toEqual([october]);
    expect(readReplacementPeriods([{ year: "26", monthIndex: 9 }])).toBeNull();
    expect(readReplacementPeriods([{ year: "2026", monthIndex: 12 }])).toBeNull();
    expect(periodsOfDays([{ date: "2026-10-01" }, { date: "2026-10-31" }, { date: "2026-12-01" }])).toEqual([october, { year: "2026", monthIndex: 11 }]);
  });

  it("never clears a month it has no rows for", () => {
    expect(replaceableMonths([october, { year: "2026", monthIndex: 10 }], [october, october])).toEqual([2026 * 12 + 9]);
    expect(replaceableMonths([october], [])).toEqual([]);
  });

  it("removes a rep's old name in the same transaction, and keeps switched-off principals", async () => {
    tx.$executeRaw.mockResolvedValue(3);
    const response = await uploadReps(send({ monthlyRows: [{ year: "2026", month: "October", monthIndex: 9, ...rep }], dailyRows: [{ date: "2026-10-05", ...rep }], replacePeriods: [october] }));
    expect(await response.json()).toMatchObject({ monthlyRows: 1, dailyRows: 1, removed: 6 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(deletes()).toHaveLength(2);
    for (const sql of deletes()) expect(sql).toMatch(/"updatedAt" < now\(\)::timestamp\(3\) AND principal NOT IN/);
    // Rows are written first: only what the upload did not touch is older than the transaction.
    expect(statements().findIndex((sql) => sql.includes("INSERT"))).toBeLessThan(statements().findIndex((sql) => sql.startsWith("DELETE")));
    tx.$executeRaw.mockResolvedValue(0);
  });

  it("only adds and updates when no month is named, as the comparison repair does", async () => {
    await uploadDaily(send({ rows: [{ date: "2026-10-05", location: "Nairobi", principal: "Bidco-Nairobi", ...money }] }));
    expect(statements()).toHaveLength(1);
    expect(deletes()).toHaveLength(0);
  });

  it("refuses a bad period before writing anything", async () => {
    const response = await uploadReps(send({ monthlyRows: [], dailyRows: [], replacePeriods: [{ year: "2026" }] }));
    expect(response.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("keeps a switched-off principal's customers when a month is reloaded", async () => {
    await uploadCustomers(send({ monthlyRows: [], dailyRows: [], monthlyReplacePeriods: [october] }));
    expect(tx.brandCustomerActual.deleteMany).toHaveBeenCalledWith({ where: { principal: { notIn: ["Promasidor-Nairobi"] }, OR: [october] } });
  });
});

describe("closed months follow the main table", () => {
  it("leaves the running month alone, by the Nairobi calendar", async () => {
    await alignClosedMonths(tx as never, [october], undefined, new Date("2026-10-31T20:59:00Z"));
    expect(statements()).toHaveLength(0);
    await alignClosedMonths(tx as never, [october], undefined, new Date("2026-10-31T21:01:00Z"));
    // Cost and profit for the daily, rep and daily rep tables; profit only for the customer and SFA ones.
    expect(statements()).toHaveLength(10);
  });

  it("does not touch day rows from before they were complete", async () => {
    const changed = await alignClosedMonths(tx as never, [{ year: "2025", monthIndex: 7 }], undefined, new Date("2026-12-31T00:00:00Z"));
    expect(Object.keys(changed)).toEqual(["SalesRepActual", "BrandCustomerActual", "SfaCustomerActual", "SalesDocument"]);
  });

  it("reports closed months to the hundred and allows for a refresh under way in the running one", async () => {
    const gap = (month: string, sales: number, profit = 0) => ({ month, table: "Rep sales", principal: "EABL-Nyahururu", sales, profit });
    prisma.$queryRaw.mockResolvedValue([gap("2026-10", 90), gap("2026-10", 150), gap("2026-12", 9_000), gap("2026-12", 0, -12_000), gap("2026-11", 5_000)]);
    expect((await compareSalesTables(prisma as never, new Date("2026-12-31T10:00:00Z"))).map((g) => [g.month, g.sales, g.profit])).toEqual([["2026-12", 0, -12_000], ["2026-11", 5_000, 0], ["2026-10", 150, 0]]);
  });
});
