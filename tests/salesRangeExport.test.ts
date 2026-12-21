import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import { buildRangeExport, exportFileName, RAW_ROW_LIMIT, type RangeExportInput } from "@/lib/salesRangeExport";
import { periodAsRange } from "@/components/sales/SalesExportButton";

const base = (over: Partial<RangeExportInput> = {}): RangeExportInput => ({
  section: "cockpit",
  from: "2026-12-01",
  to: "2026-12-09",
  groupBy: "day",
  principalsLabel: "All principals",
  today: "2026-12-09",
  generatedAt: "09/12/2026, 10:00:00",
  latestDate: "2026-12-09",
  daily: [
    { date: "2026-12-01", principal: "Mars-Nairobi", revenue: 1000, cogs: 800, grossProfit: 200 },
    { date: "2026-12-02", principal: "Mars-Nairobi", revenue: 3000, cogs: 2500, grossProfit: 500 },
    { date: "2026-12-02", principal: "EABL", revenue: 1000, cogs: 950, grossProfit: 50 },
  ],
  previous: { from: "2026-11-22", to: "2026-11-30", daily: [{ date: "2026-11-23", principal: "Mars-Nairobi", revenue: 2000, cogs: 0, grossProfit: 300 }] },
  lastYear: { from: "2025-12-01", to: "2025-12-09", daily: [] },
  // December 2026 has 21 Kenyan working days (12 Dec, 25 Dec and 26 Dec are holidays or weekends); 1-9 Dec holds 7.
  targets: [
    { year: "2026", monthIndex: 11, target: 21_000, principal: "Mars-Nairobi" },
    { year: "2026", monthIndex: 11, target: null, principal: "EABL" },
  ],
  ...over,
});

const sheet = (sheets: ReturnType<typeof buildRangeExport>, name: string) => sheets.find((s) => s.name === name)!;
const value = (sheets: ReturnType<typeof buildRangeExport>, item: string) => sheet(sheets, "Summary").rows.find((r) => r[0] === item)?.[1];

