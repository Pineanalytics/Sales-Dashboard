import { NextRequest, NextResponse } from "next/server";
import {
  COVERAGE_MONTH_COLUMNS,
  COVERAGE_MONTHLY_FEED,
  dataFeedById,
  EABL_TIMESTAMP_COLUMNS,
  EABL_TIMESTAMPS_FEED,
  MARS_SALES_COLUMNS,
  MARS_SALES_DETAIL,
  MARS_SALES_FEED,
  OUTLET_MASTER_FEED,
  parseFeedColumns,
  PRODUCT_FEED_COLUMNS,
  PRODUCT_MASTER_FEED,
  PRODUCT_SUPPLIER_COLUMNS,
  PRINCIPAL_DAILY_COLUMNS,
  PRINCIPAL_MONTHLY_COLUMNS,
  PRINCIPAL_MONTHLY_FEED,
  PRINCIPAL_DAILY_FEED,
  PRINCIPAL_DEBT_COLUMNS,
  PRINCIPAL_DEBT_FEED,
  PRINCIPAL_OUTLET_COLUMNS,
  PRINCIPAL_OUTLETS_FEED,
  PRINCIPAL_SKU_COLUMNS,
  PRINCIPAL_SKUS_FEED,
  PRINCIPAL_SUMMARY_COLUMNS,
  PRINCIPAL_SUMMARY_FEED,
  REP_CALL_COLUMNS,
  REP_CALLS_FEED,
  REP_DAY_COLUMNS,
  REP_DAYS_FEED,
  REP_UNIVERSE_COLUMNS,
  REP_UNIVERSE_FEED,
  UNILEVER_PRODUCT_COLUMNS,
  UNILEVER_PRODUCTS_FEED,
} from "@/lib/dataFeedScript";
import { eablTimestampCsv, loadEablTimestampRows, resolveEablTimestampPeriod } from "@/lib/eablTimestampFeed";
import { verifyFeedKey } from "@/lib/dataFeeds";
import { parseSince, sinceWindow } from "@/lib/feedSince";
import { MARS_SALES_BUILDERS } from "@/lib/marsPineSales";
import { marsSalesDetail, marsTierShares, openMarsPineSales } from "@/lib/marsPineSalesFeed";
import { csvByMonth } from "@/lib/feedStream";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { loadFrequencyReport, resolveFrequencyPeriod, type FrequencyReport } from "@/lib/outletUniverse/frequency";
import { frequencyCsvColumns, OUTLET_COLUMNS } from "@/lib/outletUniverse/frequencyExport";
import { parseOutletFilters } from "@/lib/outletUniverse/query";
import { itemPrincipal, loadProductMasterData, productMasterCsv, type ProductMasterData } from "@/lib/productMasterFeed";
import { allowedPrincipalKeys, principalAllowed, principalKeys } from "@/lib/feedPrincipals";
import { repFeedCsv, resolveRepFeedPeriod } from "@/lib/repReport/feed";
import { customerCsv, parseCustomerRequest } from "@/lib/customerPerformance/build";
import { CUSTOMER_COLUMNS, CUSTOMER_PERFORMANCE_FEED } from "@/lib/customerPerformance/definition";
import { openCustomerPerformance } from "@/lib/customerPerformance/load";
import { SALES_VS_ACTUAL_BUILDERS, salesVsActualLines } from "@/lib/invoicedVsActual";
import { SALES_VS_ACTUAL_COLUMNS, SALES_VS_ACTUAL_DETAIL, SALES_VS_ACTUAL_FEED } from "@/lib/invoicedVsActualFeed";
import { loadCountedSales } from "@/lib/invoicedVsActualLoad";
import { REP_REPORT_PACK } from "@/lib/repReport/feedDefinitions";
import { loadRepReportForFeed } from "@/lib/repReport/load";
import { loadUnileverProducts, unileverProductCsv, unileverSalesWindow, type UnileverProductData } from "@/lib/unileverProductList";
import { callBuilders, coverageMonthBuilders, csvHeader, csvRows, repDayBuilders, toCsv, universeBuilders } from "@/lib/repUniverse/build";
import { loadCalls, loadCoverageMonths, loadRepDays, loadUniverse } from "@/lib/repUniverse/load";
import { DAILY_BUILDERS, debtBuilders, MONTHLY_TARGET_BUILDERS, OUTLET_ITEM_BUILDERS, skuBuilders } from "@/lib/principalPerformance/build";
import { loadPrincipalDaily, loadPrincipalDebt, loadPrincipalMonthly, loadPrincipalSkus, loadPrincipalSummary, openPrincipalOutletItems } from "@/lib/principalPerformance/load";
import { summaryBuilders, withTotal } from "@/lib/principalPerformance/build";

