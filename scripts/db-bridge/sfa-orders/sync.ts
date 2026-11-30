// SFA order sync for the Order vs Delivery module: every order or sale the field systems recorded over the window, one SfaOrder per
// document with its customer, rep, amount and items. Read-only against Pine (orders and van sales) and EABL DMS (Transactions.Sales);
// Upfield DataEdge and Leverage (Centegy) documents come from rows the dashboard already stores. Each source's rows for the window are
// replaced in one transaction, so a source that cannot be read keeps its previous rows.
//
//   npm run sfa-orders:sync                                  the last 45 days
//   npm run sfa-orders:sync -- --days=90
//   npm run sfa-orders:sync -- --from=2026-09-01 --to=2026-10-31
//   npm run sfa-orders:sync -- --only=PINE_ORDER,EABL       some sources only
//   npm run sfa-orders:sync -- --dry-run                     read and report, write nothing
//
// Run every 30 minutes for the last 45 days by the outlets-sync-worker (sfa-orders job).
try {
  process.loadEnvFile(process.env.SFA_ORDERS_ENV_FILE ?? ".env");
} catch {
  // env vars may already be provided by the container
}

import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import sql from "mssql";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db";
import { buildSfaOrders, isSfaSource, SFA_SOURCES, type SfaLine, type SfaOrderRecord, type SfaSource } from "../../../lib/orderDelivery/sources";
import { loadCoverageConfigFromEnv, withCoverageConnection } from "../coverage/mysql";

const DAY_MS = 86_400_000;
const CHUNK = 2000;
const args = process.argv.slice(2);
const option = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

/** The window as Nairobi calendar days: [start, endExclusive). */
function resolveWindow(now = new Date()): { start: Date; endExclusive: Date } {
  const nairobi = new Date(now.getTime() + 3 * 3_600_000);
  const today = Date.UTC(nairobi.getUTCFullYear(), nairobi.getUTCMonth(), nairobi.getUTCDate());
  const parse = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`Expected YYYY-MM-DD, got "${value}".`);
    return Date.parse(`${value}T00:00:00Z`);
  };
  if (option("from")) {
    const start = parse(option("from")!);
    const end = option("to") ? parse(option("to")!) + DAY_MS : today + DAY_MS;
    if (end <= start) throw new Error("--to must be on or after --from.");
    return { start: new Date(start), endExclusive: new Date(end) };
  }
  const days = Number(option("days") ?? 45);
  if (!Number.isInteger(days) || days < 1 || days > 400) throw new Error("--days must be 1-400.");
  return { start: new Date(today - (days - 1) * DAY_MS), endExclusive: new Date(today + DAY_MS) };
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
/** A source time read as text ("YYYY-MM-DD HH:MM:SS", Nairobi wall clock) kept as that wall clock in UTC, so its UTC date is the Nairobi date. */
const wallClock = (value: string | Date) => (value instanceof Date ? value : new Date(`${value.replace(" ", "T").slice(0, 19)}Z`));
const num = (value: unknown) => {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());

// ---------------------------------------------------------------------------------------------------------------------------------
// Pine: orders (OI- references, pre-orders) and van sales (SI- references), with their lines, rep and outlet.
// ---------------------------------------------------------------------------------------------------------------------------------

function pineQuery(kind: "orders" | "sales"): string {
  const [doc, detail, p, d] = kind === "orders" ? ["orders", "ordersdetails", "ode", "od"] : ["sales", "salesdetails", "s", "sd"];
  return `
    SELECT
      h.${p}_id AS doc_id,
      h.${p}_invoiceno AS ref,
      DATE_FORMAT(h.${p}_date, '%Y-%m-%d %H:%i:%s') AS doc_time,
      h.${p}_cid AS customer_id,
      COALESCE(NULLIF(TRIM(o.o_name), ''), h.${p}_name) AS customer_name,
      CONCAT_WS(' ', u.first_name, u.last_name) AS rep_name,
      COALESCE(NULLIF(TRIM(pr.p_skucode), ''), CAST(l.${d}_itemid AS CHAR)) AS item_code,
      pr.p_name AS item_name,
      l.${d}_quantity AS qty,
      l.${d}_quantity * l.${d}_price AS amount
    FROM pine.${doc} h
    INNER JOIN pine.${detail} l ON l.${d}_sid = h.${p}_id
    LEFT JOIN pine.outlets o ON o.o_id = h.${p}_cid
    LEFT JOIN pine.users u ON u.id = h.${p}_uid
    LEFT JOIN pine.products pr ON pr.p_id = l.${d}_itemid
    WHERE h.${p}_date >= ? AND h.${p}_date < ?
      AND h.${p}_name NOT LIKE '%test %'
      AND l.${d}_quantity > 0`;
}

