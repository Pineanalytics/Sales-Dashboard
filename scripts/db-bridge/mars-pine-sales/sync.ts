// Mars sales from Pine, summed by month, customer and item into MarsPineSale for the "Mars Sales (Pine)" data feed (lib/marsPineSales.ts has
// the rules). Read-only against Pine: live and archive tables. Each calendar month read is replaced whole.
//
//   node --import tsx scripts/db-bridge/mars-pine-sales/sync.ts                        the previous and current month
//   ... sync.ts --from=2024-12 --backup=/tmp/mars-backup.jsonl.gz                      the history load
//   ... sync.ts --dry-run [--csv=/tmp/preview.csv]                                     read and report, write nothing
//
// --backup is a file of van sale lines from a database backup, for the sales Pine no longer holds (before July 2025): one JSON array per
// line, [day, saleId, customerId, userId, productId, qty, price], a return with a negative qty. Months it covers are only replaced when
// it is given, so a plain run can never wipe them.
try {
  process.loadEnvFile();
} catch {
  // env vars may already be provided by the container
}

import fs from "node:fs";
import readline from "node:readline";
import zlib from "node:zlib";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { RowDataPacket } from "mysql2/promise";
import { MARS_CALENDAR_START, MARS_SALES_BUILDERS, summarizeMarsLines, type MarsLine, type MarsLookups, type MarsProduct, type MarsSaleRow, type MarsSaleType } from "../../../lib/marsPineSales";
import { loadCoverageConfigFromEnv, withCoverageConnection } from "../coverage/mysql";

/** Pine's tables are whole only from here; earlier months need the backup. */
const PINE_WHOLE_FROM = "2025-07";
const args = process.argv.slice(2);
const option = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const SOURCES: { saleType: MarsSaleType; header: string; detail: string; h: "s" | "ode"; d: "sd" | "od"; sign: 1 | -1 }[] = (
  [
    ["Van sale", "sales", "salesdetails", "s", "sd", 1],
    ["Van sale", "sales", "salesdetailsrefund", "s", "sd", -1],
    ["Van sale", "arch_sales", "arch_salesdetails", "s", "sd", 1],
    ["Van sale", "arch_sales", "arch_salesdetailsrefund", "s", "sd", -1],
    ["Order", "orders", "ordersdetails", "ode", "od", 1],
    ["Order", "orders", "ordersdetailsrefund", "ode", "od", -1],
    ["Order", "arch_orders", "arch_ordersdetails", "ode", "od", 1],
    ["Order", "arch_orders", "arch_ordersdetailsrefund", "ode", "od", -1],
  ] as const
).map(([saleType, header, detail, h, d, sign]) => ({ saleType, header, detail, h, d, sign }));

/** The stored columns and their Postgres types (the type check fails if a row gains a field that is not listed). */
const COLUMN_TYPES: Record<keyof MarsSaleRow, "int" | "text" | "float8"> = {
  year: "int",
  month: "int",
  marsYear: "int",
  marsPeriod: "int",
  saleType: "text",
  repCode: "text",
  repName: "text",
  salesTeam: "text",
  stockpoint: "text",
  customerId: "text",
  customerName: "text",
  customerType: "text",
  channel: "text",
  tradeChannel: "text",
  pineChannel: "text",
  mainRegion: "text",
  region: "text",
  territory: "text",
  location: "text",
  outletStatus: "text",
  itemCode: "text",
  itemName: "text",
  category: "text",
  brand: "text",
  units: "float8",
  cases: "float8",
  ssu: "float8",
  volumeKg: "float8",
  revenue: "float8",
};
const COLUMNS = Prisma.raw(Object.keys(COLUMN_TYPES).map((name) => `"${name}"`).join(", "));
const RECORD_SHAPE = Prisma.raw(Object.entries(COLUMN_TYPES).map(([name, type]) => `"${name}" ${type}`).join(", "));

/** Inserts a month's rows with one JSON value per batch: a bound value per cell has run the server out of memory before. */
async function insertRows(db: Prisma.TransactionClient, rows: MarsSaleRow[]) {
  for (let i = 0; i < rows.length; i += 2000) {
    const batch = JSON.stringify(rows.slice(i, i + 2000));
    await db.$executeRaw`INSERT INTO "MarsPineSale" (${COLUMNS}) SELECT ${COLUMNS} FROM jsonb_to_recordset(${batch}::jsonb) AS r(${RECORD_SHAPE})`;
  }
}

