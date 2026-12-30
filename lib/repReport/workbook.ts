// The SAP vs SFA report as one Excel workbook, for the months and principals chosen. "Combined" joins the three reports on one line per
// month, principal and sales rep; the sheets after it give each report whole. The Coverage and Targets sheets carry the UserID, Principal
// and TargetMonth of the Target Management workbook, and every sheet a Merge Key, so either side can look the other up.
import { PassThrough } from "node:stream";
import ExcelJS from "exceljs";
import { FONT, NAVY, NUMBER_FORMATS, excelDate, setTitle, stored, tableSheet, writeTable, type Cell, type Column } from "@/lib/excelTables";
import { classColumns, columnContext, combine, combinedColumns, compareColumns, coverageColumns, dailyColumns, focusColumns, mergeKey, repCoverageColumns, salesColumns, sum, type Combined } from "./columns";
import { compareMetrics, pct, sumCompare, sumTargets } from "./metrics";
import { coverageByRep } from "./repCoverage";
import type { CompareRow, MonthCalendar, RepReport, RepReportMeta, TargetLine } from "./types";

export interface RepReportWorkbookInput {
  report: RepReport;
  meta: RepReportMeta;
  periodLabel: string;
  principalLabel: string;
  generatedAt: Date;
}

/** The shared columns with their dates as Excel dates. */
function forExcel<T>(columns: Column<T>[]): Column<T>[] {
  return columns.map((column) =>
    column.fmt === "date" || column.fmt === "month"
      ? { ...column, value: (row, index) => { const day = column.value(row, index); return typeof day === "string" ? excelDate(day) : day; } }
      : column,
  );
}

/** A long sheet, written out row by row so a year of days does not sit in memory. Same look as tableSheet. */
function longSheet<T>(wb: ExcelJS.stream.xlsx.WorkbookWriter, name: string, title: string, subtitle: string, columns: Column<T>[], rows: T[]): void {
  const ws = wb.addWorksheet(name, { properties: { tabColor: { argb: NAVY } }, views: [{ state: "frozen", xSplit: 1, ySplit: 4, showGridLines: false }] });
  ws.columns = columns.map((c) => ({ width: c.width ?? Math.min(40, Math.max(11, c.header.length + 2)), style: { font: { name: FONT, size: 10 }, numFmt: (c.fmt && NUMBER_FORMATS[c.fmt]) || "General" } }));
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: columns.length } };
  setTitle(ws, 1, title, 14);
  ws.getCell(2, 1).value = subtitle;
  ws.getRow(1).commit();
  ws.getRow(2).commit();
  const header = ws.getRow(4);
  columns.forEach((column, index) => {
    const cell = header.getCell(index + 1);
    cell.value = column.header;
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    cell.alignment = { vertical: "middle", horizontal: column.fmt && column.fmt !== "text" ? "right" : "left", wrapText: true };
  });
  header.height = 30;
  header.commit();
  rows.forEach((row, i) => {
    const line = ws.getRow(5 + i);
    line.values = columns.map((column) => stored(column.value(row, i), column.fmt));
    line.commit();
  });
  ws.commit();
}

