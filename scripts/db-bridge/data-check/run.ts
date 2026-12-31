// The daily product and sales check (lib/dataChecks): brings Product Master in step with SAP's item list, then compares SAP's sales with the
// dashboard's and keeps what is missing, and why, for Admin > Data checks. It also keeps the dashboard's own sales tables in step: closed
// months' cost and profit follow the main table, and any table whose totals still differ from it is listed (lib/salesTables.ts). Postgres only: SAP's items and invoice lines are the copies the
// sap-items and sales-lines jobs keep.
//
//   npm run data-check                 check, update Product Master and keep the result
//   npm run data-check -- --dry-run    check and print, write nothing
try {
  process.loadEnvFile(".env");
} catch {
  // env vars may already be provided by the container
}

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../lib/db";
import { planProducts, type ProductPlan } from "../../../lib/dataChecks/products";
import { checkSales, type SalesGroup } from "../../../lib/dataChecks/sales";
import type { ProductCheck } from "../../../lib/dataChecks/types";
import { monthsBack, nairobiDay } from "../../../lib/dataChecks/window";
import { alignClosedMonths, compareSalesTables } from "../../../lib/salesTables";

/** Months of sales compared: this one and the five before. */
const MONTHS = 6;
/** SAP's items are read every 30 minutes. Older than this, the copy is not safe to update from. */
const ITEMS_STALE_MS = 24 * 3_600_000;
const KEEP_RUNS = 400;
const DRY = process.argv.includes("--dry-run");
const money = (n: number) => Math.round(n).toLocaleString("en-KE");

async function writeProducts(plan: ProductPlan, now: Date) {
  await prisma.$transaction(
    async (tx) => {
      await tx.product.createMany({ data: plan.create, skipDuplicates: true });
      for (const { itemNo, ...data } of plan.update) await tx.product.update({ where: { itemNo }, data });
      await tx.unmappedProductSale.deleteMany({ where: { itemNo: { in: plan.create.map((p) => p.itemNo) } } });
      // One bound value, however many items there are.
      await tx.$executeRaw`
        INSERT INTO "ProductSapSeen" ("itemNo", "packSize", "purchasePrice", "seenAt")
        SELECT x."itemNo", x."packSize", x."purchasePrice", ${now}
        FROM jsonb_to_recordset(${JSON.stringify(plan.seen)}::jsonb) AS x("itemNo" text, "packSize" float8, "purchasePrice" float8)
        ON CONFLICT ("itemNo") DO UPDATE SET "packSize" = EXCLUDED."packSize", "purchasePrice" = EXCLUDED."purchasePrice", "seenAt" = EXCLUDED."seenAt"`;
    },
    { timeout: 60_000 }
  );
}