const monthKey = (date: Date) => date.toISOString().slice(0, 7);
const nextMonth = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return monthKey(new Date(Date.UTC(y, m, 1)));
};

function monthsToRead(now = new Date()): string[] {
  const nairobi = new Date(now.getTime() + 3 * 3_600_000);
  const current = monthKey(nairobi);
  const previous = monthKey(new Date(Date.UTC(nairobi.getUTCFullYear(), nairobi.getUTCMonth() - 1, 1)));
  const from = option("from") ?? previous;
  const to = option("to") ?? current;
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) throw new Error("--from and --to are YYYY-MM, from not after to.");
  const months: string[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) months.push(month);
  return months;
}

/** The backup's lines, by month, with the sale they belong to. */
async function readBackup(path: string): Promise<Map<string, { saleId: number; line: MarsLine }[]>> {
  const byMonth = new Map<string, { saleId: number; line: MarsLine }[]>();
  const input = fs.createReadStream(path).pipe(zlib.createGunzip());
  for await (const text of readline.createInterface({ input, crlfDelay: Infinity })) {
    const [day, saleId, customerId, userId, productId, qty, price] = JSON.parse(text) as [string, number, number, number, number, number, number];
    const month = day.slice(0, 7);
    if (month >= PINE_WHOLE_FROM || day < MARS_CALENDAR_START) continue;
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month)!.push({ saleId, line: { day, saleType: "Van sale", customerId, userId, productId, qty, price } });
  }
  return byMonth;
}

/** SSU factor, category and brand by item code: the Mars KPI report's product list, with the category from Product Master where it has one. */
async function readItemDetails(prisma: PrismaClient): Promise<Map<string, Pick<MarsProduct, "category" | "brand" | "ssuPerUnit">>> {
  const [items, master] = await Promise.all([
    prisma.principalKpiProduct.findMany({ where: { principal: "Mars" }, select: { itemNo: true, brand: true, classification: true, ssuConversion: true } }),
    prisma.product.findMany({ where: { itemNo: { startsWith: "MAR", mode: "insensitive" } }, select: { itemNo: true, classification: true } }),
  ]);
  if (items.length === 0) throw new Error("The Mars KPI product list is empty, so SSU cannot be worked out; nothing is replaced.");
  const categories = new Map(master.map((product) => [product.itemNo.trim().toUpperCase(), product.classification?.trim()]));
  return new Map(
    items.map((item) => {
      const code = item.itemNo.trim().toUpperCase();
      return [code, { category: categories.get(code) || item.classification?.trim() || "Unclassified", brand: item.brand?.trim() || "Unclassified", ssuPerUnit: item.ssuConversion ?? 0 }];
    })
  );
}

