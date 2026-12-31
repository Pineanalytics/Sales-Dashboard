// Sales orders not yet converted: every line of a SAP sales order that is still open, with the part not invoiced yet. OpenOrderLine holds
// them as they stand now and is replaced whole on each run, so an order leaves it when it is invoiced, closed or cancelled.
//
// An order can also be invoiced without SAP linking the two: the invoice carries the order's reference and item, and the order stays open.
// Those lines are kept but marked invoicedElsewhere, and no report counts them.
import sql from "mssql";
import { prisma } from "@/lib/db";
import type { ProductRow } from "../reference/loadFromDb";
import type { WarehouseRow } from "../transform/buildMonthlySales";
import { resolveLinePrincipal } from "../transform/buildSfaSales";

const INSERT_BATCH = 2000;

interface SapOpenLine {
  docEntry: number;
  lineNum: number;
  docNum: number;
  docDate: Date;
  ref: string | null;
  cardCode: string;
  customerName: string | null;
  salesEmployee: string | null;
  itemCode: string;
  itemName: string | null;
  whsCode: string | null;
  quantity: number;
  openQty: number;
  lineTotal: number;
}

export const OPEN_ORDERS_SQL = `
  SELECT T0.DocEntry AS docEntry, T1.LineNum AS lineNum, T0.DocNum AS docNum, T0.TaxDate AS docDate, T0.NumAtCard AS ref, T0.CardCode AS cardCode,
    T0.CardName AS customerName, T3.SlpName AS salesEmployee, T1.ItemCode AS itemCode, T2.ItemName AS itemName, T1.WhsCode AS whsCode,
    T1.Quantity AS quantity, T1.OpenQty AS openQty, T1.LineTotal AS lineTotal
  FROM ORDR T0
  INNER JOIN RDR1 T1 ON T1.DocEntry = T0.DocEntry
  INNER JOIN OITM T2 ON T2.ItemCode = T1.ItemCode
  LEFT JOIN OSLP T3 ON T3.SlpCode = T0.SlpCode
  WHERE T0.CANCELED = 'N' AND T1.LineStatus = 'O' AND T1.OpenQty > 0 AND T0.TaxDate >= @StartDate`;

export interface OpenOrderRow {
  docEntry: number;
  lineNum: number;
  docNum: string;
  docDate: string;
  ref: string | null;
  cardCode: string;
  customerName: string;
  salesEmployee: string;
  itemCode: string;
  itemName: string;
  whsCode: string | null;
  principal: string;
  quantity: number;
  openQty: number;
  openValue: number;
}

/** The line's value, excluding VAT, for the part not invoiced yet. */
export function toOpenOrderRow(line: SapOpenLine, principalOf: (line: { itemCode: string; itemName: string; whsCode: string | null }) => string): OpenOrderRow {
  const item = { itemCode: line.itemCode, itemName: line.itemName?.trim() || "(Unspecified product)", whsCode: line.whsCode };
  return {
    docEntry: line.docEntry,
    lineNum: line.lineNum,
    docNum: String(line.docNum),
    docDate: line.docDate.toISOString().slice(0, 10),
    ref: line.ref?.trim().toUpperCase() || null,
    cardCode: line.cardCode,
    customerName: line.customerName?.trim() || line.cardCode,
    salesEmployee: line.salesEmployee?.trim() || "(Unassigned)",
    ...item,
    principal: principalOf(item),
    quantity: Number(line.quantity),
    openQty: Number(line.openQty),
    openValue: line.quantity ? (Number(line.lineTotal) * Number(line.openQty)) / Number(line.quantity) : 0,
  };
}

/** Reads the open lines of orders dated from the first month of invoice lines held. */
export async function readOpenOrders(pool: sql.ConnectionPool, products: ProductRow[], warehouses: WarehouseRow[]): Promise<OpenOrderRow[]> {
  const first = await prisma.salesLine.aggregate({ _min: { docDate: true } });
  if (!first._min.docDate) return [];
  const start = first._min.docDate.toISOString().slice(0, 7) + "-01";
  const result = await pool.request().input("StartDate", sql.Date, start).query<SapOpenLine>(OPEN_ORDERS_SQL);
  const productByItemNo = new Map(products.map((p) => [p.itemNo, p]));
  const warehouseByCode = new Map(warehouses.map((w) => [w.warehouseCode, w]));
  return result.recordset.map((line) => toOpenOrderRow(line, (item) => resolveLinePrincipal(item, productByItemNo, warehouseByCode).principal));
}

/** Puts these lines in place of the ones held. Returns how many had been invoiced under their reference. */
export async function saveOpenOrders(rows: OpenOrderRow[]): Promise<number> {
  return prisma.$transaction(
    async (tx) => {
      await tx.openOrderLine.deleteMany({});
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        await tx.$executeRaw`
          INSERT INTO "OpenOrderLine" ("docEntry", "lineNum", "docNum", "docDate", ref, "cardCode", "customerName", "salesEmployee", "itemCode", "itemName", "whsCode", principal, quantity, "openQty", "openValue", "syncedAt")
          SELECT "docEntry", "lineNum", "docNum", "docDate", ref, "cardCode", "customerName", "salesEmployee", "itemCode", "itemName", "whsCode", principal, quantity, "openQty", "openValue", now()
          FROM jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + INSERT_BATCH))}::jsonb)
            AS o("docEntry" int, "lineNum" int, "docNum" text, "docDate" date, ref text, "cardCode" text, "customerName" text, "salesEmployee" text, "itemCode" text, "itemName" text, "whsCode" text, principal text, quantity float8, "openQty" float8, "openValue" float8)`;
      }
      // Only a line with nothing invoiced from it: a part-invoiced line has its own invoice under the same reference, and the rest is still to come.
      return tx.$executeRaw`
        UPDATE "OpenOrderLine" o SET "invoicedElsewhere" = true
        FROM (SELECT DISTINCT upper(trim("numAtCard")) AS ref, "itemCode" FROM "SalesLine" WHERE "docType" = 'INVOICE' AND trim("numAtCard") <> '') i
        WHERE i.ref = o.ref AND i."itemCode" = o."itemCode" AND o."openQty" >= o.quantity`;
    },
    { timeout: 120_000, maxWait: 30_000 }
  );
}
