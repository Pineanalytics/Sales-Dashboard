// Entry point for the live Sales sync. Unlike run.ts (read-only, local output
// only), this script pushes to production: fetches sales data from SAP,
// transforms it exactly like the shadow bridge does (reusing the same
// queries/transform code, now verified against live Revenue/COGS/GrossProfit
// within tolerance — see the Gross Profit fix in transform/buildMonthlySales.ts),
// and POSTs to the app's /api/sales/* upload routes (same UPLOAD_API_KEY auth
// as pl-bridge). Wired into Task Scheduler as SalesDashboard-SalesSync, every
// 30 minutes, via scripts/sales-sync.ps1 (which opens the Postgres SSH tunnel
// this script's Prisma-backed reference-data reads need). Run directly with:
// npm run sales:sync -- --backfill (or without the flag for a routine run).
// For a compact date-matched YoY/MoM history repair, run
// `npm run sales:sync -- --comparison-backfill` once. It reads only the
// current MTD, matching prior-month MTD, and matching prior-year MTD windows.
//
// Two modes:
//   --backfill  Full historical fetch (YTD_Raw's own YTD+LYTD branches, i.e.
//               the current year plus the immediately prior year — today that's
//               2025+2026, matching the "backfill from January 2025" decision)
//               plus the full current year of daily-grain rows. Run this once
//               manually; NOT part of the routine 30-minute cadence.
//   --skip-brand-customer  Add to --backfill (or a routine run) to leave the
//               Customer & Brands tables untouched. The full backfill's single
//               735k-row Brand&Customer upload exhausts the 1 GiB worker, so use
//               this and `npm run brand-customer:sync` instead.
//   --recost-history  Let --backfill re-cost closed months at today's SAP purchase
//               prices. Off by default: a backfill otherwise keeps each closed
//               row's stored COGS/GP ratios and refreshes only its revenue.
//   --comparison-backfill  Daily-grain only: current MTD, the matching days
//               in the previous month, and the same days last year. It does
//               not run YTD_Raw, and is intentionally a one-off repair for
//               date-aware comparison cards.
//   --month=YYYY-MM  Refresh ONE closed month, e.g. `--month=2026-10`: reads only that month's days, derives the monthly rollup from them, replaces
//               only that month, and keeps its stored COGS/GP ratios (revenue is refreshed, like a backfill). For late or backdated postings after a
//               month has closed. Add --skip-brand-customer to leave the Customer & Brands tables alone (run `npm run brand-customer:sync` for them).
//   (default)   Routine refresh. Skips the full-year YTD_Raw scan entirely —
//               only fetches the CURRENT MONTH's day-grain rows, then derives
//               the monthly-grain rollup from those same rows via
//               dailyRowsToMonthlyInput (reusing the exact monthly aggregation
//               functions the backfill path uses). This is what keeps routine
//               runs cheap: every 30 minutes, only the current month's row in
//               SalesRecord/SalesRepActual/BrandCustomerActual gets touched —
//               older months, already correct from the last backfill, are left
//               alone. Trade-off: a rare backdated edit to an already-closed
//               month won't be picked up until the next --backfill re-run.
//
// Stock is deliberately NOT synced by this script — buildStock.ts doesn't
// compute rrWeekValue/rrWeekVolume/daysCover/action (needs SAP_Raw's weekly
// run-rate, out of scope), so pushing Stock now would make every item read as
// "No Sales Data" in the live Stock Balance view. Stock stays Excel-sourced
// until that gap is closed.
process.loadEnvFile();

import { loadConfigFromEnv, withConnection } from "./sql";
import { fetchYtdRaw, type YtdRawRow } from "./queries/ytdRaw";
import { fetchDailySalesRaw } from "./queries/dailySalesRaw";
import { loadEmployeeMaster, loadPrincipals, loadProducts, loadWarehouses } from "./reference/loadFromDb";
import { buildMonthlySales } from "./transform/buildMonthlySales";
import { buildDailySales } from "./transform/buildDailySales";
import { buildUnmappedProductSales } from "./transform/buildUnmappedProductSales";
import {
  buildDailyCustomerSales,
  buildDailyRepSales,
  buildMonthlyCustomerSales,
  buildMonthlyRepSales,
  dailyRowsToMonthlyInput,
} from "./transform/buildRepSales";
import { monthWindow } from "./transform/salesMonthWindow";
import { replacementPeriodsFromDailyWindows, replacementPeriodsFromMonthlyRows } from "@/lib/salesReplacement";
import { prisma } from "@/lib/db";
import {
  dailyKey,
  dailyRepKey,
  freezeCosts,
  isClosedDay,
  isClosedMonth,
  monthlyKey,
  monthlyRepKey,
  recordRatios,
  type CostRatioMap,
} from "./transform/freezeClosedMonthCosts";
import { applyStoredMargins } from "./customerMargins";