async function main() {
  const dryRun = args.includes("--dry-run");
  const backupPath = option("backup");
  const backup = backupPath ? await readBackup(backupPath) : null;
  const csvPath = option("csv");
  const columns = Object.keys(MARS_SALES_BUILDERS);
  const cell = (v: string | number) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  // Written month by month: the whole history at once does not fit in the worker's memory.
  if (csvPath) fs.writeFileSync(csvPath, columns.join(",") + "\r\n");
  const { prisma } = await import("../../../lib/db");
  const itemDetails = await readItemDetails(prisma);

  await withCoverageConnection(loadCoverageConfigFromEnv(), async (conn) => {
    const select = async (sql: string, params: unknown[] = []) => (await conn.query<RowDataPacket[]>(sql, params))[0];
    const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
    const lookups: MarsLookups = {
      products: new Map(
        (await select("SELECT p_id, p_skucode, p_name, p_scale, p_unitper FROM pine.products WHERE p_skucode LIKE '%MAR%'")).map((r) => {
          const code = text(r.p_skucode).toUpperCase();
          const details = itemDetails.get(code) ?? { category: "Unclassified", brand: "Unclassified", ssuPerUnit: 0 };
          return [Number(r.p_id), { code, name: text(r.p_name), ...details, scale: Number(r.p_scale) || 0, unitsPerCase: Number(r.p_unitper) || 0 }];
        })
      ),
      users: new Map(
        (await select("SELECT id, first_name, last_name, salesgroup, category, company, region FROM pine.users")).map((r) => [
          Number(r.id),
          { name: [text(r.first_name), text(r.last_name)].filter(Boolean).join(" "), region: text(r.region), salesTeam: text(r.salesgroup), category: text(r.category), stockpoint: text(r.company) },
        ])
      ),
      outlets: new Map(
        (await select("SELECT o_id, o_name, o_typename, o_channel, o_region, o_county, o_location, o_status FROM pine.outlets")).map((r) => [
          Number(r.o_id),
          { name: text(r.o_name), type: text(r.o_typename), channel: text(r.o_channel), region: text(r.o_region), territory: text(r.o_county), location: text(r.o_location), active: Number(r.o_status) === 1 },
        ])
      ),
    };
    if (lookups.products.size === 0) throw new Error("Pine returned no Mars products; nothing is replaced.");
    const withoutSsu = [...lookups.products.values()].filter((product) => !product.ssuPerUnit).map((product) => product.code);
    if (withoutSsu.length > 0) console.warn(`[mars-sales] no SSU factor for ${withoutSsu.join(", ")}: their SSU is 0. Add them to the Mars KPI product list.`);
    const productIds = [...lookups.products.keys()].map(String);

    for (const month of monthsToRead()) {
      if (month < PINE_WHOLE_FROM && !backup) {
        console.log(`[mars-sales] ${month}: left as stored (Pine no longer holds all of it; pass --backup to reload).`);
        continue;
      }
      const start = `${month}-01` < MARS_CALENDAR_START ? MARS_CALENDAR_START : `${month}-01`;
      const lines: MarsLine[] = [];
      const pineSales = new Set<number>();
      for (const { saleType, header, detail, h, d, sign } of SOURCES) {
        const rows = await select(
          `SELECT h.${h}_id AS doc, DATE_FORMAT(h.${h}_date, '%Y-%m-%d') AS day, h.${h}_cid AS cid, h.${h}_uid AS uid, l.${d}_itemid AS pid, l.${d}_quantity AS qty, l.${d}_price AS price
             FROM pine.${header} h INNER JOIN pine.${detail} l ON l.${d}_sid = h.${h}_id
            WHERE h.${h}_date >= ? AND h.${h}_date < ? AND h.${h}_name NOT LIKE '%test %' AND l.${d}_itemid IN (?)`,
          [`${start} 00:00:00`, `${nextMonth(month)}-01 00:00:00`, productIds]
        );
        for (const r of rows) {
          if (saleType === "Van sale") pineSales.add(Number(r.doc));
          lines.push({ day: text(r.day), saleType, customerId: Number(r.cid), userId: Number(r.uid), productId: Number(r.pid), qty: sign * (Number(r.qty) || 0), price: Number(r.price) || 0 });
        }
      }
      let fromBackup = 0;
      for (const { saleId, line } of backup?.get(month) ?? []) {
        if (pineSales.has(saleId)) continue;
        lines.push(line);
        fromBackup += 1;
      }

      const summary = summarizeMarsLines(lines, lookups);
      // A month that reads empty is a fault at the source, not a month without sales: keep what is stored.
      if (summary.length === 0) {
        console.log(`[mars-sales] ${month}: no Mars lines read; left as stored.`);
        continue;
      }
      const year = Number(month.slice(0, 4));
      const monthNo = Number(month.slice(5, 7));
      if (!dryRun) {
        await prisma.$transaction(
          async (tx) => {
            await tx.marsPineSale.deleteMany({ where: { year, month: monthNo } });
            await insertRows(tx, summary);
          },
          { timeout: 180_000 }
        );
      }
      if (csvPath) fs.appendFileSync(csvPath, summary.map((row) => columns.map((c) => cell(MARS_SALES_BUILDERS[c](row))).join(",")).join("\r\n") + "\r\n");
      const sum = (pick: (r: MarsSaleRow) => number) => summary.reduce((total, row) => total + pick(row), 0);
      console.log(
        `[mars-sales] ${month}: ${lines.length} lines (${fromBackup} from backup) -> ${summary.length} rows, ${new Set(summary.map((r) => r.customerId)).size} customers, ` +
          `${Math.round(sum((r) => r.cases))} cases, ${Math.round(sum((r) => r.ssu))} SSU, ${Math.round(sum((r) => r.volumeKg))} kg, KES ${(sum((r) => r.revenue) / 1e6).toFixed(1)}M`
      );
    }
  });

  console.log(dryRun ? "[mars-sales] dry run: nothing written." : "[mars-sales] saved.");
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("[mars-sales] FAILED:", error);
  process.exitCode = 1;
});
