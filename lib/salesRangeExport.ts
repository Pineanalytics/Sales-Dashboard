// The Excel extraction of Sales Performance for a date range on the SAP daily feed: the same figures each section shows (Sales cockpit,
// Executive, Time intelligence, Rep performance, Customers & brands) for the chosen range, grouping and principals, plus the raw daily lines
// behind them. Pure: app/api/sales/range/export/route.ts loads the rows, extractToXlsxBuffer (lib/extractWorkbook.ts) writes the file.
import type { ExtractCell, ExtractSheet } from "@/lib/brandCustomerExtract";
import { isKenyaWorkingDay } from "@/lib/kenyaBusinessCalendar";
import {
  bucketKey,
  growthPct,
  proratedTarget,
  rangeBuckets,
  seriesByBucket,
  sumRange,
  targetDates,
  totalsByPrincipal,
  type MonthlyTargetRow,
  type RangeDailyRow,
  type RangeGroupBy,
} from "@/lib/salesRange";

export type ExportSection = "cockpit" | "executive" | "time" | "reps" | "customers";

export const EXPORT_SECTIONS: Record<ExportSection, string> = {
  cockpit: "Sales cockpit",
  executive: "Executive",
  time: "Time intelligence",
  reps: "Rep performance",
  customers: "Customers & brands",
};

export function isExportSection(value: string | null): value is ExportSection {
  return value !== null && value in EXPORT_SECTIONS;
}

/** The raw sheets stop here, so a long range of customer lines cannot exhaust the server; the summary sheets always cover everything. */
export const RAW_ROW_LIMIT = 150_000;

export interface PrincipalTargetRow extends MonthlyTargetRow {
  principal: string;
}

export interface RepLine {
  date: string;
  principal: string;
  location: string;
  sapName: string;
  employeeCode: string | null;
  employeeName: string | null;
  revenue: number;
  grossProfit: number;
  cases: number;
}

/** One rep's sales of one item (SAP product lines, invoices less credit notes), over the range, or on one day for the raw lines. */
export interface RepItemTotal {
  sapName: string;
  principal: string;
  itemCode: string;
  itemName: string;
  quantity: number;
  cases: number;
  revenue: number;
}

export interface RepItemLine extends RepItemTotal {
  date: string;
}

export interface RepItemData {
  /** Totals over the whole range and over the previous period, worked out by the database. */
  totals: RepItemTotal[];
  previous: RepItemTotal[];
  /** The first RAW_ROW_LIMIT daily lines, of `lineCount`. */
  lines: RepItemLine[];
  lineCount: number;
  /** Months of the range whose SAP product lines have not been loaded, as "Dec 2026". */
  missingMonths: string[];
}

export interface CustomerLine {
  date: string;
  principal: string;
  brand: string;
  sapName: string;
  customerName: string;
  revenue: number;
  grossProfit: number;
  cases: number;
}

export interface CustomerData {
  customers: { customerName: string; sapName: string; revenue: number; grossProfit: number; cases: number; days: number; principals: string; brands: number }[];
  brands: { principal: string; brand: string; revenue: number; grossProfit: number; cases: number; customers: number }[];
  customerBrands: { customerName: string; sapName: string; principal: string; brand: string; revenue: number; grossProfit: number; cases: number }[];
  lines: CustomerLine[];
  /** Every daily line in the range, of which `lines` holds the first RAW_ROW_LIMIT. */
  lineCount: number;
}