const isBackfill = process.argv.includes("--backfill");
const isComparisonBackfill = process.argv.includes("--comparison-backfill");
// Leave the Customer & Brands tables alone: their ~735k-row backfill upload is a
// single request that runs out of memory in the 1 GiB worker (use
// `npm run brand-customer:sync` for them). Skipping it also skips building those
// rows, so the rest of the run finishes cleanly, derived-target recompute included.
const skipBrandCustomer = process.argv.includes("--skip-brand-customer");
// A backfill keeps every closed month's stored margin and only refreshes its
// revenue: SAP prices COGS from the CURRENT purchase price list, so re-reading
// history would otherwise re-cost it (see transform/freezeClosedMonthCosts.ts).
// Pass --recost-history to re-cost closed months on purpose.
const recostHistory = process.argv.includes("--recost-history");
// Refresh a single closed month (revenue only, stored margins kept) instead of the current month or the whole year: `--month=2026-10`.
const monthArg = process.argv.find((arg) => arg.startsWith("--month="))?.slice("--month=".length) ?? null;

/** The stored COGS/GP-to-revenue ratios of every closed row, read from the live tables before they are overwritten. */
async function loadStoredCostRatios(asOf: Date) {
  const monthly: CostRatioMap = new Map();
  const monthlyRep: CostRatioMap = new Map();
  const daily: CostRatioMap = new Map();
  const dailyRep: CostRatioMap = new Map();
  const day = (date: Date) => date.toISOString().slice(0, 10);
  const [salesRecords, repMonths, dailyRows, dailyRepRows] = await Promise.all([
    prisma.salesRecord.findMany({ select: { year: true, month: true, monthIndex: true, principal: true, revenue: true, cogs: true, grossProfit: true } }),
    prisma.salesRepActual.findMany({ select: { year: true, month: true, monthIndex: true, principal: true, sapName: true, revenue: true, cogs: true, grossProfit: true } }),
    prisma.dailySalesActual.findMany({ where: { date: { lt: new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), 1)) } }, select: { date: true, location: true, principal: true, revenue: true, cogs: true, grossProfit: true } }),
    prisma.dailySalesRepActual.findMany({ where: { date: { lt: new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), 1)) } }, select: { date: true, principal: true, sapName: true, revenue: true, cogs: true, grossProfit: true } }),
  ]);
  for (const row of salesRecords) if (isClosedMonth(Number(row.year), row.monthIndex, asOf)) recordRatios(monthly, monthlyKey(row), row);
  for (const row of repMonths) if (isClosedMonth(Number(row.year), row.monthIndex, asOf)) recordRatios(monthlyRep, monthlyRepKey(row), row);
  for (const row of dailyRows) recordRatios(daily, dailyKey({ ...row, date: day(row.date) }), row);
  for (const row of dailyRepRows) recordRatios(dailyRep, dailyRepKey({ ...row, date: day(row.date) }), row);
  return { monthly, monthlyRep, daily, dailyRep };
}

// Daily-grain fetch window. Backfill: Jan 1 of the CURRENT year through today
// (the "widen to the full current year" decision — daily grain is not backfilled
// all the way to 2025; that's YTD_Raw's own YTD+LYTD job, monthly/customer grain
// only). Routine refresh: just the current month.
function dailyWindows(asOfDate: Date, backfill: boolean, comparisonBackfill: boolean): { start: Date; end: Date }[] {
  if (comparisonBackfill) {
    const year = asOfDate.getUTCFullYear();
    const month = asOfDate.getUTCMonth();
    const day = asOfDate.getUTCDate();
    const previousMonthEnd = new Date(Date.UTC(year, month, 0));
    const previousMonth = previousMonthEnd.getUTCMonth();
    const previousMonthYear = previousMonthEnd.getUTCFullYear();
    const priorMonthCutoff = Math.min(day, previousMonthEnd.getUTCDate());
    return [
      { start: new Date(Date.UTC(year, month, 1)), end: asOfDate },
      { start: new Date(Date.UTC(previousMonthYear, previousMonth, 1)), end: new Date(Date.UTC(previousMonthYear, previousMonth, priorMonthCutoff)) },
      { start: new Date(Date.UTC(year - 1, month, 1)), end: new Date(Date.UTC(year - 1, month, day)) },
    ];
  }
  const start = backfill
    ? new Date(Date.UTC(asOfDate.getUTCFullYear(), 0, 1))
    : new Date(Date.UTC(asOfDate.getUTCFullYear(), asOfDate.getUTCMonth(), 1));
  return [{ start, end: asOfDate }];
}