async function readPine(kind: "orders" | "sales", start: Date, endExclusive: Date): Promise<SfaLine[]> {
  const rows = await withCoverageConnection(loadCoverageConfigFromEnv(), async (conn) => {
    const [result] = await conn.query<RowDataPacket[]>(pineQuery(kind), [`${ymd(start)} 00:00:00`, `${ymd(endExclusive)} 00:00:00`]);
    return result;
  });
  return rows.map((r) => ({
    sourceKey: text(r.doc_id),
    ref: text(r.ref) || null,
    orderTime: wallClock(text(r.doc_time)),
    customerCode: text(r.customer_id) || null,
    customerName: text(r.customer_name),
    repName: text(r.rep_name),
    itemCode: text(r.item_code),
    itemName: text(r.item_name),
    qty: num(r.qty),
    amount: num(r.amount),
  }));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// EABL DMS: Transactions.Sales, one row per product line; returns left out.
// ---------------------------------------------------------------------------------------------------------------------------------

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Configure the EABL SQL Server read-only connection.`);
  return value;
}

async function readEabl(start: Date, endExclusive: Date): Promise<SfaLine[]> {
  const pool = await new sql.ConnectionPool({
    server: required("EABL_CALL_SQL_SERVER"),
    port: Number(process.env.EABL_CALL_SQL_PORT ?? 1433),
    database: required("EABL_CALL_SQL_DATABASE"),
    user: required("EABL_CALL_SQL_USER"),
    password: required("EABL_CALL_SQL_PASSWORD"),
    connectionTimeout: 30_000,
    requestTimeout: 5 * 60_000,
    options: {
      encrypt: (process.env.EABL_CALL_SQL_ENCRYPT ?? "false") === "true",
      trustServerCertificate: (process.env.EABL_CALL_SQL_TRUST_SERVER_CERT ?? "true") === "true",
    },
  }).connect();
  try {
    const result = await pool
      .request()
      .input("Start", sql.Date, ymd(start))
      .input("End", sql.Date, ymd(endExclusive))
      .query(`
        SELECT s.TransactionNumber, s.CashBillReference, s.CustomerCode, s.CustomerName, s.Salesman,
          CASE WHEN s.ProductCode LIKE 'B%' THEN SUBSTRING(s.ProductCode, 2, LEN(s.ProductCode) - 1) ELSE s.ProductCode END AS ProductCode,
          s.ProductHierarchyLevel4, CONVERT(VARCHAR(19), s.TransactionDate, 120) AS TransactionTime, s.Quantity, s.NetPrice
        FROM PinefrostAnalytics.Transactions.Sales s
        WHERE s.TransactionDate >= @Start AND s.TransactionDate < @End
          AND ISNULL(s.Quantity, 0) > 0
          AND ISNULL(s.TransactionType, '') NOT LIKE '%RETURN%'`);
    return result.recordset.map((r: Record<string, unknown>) => ({
      sourceKey: text(r.TransactionNumber) || text(r.CashBillReference),
      ref: text(r.TransactionNumber) || text(r.CashBillReference) || null,
      orderTime: wallClock(text(r.TransactionTime)),
      customerCode: text(r.CustomerCode) || null,
      customerName: text(r.CustomerName),
      repName: text(r.Salesman),
      itemCode: text(r.ProductCode),
      itemName: text(r.ProductHierarchyLevel4),
      qty: num(r.Quantity),
      // NetPrice is the line's net value (formatted as money in the source's own SAP export, next to a separate UnitPrice).
      amount: num(r.NetPrice),
    }));
  } finally {
    await pool.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Upfield DataEdge and Leverage (Centegy): already stored by their own syncs.
// ---------------------------------------------------------------------------------------------------------------------------------

async function readUpfield(start: Date, endExclusive: Date): Promise<SfaLine[]> {
  const rows = await prisma.upfieldTransaction.findMany({
    where: { type: "sale", txnDate: { gte: start, lt: endExclusive } },
    select: { invoiceNo: true, txnDate: true, custCode: true, custName: true, fsr: true, itemCode: true, itemDesc: true, qty: true, saleExcl: true, saleIncl: true },
  });
  return rows.map((r) => ({
    sourceKey: r.invoiceNo,
    ref: r.invoiceNo,
    orderTime: r.txnDate,
    customerCode: r.custCode,
    customerName: r.custName ?? "",
    repName: r.fsr ?? "",
    itemCode: r.itemCode,
    itemName: r.itemDesc ?? "",
    qty: r.qty ?? 0,
    amount: r.saleExcl ?? r.saleIncl ?? 0,
  }));
}

async function readLeverage(start: Date, endExclusive: Date): Promise<SfaLine[]> {
  // Sales documents only (01 invoice, 06 telesale). The invoice number is Centegy's doc no_outlet code_distributor, the same string SAP
  // keeps in NumAtCard; "Route Name" in that report is the outlet's own name.
  const rows = await prisma.salesReturnLine.findMany({
    where: { documentType: { in: ["01", "06"] }, OR: [{ invoiceDate: { gte: start, lt: endExclusive } }, { invoiceDate: null, deliveryDate: { gte: start, lt: endExclusive } }] },
    select: { invoiceNo: true, invoiceDate: true, deliveryDate: true, customerCode: true, routeName: true, salesRepName: true, sku: true, skuDesc: true, saleQtyPieces: true, netSale: true },
  });
  return rows.map((r) => ({
    sourceKey: r.invoiceNo,
    ref: r.invoiceNo,
    orderTime: r.invoiceDate ?? r.deliveryDate,
    customerCode: r.customerCode,
    customerName: r.routeName,
    // Centegy names its reps "NAME_distributor".
    repName: r.salesRepName.replace(/_\d+$/, ""),
    itemCode: r.sku,
    itemName: r.skuDesc,
    qty: r.saleQtyPieces,
    amount: Math.abs(r.netSale),
    deliveryDate: r.deliveryDate,
  }));
}

const READERS: Record<SfaSource, (start: Date, endExclusive: Date) => Promise<SfaLine[]>> = {
  PINE_ORDER: (s, e) => readPine("orders", s, e),
  PINE_SALE: (s, e) => readPine("sales", s, e),
  UPFIELD: readUpfield,
  LEVERAGE: readLeverage,
  EABL: readEabl,
};

async function replaceSource(source: SfaSource, orders: SfaOrderRecord[], start: Date, endExclusive: Date, syncToken: string) {
  await prisma.$transaction(
    async (tx) => {
      await tx.sfaOrder.deleteMany({ where: { source, orderDate: { gte: start, lt: endExclusive } } });
      // A document stored earlier under a date outside the window (Pine re-dated it, a Centegy invoice date changed) is replaced too.
      const keys = orders.map((o) => o.sourceKey);
      for (let i = 0; i < keys.length; i += 5000) await tx.sfaOrder.deleteMany({ where: { source, sourceKey: { in: keys.slice(i, i + 5000) } } });
      for (let i = 0; i < orders.length; i += CHUNK) {
        await tx.sfaOrder.createMany({
          data: orders.slice(i, i + CHUNK).map((o) => ({ ...o, items: o.items as unknown as Prisma.InputJsonValue, syncToken })),
        });
      }
    },
    { timeout: 180_000 }
  );
}

async function main() {
  const { start, endExclusive } = resolveWindow();
  const only = option("only")?.split(",").map((s) => s.trim().toUpperCase());
  const sources = SFA_SOURCES.filter((source) => !only || only.includes(source));
  if (only?.some((s) => !isSfaSource(s))) throw new Error(`--only takes ${SFA_SOURCES.join(", ")}.`);
  const dryRun = args.includes("--dry-run");
  const syncToken = randomUUID();
  console.log(`[sfa-orders] ${ymd(start)} to ${ymd(new Date(endExclusive.getTime() - DAY_MS))}${dryRun ? " (dry run)" : ""}`);

  let failures = 0;
  for (const source of sources) {
    const started = Date.now();
    try {
      const lines = await READERS[source](start, endExclusive);
      const orders = buildSfaOrders(source, lines);
      const withRef = orders.filter((o) => o.ref).length;
      const value = orders.reduce((sum, o) => sum + o.amount, 0);
      if (!dryRun) await replaceSource(source, orders, start, endExclusive, syncToken);
      console.log(`[sfa-orders] ${source}: ${lines.length} lines -> ${orders.length} documents (${withRef} with a reference), KSh ${Math.round(value).toLocaleString("en-KE")}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (error) {
      failures += 1;
      console.error(`[sfa-orders] ${source} FAILED, its stored rows are kept:`, error);
    }
  }
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("[sfa-orders] FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