export interface RangeExportInput {
  section: ExportSection;
  from: string;
  to: string;
  groupBy: RangeGroupBy;
  principalsLabel: string;
  today: string;
  generatedAt: string;
  latestDate: string | null;
  daily: RangeDailyRow[];
  previous: { from: string; to: string; daily: RangeDailyRow[] };
  lastYear: { from: string; to: string; daily: RangeDailyRow[] };
  targets: PrincipalTargetRow[];
  /** Rep performance only. Previous-period revenue by rep key (`employeeCode|sapName`). */
  repLines?: RepLine[];
  repPrevious?: Map<string, number>;
  /** Rep performance only: the item sales behind each rep (lib/salesRangeExportData.ts). */
  repItems?: RepItemData;
  /** Customers & brands only: totals over the whole range (worked out by the database) and the daily lines, already cut to RAW_ROW_LIMIT. */
  customers?: CustomerData;
  customerDataFrom?: string | null;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const pct = (part: number, whole: number | null | undefined): ExtractCell => (whole ? round((100 * part) / whole, 1) : "");
const cell = (value: number | null | undefined, places = 2): ExtractCell => (value === null || value === undefined ? "" : round(value, places));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekday = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const GROUP_TITLES: Record<RangeGroupBy, string> = { day: "Day", week: "Week", month: "Month" };

function dateLabel(value: string): string {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}
const rangeText = (from: string, to: string) => (from === to ? dateLabel(from) : `${dateLabel(from)} to ${dateLabel(to)}`);

/** Workbook file name: section and range, safe for every OS. */
export function exportFileName(section: ExportSection, from: string, to: string): string {
  return `Sales_Performance_${EXPORT_SECTIONS[section].replace(/[^A-Za-z]+/g, "_")}_${from}_to_${to}.xlsx`;
}

function principalRows(input: RangeExportInput, totalRevenue: number, dates: string[]) {
  const previous = new Map(totalsByPrincipal(input.previous.daily).map((row) => [row.principal, row.revenue]));
  const lastYear = new Map(totalsByPrincipal(input.lastYear.daily).map((row) => [row.principal, row.revenue]));
  return totalsByPrincipal(input.daily).map((row) => {
    const target = proratedTarget(input.targets.filter((t) => t.principal === row.principal), dates);
    return {
      ...row,
      target,
      achievementPct: target ? (row.revenue / target) * 100 : null,
      sharePct: totalRevenue ? (row.revenue / totalRevenue) * 100 : null,
      previous: previous.get(row.principal) ?? 0,
      lastYear: lastYear.get(row.principal) ?? 0,
      vsPrevious: growthPct(row.revenue, previous.get(row.principal)),
      vsLastYear: growthPct(row.revenue, lastYear.get(row.principal)),
    };
  });
}

export function buildRangeExport(input: RangeExportInput): ExtractSheet[] {
  const range = { from: input.from, to: input.to, groupBy: input.groupBy };
  const totals = sumRange(input.daily);
  const previous = sumRange(input.previous.daily);
  const lastYear = sumRange(input.lastYear.daily);
  const dates = targetDates(range, input.today);
  const target = proratedTarget(input.targets, dates);
  const workingDays = dates.filter((date) => isKenyaWorkingDay(date)).length;
  const principals = principalRows(input, totals.revenue, dates);
  const notes: string[] = [];

  const summary: ExtractSheet = {
    name: "Summary",
    columns: ["Item", "Value"],
    rows: [
      ["Report", `Sales Performance – ${EXPORT_SECTIONS[input.section]}`],
      ["Date range", rangeText(input.from, input.to)],
      ["Grouped by", GROUP_TITLES[input.groupBy]],
      ["Principals", input.principalsLabel],
      ["Previous period", rangeText(input.previous.from, input.previous.to)],
      ["Same dates last year", rangeText(input.lastYear.from, input.lastYear.to)],
      ["SAP daily sales through", input.latestDate ? dateLabel(input.latestDate) : "No SAP daily sales yet"],
      ["Working days (to today)", workingDays],
      ["Revenue", cell(totals.revenue)],
      ["Target (pro-rated by working days)", target === null ? "No target loaded" : cell(target)],
      ["Achievement %", target ? cell((totals.revenue / target) * 100, 1) : "N/T"],
      ["Gross Profit", cell(totals.grossProfit)],
      ["GP Margin %", cell(totals.grossMarginPct, 1)],
      ["Previous period revenue", cell(previous.revenue)],
      ["vs Previous period %", cell(growthPct(totals.revenue, previous.revenue), 1)],
      ["Same dates LY revenue", cell(lastYear.revenue)],
      ["vs Same dates LY %", cell(growthPct(totals.revenue, lastYear.revenue), 1)],
      ["Avg revenue / working day", workingDays > 0 ? cell(totals.revenue / workingDays) : ""],
      ["Generated", input.generatedAt],
    ],
  };

  const bucketTitle = GROUP_TITLES[input.groupBy];
  const series = seriesByBucket(input.daily, range);
  const previousSeries = seriesByBucket(input.previous.daily, { ...range, ...input.previous });
  const lastYearSeries = seriesByBucket(input.lastYear.daily, { ...range, ...input.lastYear });
  const bySheet: ExtractSheet = {
    name: `By ${bucketTitle}`,
    columns: [bucketTitle, "Start", "End", "Working Days", "Revenue", "Target", "Achievement %", "Gross Profit", "GP %", "Previous Period Revenue", "vs Previous %", "Same Dates LY Revenue", "vs LY %"],
    rows: series.map((bucket, index) => {
      const bucketTarget = proratedTarget(input.targets, bucket.dates.filter((date) => date <= input.today));
      const prior = previousSeries[index]?.revenue ?? null;
      const ly = lastYearSeries[index]?.revenue ?? null;
      return [
        bucket.label, bucket.dates[0], bucket.dates[bucket.dates.length - 1], bucket.dates.filter((date) => isKenyaWorkingDay(date)).length,
        cell(bucket.revenue), cell(bucketTarget), bucketTarget ? pct(bucket.revenue, bucketTarget) : "", cell(bucket.grossProfit), pct(bucket.grossProfit, bucket.revenue),
        cell(prior), cell(growthPct(bucket.revenue, prior), 1), cell(ly), cell(growthPct(bucket.revenue, ly), 1),
      ];
    }),
  };
  bySheet.rows.push([
    "Total", input.from, input.to, workingDays, cell(totals.revenue), cell(target), target ? pct(totals.revenue, target) : "", cell(totals.grossProfit), cell(totals.grossMarginPct, 1),
    cell(previous.revenue), cell(growthPct(totals.revenue, previous.revenue), 1), cell(lastYear.revenue), cell(growthPct(totals.revenue, lastYear.revenue), 1),
  ]);

  const executive = input.section === "executive";
  const behindRank = new Map(
    principals.filter((p) => p.achievementPct !== null).sort((a, b) => a.achievementPct! - b.achievementPct!).map((p, index) => [p.principal, index + 1])
  );
  const principalSheet: ExtractSheet = {
    name: "By Principal",
    columns: [
      "Principal", "Revenue", "Target", "Achievement %", "Gross Profit", "GP %", "Share %", "Previous Period Revenue", "vs Previous %", "Same Dates LY Revenue", "vs LY %",
      ...(executive ? ["Rank Behind Target", "Trend vs Previous"] : []),
    ],
    rows: principals.map((p) => [
      p.principal, cell(p.revenue), cell(p.target), cell(p.achievementPct, 1), cell(p.grossProfit), cell(p.grossMarginPct, 1), cell(p.sharePct, 1),
      cell(p.previous), cell(p.vsPrevious, 1), cell(p.lastYear), cell(p.vsLastYear, 1),
      ...(executive ? [behindRank.get(p.principal) ?? "", p.vsPrevious === null ? "New" : p.vsPrevious > 0 ? "Growing" : p.vsPrevious < 0 ? "Declining" : "Flat"] : []),
    ]),
  };

  const dailyRow = (period: string) => (row: RangeDailyRow): ExtractCell[] => [
    period, row.date, weekday(row.date), bucketKey(row.date, "week"), row.date.slice(0, 7), row.principal, cell(row.revenue), cell(row.cogs), cell(row.grossProfit), pct(row.grossProfit, row.revenue),
  ];
  const byDate = (a: RangeDailyRow, b: RangeDailyRow) => a.date.localeCompare(b.date) || a.principal.localeCompare(b.principal);
  const dailyRows = [...input.daily].sort(byDate).map(dailyRow("This range"));
  if (input.section === "time") {
    dailyRows.push(...[...input.previous.daily].sort(byDate).map(dailyRow("Previous period")), ...[...input.lastYear.daily].sort(byDate).map(dailyRow("Same dates LY")));
  }
  const rawDaily: ExtractSheet = { name: "Daily by Principal", columns: ["Period", "Date", "Weekday", "Week Start", "Month", "Principal", "Revenue", "COGs", "Gross Profit", "GP %"], rows: dailyRows };

  let sheets: ExtractSheet[];
  switch (input.section) {
    case "reps":
      sheets = [summary, ...repSheets(input, totals.revenue, notes)];
      break;
    case "customers":
      sheets = [summary, ...customerSheets(input, notes)];
      break;
    case "time":
      sheets = [summary, bySheet, principalSheet, rawDaily];
      break;
    default:
      sheets = [summary, principalSheet, bySheet, rawDaily];
  }
  for (const note of notes) summary.rows.push(["Note", note]);
  return sheets;
}

function limited<T>(rows: T[], label: string, notes: string[]): T[] {
  if (rows.length <= RAW_ROW_LIMIT) return rows;
  notes.push(`${label}: the first ${RAW_ROW_LIMIT.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")} lines are included. Choose a shorter range for every line; the other sheets cover the whole range.`);
  return rows.slice(0, RAW_ROW_LIMIT);
}

function repSheets(input: RangeExportInput, totalRevenue: number, notes: string[]): ExtractSheet[] {
  const lines = input.repLines ?? [];
  const range = { from: input.from, to: input.to, groupBy: input.groupBy };
  const repKey = (line: RepLine) => `${line.employeeCode ?? ""}|${line.sapName}`;
  const reps = new Map<string, { code: string; name: string; sapName: string; principals: Set<string>; revenue: number; grossProfit: number; cases: number }>();
  const repPrincipal = new Map<string, { code: string; name: string; sapName: string; principal: string; revenue: number; grossProfit: number; cases: number; days: Set<string> }>();
  const repBucket = new Map<string, { bucket: string; code: string; name: string; sapName: string; revenue: number; grossProfit: number; cases: number }>();
  for (const line of lines) {
    const key = repKey(line);
    const name = line.employeeName || line.sapName;
    const rep = reps.get(key) ?? { code: line.employeeCode ?? "", name, sapName: line.sapName, principals: new Set<string>(), revenue: 0, grossProfit: 0, cases: 0 };
    rep.principals.add(line.principal);
    rep.revenue += line.revenue;
    rep.grossProfit += line.grossProfit;
    rep.cases += line.cases;
    reps.set(key, rep);
    const pk = `${key}|${line.principal}`;
    const byPrincipal = repPrincipal.get(pk) ?? { code: line.employeeCode ?? "", name, sapName: line.sapName, principal: line.principal, revenue: 0, grossProfit: 0, cases: 0, days: new Set<string>() };
    byPrincipal.revenue += line.revenue;
    byPrincipal.grossProfit += line.grossProfit;
    byPrincipal.cases += line.cases;
    byPrincipal.days.add(line.date);
    repPrincipal.set(pk, byPrincipal);
    const bucket = bucketKey(line.date, input.groupBy);
    const bk = `${bucket}|${key}`;
    const byBucket = repBucket.get(bk) ?? { bucket, code: line.employeeCode ?? "", name, sapName: line.sapName, revenue: 0, grossProfit: 0, cases: 0 };
    byBucket.revenue += line.revenue;
    byBucket.grossProfit += line.grossProfit;
    byBucket.cases += line.cases;
    repBucket.set(bk, byBucket);
  }
  const labels = new Map(rangeBuckets(range).map((b) => [b.key, b.label]));
  const bucketTitle = GROUP_TITLES[input.groupBy];
  const sortedReps = [...reps.entries()].sort((a, b) => b[1].revenue - a[1].revenue);
  const sortedLines = [...lines].sort((a, b) => a.date.localeCompare(b.date) || a.sapName.localeCompare(b.sapName) || a.principal.localeCompare(b.principal));
  const repSheetList: ExtractSheet[] = [
    {
      name: "Reps",
      columns: ["Employee Code", "Rep", "SAP Name", "Principals", "Revenue", "Share %", "Gross Profit", "GP %", "Cases", "Previous Period Revenue", "vs Previous %"],
      rows: sortedReps.map(([key, rep]) => {
        const prior = input.repPrevious?.get(key) ?? 0;
        return [rep.code, rep.name, rep.sapName, [...rep.principals].sort().join(", "), cell(rep.revenue), pct(rep.revenue, totalRevenue), cell(rep.grossProfit), pct(rep.grossProfit, rep.revenue), cell(rep.cases, 1), cell(prior), cell(growthPct(rep.revenue, prior), 1)];
      }),
    },
    {
      name: "Reps by Principal",
      columns: ["Employee Code", "Rep", "SAP Name", "Principal", "Selling Days", "Revenue", "Gross Profit", "GP %", "Cases"],
      rows: [...repPrincipal.values()]
        .sort((a, b) => a.name.localeCompare(b.name) || b.revenue - a.revenue)
        .map((r) => [r.code, r.name, r.sapName, r.principal, r.days.size, cell(r.revenue), cell(r.grossProfit), pct(r.grossProfit, r.revenue), cell(r.cases, 1)]),
    },
    {
      name: `Reps by ${bucketTitle}`,
      columns: [bucketTitle, "Employee Code", "Rep", "SAP Name", "Revenue", "Gross Profit", "GP %", "Cases"],
      rows: [...repBucket.values()]
        .sort((a, b) => a.bucket.localeCompare(b.bucket) || b.revenue - a.revenue)
        .map((r) => [labels.get(r.bucket) ?? r.bucket, r.code, r.name, r.sapName, cell(r.revenue), cell(r.grossProfit), pct(r.grossProfit, r.revenue), cell(r.cases, 1)]),
    },
    {
      name: "Rep Daily Sales",
      columns: ["Date", "Weekday", "Week Start", "Principal", "Location", "Employee Code", "Rep", "SAP Name", "Revenue", "Gross Profit", "Cases"],
      rows: limited(sortedLines, "Rep Daily Sales", notes).map((l) => [
        l.date, weekday(l.date), bucketKey(l.date, "week"), l.principal, l.location, l.employeeCode ?? "", l.employeeName || l.sapName, l.sapName, cell(l.revenue), cell(l.grossProfit), cell(l.cases, 1),
      ]),
    },
  ];
  if (!input.repItems) return repSheetList;
  const [reps0, byPrincipal, byBucket, daily] = repSheetList;
  const { performance, items, raw } = repItemSheets(input, input.repItems, notes);
  return [reps0, byPrincipal, byBucket, performance, items, daily, raw];
}

/** Item performance behind the reps: each rep's items, each item's reps, and the raw daily lines of both. Built from the SAP product lines
 *  (invoices less credit notes by document date), so a rep's items can differ slightly from the Reps sheet, which uses the daily sales actuals. */
function repItemSheets(input: RangeExportInput, data: RepItemData, notes: string[]): { performance: ExtractSheet; items: ExtractSheet; raw: ExtractSheet } {
  const identity = new Map<string, { code: string; name: string }>();
  for (const line of input.repLines ?? []) {
    if (!identity.has(line.sapName)) identity.set(line.sapName, { code: line.employeeCode ?? "", name: line.employeeName || line.sapName });
  }
  const who = (sapName: string) => identity.get(sapName) ?? { code: "", name: sapName };
  const key = (row: RepItemTotal) => `${row.sapName}|${row.principal}|${row.itemCode}`;
  const previous = new Map(data.previous.map((row) => [key(row), row.revenue]));
  const repTotals = new Map<string, number>();
  for (const row of data.totals) repTotals.set(row.sapName, (repTotals.get(row.sapName) ?? 0) + row.revenue);

  const byRep = new Map<string, RepItemTotal[]>();
  for (const row of data.totals) byRep.set(row.sapName, [...(byRep.get(row.sapName) ?? []), row]);
  const performanceRows: ExtractCell[][] = [];
  for (const [sapName, rows] of [...byRep.entries()].sort((a, b) => who(a[0]).name.localeCompare(who(b[0]).name))) {
    const person = who(sapName);
    rows.sort((a, b) => b.revenue - a.revenue).forEach((row, index) => {
      const prior = previous.get(key(row)) ?? 0;
      performanceRows.push([
        person.code, person.name, sapName, row.principal, row.itemCode, row.itemName, cell(row.quantity, 1), cell(row.cases, 1), cell(row.revenue),
        pct(row.revenue, repTotals.get(sapName)), index + 1, cell(prior), cell(growthPct(row.revenue, prior), 1),
      ]);
    });
  }

  const byItem = new Map<string, { principal: string; itemCode: string; itemName: string; quantity: number; cases: number; revenue: number; previous: number; reps: Map<string, number> }>();
  for (const row of data.totals) {
    const itemKey = `${row.principal}|${row.itemCode}`;
    const item = byItem.get(itemKey) ?? { principal: row.principal, itemCode: row.itemCode, itemName: row.itemName, quantity: 0, cases: 0, revenue: 0, previous: 0, reps: new Map<string, number>() };
    item.quantity += row.quantity;
    item.cases += row.cases;
    item.revenue += row.revenue;
    item.reps.set(row.sapName, (item.reps.get(row.sapName) ?? 0) + row.revenue);
    byItem.set(itemKey, item);
  }
  for (const row of data.previous) {
    const item = byItem.get(`${row.principal}|${row.itemCode}`);
    if (item) item.previous += row.revenue;
  }
  const itemsTotal = [...byItem.values()].reduce((sum, item) => sum + item.revenue, 0);
  const itemRows = [...byItem.values()]
    .sort((a, b) => b.revenue - a.revenue)
    .map((item, index) => {
      const top = [...item.reps.entries()].sort((a, b) => b[1] - a[1])[0];
      return [
        index + 1, item.principal, item.itemCode, item.itemName, cell(item.quantity, 1), cell(item.cases, 1), cell(item.revenue), pct(item.revenue, itemsTotal),
        [...item.reps.values()].filter((revenue) => revenue > 0).length, top ? who(top[0]).name : "", top ? cell(top[1]) : "", cell(item.previous), cell(growthPct(item.revenue, item.previous), 1),
      ];
    });

  if (data.missingMonths.length > 0) {
    notes.push(`The item sheets have no SAP product lines for ${data.missingMonths.join(", ")}, so those months are missing from them; the other sheets are not affected.`);
  }
  if (data.lineCount > data.lines.length) {
    notes.push(`Rep Item Daily Lines: the first ${data.lines.length.toLocaleString("en-US")} of ${data.lineCount.toLocaleString("en-US")} lines are included. Choose a shorter range for every line; the other sheets cover the whole range.`);
  }
  notes.push("Rep Item Performance, Item Performance and Rep Item Daily Lines come from the SAP invoice lines (invoices less credit notes, by document date, with sales as SAP counts them). They can differ slightly from the Reps sheets, which use the daily sales actuals.");

  return {
    performance: {
      name: "Rep Item Performance",
      columns: ["Employee Code", "Rep", "SAP Name", "Principal", "Item Code", "Item Name", "Qty", "Cases", "Revenue", "Share of Rep %", "Rank in Rep", "Previous Period Revenue", "vs Previous %"],
      rows: performanceRows,
    },
    items: {
      name: "Item Performance",
      columns: ["Rank", "Principal", "Item Code", "Item Name", "Qty", "Cases", "Revenue", "Share %", "Reps Selling", "Top Rep", "Top Rep Revenue", "Previous Period Revenue", "vs Previous %"],
      rows: itemRows,
    },
    raw: {
      name: "Rep Item Daily Lines",
      columns: ["Date", "Weekday", "Week Start", "Principal", "Employee Code", "Rep", "SAP Name", "Item Code", "Item Name", "Qty", "Cases", "Revenue"],
      rows: data.lines.map((l) => {
        const person = who(l.sapName);
        return [l.date, weekday(l.date), bucketKey(l.date, "week"), l.principal, person.code, person.name, l.sapName, l.itemCode, l.itemName, cell(l.quantity, 1), cell(l.cases, 1), cell(l.revenue)];
      }),
    },
  };
}

function customerSheets(input: RangeExportInput, notes: string[]): ExtractSheet[] {
  const data = input.customers ?? { customers: [], brands: [], customerBrands: [], lines: [], lineCount: 0 };
  if (input.customerDataFrom && input.from < input.customerDataFrom) {
    notes.push(`Daily customer and brand sales start on ${dateLabel(input.customerDataFrom)}; dates before that are not in the customer and brand sheets.`);
  }
  if (data.lineCount > data.lines.length) {
    notes.push(`Customer Daily Lines: the first ${data.lines.length.toLocaleString("en-US")} of ${data.lineCount.toLocaleString("en-US")} lines are included. Choose a shorter range for every line; the other sheets cover the whole range.`);
  }
  const total = data.customers.reduce((sum, c) => sum + c.revenue, 0);
  let cumulative = 0;
  return [
    {
      name: "Customers",
      columns: ["Rank", "Customer", "SAP Rep", "Revenue", "Share %", "Cumulative Share %", "Gross Profit", "GP %", "Cases", "Buying Days", "Principals", "Brands"],
      rows: [...data.customers]
        .sort((a, b) => b.revenue - a.revenue)
        .map((c, index) => {
          cumulative += c.revenue;
          return [index + 1, c.customerName, c.sapName, cell(c.revenue), pct(c.revenue, total), pct(cumulative, total), cell(c.grossProfit), pct(c.grossProfit, c.revenue), cell(c.cases, 1), c.days, c.principals, c.brands];
        }),
    },
    {
      name: "Brands",
      columns: ["Principal", "Brand", "Revenue", "Share %", "Gross Profit", "GP %", "Cases", "Customers"],
      rows: [...data.brands]
        .sort((a, b) => b.revenue - a.revenue)
        .map((b) => [b.principal, b.brand, cell(b.revenue), pct(b.revenue, total), cell(b.grossProfit), pct(b.grossProfit, b.revenue), cell(b.cases, 1), b.customers]),
    },
    {
      name: "Customer by Brand",
      columns: ["Customer", "SAP Rep", "Principal", "Brand", "Revenue", "Gross Profit", "GP %", "Cases"],
      rows: limited(
        [...data.customerBrands].sort((a, b) => a.customerName.localeCompare(b.customerName) || b.revenue - a.revenue),
        "Customer by Brand",
        notes
      ).map((r) => [r.customerName, r.sapName, r.principal, r.brand, cell(r.revenue), cell(r.grossProfit), pct(r.grossProfit, r.revenue), cell(r.cases, 1)]),
    },
    {
      name: "Customer Daily Lines",
      columns: ["Date", "Weekday", "Week Start", "Principal", "Brand", "SAP Rep", "Customer", "Revenue", "Gross Profit", "Cases"],
      rows: data.lines.map((l) => [
        l.date, weekday(l.date), bucketKey(l.date, "week"), l.principal, l.brand, l.sapName, l.customerName, cell(l.revenue), cell(l.grossProfit), cell(l.cases, 1),
      ]),
    },
  ];
}