async function main() {
  const now = new Date();
  const today = nairobiDay(now);
  const months = monthsBack(today, MONTHS);
  const from = new Date(`${months[0]}-01T00:00:00Z`);
  const thisMonth = today.slice(0, 7);
  const monthStart = new Date(`${thisMonth}-01T00:00:00Z`);

  const [held, lastLine, products, sapItems, principals, warehouses, roster] = await Promise.all([
    prisma.salesLineMonth.findMany(),
    prisma.salesLine.aggregate({ _max: { docDate: true } }),
    prisma.product.findMany({ select: { itemNo: true, itemDescription: true, packSize: true, costPrice: true, principal: true } }),
    prisma.sapItem.findMany({ select: { itemCode: true, itemName: true, unitsPerPurchaseUnit: true, purchasePrice: true, purchaseUom: true, onHand: true, frozen: true, syncedAt: true } }),
    prisma.principal.findMany({ select: { principal: true, location: true, status: true } }),
    prisma.warehouse.findMany({ select: { warehouseCode: true, location: true } }),
    prisma.employeeMaster.findMany({ select: { employeeCode: true, sapName: true } }),
  ]);
  const label = (year: string, monthIndex: number) => `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  const heldMonths = held.map((m) => ({ month: label(m.year, m.monthIndex), at: m.syncedAt })).filter((m) => months.includes(m.month));
  const linesReadAt = heldMonths.reduce<Date | null>((max, m) => (max && max > m.at ? max : m.at), null);
  // The running month is compared to the day before the lines were read: that day was still being invoiced.
  const cut = new Date(`${linesReadAt ? nairobiDay(linesReadAt) : today}T00:00:00Z`);
  const until = cut > monthStart ? cut : monthStart;

  const groups = (
    await prisma.$queryRaw<SalesGroup[]>`
      SELECT to_char("docDate", 'YYYY-MM') AS month, "itemCode", max("itemName") AS "itemName", "whsCode", sum("salesAmount")::float8 AS amount
      FROM "SalesLine" WHERE "docDate" >= ${from}::date AND "docDate" < ${until}::date
      GROUP BY 1, 2, 4`
  ).filter((g) => heldMonths.some((m) => m.month === g.month));
  const itemSales = new Map<string, number>();
  for (const g of groups) itemSales.set(g.itemCode, (itemSales.get(g.itemCode) ?? 0) + g.amount);

  const sapReadAt = sapItems.reduce<Date | null>((max, i) => (max && max > i.syncedAt ? max : i.syncedAt), null);
  const skipped = !sapReadAt ? "SAP's item list has not been read" : now.getTime() - sapReadAt.getTime() > ITEMS_STALE_MS ? "SAP's item list has not been read for a day" : null;
  // The table is missing until the first release that has it; a dry run before that has nothing to go by.
  const seen = await prisma.productSapSeen.findMany().catch((error) => { if (DRY) return []; throw error; });
  const plan = planProducts({ products, sapItems, seen, principals, sales: itemSales });
  if (!skipped && !DRY) await writeProducts(plan, now);

  const added = skipped ? [] : plan.create;
  const productCheck: ProductCheck = {
    sapItems: sapItems.length,
    products: products.length + added.length,
    sapReadAt: sapReadAt?.toISOString() ?? null,
    skipped,
    added: skipped ? [] : plan.added,
    updated: skipped ? [] : plan.updated,
    review: plan.review,
  };

  const [closed, daily, repSales] = await Promise.all([
    prisma.salesRecord.findMany({ where: { year: { in: [...new Set(months.map((m) => m.slice(0, 4)))] } }, select: { year: true, monthIndex: true, principal: true, revenue: true } }),
    prisma.dailySalesActual.groupBy({ by: ["principal"], where: { date: { gte: monthStart, lt: until } }, _sum: { revenue: true } }),
    prisma.salesRepActual.findMany({ where: { OR: months.slice(-2).map((m) => ({ year: m.slice(0, 4), monthIndex: Number(m.slice(5)) - 1 })) }, select: { year: true, monthIndex: true, principal: true, sapName: true, revenue: true } }),
  ]);
  const sales = checkSales({
    groups,
    dashboard: [
      ...closed.map((r) => ({ month: label(r.year, r.monthIndex), principal: r.principal, revenue: r.revenue })).filter((r) => r.month !== thisMonth && months.includes(r.month)),
      ...daily.map((r) => ({ month: thisMonth, principal: r.principal, revenue: r._sum.revenue ?? 0 })),
    ],
    products: [...products, ...added],
    justAdded: new Set(added.map((p) => p.itemNo)),
    warehouses,
    principals,
    repSales: repSales.map((r) => ({ month: label(r.year, r.monthIndex), sapName: r.sapName, principal: r.principal, revenue: r.revenue })),
    roster,
    current: until > monthStart ? { month: thisMonth, to: new Date(until.getTime() - 86_400_000).toISOString().slice(0, 10) } : null,
    linesReadAt: linesReadAt?.toISOString() ?? null,
  });

  if (!DRY) {
    const periods = await prisma.salesRecord.findMany({ distinct: ["year", "monthIndex"], select: { year: true, monthIndex: true } });
    const aligned = await prisma.$transaction((tx) => alignClosedMonths(tx, periods, undefined, now), { timeout: 300_000 });
    const changed = Object.entries(aligned).filter(([, rows]) => rows > 0);
    console.log(`[data-check] Closed months' profit: ${changed.length > 0 ? changed.map(([table, rows]) => `${table} ${rows} rows brought to the main table`).join(", ") : "already in step"}.`);
  }
  sales.tables = await compareSalesTables(prisma, now);
  console.log(`[data-check] Sales tables: ${sales.tables.length === 0 ? "all agree with the main one" : `${sales.tables.length} differences from the main one`}.`);
  for (const t of sales.tables.slice(0, 20)) console.log(`[data-check]   ${t.month} ${t.table}, ${t.principal}: sales ${money(t.sales)}, profit ${money(t.profit)}`);

  if (!DRY) {
    await prisma.dataCheckRun.create({ data: { id: randomUUID(), ranAt: now, products: productCheck as unknown as Prisma.InputJsonValue, sales: sales as unknown as Prisma.InputJsonValue } });
    const old = await prisma.dataCheckRun.findMany({ orderBy: { ranAt: "desc" }, skip: KEEP_RUNS, select: { id: true } });
    if (old.length > 0) await prisma.dataCheckRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
  }

  console.log(`[data-check] ${DRY ? "DRY RUN, nothing written. " : ""}Products: ${skipped ? `not updated, ${skipped}` : `${plan.added.length} added, ${plan.updated.length} updated`}, ${plan.review.length} to review. Lines to ${lastLine._max.docDate?.toISOString().slice(0, 10) ?? "none"}.`);
  for (const m of sales.months) {
    const { PRODUCT, BRANCH, OFF, ADDED, RECON } = m.missing;
    console.log(`[data-check] ${m.month}${m.to ? ` to ${m.to}` : ""}: SAP ${money(m.sap)}, dashboard ${money(m.dashboard)}, difference ${money(m.sap - m.dashboard)} (no product ${money(PRODUCT)}, no branch ${money(BRANCH)}, unexplained ${money(RECON)}, switched off ${money(OFF)}, just added ${money(ADDED)}).`);
  }
  if (DRY) console.log(JSON.stringify({ products: productCheck, sales }));
}

main()
  .catch((error) => {
    console.error("[data-check] FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