export async function buildRepReportWorkbook({ report, meta, periodLabel, principalLabel, generatedAt }: RepReportWorkbookInput): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useStyles: true, useSharedStrings: true });
  wb.creator = "Pinefrost Sales Dashboard";
  wb.created = generatedAt;
  const context = columnContext(report);
  const sub = `${principalLabel} | ${periodLabel} | SAP to ${meta.sapAsOf ?? "-"}, SFA to ${meta.sfaAsOf ?? "-"}`;

  const total = <T,>(columns: Column<T>[], values: Record<string, Cell>): Cell[] => columns.map((c, i) => (i === 0 ? null : c.header === "Principal" ? "Total" : values[c.header] ?? null));

  // ---- Summary --------------------------------------------------------------------------------------------
  {
    const ws = wb.addWorksheet("Summary", { properties: { tabColor: { argb: "FF0F9D58" } }, views: [{ showGridLines: false }] });
    setTitle(ws, 1, "SAP vs SFA report", 16);
    ([["Period", periodLabel], ["Principals", principalLabel], ["SAP sales up to", meta.sapAsOf ?? "-"], ["SFA sales up to", meta.sfaAsOf ?? "-"], ["Generated", `${generatedAt.toISOString().replace("T", " ").slice(0, 16)} UTC`]] as const).forEach(([label, value], i) => {
      ws.getCell(3 + i, 1).value = label;
      ws.getCell(3 + i, 1).font = { name: FONT, size: 10, bold: true };
      ws.getCell(3 + i, 2).value = value;
      ws.getCell(3 + i, 2).font = { name: FONT, size: 10 };
    });
    const inMonth = <T extends { month: string }>(rows: T[], c: MonthCalendar) => rows.filter((r) => r.month === c.month);
    let next = writeTable(ws, 10, "By month", [
      { header: "Month", fmt: "month", width: 22, value: (c: MonthCalendar) => excelDate(c.month) },
      { header: "Working Days", fmt: "int", width: 24, value: (c) => c.workingDays },
      { header: "Days Worked", fmt: "int", value: (c) => c.worked },
      { header: "Days To Go", fmt: "int", value: (c) => c.toGo },
      { header: "Time Lapse", fmt: "pct", value: (c) => pct(c.worked, c.workingDays) },
      { header: "Target Value", fmt: "money", width: 15, value: (c) => sumTargets(inMonth(report.sales, c)).targetValue },
      { header: "SAP Actual Value", fmt: "money", width: 16, value: (c) => sum(inMonth(report.sales, c), (r) => r.actualValue) },
      { header: "Value Achieved %", fmt: "pct", value: (c) => sumTargets(inMonth(report.sales, c)).valuePct },
      { header: "SFA Value", fmt: "money", width: 15, value: (c) => sum(inMonth(report.compare, c), (r) => r.sfaValue) },
      { header: "SAP Less SFA", fmt: "money", width: 15, value: (c) => compareMetrics(sumCompare(inMonth(report.compare, c))).valueGap },
      { header: "SAP As % Of SFA", fmt: "pct", value: (c) => compareMetrics(sumCompare(inMonth(report.compare, c))).valuePct },
    ], report.months, { note: "Value achieved counts only the sales reps who have a target measured on SAP. SAP less SFA counts only the principals an SFA holds that month." }).next;
    const notes: string[] = [
      "SAP actual sales are invoices less credit notes, excluding VAT, on the invoice date. SFA sales are the orders and van sales in the reps' own systems, on the order date.",
      "EABL DMS prices include VAT. It is taken off here, so both sides exclude VAT. A line marked No SFA data has nothing to compare: EABL DMS, Leverage and DataEdge start in October 2026.",
      "Vans: SAP invoices the stock issued to the van, not each sale, so a van is compared as a whole. Its reps share one line.",
      "Indirect sales belong to secondary teams selling stock already invoiced to a distributor. They are shown and not compared.",
      "Target Measured On SFA: reps selling a distributor's stock. SAP invoiced it to the distributor under another rep, so these reps are measured on their own SFA sales, and their targets are left out of the totals here so the stock does not count twice.",
      "Orders not in SAP are orders whose reference is on no SAP invoice yet.",
      "Coverage counts different outlets called on in the month, for all principals the rep sells. Productive outlets are the different outlets that bought the principal on the row.",
      "Strike rate is buying calls divided by calls made. Productivity % is productive outlets divided by coverage. Coverage and calls repeat on each principal's line of a rep, so use Coverage by Rep to add reps up.",
      "LPPC and drop size are per productive outlet, as in the Suntory dashboard. The per-call columns divide by buying calls instead.",
      "Only Pine's products carry pack sizes, so EABL DMS, Leverage and DataEdge show values and no SFA cases.",
      "Targets come from Sales team targets in Admin, loaded from the Target Management workbook. A daily target is the month's divided by its working days, Monday to Saturday less public holidays. Afripop is reported under Bidco. Afripop targets and Bidco's other targets add up there.",
      "Working days are Monday to Saturday less public holidays.",
    ];
    if (report.coverage.some((r) => r.visitedEstimated)) notes.push("Coverage marked Estimated: the call log of that month is no longer kept, so it is the outlets that bought plus those recorded without a sale.");
    if (report.unmapped.length > 0) notes.push(`${report.unmapped.length} products sold have no principal in Product Master and are listed below. Each was placed by its item code. Those marked Left out fit no principal, so their sales are not in this report.`);
    setTitle(ws, next, "Notes");
    for (const note of notes) {
      next += 1;
      ws.getCell(next, 1).value = note;
      ws.getCell(next, 1).font = { name: FONT, size: 10 };
    }
    if (report.unmapped.length > 0) {
      writeTable(ws, next + 2, "Products without a principal in Product Master", [
        { header: "Item Code", value: (r: RepReport["unmapped"][number]) => r.code },
        { header: "Item", value: (r) => r.name },
        { header: "Principal Used", value: (r) => r.principal ?? "Left out" },
        { header: "SFA Value", fmt: "money", value: (r) => r.sfaValue },
        { header: "SAP Value", fmt: "money", value: (r) => r.sapValue },
      ], report.unmapped);
    }
  }

  // ---- Combined -------------------------------------------------------------------------------------------
  {
    const rows = combine(report);
    const columns = forExcel(combinedColumns());
    const s = (pick: (c: Combined) => number | null) => sum(rows, pick);
    const targets = sumTargets(report.sales);
    tableSheet(wb, "Combined", "Combined: target, SAP actual, SFA sales and coverage", sub, columns, rows, {
      totals: total(columns, {
        "Target Cases": targets.targetCases, "SAP Actual Cases": s((c) => c.sales?.actualCases ?? null), "Target Value": targets.targetValue, "Cases Achieved %": targets.casesPct, "Value Achieved %": targets.valuePct, "Value Counted To Target": targets.targetedValue, "SAP Actual Value": s((c) => c.sales?.actualValue ?? null),
        "SFA Cases": s((c) => c.compare?.sfaCases ?? null), "SFA Value": s((c) => c.compare?.sfaValue ?? null), "SAP Less SFA": s((c) => (c.compare ? compareMetrics(c.compare).valueGap : null)),
      }),
    });
  }

  // ---- 1. Sales vs Target ---------------------------------------------------------------------------------
  {
    const columns = forExcel(salesColumns(context));
    const targets = sumTargets(report.sales);
    tableSheet(wb, "Sales vs Target", "Actual sales in SAP against target", sub, columns, report.sales, {
      totals: total(columns, { "Target Cases": targets.targetCases, "Actual Cases": sum(report.sales, (r) => r.actualCases), "Target Value": targets.targetValue, "Actual Value": sum(report.sales, (r) => r.actualValue), "Cases Achieved %": targets.casesPct, "Value Achieved %": targets.valuePct, "Cases Counted To Target": targets.targetedCases, "Value Counted To Target": targets.targetedValue }),
    });
  }

  // ---- 2. Coverage & productivity, and the customer classes behind it ----------------------------------------
  tableSheet(wb, "Coverage & Productivity", "Coverage and productivity from the SFA", sub, forExcel(coverageColumns()), report.coverage);
  tableSheet(wb, "Coverage by Rep", "Coverage and productivity by rep, all their principals together", sub, forExcel(repCoverageColumns()), coverageByRep(report));

  // ---- 3. SAP vs SFA --------------------------------------------------------------------------------------
  {
    const columns = forExcel(compareColumns());
    const s = (pick: (r: CompareRow) => number | null) => sum(report.compare, pick);
    tableSheet(wb, "SAP vs SFA", "Actual sales in SAP against the SFA", sub, columns, report.compare, {
      totals: total(columns, {
        "SFA Cases": s((r) => r.sfaCases), "SAP Actual Cases": s((r) => r.sapCases), "SFA Value": s((r) => r.sfaValue), "Of Which Van Sales": s((r) => r.vanValue), "SAP Invoiced": s((r) => r.invoicedValue), "SAP Credit Notes": s((r) => r.creditValue),
        "SAP Actual Value": s((r) => r.sapValue), "Cases Difference": compareMetrics(sumCompare(report.compare)).casesGap, "Cases SAP As % Of SFA": compareMetrics(sumCompare(report.compare)).casesPct, "Value Difference": compareMetrics(sumCompare(report.compare)).valueGap, "SAP As % Of SFA": compareMetrics(sumCompare(report.compare)).valuePct, "Orders Not In SAP": s((r) => r.notInSapOrders), "Value Not In SAP": s((r) => r.notInSapValue), "Indirect SFA Sales (Not Compared)": s((r) => r.indirectValue),
      }),
    });
  }

  if (report.focus.length > 0) {
    tableSheet(wb, "Focus Products", "Focus products against their own target", sub, forExcel(focusColumns()), report.focus);
  }

  tableSheet(wb, "Targets", "Targets used, in the layout of TargetsRaw", sub, [
    { header: "UserID", width: 10, value: (r: TargetLine) => (/^\d+$/.test(r.userId) ? Number(r.userId) : r.userId) },
    { header: "Name", width: 26, value: (r) => r.repName },
    { header: "Principal", width: 20, value: (r) => r.principal },
    { header: "LineItem", width: 14, value: (r) => r.lineItem },
    { header: "MTD_Vol", fmt: "decimal", value: (r) => r.volume },
    { header: "MTD_Value", fmt: "money", value: (r) => r.value },
    { header: "LPPC", fmt: "decimal", value: (r) => r.lppc },
    { header: "Dropsize", fmt: "decimal", value: (r) => r.dropSize },
    { header: "Coverage", fmt: "int", value: (r) => r.coverage },
    { header: "Productivity", fmt: "int", value: (r) => r.productivity },
    { header: "Inferred", value: (r) => (r.inferred ? "TRUE" : "FALSE") },
    { header: "TargetMonth", fmt: "month", value: (r) => excelDate(r.month) },
    { header: "Merge Key", width: 34, value: (r) => mergeKey(r.userId, r.principal, r.month) },
  ], report.targets);

  // The long sheets are written out as they go, so they come last.
  longSheet(wb, "Customer Classes", "Customer classes and locations behind the coverage", `${sub}. Outlets that bought, by channel, outlet type and place.`, forExcel(classColumns()), report.classes);

  longSheet(wb, "Daily", "Daily sales", `${sub}. Calls are the rep's for the whole day, whatever the principal, so do not add them up across principals.`, forExcel(dailyColumns(context)), report.daily);

  await wb.commit();
  return Buffer.concat(chunks);
}
