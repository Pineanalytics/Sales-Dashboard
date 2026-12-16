// Reads the principal performance feeds (lib/principalPerformance/build.ts) from SAP's synced tables. Server only.
//   - Sales, COGS and gross profit by day: DailySalesActual, the figures Sales Performance shows.
//   - Invoiced, credit notes, collections, outlets and SKUs: SalesLine, every SAP invoice and credit-note line. Collected = the
//     invoice's paid amount (SAP PaidSum, as of the last sync) shared across its lines by their value incl. VAT, so it follows each
//     line's principal.
//   - Purchases: PurchaseReceiptLine (goods received less returns, pieces and KSh excl. VAT).
//   - Stock on hand, days cover and action: StockActual, the Stock module's figures.
//   - Debt: the Financials module's Global Ageing report by principal (lib/globalAgeing.ts).
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getGlobalAgeingReport, NO_FILTERS } from "@/lib/globalAgeing";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { sinceWindow } from "@/lib/feedSince";
import {
  buildSummary,
  monthWindows,
  nairobiToday,
  monthlyVsTarget,
  periodTargets,
  previousEnd,
  resolveMonthlyPeriod,
  rankSkus,
  resolvePrincipalPeriod,
  withTargets,
  type DailyRow,
  type MonthTarget,
  type MonthlyPeriod,
  type MonthlyTargetRow,
  type DebtRow,
  type OutletItemRow,
  type OutletRow,
  type PrincipalPeriod,
  type RankedSku,
  type SkuRow,
  type SummaryRow,
} from "./build";

const CACHE_MS = 10 * 60_000;

/** One SAP sales line, signed (a credit note takes away), with its value incl. VAT, cost, and the outlet it went to: the SFA customer
 *  name where the line has one (the contact in brackets dropped), else the billing account, matched ignoring case and spacing. */
