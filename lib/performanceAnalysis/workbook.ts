// The Performance Analysis report as a formatted Excel workbook: every section the page shows, in full, for the period and principals
// that were selected. Built from the same payload the page renders (aggregate.ts) plus the untruncated lists (detail.ts), so the
// figures agree with the screen. Money is whole shillings, percentages are real percentages, growth is signed and red when negative.
import { PassThrough } from "node:stream";
import ExcelJS from "exceljs";
import { FONT, NAVY, NUMBER_FORMATS, TITLE_RULE, excelDate, setTitle, stored, tableSheet, writeTable, type Cell, type Column, type Format } from "../excelTables";
import { INTERNAL_ACCOUNT_PATTERN } from "./aggregate";
import type { PerformanceDetail } from "./detail";
import type { TargetFigures } from "./targets";
import type { PerfLine, PerformanceMeta, PerformancePayload } from "./types";

/** The Raw Data sheet stops at this many lines (a full year runs to about half a million, too much for one workbook built in memory);
 *  the Notes and the sheet itself say when it was cut. Every other sheet always covers the whole period. */
export const RAW_ROW_LIMIT = 200_000;

export interface WorkbookInput {
  payload: PerformancePayload;
  detail: PerformanceDetail;
  meta: PerformanceMeta;
  periodLabel: string;
  principalLabel: string;
  generatedAt: Date;
  /** The stored SAP lines behind the report, for the Raw Data sheet (only the period's months are written). */
  lines?: PerfLine[];
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (month: string): string => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1] ?? month.slice(5, 7)} ${month.slice(0, 4)}`;

const round1 = (value: number) => Math.round(value * 10) / 10;

export async function buildPerformanceWorkbook(input: WorkbookInput): Promise<Buffer> {
  const { payload: p, detail, meta, periodLabel, principalLabel, generatedAt } = input;
  const targets = p.targets ?? null;
  const scopeSet = new Set(p.scope);
  const rawLines = (input.lines ?? []).filter((line) => scopeSet.has(line.month));
  const rawCut = rawLines.length > RAW_ROW_LIMIT;
  // A streaming writer: the Raw Data sheet runs to hundreds of thousands of rows, which an in-memory workbook holds as several GB of
  // cell objects. Its rows are committed (written out) one by one; the other sheets are small and are written out at the end. A
  // streaming sheet writes its views when it is created, so every sheet gets them in addWorksheet.
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: true });
  wb.creator = "Pinefrost Sales Dashboard";
  wb.created = generatedAt;
  const scopeMonths = p.scope;
  const months = p.months;
  const cq = p.labels.cq;
  const pq = p.labels.pq;
  const sub = `${principalLabel} | ${periodLabel} | SAP data as at ${p.asOf}`;
  const monthColumns = <T extends { m: number[] }>(labels: string[], offset = 0): Column<T>[] =>
    labels.map((month, index) => ({ header: monthLabel(month), fmt: "money" as const, value: (row: T) => row.m[index + offset] ?? 0 }));

  // ---- Summary ------------------------------------------------------------------------------------
  {
    const ws = wb.addWorksheet("Summary", { properties: { tabColor: { argb: "FF0F9D58" } }, views: [{ showGridLines: false }] });
    setTitle(ws, 1, "Performance Analysis", 16);
    const scope: [string, string][] = [
      ["Period", periodLabel],
      ["Principals", principalLabel],
      ["Months in the period", scopeMonths.map(monthLabel).join(", ")],
      ["SAP data as at", p.asOf],
      ["Month in progress", p.mtd ? "Yes: the latest month is month to date" : "No: every month is complete"],
      ["Growth compares", cq && pq ? `${cq} with ${pq}` : "Not available for this selection (not enough complete months)"],
      ["Generated", generatedAt.toISOString().replace("T", " ").slice(0, 16) + " UTC"],
    ];
    scope.forEach(([label, value], index) => {
      ws.getCell(3 + index, 1).value = label;
      ws.getCell(3 + index, 1).font = { name: FONT, size: 10, bold: true };
      ws.getCell(3 + index, 2).value = value;
      ws.getCell(3 + index, 2).font = { name: FONT, size: 10 };
    });
    const k = p.kpi;
    const kpiRows: { measure: string; value: Cell; fmt: Format; note?: string }[] = [
      { measure: "Net sales", value: k.sales, fmt: "money", note: "Invoices less credit notes, excl. VAT" },
      { measure: "Gross profit", value: k.gp, fmt: "money", note: "Net sales less quantity x current purchase price" },
      { measure: "Gross margin", value: k.gpm, fmt: "pct" },
      { measure: "Invoiced (before credit notes)", value: k.gross, fmt: "money" },
      { measure: "Credit notes", value: k.cn, fmt: "money" },
      { measure: "Credit notes as % of invoiced", value: k.cnPct, fmt: "pct" },
      { measure: `Sales ${cq ?? "current window"}`, value: k.cqSales, fmt: "money" },
      { measure: `Sales ${pq ?? "prior window"}`, value: k.pqSales, fmt: "money" },
      { measure: "Sales growth", value: k.cqSalesGrowth, fmt: "growth" },
      { measure: `Gross profit ${cq ?? "current window"}`, value: k.cqGp, fmt: "money" },
      { measure: `Gross profit ${pq ?? "prior window"}`, value: k.pqGp, fmt: "money" },
      { measure: "Gross profit growth", value: k.cqGpGrowth, fmt: "growth" },
      { measure: `Sales ${p.labels.cm ?? "latest month"}`, value: k.cmSales, fmt: "money" },
      { measure: `Sales ${p.labels.pm ?? "previous month"}`, value: k.pmSales, fmt: "money" },
      { measure: "Latest month growth", value: k.cmGrowth, fmt: "growth" },
      { measure: "Average monthly sales (full months)", value: k.avgMonth, fmt: "money" },
      { measure: "Month-to-date sales", value: k.mtdSales, fmt: "money" },
      { measure: "Customer accounts", value: k.customers, fmt: "int" },
      { measure: "SKUs sold", value: k.skus, fmt: "int" },
      { measure: "Document lines", value: k.lines, fmt: "int" },
      { measure: "Top 10 items' share of sales", value: p.top10Share, fmt: "pct" },
      { measure: "SKUs making up 80% of sales", value: p.sku80, fmt: "int", note: `of ${p.skuActive.toLocaleString("en-US")} SKUs that sold` },
      { measure: "Sales reps who sold", value: p.repCount, fmt: "int" },
      ...(targets?.hasTargets
        ? [
            { measure: targets.progress ? "Sales target to date" : "Sales target", value: targets.total.targetToDate, fmt: "money" as Format, note: targets.progress ? `Full target ${Math.round(targets.total.target ?? 0).toLocaleString("en-US")}; the month in progress is pro-rated by working days` : "Monthly value targets (Admin > Targets)" },
            { measure: "Achievement vs target", value: targets.total.achievement, fmt: "pct" as Format, note: "Net sales / target to date" },
            { measure: "Gap to target", value: targets.total.gap, fmt: "money" as Format, note: "Net sales less target to date; negative = short. See the Sales vs Target sheet" },
          ]
        : [{ measure: "Sales target", value: null, fmt: "money" as Format, note: "No value targets are set for these months and principals" }]),
    ];
    writeTable(ws, 12, "Key figures", [
      { header: "Measure", width: 40, value: (r: (typeof kpiRows)[number]) => r.measure },
      { header: "Value", fmt: "money", width: 20, value: () => null },
      { header: "Note", width: 52, value: (r) => r.note ?? "" },
    ], kpiRows);
    // The Value column takes each row's own format, so it is written after the table.
    kpiRows.forEach((row, index) => {
      const cell = ws.getCell(14 + index, 2);
      cell.value = stored(row.value, row.fmt);
      const format = NUMBER_FORMATS[row.fmt];
      if (format) cell.numFmt = format;
      cell.alignment = { horizontal: "right" };
    });
    ws.getColumn(1).width = 40;
    ws.getColumn(2).width = 28;
  }

  // ---- Sales vs Target -----------------------------------------------------------------------------
  if (targets) {
    const ws = wb.addWorksheet("Sales vs Target", { properties: { tabColor: { argb: "FF0F9D58" } }, views: [{ showGridLines: false }] });
    setTitle(ws, 1, "Sales vs target", 14);
    const note = ws.getCell(2, 1);
    note.value = `${sub}. Net sales against the monthly value targets (Admin > Targets), summed from principal branches to principals.${targets.progress ? ` ${monthLabel(targets.progress.month)} is in progress: its target is pro-rated to ${targets.progress.elapsed} of ${targets.progress.total} working days.` : ""}`;
    note.font = { name: FONT, size: 10, color: { argb: "FF5B6B80" } };
    const figureColumns = <T extends TargetFigures>(): Column<T>[] => [
      { header: "Target", fmt: "money", value: (r) => r.target },
      { header: "Target To Date", fmt: "money", value: (r) => r.targetToDate },
      { header: "Net Sales", fmt: "money", value: (r) => r.sales },
      { header: "Achievement %", fmt: "pct", value: (r) => r.achievement },
      { header: "Gap", fmt: "money", value: (r) => r.gap },
      { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
    ];
    const totalsOf = (label: string, t: TargetFigures, lead: (Cell | undefined)[] = []): (Cell | undefined)[] => [...lead, label, t.target, t.targetToDate, t.sales, t.achievement, t.gap, t.gp];
    let row = 4;
    row = writeTable(ws, row, "By month", [
      { header: "Month", fmt: "month", width: 14, value: (r: (typeof targets.months)[number]) => excelDate(r.month) },
      { header: "Status", width: 18, value: (r) => (r.inProgress ? "Month to date" : "Complete") },
      ...figureColumns<(typeof targets.months)[number]>(),
    ], targets.months, { totals: [null, ...totalsOf("Period", targets.total).slice(0)] }).next;
    for (const month of targets.months) {
      const days = new Date(Date.UTC(Number(month.month.slice(0, 4)), Number(month.month.slice(5, 7)), 0)).getUTCDate();
      const title = `${monthLabel(month.month)} (1 to ${month.inProgress ? `${Number(p.asOf.slice(8, 10))}, month to date` : `${days}`})`;
      row = writeTable(ws, row, title, [
        { header: "Month", fmt: "month", width: 14, value: () => excelDate(month.month) },
        { header: "Principal", width: 24, value: (r: (typeof month.principals)[number]) => r.principal },
        ...figureColumns<(typeof month.principals)[number]>(),
      ], month.principals, { totals: [excelDate(month.month), ...totalsOf("Total", month)] }).next;
    }
    ws.getColumn(1).width = 14;
  }

  // ---- Principals ---------------------------------------------------------------------------------
  tableSheet(wb, "Principals", "Principals", sub, [
    { header: "Principal", width: 26, value: (r: PerformancePayload["principals"][number]) => r.p },
    { header: "Net Sales", fmt: "money", value: (r) => r.sales },
    { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
    { header: "GP %", fmt: "pct", value: (r) => r.gpm },
    { header: "Share of Sales", fmt: "pct", value: (r) => r.share },
    { header: `Sales ${pq ?? "prior window"}`, fmt: "money", value: (r) => r.pqSales },
    { header: `Sales ${cq ?? "current window"}`, fmt: "money", value: (r) => r.cqSales },
    { header: "Sales Growth", fmt: "growth", value: (r) => r.cqGrowth },
    { header: "GP Growth", fmt: "growth", value: (r) => r.cqGpGrowth },
    { header: `GP % ${pq ?? "prior"}`, fmt: "pct", value: (r) => r.pqGpm },
    { header: `GP % ${cq ?? "current"}`, fmt: "pct", value: (r) => r.cqGpm },
    { header: "Latest Month Growth", fmt: "growth", value: (r) => r.cmGrowth },
    { header: "Credit Notes %", fmt: "pct", value: (r) => r.cnPct },
    { header: "SKUs", fmt: "int", value: (r) => r.skus },
    { header: "Customers", fmt: "int", value: (r) => r.cust },
    ...months.map((month, index): Column<PerformancePayload["principals"][number]> => ({ header: `Sales ${monthLabel(month)}`, fmt: "money", value: (r) => r.m[index] ?? 0 })),
    ...months.map((month, index): Column<PerformancePayload["principals"][number]> => ({ header: `GP ${monthLabel(month)}`, fmt: "money", value: (r) => r.g[index] ?? 0 })),
  ], p.principals, { totals: ["Total", p.kpi.sales, p.kpi.gp, p.kpi.gpm, 100] });

  // ---- Month on month -----------------------------------------------------------------------------
  tableSheet(wb, "Month on Month", "Month on month", `${sub}. Months before the period are shown for context.`, [
    { header: "Month", width: 14, value: (r: PerformancePayload["monthly"][number]) => monthLabel(r.m) },
    { header: "In Period", value: (r) => (r.inScope ? "Yes" : "No") },
    { header: "Net Sales", fmt: "money", value: (r) => r.sales },
    { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
    { header: "GP %", fmt: "pct", value: (r) => r.gpm },
    { header: "Sales vs Prior Month", fmt: "growth", value: (r) => r.mom },
    { header: "Invoiced", fmt: "money", value: (r) => r.inv },
    { header: "Credit Notes", fmt: "money", value: (r) => r.cn },
    { header: "Credit Notes %", fmt: "pct", value: (r) => r.cnPct },
    { header: "Trade Sales (excl. internal accounts)", fmt: "money", width: 18, value: (r) => r.trade },
    { header: "Cases", fmt: "decimal", value: (r) => r.cases },
    { header: "Customers", fmt: "int", value: (r) => r.cust },
    { header: "SKUs", fmt: "int", value: (r) => r.sku },
    { header: "Avg Sales per Customer", fmt: "money", value: (r) => r.dropSize },
  ], p.monthly);

  // ---- Top items (the page's five lists, stacked) ----------------------------------------------------
  {
    const ws = wb.addWorksheet("Top Items", { properties: { tabColor: { argb: NAVY } }, views: [{ showGridLines: false }] });
    setTitle(ws, 1, "Top items", 14);
    ws.getCell(2, 1).value = sub;
    ws.getCell(2, 1).font = { name: FONT, size: 10, color: { argb: "FF5B6B80" } };
    const itemColumns = (): Column<PerformancePayload["top10"][number]>[] => [
      { header: "Rank", fmt: "int", width: 7, value: (_, i) => i + 1 },
      { header: "Item Code", width: 14, value: (r) => r.code },
      { header: "Item", width: 42, value: (r) => r.name },
      { header: "Principal", width: 16, value: (r) => r.p },
      { header: "Net Sales", fmt: "money", value: (r) => r.sales },
      { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
      { header: "GP %", fmt: "pct", value: (r) => r.gpm },
      { header: "Cases", fmt: "decimal", value: (r) => r.cases },
      { header: "Customers", fmt: "int", value: (r) => r.cust },
      { header: "Share of Sales", fmt: "pct", value: (r) => r.share },
      { header: `Sales ${pq ?? "prior window"}`, fmt: "money", value: (r) => r.pqSales },
      { header: `Sales ${cq ?? "current window"}`, fmt: "money", value: (r) => r.cqSales },
      { header: "Change in Sales", fmt: "money", value: (r) => r.delta },
      { header: "Growth", fmt: "growth", value: (r) => r.cqGrowth },
    ];
    let row = 4;
    for (const [title, rows, note] of [
      ["Top 10 by sales", p.top10, `Together ${round1(p.top10Share)}% of sales; ${p.sku80.toLocaleString("en-US")} of ${p.skuActive.toLocaleString("en-US")} SKUs make up 80%.`],
      ["Top 10 by gross profit", p.top10gp, undefined],
      ["Biggest gainers", p.gainers, cq && pq ? `Change in sales, ${cq} against ${pq}.` : "Needs a comparison window."],
      ["Biggest decliners", p.decliners, cq && pq ? `Change in sales, ${cq} against ${pq}.` : "Needs a comparison window."],
      ["Selling below cost", p.belowCost, "Items with positive sales and negative gross profit, worst first."],
    ] as const) {
      row = writeTable(ws, row, title, itemColumns(), [...rows], { note }).next;
    }
  }

  // ---- All items ----------------------------------------------------------------------------------
  tableSheet(wb, "All Items", "All items", `${sub}. Every SKU that sold in the period.`, [
    { header: "Rank", fmt: "int", width: 7, value: (_: PerformanceDetail["items"][number], i: number) => i + 1 },
    { header: "Item Code", width: 14, value: (r) => r.code },
    { header: "Item", width: 42, value: (r) => r.name },
    { header: "Principal", width: 16, value: (r) => r.principal },
    { header: "Net Sales", fmt: "money", value: (r) => r.sales },
    { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
    { header: "GP %", fmt: "pct", value: (r) => (r.sales !== 0 ? (r.gp / r.sales) * 100 : null) },
    { header: "Cases", fmt: "decimal", value: (r) => r.cases },
    { header: "Customers", fmt: "int", value: (r) => r.customers },
    { header: "Share of Sales", fmt: "pct", value: (r) => (detail.totalSales !== 0 ? (r.sales / detail.totalSales) * 100 : null) },
    ...monthColumns<PerformanceDetail["items"][number]>(detail.scope),
  ], detail.items, { totals: [null, null, "Total", null, detail.totalSales] });

  // ---- Customers: concentration, ABC, movement and the top accounts ----------------------------------------
  {
    const ws = wb.addWorksheet("Customers", { properties: { tabColor: { argb: NAVY } }, views: [{ showGridLines: false }] });
    setTitle(ws, 1, "Customers", 14);
    ws.getCell(2, 1).value = sub;
    ws.getCell(2, 1).font = { name: FONT, size: 10, color: { argb: "FF5B6B80" } };
    const c = p.concentration;
    let row = writeTable(ws, 4, "Concentration", [
      { header: "Measure", width: 44, value: (r: [string, Cell, Format]) => r[0] },
      { header: "All accounts", fmt: "pct", width: 16, value: () => null },
    ], [
      ["Top 10 customers' share of sales", c.top10, "pct"],
      ["Top 20 customers' share of sales", c.top20, "pct"],
      ["Top 50 customers' share of sales", c.top50, "pct"],
      ["Customers making up 80% of sales", c.c80, "int"],
      ["Customers who bought", c.active, "int"],
      ["Internal accounts (vans, counters, depots): share of sales", c.internalShare, "pct"],
      ["Internal accounts: number", c.internalCount, "int"],
      ["Top 10 trade customers' share (excl. internal)", c.tTop10, "pct"],
      ["Top 20 trade customers' share (excl. internal)", c.tTop20, "pct"],
      ["Trade customers making up 80% of trade sales", c.t80, "int"],
      ["Trade customers who bought", c.tActive, "int"],
    ]).next;
    // Fill the value column with each row's own format (rows 6 onward: title, header, then data).
    [
      [c.top10, "pct"], [c.top20, "pct"], [c.top50, "pct"], [c.c80, "int"], [c.active, "int"], [c.internalShare, "pct"], [c.internalCount, "int"], [c.tTop10, "pct"], [c.tTop20, "pct"], [c.t80, "int"], [c.tActive, "int"],
    ].forEach(([value, fmt], index) => {
      const cell = ws.getCell(6 + index, 2);
      cell.value = stored(value as number, fmt as Format);
      cell.numFmt = NUMBER_FORMATS[fmt as Format] ?? "General";
      cell.alignment = { horizontal: "right" };
    });
    row = writeTable(ws, row, "ABC classes", [
      { header: "Class", value: (r: PerformancePayload["abc"][number]) => r.cls },
      { header: "Customers", fmt: "int", value: (r) => r.n },
      { header: "Net Sales", fmt: "money", value: (r) => r.sales },
      { header: "Share of Sales", fmt: "pct", value: (r) => r.share },
      { header: "GP %", fmt: "pct", value: (r) => r.gpm },
    ], p.abc, { note: "A: the customers making up the first 80% of sales. B: the next 15%. C: the rest." }).next;
    row = writeTable(ws, row, "Customer movement by month", [
      { header: "Month", value: (r: PerformancePayload["movement"][number]) => monthLabel(r.m) },
      { header: "Active", fmt: "int", value: (r) => r.active },
      { header: "Retained", fmt: "int", value: (r) => r.retained },
      { header: "Reactivated", fmt: "int", value: (r) => r.reactivated },
      { header: "New", fmt: "int", value: (r) => r.new },
      { header: "Lost", fmt: "int", value: (r) => r.lost },
    ], p.movement).next;
    const customerColumns = (): Column<PerformancePayload["topCustomers"][number]>[] => [
      { header: "Rank", fmt: "int", width: 7, value: (r) => r.rank },
      { header: "Code", width: 14, value: (r) => r.code },
      { header: "Customer", width: 40, value: (r) => r.name },
      { header: "Internal Account", value: (r) => (r.internal ? "Yes" : "No") },
      { header: "Net Sales", fmt: "money", value: (r) => r.sales },
      { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
      { header: "GP %", fmt: "pct", value: (r) => r.gpm },
      { header: "Share", fmt: "pct", value: (r) => r.share },
      { header: "Cumulative Share", fmt: "pct", value: (r) => r.cum },
      { header: "SKUs", fmt: "int", value: (r) => r.items },
      { header: "Months Bought", fmt: "int", value: (r) => r.months },
      { header: "Principals", fmt: "int", value: (r) => r.princ },
      { header: `Sales ${pq ?? "prior window"}`, fmt: "money", value: (r) => r.pqSales },
      { header: `Sales ${cq ?? "current window"}`, fmt: "money", value: (r) => r.cqSales },
      { header: "Growth", fmt: "growth", value: (r) => r.cqGrowth },
      { header: "Main Rep", width: 24, value: (r) => r.rep },
      { header: "Main Branch", width: 20, value: (r) => r.wh },
    ];
    row = writeTable(ws, row, "Top 25 customers", customerColumns(), p.topCustomers).next;
    writeTable(ws, row, "Top 25 trade customers (internal accounts excluded)", customerColumns(), p.topTrade);
  }

  // ---- All customers ------------------------------------------------------------------------------
  {
    let cumulative = 0;
    const cum = detail.customers.map((c) => {
      cumulative += detail.totalSales !== 0 ? (c.sales / detail.totalSales) * 100 : 0;
      return cumulative;
    });
    tableSheet(wb, "All Customers", "All customers", `${sub}. Every account that bought in the period.`, [
      { header: "Rank", fmt: "int", width: 7, value: (_: PerformanceDetail["customers"][number], i: number) => i + 1 },
      { header: "Code", width: 14, value: (r) => r.code },
      { header: "Customer", width: 40, value: (r) => r.name },
      { header: "Internal Account", value: (r) => (r.internal ? "Yes" : "No") },
      { header: "Net Sales", fmt: "money", value: (r) => r.sales },
      { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
      { header: "GP %", fmt: "pct", value: (r) => (r.sales !== 0 ? (r.gp / r.sales) * 100 : null) },
      { header: "Share of Sales", fmt: "pct", value: (r) => (detail.totalSales !== 0 ? (r.sales / detail.totalSales) * 100 : null) },
      { header: "Cumulative Share", fmt: "pct", value: (_, i) => cum[i] ?? null },
      { header: "SKUs", fmt: "int", value: (r) => r.items },
      { header: "Months Bought", fmt: "int", value: (r) => r.months },
      { header: "Principals", width: 28, value: (r) => r.principals },
      { header: "Main Rep", width: 24, value: (r) => r.rep },
      { header: "Main Branch", width: 20, value: (r) => r.warehouse },
      ...monthColumns<PerformanceDetail["customers"][number]>(detail.scope),
    ], detail.customers, { totals: [null, null, "Total", null, detail.totalSales] });
  }

  // ---- Growth & GP bridge -----------------------------------------------------------------------------
  tableSheet(wb, "Growth & GP", "Growth and gross profit", `${sub}. ${cq && pq ? `Change from ${pq} to ${cq}, by principal.` : "Needs a comparison window."}`, [
    { header: "Principal", width: 26, value: (r: PerformancePayload["bridge"][number]) => r.p },
    { header: "Change in Sales", fmt: "money", value: (r) => r.ds },
    { header: "Change in Gross Profit", fmt: "money", value: (r) => r.dg },
  ], p.bridge, { totals: ["Total", p.bridge.reduce((s, r) => s + r.ds, 0), p.bridge.reduce((s, r) => s + r.dg, 0)] });

  // ---- Branches and reps (full lists) ----------------------------------------------------------------------
  const groupColumns = (label: string): Column<PerformanceDetail["reps"][number]>[] => [
    { header: label, width: 30, value: (r) => r.name },
    { header: "Net Sales", fmt: "money", value: (r) => r.sales },
    { header: "Gross Profit", fmt: "money", value: (r) => r.gp },
    { header: "GP %", fmt: "pct", value: (r) => (r.sales !== 0 ? (r.gp / r.sales) * 100 : null) },
    { header: "Share of Sales", fmt: "pct", value: (r) => (detail.totalSales !== 0 ? (r.sales / detail.totalSales) * 100 : null) },
    { header: "Cases", fmt: "decimal", value: (r) => r.cases },
    { header: "Customers", fmt: "int", value: (r) => r.customers },
    { header: "Principals", width: 30, value: (r) => r.principals },
    ...monthColumns<PerformanceDetail["reps"][number]>(detail.scope),
  ];
  tableSheet(wb, "Branches", "Branches (warehouses)", sub, groupColumns("Branch"), detail.warehouses, { totals: ["Total", detail.totalSales] });
  tableSheet(wb, "Reps", "Sales reps", sub, groupColumns("Sales Rep"), detail.reps, { totals: ["Total", detail.totalSales] });

  // ---- Raw Data -----------------------------------------------------------------------------------------
  // One row per stored SAP line of the period (month x document type x customer x item x branch x rep), values only, for pivots and
  // side analysis. Written plainly (no banding) to keep a long sheet light. Only when the lines are given.
  if (input.lines) {
    const ws = wb.addWorksheet("Raw Data", { properties: { tabColor: { argb: TITLE_RULE } }, views: [{ state: "frozen", ySplit: 1 }] });
    const headers: { header: string; width: number; fmt?: Format }[] = [
      { header: "Month", width: 11, fmt: "month" },
      { header: "Year", width: 7 },
      { header: "Month No", width: 9 },
      { header: "Principal", width: 18 },
      { header: "Customer Code", width: 14 },
      { header: "Customer", width: 36 },
      { header: "Account Type", width: 12 },
      { header: "Sales Rep", width: 24 },
      { header: "Branch", width: 18 },
      { header: "Item Code", width: 14 },
      { header: "Item", width: 40 },
      { header: "Document", width: 12 },
      { header: "Cases", width: 10, fmt: "decimal" },
      { header: "Net Sales", width: 14, fmt: "money" },
      { header: "Gross Profit", width: 14, fmt: "money" },
    ];
    // A streaming sheet writes its views when it is created (above) and its columns before its first row.
    ws.columns = headers.map((h) => ({ header: h.header, width: h.width, style: h.fmt ? { numFmt: NUMBER_FORMATS[h.fmt] } : {} }));
    const head = ws.getRow(1);
    head.font = { name: FONT, size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    head.height = 24;
    head.commit();
    const written = rawCut ? [...rawLines].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : b.sales - a.sales)).slice(0, RAW_ROW_LIMIT) : rawLines;
    for (const line of written) {
      ws.addRow([
        excelDate(line.month),
        Number(line.month.slice(0, 4)),
        Number(line.month.slice(5, 7)),
        line.principal,
        line.customerCode,
        line.customerName,
        INTERNAL_ACCOUNT_PATTERN.test(line.customerName) ? "Internal" : "Trade",
        line.rep,
        line.warehouse,
        line.itemCode,
        line.itemName,
        line.doc === "credit" ? "Credit note" : "Invoice",
        Math.round(line.cases * 100) / 100,
        Math.round(line.sales),
        Math.round(line.gp),
      ]).commit();
    }
    if (rawCut) {
      const cut = ws.addRow([`Cut at ${RAW_ROW_LIMIT.toLocaleString("en-US")} of ${rawLines.length.toLocaleString("en-US")} lines (whole months first, largest sales first within the last month). Export a shorter period for every line.`]);
      cut.font = { name: FONT, size: 10, bold: true, color: { argb: "FFB42318" } };
      cut.commit();
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: written.length + 1, column: headers.length } };
  }

  // ---- Notes --------------------------------------------------------------------------------------------
  {
    const ws = wb.addWorksheet("Notes", { properties: { tabColor: { argb: TITLE_RULE } }, views: [{ showGridLines: false }] });
    ws.getColumn(1).width = 150;
    setTitle(ws, 1, "How to read this workbook", 14);
    const notes = [
      `Period: ${periodLabel}. Principals: ${principalLabel}. The workbook follows the filters selected on the Performance Analysis page.`,
      "Source: SAP Business One invoices and credit notes. Net sales are the line total excluding VAT, invoices less credit notes. Credit notes are shown as negatives.",
      "Gross profit: net sales less quantity x current purchase price, the dashboard's own definition, held to the Sales Performance totals for closed months.",
      cq && pq ? `Growth compares ${cq} with ${pq}: the latest complete calendar quarter inside a period longer than a quarter, otherwise the period's full months, against the equal-length window before it.` : "Growth is not shown: the selection has no complete comparison window.",
      "Growth % is left blank where the earlier figure is too small to give a meaningful percentage.",
      "Internal accounts are vans, counters, cash customers, warehouses, routes and EABL and UDV depot accounts. Trade customers exclude them.",
      "Sheets: Summary and Principals are the page's first two tabs; Month on Month, Top Items, Customers and Growth & GP follow the page; All Items, All Customers, Branches and Reps list every row behind the page's top-N tables.",
      `Lines left out: ${meta.excludedLines.toLocaleString("en-US")} SAP lines (KES ${Math.round(meta.excludedSales).toLocaleString("en-US")}) belong to items with no active principal and are left out here, as they are on Sales Performance.`,
      `Source run: ${meta.generatedAt.slice(0, 16).replace("T", " ")} UTC, ${meta.lineCount.toLocaleString("en-US")} stored lines for ${meta.year}.`,
      "Percentages are real Excel percentages and growth is signed (red when negative), so the columns can be sorted, filtered and charted directly.",
      targets?.hasTargets
        ? `Sales vs Target: net sales against the monthly value targets set on Admin > Targets, summed from principal branches to principals, first by month and then one block per month by principal.${targets.progress ? " The month in progress is judged against its target pro-rated by working days (Mon-Fri, not Kenyan public holidays), as on Sales Performance." : ""}`
        : "Sales vs Target: no value targets are set for these months and principals.",
      ...(input.lines ? [`Raw Data: one row per stored SAP line of the period (month x invoice or credit note x customer x item x branch x rep), with dates Excel can filter and pivot by; its Net Sales and Gross Profit add up to the other sheets' totals.${rawCut ? ` This period has ${rawLines.length.toLocaleString("en-US")} lines, so the sheet stops at ${RAW_ROW_LIMIT.toLocaleString("en-US")}: export fewer months for every line.` : ""}`] : []),
    ];
    notes.forEach((note, index) => {
      const cell = ws.getCell(3 + index, 1);
      cell.value = note;
      cell.font = { name: FONT, size: 10 };
      cell.alignment = { wrapText: true, vertical: "top" };
    });
  }

  const done = new Promise<void>((resolve, reject) => {
    out.on("end", resolve);
    out.on("error", reject);
  });
  await wb.commit();
  await done;
  return Buffer.concat(chunks);
}