const DEFAULT_APP_URL = "https://pinefrostdb.com";

async function main() {
  const config = loadConfigFromEnv();
  const apiKey = process.env.UPLOAD_API_KEY;
  if (!apiKey) {
    throw new Error("Missing UPLOAD_API_KEY — set it in .env (same value configured in the VPS's .env).");
  }
  const appUrl = process.env.PL_BRIDGE_APP_URL || DEFAULT_APP_URL;

  const asOfDate = new Date();
  const month = monthArg === null ? null : monthWindow(monthArg, asOfDate);
  if (month && "error" in month) throw new Error(month.error);
  if (month && (isBackfill || isComparisonBackfill)) throw new Error("--month cannot be combined with --backfill or --comparison-backfill.");
  const mode = month ? `MONTH ${monthArg}` : isBackfill ? "BACKFILL" : isComparisonBackfill ? "COMPARISON BACKFILL" : "routine";
  console.log(
    `[sales-sync] Connecting to ${config.server}/${config.database} (as of ${asOfDate.toISOString().slice(0, 10)}, mode: ${mode})...`
  );

  const dailyWindowsToRead = month ? [{ start: month.start, end: month.end }] : dailyWindows(asOfDate, isBackfill, isComparisonBackfill);

  // Read the bounded comparison windows serially. This is a rare manual path,
  // so protecting SAP from concurrent long-running aggregates matters more
  // than shaving a few seconds off the refresh.
  const dailyRowsPromise = (async () => {
    const batches = [];
    for (const window of dailyWindowsToRead) {
      batches.push(await withConnection(config, (pool) => fetchDailySalesRaw(pool, window.start, window.end)));
    }
    return batches;
  })();

  const [dailyRawRowsByWindow, products, warehousesData, employees, principalsData] = await Promise.all([
    dailyRowsPromise,
    loadProducts(),
    loadWarehouses(),
    loadEmployeeMaster(),
    loadPrincipals(),
  ]);
  const dailyRawRows = dailyRawRowsByWindow.flat();

  // Only the backfill path runs the heavier full-year (x2 years) YTD_Raw scan —
  // sequential after the above, not parallel, since backfill is a rare, manually
  // -triggered operation, not the hot routine path worth optimizing further.
  const ytdRows: YtdRawRow[] = isBackfill ? await withConnection(config, (pool) => fetchYtdRaw(pool, asOfDate)) : [];

  console.log(
    `[sales-sync] Fetched ${isBackfill ? `${ytdRows.length} YTD_Raw rows (current + prior year) and ` : ""}${dailyRawRows.length} daily rows across ${dailyWindowsToRead.map((window) => `${window.start.toISOString().slice(0, 10)} to ${window.end.toISOString().slice(0, 10)}`).join(", ")}. Loaded ${products.length} product rows, ${warehousesData.length} warehouse rows, and ${employees.length} Employee Roaster rows from Postgres.`
  );

  // Routine refreshes derive the monthly-grain rollup from the current-month
  // day-grain rows already fetched above (dailyRowsToMonthlyInput), instead of
  // re-running YTD_Raw — see this file's header comment for why.
  const monthlyInputRows: YtdRawRow[] = isBackfill ? ytdRows : dailyRowsToMonthlyInput(dailyRawRows);

  const monthlySales = buildMonthlySales(monthlyInputRows, products, warehousesData, principalsData);
  const dailySales = buildDailySales(dailyRawRows, products, warehousesData, principalsData);
  const monthlyRepSales = buildMonthlyRepSales(monthlyInputRows, products, warehousesData, principalsData, employees);
  const dailyRepSales = buildDailyRepSales(dailyRawRows, products, warehousesData, principalsData, employees);
  const monthlyCustomerSales = skipBrandCustomer ? [] : buildMonthlyCustomerSales(monthlyInputRows, products, warehousesData, principalsData);
  const dailyCustomerSales = skipBrandCustomer ? [] : buildDailyCustomerSales(dailyRawRows, products, warehousesData, principalsData);
  const unmappedProductSales = buildUnmappedProductSales(monthlyInputRows, products);

  if ((isBackfill || month) && !recostHistory) {
    const ratios = await loadStoredCostRatios(asOfDate);
    const frozen = {
      monthly: freezeCosts(monthlySales, monthlyKey, (row) => isClosedMonth(Number(row.year), row.monthIndex, asOfDate), ratios.monthly),
      monthlyRep: freezeCosts(monthlyRepSales, monthlyRepKey, (row) => isClosedMonth(Number(row.year), row.monthIndex, asOfDate), ratios.monthlyRep),
      daily: freezeCosts(dailySales, dailyKey, (row) => isClosedDay(row.date, asOfDate), ratios.daily),
      dailyRep: freezeCosts(dailyRepSales, dailyRepKey, (row) => isClosedDay(row.date, asOfDate), ratios.dailyRep),
    };
    console.log(
      `[sales-sync] Kept the stored margin of closed months (revenue refreshed, COGS/GP not re-costed): ${frozen.monthly} principal-month, ${frozen.monthlyRep} rep-month, ${frozen.daily} principal-day and ${frozen.dailyRep} rep-day rows. Pass --recost-history to re-cost history.`
    );
    for (const period of replacementPeriodsFromMonthlyRows(monthlyCustomerSales)) {
      const at = { year: Number(period.year), monthIndex: period.monthIndex };
      const prefix = `${period.year}-${String(period.monthIndex + 1).padStart(2, "0")}`;
      const kept = await applyStoredMargins(at, asOfDate, "keep", monthlyCustomerSales.filter((row) => row.year === period.year && row.monthIndex === period.monthIndex), dailyCustomerSales.filter((row) => row.date.startsWith(prefix)));
      if (kept) console.log(`[sales-sync] ${prefix} customers: ${kept}.`);
    }
  }
  const monthlyReplacePeriods = replacementPeriodsFromMonthlyRows(monthlyCustomerSales);
  const unmappedProductReplacePeriods = isBackfill
    ? replacementPeriodsFromMonthlyRows(monthlyInputRows.map((row) => ({ year: String(row.year), monthIndex: row.monthNo - 1 })))
    : replacementPeriodsFromDailyWindows(dailyWindowsToRead);
  const dailyReplacePeriods = replacementPeriodsFromDailyWindows(dailyWindowsToRead);
  console.log(
    `[sales-sync] Built ${monthlySales.length} principal-month rows, ${dailySales.length} principal-day rows, ${monthlyRepSales.length} rep-month rows, ${dailyRepSales.length} rep-day rows, ${monthlyCustomerSales.length} customer-month rows, ${dailyCustomerSales.length} customer-day rows, and ${unmappedProductSales.length} unmapped product-month/warehouse rows.`
  );

  // The comparison repair is deliberately daily-principal only. Do not touch
  // monthly, rep, customer, target or derived tables: their existing history
  // remains authoritative, and date-aware cards only read DailySalesActual.
  if (isComparisonBackfill) {
    const dailyRows = dailySales.map((r) => ({
      date: r.date,
      location: r.location,
      principal: r.principal,
      revenue: r.revenue,
      cogs: r.cogs,
      grossProfit: r.grossProfit,
    }));
    console.log(`[sales-sync] Uploading comparison history to ${appUrl}/api/sales/upload-daily...`);
    const dailyResponse = await fetch(`${appUrl}/api/sales/upload-daily`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
      body: JSON.stringify({ rows: dailyRows }),
    });
    const dailyBody = await dailyResponse.json();
    if (!dailyResponse.ok) {
      throw new Error(`Comparison daily upload rejected (HTTP ${dailyResponse.status}): ${JSON.stringify(dailyBody)}`);
    }
    console.log(`[sales-sync] Comparison history upload succeeded. Saved ${dailyBody.count} daily rows.`);
    return;
  }

  // The Product Master worklist uses the same complete monthly source windows
  // as the other SAP aggregates. It is intentionally skipped by the compact
  // comparison repair above, whose partial MTD windows must never replace a
  // complete historical month.
  console.log(`[sales-sync] Uploading unmapped Product Master sales to ${appUrl}/api/sales/upload-unmapped-products...`);
  const unmappedProductsResponse = await fetch(`${appUrl}/api/sales/upload-unmapped-products`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify({ rows: unmappedProductSales, replacePeriods: unmappedProductReplacePeriods }),
  });
  const unmappedProductsBody = await unmappedProductsResponse.json();
  if (!unmappedProductsResponse.ok) {
    throw new Error(`Unmapped product upload rejected (HTTP ${unmappedProductsResponse.status}): ${JSON.stringify(unmappedProductsBody)}`);
  }
  console.log(`[sales-sync] Unmapped Product Master upload succeeded. Saved ${unmappedProductsBody.rows} rows across ${unmappedProductsBody.replacePeriods} complete month(s).`);

  // Every month read whole is replaced whole: a rep's old name, or a day SAP no longer has, must not stay behind and be counted twice.
  const salesReplacePeriods = unmappedProductReplacePeriods;
  const rows = monthlySales.map((r) => ({
    year: r.year,
    month: r.month,
    monthIndex: r.monthIndex,
    location: r.location,
    principal: r.principal,
    revenue: r.revenue,
    cogs: r.cogs,
    grossProfit: r.grossProfit,
  }));

  console.log(`[sales-sync] Uploading to ${appUrl}/api/sales/upload...`);
  const response = await fetch(`${appUrl}/api/sales/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify({ rows, replacePeriods: salesReplacePeriods }),
  });

  const body = await response.json();
  if (!response.ok) {
    throw new Error(`Upload rejected (HTTP ${response.status}): ${JSON.stringify(body)}`);
  }
  console.log(`[sales-sync] Upload succeeded. Saved ${body.count} rows.`);

  const dailyRows = dailySales.map((r) => ({
    date: r.date,
    location: r.location,
    principal: r.principal,
    revenue: r.revenue,
    cogs: r.cogs,
    grossProfit: r.grossProfit,
  }));

  console.log(`[sales-sync] Uploading to ${appUrl}/api/sales/upload-daily...`);
  const dailyResponse = await fetch(`${appUrl}/api/sales/upload-daily`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify({ rows: dailyRows, replacePeriods: salesReplacePeriods }),
  });

  const dailyBody = await dailyResponse.json();
  if (!dailyResponse.ok) {
    throw new Error(`Daily upload rejected (HTTP ${dailyResponse.status}): ${JSON.stringify(dailyBody)}`);
  }
  console.log(`[sales-sync] Daily upload succeeded. Saved ${dailyBody.count} rows.`);

  console.log(`[sales-sync] Uploading rep-level SAP actuals to ${appUrl}/api/sales/upload-reps...`);
  const repResponse = await fetch(`${appUrl}/api/sales/upload-reps`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify({ monthlyRows: monthlyRepSales, dailyRows: dailyRepSales, replacePeriods: salesReplacePeriods }),
  });
  const repBody = await repResponse.json();
  if (!repResponse.ok) {
    // Rep-level data is an enrichment. Do not let one malformed rep row block
    // the canonical Customer & Brands refresh (or the derived target refresh)
    // after principal-level sales and daily actuals have already succeeded.
    console.error(`[sales-sync] Rep-level upload rejected (HTTP ${repResponse.status}); continuing with customer/brand sync: ${JSON.stringify(repBody)}`);
  } else {
    console.log(
      `[sales-sync] Rep-level upload succeeded. Saved ${repBody.monthlyRows} monthly and ${repBody.dailyRows} daily rows; ${repBody.unmatchedMonthlyRows} monthly rows remain unmatched to Employee Roaster. ${repBody.removed} leftover rows removed.`
    );
  }

  if (skipBrandCustomer) {
    console.log("[sales-sync] --skip-brand-customer: Customer & Brands tables left untouched (run `npm run brand-customer:sync` for them).");
  } else {
    console.log(`[sales-sync] Uploading Brand&Customer SAP actuals to ${appUrl}/api/sales/upload-brand-customer...`);
    const brandCustomerResponse = await fetch(`${appUrl}/api/sales/upload-brand-customer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
      body: JSON.stringify({
        monthlyRows: monthlyCustomerSales,
        dailyRows: dailyCustomerSales,
        monthlyReplacePeriods,
        dailyReplacePeriods,
      }),
    });
    const brandCustomerBody = await brandCustomerResponse.json();
    if (!brandCustomerResponse.ok) {
      throw new Error(`Brand&Customer upload rejected (HTTP ${brandCustomerResponse.status}): ${JSON.stringify(brandCustomerBody)}`);
    }
    console.log(`[sales-sync] Brand&Customer upload succeeded. Saved ${brandCustomerBody.monthlyRows} monthly and ${brandCustomerBody.dailyRows} daily rows.`);
  }

  // RepContribution/DailyTarget now use SAP sales actuals, so refresh them in
  // the same transaction cycle rather than waiting for the next JPA sync.
  const derivedResponse = await fetch(`${appUrl}/api/jp-adherence/recompute-derived`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: "{}",
  });
  const derivedBody = await derivedResponse.json();
  if (!derivedResponse.ok) {
    throw new Error(`Derived target recompute rejected (HTTP ${derivedResponse.status}): ${JSON.stringify(derivedBody)}`);
  }
  console.log(`[sales-sync] Recomputed Target contributions from SAP actuals: ${JSON.stringify(derivedBody.contribution)}.`);
}

main().catch((err) => {
  console.error("[sales-sync] FAILED:", err);
  process.exitCode = 1;
});
