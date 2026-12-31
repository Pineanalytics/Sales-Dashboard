import { describe, expect, it } from "vitest";
import { customerKey, keepMargins, matchMain, sumBy, type CustomerRow } from "../scripts/db-bridge/transform/customerMargins";

const row = (customerName: string, revenue: number, grossProfit: number, more: Partial<CustomerRow> = {}): CustomerRow => ({ principal: "Unilever-Nyeri", brand: "Royco", sapName: "Van 1", customerName, revenue, grossProfit, ...more });
const main = new Map([["Unilever-Nyeri", { revenue: 1000, grossProfit: 100 }]]);
const store = (rows: CustomerRow[]) => sumBy(rows, (r) => customerKey(r));

describe("keeping a closed month's customer profit", () => {
  it("gives an unchanged row its stored profit, whatever SAP costs it at today", () => {
    const rows = [row("A", 500, -900)];
    expect(keepMargins(rows, (r) => customerKey(r), store([row("A", 500, 60)]), main)).toBe(1);
    expect(rows[0]).toMatchObject({ revenue: 500, grossProfit: 60 });
  });

  it("costs only the change in revenue, at the principal's margin", () => {
    const rows = [row("A", 700, 0), row("New", 300, 0)];
    keepMargins(rows, (r) => customerKey(r), store([row("A", 500, 60)]), main);
    expect(rows.map((r) => r.grossProfit)).toEqual([80, 30]);
  });

  it("does not blow up a row whose stored revenue was next to nothing after returns", () => {
    const rows = [row("A", 10_005, 0)];
    keepMargins(rows, (r) => customerKey(r), store([row("A", 5, -200)]), main);
    expect(rows[0].grossProfit).toBe(800); // not -400,200, which its own percentage would give
  });

  it("finds the stored row whatever the spacing and case of the names", () => {
    const rows = [row("A  Shop ", 500, 0)];
    keepMargins(rows, (r) => customerKey(r), store([row("a shop", 500, 60)]), main);
    expect(rows[0].grossProfit).toBe(60);
  });

  it("leaves a principal with no stored margin as read", () => {
    const rows = [row("A", 500, 42, { principal: "New-Nairobi" })];
    expect(keepMargins(rows, (r) => customerKey(r), new Map(), main)).toBe(0);
    expect(rows[0].grossProfit).toBe(42);
  });
});

describe("matching the main sales tables", () => {
  it("brings the principal to its stored margin and keeps the differences between customers", () => {
    const rows = [row("A", 600, 10), row("B", 400, 50)];
    expect(matchMain(rows, (r) => r.principal, main)).toBe(1);
    expect(rows.map((r) => r.grossProfit)).toEqual([34, 66]);
  });

  it("copes with returns, and with revenue that differs from the main table's", () => {
    const rows = [row("A", 900, 0), row("B", -100, 0)];
    matchMain(rows, (r) => r.principal, main);
    expect(rows[0].grossProfit + rows[1].grossProfit).toBeCloseTo(80, 9);
  });

  it("leaves a group the main table does not have", () => {
    const rows = [row("A", 600, 10, { principal: "Other-Nairobi" })];
    expect(matchMain(rows, (r) => r.principal, main)).toBe(0);
    expect(rows[0].grossProfit).toBe(10);
  });
});