/** A CSV sent as it is produced, for a feed too big to build whole. The row count is not known up front, so there is no X-Feed-Rows. */
function csvStreamResponse(body: ReadableStream<Uint8Array>, period: string, generatedAt: string, principals: Set<string> | null = null): NextResponse {
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Feed-Principals": principals ? [...principals].sort().join("|") || "(none allowed)" : "all",
      "X-Feed-Period": period,
      "X-Feed-Generated-At": generatedAt,
    },
  });
}

function csvResponse(csv: string, period: string, generatedAt: string, rows: number, principals: Set<string> | null = null): NextResponse {
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Feed-Principals": principals ? [...principals].sort().join("|") || "(none allowed)" : "all",
      "X-Feed-Period": period,
      "X-Feed-Generated-At": generatedAt,
      "X-Feed-Rows": String(rows),
    },
  });
}

export const runtime = "nodejs";

// The CSV is sent without a byte-order mark: Power Query reads it as UTF-8 (the script says so), and a BOM could stay glued to the first
// column name, hiding that column (the Product Master's Item Code).
export const dynamic = "force-dynamic";

/** How long a built report is reused, so several workbooks refreshing together build it once. */
const CACHE_MS = 10 * 60_000;
/** Calls arrive through the day, so their feed is reused for less. */
const TIMESTAMP_CACHE_MS = 3 * 60_000;
const cache = new Map<string, { at: number; report: FrequencyReport }>();

async function outletMasterReport(periodKind: string): Promise<FrequencyReport> {
  const hit = cache.get(periodKind);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.report;
  const report = await oneAtATime(() =>
    loadFrequencyReport(resolveFrequencyPeriod(new URLSearchParams({ kind: periodKind })), parseOutletFilters(new URLSearchParams({ view: "general", status: "all" })), null)
  );
  cache.set(periodKind, { at: Date.now(), report });
  return report;
}

const timestampCache = new Map<string, { at: number; day: string; data: Awaited<ReturnType<typeof loadEablTimestampRows>> }>();

/** The EABL calls for a period, reused for a few minutes so several workbooks refreshing together read the table once. The Nairobi day is part of
 *  the cache key's check, so a period that rolls with the date is never served from yesterday. */
async function eablTimestampData(period: ReturnType<typeof resolveEablTimestampPeriod>) {
  const day = period.endExclusive.toISOString().slice(0, 10);
  const hit = timestampCache.get(period.value);
  if (hit && hit.day === day && Date.now() - hit.at < TIMESTAMP_CACHE_MS) return hit.data;
  const data = await loadEablTimestampRows(period);
  timestampCache.set(period.value, { at: Date.now(), day, data });
  return data;
}

let unileverCache: { at: number; data: UnileverProductData } | null = null;

/** The Unilever product list, reused for ten minutes (it reads every synced Centegy sales line); rebuilt when the Nairobi day rolls, so the
 *  90-day window never lags a day. */
async function unileverProductData(): Promise<UnileverProductData> {
  const today = unileverSalesWindow().asOf;
  if (unileverCache && unileverCache.data.asOf === today && Date.now() - unileverCache.at < CACHE_MS) return unileverCache.data;
  const data = await oneAtATime(() => loadUnileverProducts());
  if (data.rows.length > 0) unileverCache = { at: Date.now(), data };
  return data;
}

let productCache: { at: number; data: ProductMasterData } | null = null;