function linesCte(start: Date, end: Date): Prisma.Sql {
  return Prisma.sql`
    lines AS (
      SELECT l."docType" AS doc_type, l."docEntry" AS doc_entry, l."docDate" AS day, l.principal, l."itemCode" AS item_code, l."itemName" AS item_name,
        l."cardCode" AS account_code, l."customerName" AS account, l."salesEmployee" AS sales_employee,
        CASE WHEN l."docType" = 'CREDIT_NOTE' THEN -1 ELSE 1 END AS sign,
        l."salesAmount" AS sales,
        l."salesAmount" + CASE WHEN l."docType" = 'CREDIT_NOTE' THEN -ABS(l."vatAmount") ELSE ABS(l."vatAmount") END AS gross,
        CASE WHEN l."docType" = 'CREDIT_NOTE' THEN -ABS(l."inventoryQty") ELSE ABS(l."inventoryQty") END AS qty,
        CASE WHEN l."packSize" > 0 THEN (CASE WHEN l."docType" = 'CREDIT_NOTE' THEN -ABS(l.quantity) ELSE ABS(l.quantity) END) / l."packSize" END AS cases,
        CASE
          WHEN l."priceBeforeDiscount" IS NULL OR ABS(l."priceBeforeDiscount") < 0.01 THEN 0
          WHEN l."unitCost" IS NULL THEN NULL
          ELSE (CASE WHEN l."docType" = 'CREDIT_NOTE' THEN -1 ELSE 1 END) * ABS(l."inventoryQty") * l."unitCost"
        END AS cogs,
        l."paidAmount" AS doc_paid,
        COALESCE(NULLIF(BTRIM(REGEXP_REPLACE(COALESCE(l."sfaName", ''), '\\(([^()]*)\\)\\s*$', '')), ''), l."customerName") AS outlet
      FROM "SalesLine" l
      WHERE l."docDate" >= ${start}::date AND l."docDate" < ${end}::date
    ),
    priced AS (
      SELECT lines.*, UPPER(REGEXP_REPLACE(BTRIM(outlet), '\\s+', ' ', 'g')) AS outlet_key,
        CASE WHEN doc_type = 'INVOICE' AND SUM(gross) OVER (PARTITION BY doc_type, doc_entry) > 0
          THEN doc_paid * gross / SUM(gross) OVER (PARTITION BY doc_type, doc_entry) ELSE 0 END AS collected
      FROM lines
    )`;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** An incremental pull (?since=): from that day to today, in place of the period. The comparison start is unused by the day-level feeds. */
function principalSincePeriod(since: Date): PrincipalPeriod {
  const window = sinceWindow(since);
  return { value: window.value, start: window.start, end: window.end, previousStart: window.start, label: window.label };
}

/** Months of the period the invoice-line sync does not hold in full, to say so in the feed's header. */
async function missingLineMonths(period: PrincipalPeriod): Promise<string[]> {
  const held = await prisma.salesLineMonth.findMany({ select: { year: true, monthIndex: true } });
  const have = new Set(held.map((m) => `${m.year}-${String(m.monthIndex + 1).padStart(2, "0")}`));
  const missing: string[] = [];
  for (let d = new Date(Date.UTC(period.start.getUTCFullYear(), period.start.getUTCMonth(), 1)); d < period.end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    const key = day(d).slice(0, 7);
    // The current month is synced daily and is never "held in full" until it ends.
    if (!have.has(key) && key !== day(nairobiToday()).slice(0, 7)) missing.push(key);
  }
  return missing;
}

function cached<T>(store: Map<string, { at: number; day: string; data: T }>) {
  return async (key: string, build: () => Promise<T>): Promise<T> => {
    const today = day(nairobiToday());
    const hit = store.get(key);
    if (hit && hit.day === today && Date.now() - hit.at < CACHE_MS) return hit.data;
    const data = await oneAtATime(build);
    store.set(key, { at: Date.now(), day: today, data });
    return data;
  };
}

export interface FeedResult<T> {
  period: PrincipalPeriod;
  rows: T[];
  note: string;
}

const noteFor = (missing: string[]) => (missing.length ? `SAP invoice lines not fully synced for ${missing.join(", ")}` : "");

const dailyCache = cached<FeedResult<DailyRow>>(new Map());

export function loadPrincipalDaily(periodValue: string | null, since: Date | null = null): Promise<FeedResult<DailyRow>> {
  const period = since ? principalSincePeriod(since) : resolvePrincipalPeriod(periodValue);
  return dailyCache(period.value, async () => {
    const [sales, lines, purchases, missing] = await Promise.all([
      prisma.$queryRaw<{ date: string; principal: string; sales: number; cogs: number; gp: number }[]>(Prisma.sql`
        SELECT to_char(date, 'YYYY-MM-DD') AS date, principal, SUM(revenue)::float8 AS sales, SUM(cogs)::float8 AS cogs, SUM("grossProfit")::float8 AS gp
        FROM "DailySalesActual" WHERE date >= ${period.start} AND date < ${period.end}
        GROUP BY 1, 2
      `),
      prisma.$queryRaw<{ date: string; principal: string; invoiced: number; credits: number; collected: number; invoices: number; outlets: number; skus: number }[]>(Prisma.sql`
        WITH ${linesCte(period.start, period.end)}
        SELECT to_char(day, 'YYYY-MM-DD') AS date, principal,
          COALESCE(SUM(gross) FILTER (WHERE doc_type = 'INVOICE'), 0)::float8 AS invoiced,
          COALESCE(-SUM(gross) FILTER (WHERE doc_type = 'CREDIT_NOTE'), 0)::float8 AS credits,
          COALESCE(SUM(collected), 0)::float8 AS collected,
          COUNT(DISTINCT doc_entry) FILTER (WHERE doc_type = 'INVOICE')::int AS invoices,
          COUNT(DISTINCT outlet_key) FILTER (WHERE doc_type = 'INVOICE')::int AS outlets,
          COUNT(DISTINCT item_code) FILTER (WHERE doc_type = 'INVOICE')::int AS skus
        FROM priced GROUP BY 1, 2
      `),
      prisma.$queryRaw<{ date: string; principal: string; qty: number; value: number }[]>(Prisma.sql`
        SELECT to_char("docDate", 'YYYY-MM-DD') AS date, principal, SUM(qty)::float8 AS qty, SUM(value)::float8 AS value
        FROM "PurchaseReceiptLine" WHERE "docDate" >= ${period.start} AND "docDate" < ${period.end}
        GROUP BY 1, 2
      `),
      missingLineMonths(period),
    ]);
    const rows = new Map<string, DailyRow>();
    const row = (date: string, principal: string) => {
      const key = `${date}|${principal}`;
      let r = rows.get(key);
      if (!r) {
        r = { date, principal, sales: 0, cogs: 0, grossProfit: 0, invoiced: 0, creditNotes: 0, collected: 0, invoices: 0, outlets: 0, skus: 0, purchasedQty: 0, purchasedValue: 0 };
        rows.set(key, r);
      }
      return r;
    };
    for (const s of sales) Object.assign(row(s.date, s.principal), { sales: s.sales, cogs: s.cogs, grossProfit: s.gp });
    for (const l of lines) Object.assign(row(l.date, l.principal), { invoiced: l.invoiced, creditNotes: l.credits, collected: l.collected, invoices: l.invoices, outlets: l.outlets, skus: l.skus });
    for (const p of purchases) Object.assign(row(p.date, p.principal), { purchasedQty: p.qty, purchasedValue: p.value });
    return {
      period,
      rows: [...rows.values()].sort((a, b) => a.date.localeCompare(b.date) || a.principal.localeCompare(b.principal)),
      note: noteFor(missing),
    };
  });
}

const outletCache = cached<FeedResult<OutletRow>>(new Map());

export function loadPrincipalOutlets(periodValue: string | null): Promise<FeedResult<OutletRow>> {
  const period = resolvePrincipalPeriod(periodValue);
  return outletCache(period.value, async () => {
    const [rows, missing] = await Promise.all([
      prisma.$queryRaw<OutletRow[]>(Prisma.sql`
        WITH ${linesCte(period.start, period.end)}
        SELECT to_char(day, 'YYYY-MM-DD') AS date, principal, outlet_key AS "outletKey", MAX(outlet) AS outlet,
          MAX(account_code) AS "accountCode", MAX(account) AS account, MAX(sales_employee) AS "salesEmployee",
          COUNT(DISTINCT doc_entry) FILTER (WHERE doc_type = 'INVOICE')::int AS invoices,
          SUM(sales)::float8 AS sales,
          SUM(sales - cogs)::float8 AS "grossProfit",
          COUNT(DISTINCT item_code) FILTER (WHERE doc_type = 'INVOICE')::int AS skus,
          SUM(qty)::float8 AS qty
        FROM priced GROUP BY 1, 2, 3
        ORDER BY 1, 2, 4
      `),
      missingLineMonths(period),
    ]);
    return { period, rows, note: noteFor(missing) };
  });
}

/** What the Principal Outlet Sales feed serves: a row per principal, outlet, day and item, with pieces and cases (quantity / pack size;
 *  blank when SAP has no pack size for the item). Invoices counts that item's invoices, so it does not add up across items. The
 *  summary keeps counting outlets from loadPrincipalOutlets (one row per outlet and day).
 *
 *  A year holds over half a million of these rows, more than the app can keep in memory at once (it ran out of heap and restarted), so
 *  they are read one calendar month at a time, in date order, and handed over as they come. Nothing is cached: each pull streams. */
export interface OutletItemStream {
  period: PrincipalPeriod;
  note: string;
  months: () => AsyncGenerator<OutletItemRow[]>;
}

export async function openPrincipalOutletItems(periodValue: string | null, since: Date | null = null): Promise<OutletItemStream> {
  const period = since ? principalSincePeriod(since) : resolvePrincipalPeriod(periodValue);
  const missing = await missingLineMonths(period);
  async function* months(): AsyncGenerator<OutletItemRow[]> {
    for (const window of monthWindows(period.start, period.end)) {
      yield await prisma.$queryRaw<OutletItemRow[]>(Prisma.sql`
        WITH ${linesCte(window.start, window.end)}
        SELECT to_char(p.day, 'YYYY-MM-DD') AS date, p.principal, p.outlet_key AS "outletKey", MAX(p.outlet) AS outlet,
          MAX(p.account_code) AS "accountCode", MAX(p.account) AS account, MAX(p.sales_employee) AS "salesEmployee",
          p.item_code AS "itemCode", MAX(p.item_name) AS "itemName", MAX(i."itemGroup") AS "itemGroup",
          COUNT(DISTINCT p.doc_entry) FILTER (WHERE p.doc_type = 'INVOICE')::int AS invoices,
          SUM(p.sales)::float8 AS sales,
          SUM(p.sales - p.cogs)::float8 AS "grossProfit",
          SUM(p.qty)::float8 AS qty,
          SUM(p.cases)::float8 AS cases
        FROM priced p LEFT JOIN "SapItem" i ON i."itemCode" = p.item_code
        GROUP BY p.day, p.principal, p.outlet_key, p.item_code
        ORDER BY 1, 2, 4, 9
      `);
    }
  }
  return { period, note: noteFor(missing), months };
}

const skuCache = cached<FeedResult<RankedSku>>(new Map());

export function loadPrincipalSkus(periodValue: string | null): Promise<FeedResult<RankedSku>> {
  const period = resolvePrincipalPeriod(periodValue);
  const prevEnd = previousEnd(period);
  return skuCache(period.value, async () => {
    const [sold, purchased, stock, missing] = await Promise.all([
      prisma.$queryRaw<{ principal: string; itemCode: string; itemName: string; itemGroup: string | null; soldQty: number; cases: number | null; sales: number; gp: number | null; outlets: number; invoices: number; daysSold: number; lastSold: string | null; previousSales: number }[]>(Prisma.sql`
        WITH ${linesCte(period.previousStart, period.end)}
        SELECT p.principal, p.item_code AS "itemCode", MAX(p.item_name) AS "itemName", MAX(i."itemGroup") AS "itemGroup",
          COALESCE(SUM(p.qty) FILTER (WHERE p.day >= ${period.start}::date), 0)::float8 AS "soldQty",
          SUM(p.cases) FILTER (WHERE p.day >= ${period.start}::date)::float8 AS cases,
          COALESCE(SUM(p.sales) FILTER (WHERE p.day >= ${period.start}::date), 0)::float8 AS sales,
          SUM(p.sales - p.cogs) FILTER (WHERE p.day >= ${period.start}::date)::float8 AS gp,
          COUNT(DISTINCT p.outlet_key) FILTER (WHERE p.day >= ${period.start}::date AND p.doc_type = 'INVOICE')::int AS outlets,
          COUNT(DISTINCT p.doc_entry) FILTER (WHERE p.day >= ${period.start}::date AND p.doc_type = 'INVOICE')::int AS invoices,
          COUNT(DISTINCT p.day) FILTER (WHERE p.day >= ${period.start}::date AND p.doc_type = 'INVOICE')::int AS "daysSold",
          to_char(MAX(p.day) FILTER (WHERE p.doc_type = 'INVOICE'), 'YYYY-MM-DD') AS "lastSold",
          COALESCE(SUM(p.sales) FILTER (WHERE p.day >= ${period.previousStart}::date AND p.day < ${prevEnd}::date), 0)::float8 AS "previousSales"
        FROM priced p LEFT JOIN "SapItem" i ON i."itemCode" = p.item_code
        GROUP BY p.principal, p.item_code
      `),
      prisma.$queryRaw<{ principal: string; itemCode: string; itemName: string; qty: number; value: number }[]>(Prisma.sql`
        SELECT principal, "itemCode", MAX("itemName") AS "itemName", SUM(qty)::float8 AS qty, SUM(value)::float8 AS value
        FROM "PurchaseReceiptLine" WHERE "docDate" >= ${period.start} AND "docDate" < ${period.end}
        GROUP BY 1, 2
      `),
      prisma.$queryRaw<{ principal: string; itemCode: string; itemName: string; qty: number; value: number; daysCover: number | null; action: string | null }[]>(Prisma.sql`
        SELECT principal, "itemCode", MAX(item) AS "itemName", SUM("openingPcs")::float8 AS qty, SUM("openingValue")::float8 AS value,
          MAX("daysCover")::float8 AS "daysCover", MAX(action) AS action
        FROM "StockActual" GROUP BY 1, 2
      `),
      missingLineMonths({ ...period, start: period.previousStart }),
    ]);
    const rows = new Map<string, SkuRow>();
    const row = (principal: string, itemCode: string, itemName: string) => {
      const key = `${principal}|${itemCode}`;
      let r = rows.get(key);
      if (!r) {
        r = {
          principal, itemCode, itemName, itemGroup: null, soldQty: 0, cases: null, sales: 0, grossProfit: null, outlets: 0, invoices: 0, daysSold: 0, lastSold: null,
          previousSales: 0, purchasedQty: 0, purchasedValue: 0, onHandQty: null, onHandValue: null, daysCover: null, stockAction: null,
        };
        rows.set(key, r);
      }
      return r;
    };
    for (const s of sold) {
      Object.assign(row(s.principal, s.itemCode, s.itemName), {
        itemGroup: s.itemGroup, soldQty: s.soldQty, cases: s.cases, sales: s.sales, grossProfit: s.gp, outlets: s.outlets, invoices: s.invoices,
        daysSold: s.daysSold, lastSold: s.lastSold, previousSales: s.previousSales,
      });
    }
    for (const p of purchased) Object.assign(row(p.principal, p.itemCode, p.itemName), { purchasedQty: p.qty, purchasedValue: p.value });
    for (const s of stock) Object.assign(row(s.principal, s.itemCode, s.itemName), { onHandQty: s.qty, onHandValue: s.value, daysCover: s.daysCover, stockAction: s.action });
    // A SKU with nothing sold, bought or held in either period is left out.
    const relevant = [...rows.values()].filter((r) => r.sales !== 0 || r.previousSales !== 0 || r.purchasedQty !== 0 || (r.onHandQty ?? 0) !== 0);
    return { period, rows: rankSkus(relevant), note: noteFor(missing) };
  });
}

let debtCache: { at: number; data: { asOf: string; monthLabels: string[]; currentMonthLabel: string; rows: DebtRow[] } } | null = null;

/** The Financials module's Global Ageing report (live, as at the last receivables sync), one row per principal plus a total. */
export async function loadPrincipalDebt() {
  if (debtCache && Date.now() - debtCache.at < CACHE_MS) return debtCache.data;
  const report = await oneAtATime(() => getGlobalAgeingReport(NO_FILTERS));
  if (!report) return null;
  const toRow = (principal: string, r: { totalDebts: number; balanceDue: number; pdqCheques: number; buckets: { future: number; currentMonth: number; monthsAgo: number[]; over12: number } }): DebtRow => ({
    principal, totalDebts: r.totalDebts, balanceDue: r.balanceDue, pdqCheques: r.pdqCheques,
    future: r.buckets.future, currentMonth: r.buckets.currentMonth, monthsAgo: r.buckets.monthsAgo, over12: r.buckets.over12,
  });
  const data = {
    asOf: report.asOf.slice(0, 10),
    monthLabels: report.monthLabels,
    currentMonthLabel: report.currentMonthLabel,
    rows: [...report.byPrincipal.map((r) => toRow(r.principal, r)), toRow("Total", report.grandTotal)],
  };
  debtCache = { at: Date.now(), data };
  return data;
}

/** One row per principal for the period, from the four feeds' own (cached) figures: nothing is read twice. */
/** The sales value targets (Admin > Targets) of every month the period touches, per principal as the targets name it ("Mars-Nairobi"). */
async function loadMonthTargets(period: { start: Date; end: Date }): Promise<MonthTarget[]> {
  const last = new Date(period.end.getTime() - 86_400_000);
  const years = Array.from(new Set([period.start.getUTCFullYear(), last.getUTCFullYear()].map(String)));
  const rows = await prisma.target.findMany({ where: { year: { in: years }, valueTarget: { not: null } }, select: { year: true, monthIndex: true, principal: true, valueTarget: true } });
  return rows
    .filter((r) => r.valueTarget !== null && r.monthIndex >= 0 && r.monthIndex <= 11)
    .map((r) => ({ principal: r.principal, month: `${r.year}-${String(r.monthIndex + 1).padStart(2, "0")}`, target: r.valueTarget! }));
}

export async function loadPrincipalSummary(periodValue: string | null): Promise<FeedResult<SummaryRow> & { debtAsOf: string | null }> {
  const daily = await loadPrincipalDaily(periodValue);
  const outlets = await loadPrincipalOutlets(periodValue);
  const skus = await loadPrincipalSkus(periodValue);
  const debt = await loadPrincipalDebt();
  const targets = periodTargets(daily.period, await loadMonthTargets(daily.period));
  return {
    period: daily.period,
    rows: withTargets(buildSummary(daily.rows, outlets.rows, skus.rows, debt?.rows ?? []), targets),
    note: [daily.note, skus.note].filter(Boolean)[0] ?? "",
    debtAsOf: debt?.asOf ?? null,
  };
}

const monthlyCache = new Map<string, { at: number; day: string; data: { period: MonthlyPeriod; rows: MonthlyTargetRow[] } }>();

/** The principal-monthly feed: each month's sales (DailySalesActual, as Sales Performance) per principal against that month's target. */
export async function loadPrincipalMonthly(periodValue: string | null, now: Date = new Date()): Promise<{ period: MonthlyPeriod; rows: MonthlyTargetRow[] }> {
  const period = resolveMonthlyPeriod(periodValue, now);
  const day = nairobiToday(now).toISOString().slice(0, 10);
  const hit = monthlyCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < CACHE_MS) return hit.data;
  const [sales, targets] = await Promise.all([
    prisma.$queryRaw<{ month: string; principal: string; sales: number; gp: number }[]>(Prisma.sql`
      SELECT to_char(date, 'YYYY-MM') AS month, principal, SUM(revenue)::float8 AS sales, SUM("grossProfit")::float8 AS gp
      FROM "DailySalesActual" WHERE date >= ${period.start} AND date < ${period.end}
      GROUP BY 1, 2
    `),
    loadMonthTargets(period),
  ]);
  const rows = monthlyVsTarget(sales.map((s) => ({ month: s.month, principal: s.principal, sales: Number(s.sales), grossProfit: Number(s.gp) })), targets, period.months, now);
  const data = { period, rows };
  monthlyCache.set(period.value, { at: Date.now(), day, data });
  return data;
}
