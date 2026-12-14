// Writes a BrandCustomerExtract (lib/brandCustomerExtract.ts) to an .xlsx buffer. Server-side: the raw sheet can
// run to tens of thousands of rows, which is too heavy to assemble in the browser.
import * as XLSX from "xlsx";
import type { ExtractSheet } from "./brandCustomerExtract";
import { REASONS } from "./creditNotes/reasons";

/** Excel caps sheet names at 31 characters and forbids \ / ? * [ ]. */
function sheetName(name: string): string {
  return name.replace(/[\\/?*[\]]/g, " ").slice(0, 31) || "Sheet";
}

const MONEY = "#,##0.00";
const VOLUME = "#,##0.0";
const PERCENT = "0.0";
/** The credit-note reason columns hold the value credited for that reason. */
const REASON_COLUMNS = new Set<string>(REASONS.map((reason) => reason.label));

/** Number format for a column, by its header. Percent columns hold the percentage itself (8.1 means 8.1%). */
function formatFor(header: string): string | null {
  if (header.includes("%")) return PERCENT;
  if (/^(Revenue|Gross Profit|Target|Previous Period Revenue|Same Dates LY Revenue|Prior-Year Revenue|Avg Monthly Revenue|Total Sales|Net Sales|Sales Per Call|Discounts|Credit Notes|Invoiced|GP Lost|Prior Period Credit Notes|Sales Value|Sales Amount|Gross Sales|COGs|VAT Amount|Paid Amount|Sales per Customer|Top Customer Sales|Avg Monthly Sales|Cash Sales|Credit Sales|Sales Not Recorded|Their sales|Customer Sales|Account Credit Limit|Account Outstanding|Value Without Reason)/.test(header)) return MONEY;
  if (REASON_COLUMNS.has(header)) return MONEY;
  // Sales Collection (app/api/receivables/sales-collection/export).
  if (/^(Sales \(Invoiced\)|Paid on Delivery|PDC Within 30 Days|PDC Over 30 Days|PDC Not Yet Due|Collected Later|Collected|Uncollected|Total Debts|Unallocated Payments|Net Debts|Invoice Amount|Applied Amount|Settled Amount|Total Sales|POD|PDC 30 Days|PDC Due In 30 Days|Unallocated|Post-dated Amount|Journal Entries|Other Adjustments|Payment Amount|Principal Amount)$/.test(header)) return MONEY;
  // A month column of the customer analysis ("Nov 2026") holds that month's sales.
  if (/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}$/.test(header)) return MONEY;
  if (header.startsWith("Cases")) return VOLUME;
  return null;
}

function widthFor(sheet: ExtractSheet, col: number): number {
  let longest = sheet.columns[col].length;
  for (let i = 0; i < Math.min(sheet.rows.length, 200); i++) {
    const cell = sheet.rows[i][col];
    const length = typeof cell === "number" ? 14 : String(cell ?? "").length;
    if (length > longest) longest = length;
  }
  return Math.min(48, Math.max(9, longest + 2));
}

export function extractToXlsxBuffer(sheets: ExtractSheet[]): Buffer {
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const ws = XLSX.utils.aoa_to_sheet([sheet.columns, ...sheet.rows]);
    ws["!cols"] = sheet.columns.map((_, col) => ({ wch: widthFor(sheet, col) }));
    if (sheet.name !== "Summary" && sheet.columns.length > 0) {
      ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: sheet.rows.length, c: sheet.columns.length - 1 } }) };
    }
    sheet.columns.forEach((header, col) => {
      const format = formatFor(header);
      if (!format) return;
      for (let row = 1; row <= sheet.rows.length; row++) {
        const cell = ws[XLSX.utils.encode_cell({ r: row, c: col })];
        if (cell && cell.t === "n") cell.z = format;
      }
    });
    XLSX.utils.book_append_sheet(wb, ws, sheetName(sheet.name));
  }
  // Compressed: a raw data sheet shrinks to about an eighth of its size.
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }) as Buffer;
}