async function productMasterData(): Promise<ProductMasterData> {
  if (productCache && Date.now() - productCache.at < CACHE_MS) return productCache.data;
  const data = await oneAtATime(loadProductMasterData);
  // An empty item list means the sap-items job has not run yet: do not hold it for ten minutes once the first sync lands.
  if (data.items.length > 0) productCache = { at: Date.now(), data };
  return data;
}

/** A read-only data feed for an outside workbook (Power Query on SharePoint), authenticated by a feed key (X-Feed-Key header, or ?key=) that an
 *  admin creates on Admin > Report Queries — not by a dashboard login. Each feed is CSV, limited to the columns asked for (?columns=A|B|C, default:
 *  the feed's default columns).
 *  - outlet-master: the Active Outlets coverage-frequency extract for the whole company (one row per shop that bought in the period), for
 *    ?period=last6 (rolling six months, the default) or year (year to date).
 *  - product-master: SAP's item master (SapItem, refreshed by the sap-items job every 30 minutes), one row per item, no period.
 *  - eabl-timestamps: every EABL DMS call (EablCall) in ?period=last30 (default), month, last90 or ytd, one row per customer visit with check-in/out.
 *  - unilever-products: Unilever's own SKU list from Centegy as the Sales & Returns sync stores it (lib/unileverProductList.ts), one row per SKU,
 *    no period; its sales columns cover the last 90 days.
 *  - mars-sales: Mars sales from Pine as the mars-pine-sales job stores them (lib/marsPineSales.ts), for ?period=2025-2026 (calendar years,
 *    the default), 2026 or 2025; with "mars-" in front, the Mars fiscal years. One row per customer, month and Mars period, and by
 *    ?detail=Product or Category per item or category; without it, all items together. ?gold= and ?silver= set the customer tiers' shares.
 *  - sap-sfa-combined, -sales, -coverage, -compare, -daily, -classes, -focus: the SAP vs SFA report (lib/repReport), one table each, for
 *    ?period=month (default), lastmonth, last3, last6, ytd or last12.
 *  - customer-performance: SAP sales by customer, with the SFA customer joined to its SAP account (lib/customerPerformance), for ?period=month
 *    (default), lastmonth, last30, last3, last6 or ytd, or ?from= and ?to=; ?groupby=Day|Week|Month|Quarter|Year|Total and
 *    ?detail=Product|Principal|Customer set the lines.
 *  - sales-vs-actual: what SAP invoiced against the sales counted (Order vs Delivery > Invoiced vs actual sales), for ?period=ytd (default),
 *    month, lastmonth, last3, last6 or last12; ?detail=Principal|Month sets the lines.
 *  - rep-universe, rep-calls, rep-days: each rep's outlet universe (?period=last3m, the default, or last90), every call in ?period=month
 *    (default), week, lastmonth, last30 or last90 measured against it, and each rep's working day (lib/repUniverse). */