describe("sales performance extract", () => {
  it("gives each section its own sheets", () => {
    const names = (section: RangeExportInput["section"]) => buildRangeExport(base({ section })).map((s) => s.name);
    expect(names("cockpit")).toEqual(["Summary", "By Principal", "By Day", "Daily by Principal"]);
    expect(names("executive")).toEqual(["Summary", "By Principal", "By Day", "Daily by Principal"]);
    expect(names("time")).toEqual(["Summary", "By Day", "By Principal", "Daily by Principal"]);
    expect(names("reps")).toEqual(["Summary", "Reps", "Reps by Principal", "Reps by Day", "Rep Daily Sales"]);
    expect(names("customers")).toEqual(["Summary", "Customers", "Brands", "Customer by Brand", "Customer Daily Lines"]);
    expect(buildRangeExport(base({ groupBy: "week" })).map((s) => s.name)).toContain("By Week");
  });

  it("matches the page's figures: totals, pro-rated target, achievement and comparisons", () => {
    const sheets = buildRangeExport(base());
    expect(value(sheets, "Revenue")).toBe(5000);
    expect(value(sheets, "Gross Profit")).toBe(750);
    expect(value(sheets, "vs Previous period %")).toBe(150);
    const target = value(sheets, "Target (pro-rated by working days)") as number;
    expect(target).toBeGreaterThan(0);
    expect(value(sheets, "Achievement %")).toBe(Math.round((5000 / target) * 1000) / 10);
    const principals = sheet(sheets, "By Principal");
    expect(principals.rows.map((r) => [r[0], r[1], r[6]])).toEqual([["Mars-Nairobi", 4000, 80], ["EABL", 1000, 20]]);
    expect(principals.rows[1][2]).toBe(""); // EABL has no target: never invented
    const byDay = sheet(sheets, "By Day");
    expect(byDay.rows).toHaveLength(10); // nine days and the total
    expect(byDay.rows.at(-1)?.slice(0, 5)).toEqual(["Total", "2026-12-01", "2026-12-09", 7, 5000]);
  });

  it("ranks principals behind target and flags their trend on the executive extract", () => {
    const principals = sheet(buildRangeExport(base({ section: "executive" })), "By Principal");
    expect(principals.columns.slice(-2)).toEqual(["Rank Behind Target", "Trend vs Previous"]);
    expect(principals.rows.map((r) => r.slice(-2))).toEqual([[1, "Growing"], ["", "New"]]);
  });

  it("adds the previous period and last year's lines to the time intelligence raw data", () => {
    const raw = sheet(buildRangeExport(base({ section: "time" })), "Daily by Principal");
    expect(raw.rows.map((r) => r[0])).toEqual(["This range", "This range", "This range", "Previous period"]);
    expect(raw.rows[0]).toEqual(["This range", "2026-12-01", "Tue", "2026-11-30", "2026-12", "Mars-Nairobi", 1000, 800, 200, 20]);
  });

  it("builds the rep sheets from the daily rep lines", () => {
    const line = { principal: "Mars-Nairobi", location: "NBO", sapName: "ANN ONE", employeeCode: "P1", employeeName: "Ann One", grossProfit: 100, cases: 2 };
    const sheets = buildRangeExport(base({
      section: "reps",
      repLines: [
        { ...line, date: "2026-12-01", revenue: 1000 },
        { ...line, date: "2026-12-02", revenue: 500, principal: "Nestle" },
        { ...line, date: "2026-12-02", revenue: 2500, sapName: "BEN TWO", employeeCode: null, employeeName: null },
      ],
      repPrevious: new Map([["P1|ANN ONE", 750]]),
    }));
    expect(sheet(sheets, "Reps").rows).toEqual([
      ["", "BEN TWO", "BEN TWO", "Mars-Nairobi", 2500, 50, 100, 4, 2, 0, ""],
      ["P1", "Ann One", "ANN ONE", "Mars-Nairobi, Nestle", 1500, 30, 200, 13.3, 4, 750, 100],
    ]);
    expect(sheet(sheets, "Reps by Principal").rows).toHaveLength(3);
    expect(sheet(sheets, "Reps by Day").rows[0].slice(0, 3)).toEqual(["1 Dec", "P1", "Ann One"]);
    expect(sheet(sheets, "Rep Daily Sales").rows).toHaveLength(3);
  });

  it("ranks customers with cumulative share and says when the daily lines are cut", () => {
    const sheets = buildRangeExport(base({
      section: "customers",
      from: "2026-11-01",
      customerDataFrom: "2026-11-15",
      customers: {
        customers: [
          { customerName: "Small", sapName: "ANN", revenue: 250, grossProfit: 25, cases: 1, days: 1, principals: "Mars-Nairobi", brands: 1 },
          { customerName: "Big", sapName: "ANN", revenue: 750, grossProfit: 75, cases: 3, days: 2, principals: "EABL, Mars-Nairobi", brands: 2 },
        ],
        brands: [{ principal: "Mars-Nairobi", brand: "Snickers", revenue: 1000, grossProfit: 100, cases: 4, customers: 2 }],
        customerBrands: [],
        lines: [{ date: "2026-11-20", principal: "Mars-Nairobi", brand: "Snickers", sapName: "ANN", customerName: "Big", revenue: 750, grossProfit: 75, cases: 3 }],
        lineCount: RAW_ROW_LIMIT + 5,
      },
    }));
    expect(sheet(sheets, "Customers").rows.map((r) => [r[0], r[1], r[4], r[5]])).toEqual([[1, "Big", 75, 75], [2, "Small", 25, 100]]);
    const notes = sheet(sheets, "Summary").rows.filter((r) => r[0] === "Note").map((r) => String(r[1]));
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("start on 15 Nov 2026");
    expect(notes[1]).toContain(`of ${(RAW_ROW_LIMIT + 5).toLocaleString("en-US")} lines`);
  });

  it("writes a workbook Excel opens, with money formats on the target columns", () => {
    const wb = XLSX.read(extractToXlsxBuffer(buildRangeExport(base())), { type: "buffer", cellNF: true });
    expect(wb.SheetNames).toEqual(["Summary", "By Principal", "By Day", "Daily by Principal"]);
    expect(wb.Sheets["By Principal"]["C2"].z).toBe("#,##0.00");
    expect(exportFileName("customers", "2026-12-01", "2026-12-09")).toBe("Sales_Performance_Customers_brands_2026-12-01_to_2026-12-09.xlsx");
  });

  it("turns a reporting period into its dates, up to today", () => {
    expect(periodAsRange({ kind: "MTD", year: "2026", month: "December" }, "2026-12-09")).toEqual({ from: "2026-12-01", to: "2026-12-09", groupBy: "day" });
    expect(periodAsRange({ kind: "YTD", year: "2026", month: "December" }, "2026-12-09")).toEqual({ from: "2026-01-01", to: "2026-12-09", groupBy: "month" });
    expect(periodAsRange({ kind: "Q1", year: "2026" }, "2026-12-09")).toEqual({ from: "2026-01-01", to: "2026-03-31", groupBy: "month" });
    expect(periodAsRange({ kind: "Q1", year: "2027" }, "2026-12-09")).toBeNull();
  });

  it("adds each rep's item performance, the item ranking and the raw item lines to the rep extract", () => {
    const item = (over: Partial<NonNullable<RangeExportInput["repItems"]>["totals"][number]> = {}) => ({
      sapName: "PFL010-JANE", principal: "Mars-Nairobi", itemCode: "MARS001", itemName: "Snickers 50g", quantity: 240, cases: 10, revenue: 6000, ...over,
    });
    const sheets = buildRangeExport(base({
      section: "reps",
      repLines: [{ date: "2026-12-02", principal: "Mars-Nairobi", location: "Nairobi", sapName: "PFL010-JANE", employeeCode: "PFL010", employeeName: "Jane Wanjiru", revenue: 9000, grossProfit: 900, cases: 15 }],
      repItems: {
        totals: [item(), item({ itemCode: "MARS002", itemName: "Twix 50g", quantity: 120, cases: 5, revenue: 3000 }), item({ sapName: "PFL011-OKOTH", quantity: 60, cases: 2.5, revenue: 1500 })],
        previous: [item({ revenue: 4000 })],
        lines: [{ date: "2026-12-02", ...item() }],
        lineCount: 1,
        missingMonths: ["Nov 2026"],
      },
    }));
    expect(sheets.map((s) => s.name)).toEqual(["Summary", "Reps", "Reps by Principal", "Reps by Day", "Rep Item Performance", "Item Performance", "Rep Daily Sales", "Rep Item Daily Lines"]);
    const performance = sheet(sheets, "Rep Item Performance").rows;
    // Jane's items by revenue, with her share of her own sales, her rank and the previous period; the rep's name comes from the rep sheets.
    expect(performance[0]).toEqual(["PFL010", "Jane Wanjiru", "PFL010-JANE", "Mars-Nairobi", "MARS001", "Snickers 50g", 240, 10, 6000, 66.7, 1, 4000, 50]);
    expect(performance[1].slice(4, 11)).toEqual(["MARS002", "Twix 50g", 120, 5, 3000, 33.3, 2]);
    // A rep the rep sheets do not know keeps the SAP name.
    expect(performance[2].slice(0, 3)).toEqual(["", "PFL011-OKOTH", "PFL011-OKOTH"]);
    const items = sheet(sheets, "Item Performance").rows;
    expect(items[0].slice(0, 9)).toEqual([1, "Mars-Nairobi", "MARS001", "Snickers 50g", 300, 12.5, 7500, 71.4, 2]);
    expect(items[0].slice(9, 11)).toEqual(["Jane Wanjiru", 6000]);
    expect(sheet(sheets, "Rep Item Daily Lines").rows[0]).toEqual(["2026-12-02", "Wed", "2026-11-30", "Mars-Nairobi", "PFL010", "Jane Wanjiru", "PFL010-JANE", "MARS001", "Snickers 50g", 240, 10, 6000]);
    const notes = sheet(sheets, "Summary").rows.filter((r) => r[0] === "Note").map((r) => String(r[1]));
    expect(notes.some((n) => n.includes("Nov 2026"))).toBe(true);
    expect(notes.some((n) => n.includes("daily sales actuals"))).toBe(true);
  });
});
