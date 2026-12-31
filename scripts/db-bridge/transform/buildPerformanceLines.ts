// Turns the stored SAP invoice lines into the Performance Analysis lines: names each
// line's principal at brand level and holds gross profit to the figures the rest of the
// dashboard already shows.
//
// A line counts when its principal is on the main sales table (SalesRecord) that month or is
// Active, so this report's sales tie to Sales Performance: the sales of a principal switched off
// since are still counted for the months it was on. The left-out amount is reported.
import type { PerfLine } from "@/lib/performanceAnalysis/types";
import type { PrincipalRow, WarehouseRow } from "./buildMonthlySales";

export interface PerformanceLineRow {
  year: number;
  monthNo: number;
  docType: "Invoice" | "Credit Note";
  customerCode: string;
  customerName: string;
  itemCode: string;
  itemName: string;
  whsCode: string | null;
  /** The line's principal key, e.g. "Mars-Nairobi". */
  principal: string;
  sapName: string;
  qtySold: number;
  packSize: number | null;
  /** Net sales excl. VAT (credit notes already negative). */
  salesAmount: number;
  /** Gross sales less quantity x purchase price: the dashboard's GP. */
  grossMargin: number;
}

export interface BuiltPerformanceLines {
  lines: PerfLine[];
  /** Per line, the SalesRecord principal key (e.g. "EABL-Nyeri") used to hold GP; parallel to `lines`. */
  salesRecordKeys: string[];
  excludedSales: number;
  excludedLines: number;
}

/** Brand-level principal name: the main principal as named in the Principal table, with EABL's spelling unified. */
export function principalBrand(mainPrincipal: string): string {
  const name = mainPrincipal.trim();
  return name.toLowerCase() === "eabl" ? "EABL" : name;
}

const monthKeyOf = (year: number, monthNo: number) => `${year}-${String(monthNo).padStart(2, "0")}`;

export function buildPerformanceLines(
  rows: PerformanceLineRow[],
  warehouses: WarehouseRow[],
  principals: PrincipalRow[],
  stored: Map<string, StoredMonthTotals> = new Map()
): BuiltPerformanceLines {
  const warehouseByCode = new Map(warehouses.map((w) => [w.warehouseCode, w]));
  const principalByKey = new Map(principals.map((p) => [p.principal, p]));

  const lines: PerfLine[] = [];
  const salesRecordKeys: string[] = [];
  let excludedSales = 0;
  let excludedLines = 0;

  for (const row of rows) {
    const month = monthKeyOf(row.year, row.monthNo);
    const principalRow = principalByKey.get(row.principal);
    if (!principalRow || (principalRow.status !== "Active" && !stored.has(storedTotalsKey(month, principalRow.principal)))) {
      excludedSales += row.salesAmount;
      excludedLines += 1;
      continue;
    }
    lines.push({
      month,
      doc: row.docType === "Credit Note" ? "credit" : "invoice",
      customerCode: row.customerCode,
      customerName: row.customerName,
      rep: row.sapName,
      principal: principalBrand(principalRow.mainPrincipal || principalRow.principal),
      itemCode: row.itemCode,
      itemName: row.itemName,
      warehouse: (row.whsCode ? warehouseByCode.get(row.whsCode)?.warehouseName : null) || row.whsCode || "(No warehouse)",
      // Same conversion as SalesRepActual: SAP Quantity is piece-denominated, so divide by the pack size.
      cases: row.packSize && row.packSize > 0 && Number.isFinite(row.qtySold) ? row.qtySold / row.packSize : 0,
      sales: row.salesAmount,
      gp: row.grossMargin,
    });
    salesRecordKeys.push(principalRow.principal);
  }
  return { lines, salesRecordKeys, excludedSales, excludedLines };
}

export interface StoredMonthTotals {
  revenue: number;
  grossProfit: number;
}

/** "YYYY-MM|SalesRecord principal" - the key `holdMonthGp` reads stored totals by. */
export const storedTotalsKey = (month: string, salesRecordPrincipal: string) => `${month}|${salesRecordPrincipal}`;

/** A line is costed at the purchase price of the day it was read, which is not the price the main table was costed at
 *  (closed months keep theirs: see freezeClosedMonthCosts.ts). For every (month, principal) with a SalesRecord, this moves
 *  the GP of its lines so the group's margin equals the main table's margin applied to the lines' revenue. The shift is spread
 *  over the lines in proportion to their revenue, so item-to-item differences survive and the group total
 *  ties exactly. Returns how many (month, principal) groups were adjusted. */
export function holdMonthGp(built: BuiltPerformanceLines, stored: Map<string, StoredMonthTotals>): number {
  const groups = new Map<string, { revenue: number; gp: number; indexes: number[] }>();
  built.lines.forEach((line, index) => {
    const key = storedTotalsKey(line.month, built.salesRecordKeys[index]);
    const group = groups.get(key) ?? { revenue: 0, gp: 0, indexes: [] };
    group.revenue += line.sales;
    group.gp += line.gp;
    group.indexes.push(index);
    groups.set(key, group);
  });

  let adjusted = 0;
  for (const [key, group] of groups) {
    const record = stored.get(key);
    if (!record || record.revenue === 0 || group.revenue === 0) continue;
    const targetGp = group.revenue * (record.grossProfit / record.revenue);
    const shift = targetGp - group.gp;
    if (Math.abs(shift) < 0.5) continue;
    for (const index of group.indexes) built.lines[index].gp += shift * (built.lines[index].sales / group.revenue);
    adjusted += 1;
  }
  return adjusted;
}