export async function GET(req: NextRequest, context: RouteContext<"/api/feeds/[feed]">) {
  const { feed: feedId } = await context.params;
  const feed = dataFeedById(feedId);
  if (!feed) return NextResponse.json({ error: "Unknown feed." }, { status: 404 });
  if (feed.bundle) {
    return NextResponse.json({ error: `A pack is read one table at a time: /api/feeds/${feed.bundle.join(", /api/feeds/")}.` }, { status: 400 });
  }

  const params = req.nextUrl.searchParams;
  const key = req.headers.get("x-feed-key") ?? params.get("key");
  const holder = await verifyFeedKey(feed.id, key);
  if (!holder) return NextResponse.json({ error: "A valid feed key is required (X-Feed-Key header)." }, { status: 401 });

  const period = params.get("period") ?? feed.defaultPeriod;
  if (feed.periods.length > 0 && !feed.periods.some((option) => option.value === period)) {
    return NextResponse.json({ error: `period must be one of: ${feed.periods.map((option) => option.value).join(", ")}.` }, { status: 400 });
  }

  // An incremental refresh (?since=yyyy-mm-dd, day-level feeds only): the days from then to today, in place of the period.
  const { since, error: sinceError } = parseSince(params.get("since"));
  if (sinceError) return NextResponse.json({ error: sinceError }, { status: 400 });
  if (since && !feed.incremental) return NextResponse.json({ error: "This feed has no incremental refresh: drop since." }, { status: 400 });

  // The key's principal limit (set by an admin) caps the script's Principals step (?principals=); null = every principal.
  const allowed = allowedPrincipalKeys(holder.principals, principalKeys(params.get("principals")));
  const keep = <T,>(rows: T[], principalOf: (row: T) => (string | null | undefined)[]): T[] => (allowed ? rows.filter((row) => principalAllowed(allowed, ...principalOf(row))) : rows);
  const singlePrincipal = (brand: string) =>
    allowed && !allowed.has(brand)
      ? NextResponse.json({ error: `This key is limited to principals that do not include ${brand.toUpperCase()}.` }, { status: 403 })
      : null;

  try {
    if (feed.id === OUTLET_MASTER_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), OUTLET_COLUMNS.map((column) => column.header), feed.defaultColumns);
      const report = await outletMasterReport(period);
      // A shop is served when any principal it buys is allowed.
      const outlets = keep(report.outlets, (o) => [o.absolutePrincipal, o.principals]);
      return csvResponse(frequencyCsvColumns(outlets, columns), report.period.label, report.generatedAt, outlets.length, allowed);
    }
    if (feed.id === PRODUCT_MASTER_FEED.id) {
      // The supplier columns are made by the workbook's script, so they are not served.
      const defaults = feed.defaultColumns.filter((column) => !PRODUCT_SUPPLIER_COLUMNS.includes(column));
      const columns = parseFeedColumns(params.get("columns"), PRODUCT_FEED_COLUMNS, defaults);
      const data = await productMasterData();
      if (data.items.length === 0) {
        return NextResponse.json({ error: "The SAP item master has not been synced yet (sap-items job). Try again after its first run." }, { status: 503 });
      }
      const items = keep(data.items, (item) => [itemPrincipal(item, data)]);
      return csvResponse(productMasterCsv({ ...data, items }, columns), "No period", (data.syncedAt ?? new Date()).toISOString(), items.length, allowed);
    }
    if (feed.id === UNILEVER_PRODUCTS_FEED.id) {
      const refused = singlePrincipal("unilever");
      if (refused) return refused;
      const columns = parseFeedColumns(params.get("columns"), UNILEVER_PRODUCT_COLUMNS, feed.defaultColumns);
      const data = await unileverProductData();
      return new NextResponse(unileverProductCsv(data, columns), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Feed-Period": `Sales columns: ${data.windowStart.toISOString().slice(0, 10)} to ${data.asOf}`,
          "X-Feed-Rows": String(data.rows.length),
        },
      });
    }
    if (feed.id === MARS_SALES_FEED.id) {
      const refused = singlePrincipal("mars");
      if (refused) return refused;
      const columns = parseFeedColumns(params.get("columns"), MARS_SALES_COLUMNS, feed.defaultColumns);
      const detail = marsSalesDetail(params.get("detail"));
      if (!detail) return NextResponse.json({ error: `Detail must be one of: ${MARS_SALES_DETAIL.join(", ")}.` }, { status: 400 });
      const shares = marsTierShares(params.get("gold"), params.get("silver"));
      if (!shares) return NextResponse.json({ error: "GoldShare and SilverShare must be percentages that add up to 100 or less." }, { status: 400 });
      const tiered = columns.some((column) => column === "Customer Tier" || column === "Customer Rank");
      const byRep = columns.some((column) => column === "Sales Rep" || column === "User Code");
      const data = await openMarsPineSales(period, detail, tiered ? shares : null, byRep);
      if (!data.syncedAt) return NextResponse.json({ error: "Mars sales have not been loaded yet (mars-pine-sales job)." }, { status: 503 });
      const body = csvByMonth(data.batches(), csvHeader(columns, MARS_SALES_BUILDERS), (rows) => csvRows(rows, columns, MARS_SALES_BUILDERS), feed.id);
      return csvStreamResponse(body, data.label, data.syncedAt.toISOString());
    }
    if (REP_REPORT_PACK.bundle!.includes(feed.id)) {
      const columns = parseFeedColumns(params.get("columns"), feed.servedColumns!, feed.defaultColumns);
      const resolved = resolveRepFeedPeriod(period);
      const { report, meta } = await loadRepReportForFeed(resolved);
      const table = repFeedCsv(feed.id, report, columns, (principal) => principalAllowed(allowed, principal))!;
      return csvResponse(table.csv, `${resolved.label}; SAP to ${meta.sapAsOf}, SFA to ${meta.sfaAsOf}`, new Date().toISOString(), table.rows, allowed);
    }
    if (feed.id === CUSTOMER_PERFORMANCE_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), CUSTOMER_COLUMNS, feed.defaultColumns);
      const { request, error } = parseCustomerRequest(params);
      if (error !== null) return NextResponse.json({ error }, { status: 400 });
      const data = await openCustomerPerformance(request, allowed);
      if (!data) return NextResponse.json({ error: "SAP invoice lines have not been loaded yet (sales-lines job)." }, { status: 503 });
      const body = csvByMonth(data.batches(), csvHeader(columns, data.builders), (rows) => customerCsv(rows, columns, data.builders), feed.id);
      return csvStreamResponse(body, request.label, data.syncedAt.toISOString(), allowed);
    }
    if (feed.id === SALES_VS_ACTUAL_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), SALES_VS_ACTUAL_COLUMNS, feed.defaultColumns);
      const asked = params.get("detail") || SALES_VS_ACTUAL_DETAIL[0];
      const detail = SALES_VS_ACTUAL_DETAIL.find((option) => option.toLowerCase() === asked.trim().toLowerCase());
      if (!detail) return NextResponse.json({ error: `Detail must be one of: ${SALES_VS_ACTUAL_DETAIL.join(", ")}.` }, { status: 400 });
      const { label, months } = resolveRepFeedPeriod(period);
      const [year, month] = months[months.length - 1].split("-").map(Number);
      const { groups, orders, dashboard } = await loadCountedSales(new Date(`${months[0]}-01T00:00:00Z`), new Date(Date.UTC(year, month, 1)), (principal) => principalAllowed(allowed, principal));
      const lines = salesVsActualLines(groups, detail, orders);
      return csvResponse(toCsv(lines, columns, SALES_VS_ACTUAL_BUILDERS), label, dashboard.readAt ?? new Date().toISOString(), lines.length, allowed);
    }
    if (feed.id === EABL_TIMESTAMPS_FEED.id) {
      const refused = singlePrincipal("eabl");
      if (refused) return refused;
      const columns = parseFeedColumns(params.get("columns"), EABL_TIMESTAMP_COLUMNS, feed.defaultColumns);
      const window = since ? sinceWindow(since) : null;
      const resolved = window ? { value: window.value, start: window.start, endExclusive: window.end, label: window.label } : resolveEablTimestampPeriod(period);
      const data = await eablTimestampData(resolved);
      return new NextResponse(eablTimestampCsv(data.rows, columns), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Feed-Period": resolved.label,
          "X-Feed-Generated-At": (data.syncedAt ?? new Date()).toISOString(),
          "X-Feed-Rows": String(data.rows.length),
        },
      });
    }
    if (feed.id === REP_UNIVERSE_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), REP_UNIVERSE_COLUMNS, feed.defaultColumns);
      const data = await loadUniverse(period);
      const rows = keep(data.rows, (r) => [r.pair.principal]);
      return csvResponse(toCsv(rows, columns, universeBuilders(data.period)), data.period.label, data.generatedAt, rows.length, allowed);
    }
    if (feed.id === REP_CALLS_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), REP_CALL_COLUMNS, feed.defaultColumns);
      const data = await loadCalls(period, new Date(), since);
      const calls = keep(data.calls, (c) => [c.principal]);
      const csv = toCsv(calls, columns, callBuilders(data.universe.index, data.universe.outlets));
      return csvResponse(csv, `${data.period.label}; universe: ${data.universe.period.label}`, new Date().toISOString(), calls.length, allowed);
    }
    if (feed.id === REP_DAYS_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), REP_DAY_COLUMNS, feed.defaultColumns);
      const data = await loadRepDays(period, new Date(), since);
      const rows = keep(data.rows, (r) => [r.principal]);
      const csv = toCsv(rows, columns, repDayBuilders(data.universe.index));
      return csvResponse(csv, `${data.period.label}; universe: ${data.universe.period.label}`, new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === COVERAGE_MONTHLY_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), COVERAGE_MONTH_COLUMNS, feed.defaultColumns);
      const data = await loadCoverageMonths(period);
      const rows = keep(data.rows, (r) => [r.principal]);
      const csv = toCsv(rows, columns, coverageMonthBuilders(data.universe.index));
      return csvResponse(csv, `${data.period.label}; universe: ${data.universe.period.label}`, new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === PRINCIPAL_MONTHLY_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_MONTHLY_COLUMNS, feed.defaultColumns);
      const data = await loadPrincipalMonthly(period);
      const rows = keep(data.rows, (r) => [r.principal]);
      return csvResponse(toCsv(rows, columns, MONTHLY_TARGET_BUILDERS), data.period.label, new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === PRINCIPAL_DAILY_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_DAILY_COLUMNS, feed.defaultColumns);
      const data = await loadPrincipalDaily(period, since);
      const rows = keep(data.rows, (r) => [r.principal]);
      return csvResponse(toCsv(rows, columns, DAILY_BUILDERS), [data.period.label, data.note].filter(Boolean).join("; "), new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === PRINCIPAL_OUTLETS_FEED.id) {
      // One row per outlet, day and product; the summary still counts outlets from the per-outlet rows (loadPrincipalOutlets).
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_OUTLET_COLUMNS, feed.defaultColumns);
      // Over half a million rows for a year: written month by month as they are read, never held whole (the app ran out of memory doing that).
      const data = await openPrincipalOutletItems(period, since);
      const body = csvByMonth(data.months(), csvHeader(columns, OUTLET_ITEM_BUILDERS), (rows) => csvRows(keep(rows, (r) => [r.principal]), columns, OUTLET_ITEM_BUILDERS), feed.id);
      return csvStreamResponse(body, [data.period.label, data.note].filter(Boolean).join("; "), new Date().toISOString(), allowed);
    }
    if (feed.id === PRINCIPAL_SKUS_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_SKU_COLUMNS, feed.defaultColumns);
      const data = await loadPrincipalSkus(period);
      const rows = keep(data.rows, (r) => [r.principal]);
      return csvResponse(toCsv(rows, columns, skuBuilders(data.period)), [data.period.label, data.note].filter(Boolean).join("; "), new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === PRINCIPAL_SUMMARY_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_SUMMARY_COLUMNS, feed.defaultColumns);
      const data = await loadPrincipalSummary(period);
      const rows = keep(data.rows, (r) => [r.principal]);
      return csvResponse(toCsv(rows, columns, summaryBuilders(data.period, data.debtAsOf)), [data.period.label, data.note].filter(Boolean).join("; "), new Date().toISOString(), rows.length, allowed);
    }
    if (feed.id === PRINCIPAL_DEBT_FEED.id) {
      const columns = parseFeedColumns(params.get("columns"), PRINCIPAL_DEBT_COLUMNS, feed.defaultColumns);
      const data = await loadPrincipalDebt();
      if (!data) return NextResponse.json({ error: "The receivables have not been synced yet." }, { status: 503 });
      // A limited key gets its principals and a Total of those alone, never the company total.
      const rows = allowed ? withTotal(keep(data.rows.filter((r) => r.principal !== "Total"), (r) => [r.principal])) : data.rows;
      return csvResponse(toCsv(rows, columns, debtBuilders(data.asOf, data.monthLabels, data.currentMonthLabel)), `As at ${data.asOf}`, new Date().toISOString(), rows.length, allowed);
    }
    return NextResponse.json({ error: "Unknown feed." }, { status: 404 });
  } catch (error) {
    console.error(`Failed to build the ${feed.id} feed for key "${holder.name}"`, error);
    return NextResponse.json({ error: "Failed to build the feed." }, { status: 500 });
  }
}
