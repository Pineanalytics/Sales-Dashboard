// SAP invoices and how they were paid, for Financials > Sales Collection (lib/salesCollections.ts). Read-only on SAP.
//   1. Each month of the window: every non-cancelled A/R invoice, its principal split (INV1 gross, principal resolved as SalesLine
//      does) and everything SAP reconciled against it (payments applied directly or matched later, credit notes, journal
//      entries), uploaded in chunks, then a per-month finalize that drops invoices cancelled since the last run and marks the
//      month as held.
//   2. Older invoices reconciled or un-reconciled in the last few days, or updated in SAP: read again by DocEntry so their
//      collected and outstanding amounts stay current; ones SAP has since cancelled are removed.
//
//   npm run sales-collections:sync                         current + previous 2 months, plus the recent-changes pass
//   npm run sales-collections:sync -- --months=13          the last 13 months (a first load)
//   npm run sales-collections:sync -- --from=2026-01 --to=2026-06
//   npm run sales-collections:sync -- --dry-run [...]      read and print totals, upload nothing
try {
  process.loadEnvFile(process.env.SFA_ENV_FILE ?? ".env");
} catch {
  // env vars may already be provided by the container
}

import { randomUUID } from "node:crypto";
import { loadConfigFromEnv, withConnection } from "./sql";
import { loadProducts, loadWarehouses, type ProductRow } from "./reference/loadFromDb";
import { resolveLinePrincipal } from "./transform/buildSfaSales";
import { sfaMonthLabel, sfaWindowFor } from "./sfa/syncMonth";
import { monthRange } from "./sfa/monthRange";
import type { WarehouseRow } from "./transform/buildMonthlySales";
import { fetchCollectionData, fetchRecentlyChangedInvoices, type InvoiceSelector } from "./sales-collections/query";
import { allocateRecons, buildBundles, readWindows, toReconDoc, type CollectionInvoiceBundle, type CollectionReconDocRecord } from "@/lib/salesCollections";

const DEFAULT_APP_URL = "https://pinefrostdb.com";
const CHUNK_SIZE = 500;
const RECENT_DAYS = 4;
// A month is read a week at a time, and a reconciliation's invoices and its payments are read as two sets, never multiplied out:
// one manual reconciliation can tie hundreds of invoices to hundreds of payments (multiplied out, January 2026 alone came to
// 222,000 rows and February ran a 512 MB Node heap out of memory).
const WINDOW_DAYS = 7;
const DOC_ENTRY_BATCH = 300;
const DOCS_PER_POST = 5000;

async function post(appUrl: string, apiKey: string, payload: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${appUrl}/api/sales-collections/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify(payload),
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Sales collection upload rejected (HTTP ${response.status}): ${JSON.stringify(body)}`);
  return body;
}

/** Running totals for the log line, so a month's windows need not be held together. */
class Tally {
  invoices = 0;
  sales = 0;
  paid = 0;
  postDated = 0;
  rows = 0;
  docs = 0;
  by = { PAYMENT: 0, CREDIT_NOTE: 0, JOURNAL: 0, OTHER: 0 };

  add(bundles: CollectionInvoiceBundle[], docs: CollectionReconDocRecord[]) {
    for (const b of bundles) {
      this.invoices += 1;
      this.sales += b.docTotal;
      this.paid += b.paidToDate;
      this.rows += b.recons.length;
    }
    const split = allocateRecons(bundles.flatMap((b) => b.recons), docs);
    this.by.PAYMENT += split.PAYMENT;
    this.by.CREDIT_NOTE += split.CREDIT_NOTE;
    this.by.JOURNAL += split.JOURNAL;
    this.by.OTHER += split.OTHER;
    this.postDated += split.postDated;
    this.docs += docs.length;
  }

  toString() {
    const kes = (n: number) => Math.round(n).toLocaleString("en-KE");
    return `${this.invoices} invoices, sales ${kes(this.sales)}, SAP paid ${kes(this.paid)}; matched: payments ${kes(this.by.PAYMENT)} (post-dated ${kes(this.postDated)}), credit notes ${kes(this.by.CREDIT_NOTE)}, journal entries ${kes(this.by.JOURNAL)}, other ${kes(this.by.OTHER)} (${this.rows} reconciliation links, ${this.docs} settling documents)`;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const asOf = new Date();
  const hasRange = args.some((a) => a.startsWith("--months=") || a.startsWith("--from=") || a.startsWith("--to=") || a === "--backfill");
  const months = monthRange(hasRange ? args : [...args, "--months=3"], asOf);
  const config = loadConfigFromEnv();
  const apiKey = process.env.UPLOAD_API_KEY ?? "";
  if (!dryRun && !apiKey) throw new Error("Missing UPLOAD_API_KEY — set it in .env.");
  const appUrl = process.env.PL_BRIDGE_APP_URL || DEFAULT_APP_URL;

  let products: ProductRow[] = [];
  let warehouses: WarehouseRow[] = [];
  try {
    [products, warehouses] = await Promise.all([loadProducts(), loadWarehouses()]);
  } catch (err) {
    if (!dryRun) throw err;
    console.warn("[sales-collections] Product Master unreachable — dry run falls back to prefix rules only.");
  }
  const productByItemNo = new Map(products.map((p) => [p.itemNo, p]));
  const warehouseByCode = new Map(warehouses.map((w) => [w.warehouseCode, w]));
  const principalOf = (line: { itemCode: string; itemName: string; whsCode: string | null }) => resolveLinePrincipal(line, productByItemNo, warehouseByCode).principal;

  const read = async (selector: InvoiceSelector) => {
    const data = await withConnection(config, (pool) => fetchCollectionData(pool, selector));
    return { bundles: buildBundles(data.invoices, data.lines, data.recons, principalOf), docs: data.reconDocs.map(toReconDoc) };
  };
  const upload = async (bundles: CollectionInvoiceBundle[], docs: CollectionReconDocRecord[], syncToken: string) => {
    for (let i = 0; i < docs.length; i += DOCS_PER_POST) await post(appUrl, apiKey, { mode: "docs", docs: docs.slice(i, i + DOCS_PER_POST) });
    for (let i = 0; i < bundles.length; i += CHUNK_SIZE) await post(appUrl, apiKey, { mode: "chunk", syncToken, invoices: bundles.slice(i, i + CHUNK_SIZE) });
  };

  console.log(`[sales-collections] ${dryRun ? "DRY RUN " : ""}${months.map(sfaMonthLabel).join(", ")} against ${config.server}/${config.database}.`);
  for (const month of months) {
    const { start, end } = sfaWindowFor(month, asOf);
    const tally = new Tally();
    const syncToken = randomUUID().slice(0, 18);
    for (const window of readWindows(start, end, WINDOW_DAYS)) {
      const { bundles, docs } = await read(window);
      tally.add(bundles, docs);
      if (!dryRun && bundles.length > 0) await upload(bundles, docs, syncToken);
    }
    // A month with nothing in it is far more likely a bad read than a month without sales: never clear stored invoices for it.
    if (tally.invoices === 0) {
      console.warn(`[sales-collections] ${sfaMonthLabel(month)}: SAP returned no invoices; the stored month is left as it is.`);
      continue;
    }
    if (dryRun) {
      console.log(`[sales-collections] ${sfaMonthLabel(month)} DRY RUN: ${tally}.`);
      continue;
    }
    const done = await post(appUrl, apiKey, { mode: "finalize", syncToken, period: { year: String(month.year), monthIndex: month.monthIndex }, invoiceCount: tally.invoices });
    console.log(`[sales-collections] ${sfaMonthLabel(month)}: saved ${tally}; removed ${done.pruned} cancelled.`);
  }

  // Older invoices touched lately. Only on the regular run (the window ends this month); a backfill of old months skips it.
  const windowStart = sfaWindowFor(months[0], asOf).start;
  const endsThisMonth = months[months.length - 1].year === asOf.getUTCFullYear() && months[months.length - 1].monthIndex === asOf.getUTCMonth();
  if (!endsThisMonth) return;
  const since = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate() - RECENT_DAYS));
  const changed = await withConnection(config, (pool) => fetchRecentlyChangedInvoices(pool, since, windowStart));
  if (changed.length === 0) {
    console.log("[sales-collections] No older invoice changed in the last few days.");
    return;
  }
  let refreshed = 0;
  let removed = 0;
  const recent = new Tally();
  for (let i = 0; i < changed.length; i += DOC_ENTRY_BATCH) {
    const batch = changed.slice(i, i + DOC_ENTRY_BATCH);
    const { bundles, docs } = await read({ docEntries: batch });
    const found = new Set(bundles.map((b) => b.docEntry));
    const gone = batch.filter((id) => !found.has(id));
    recent.add(bundles, docs);
    if (dryRun) {
      removed += gone.length;
      continue;
    }
    if (bundles.length > 0) await upload(bundles, docs, `recent-${randomUUID().slice(0, 11)}`);
    if (gone.length > 0) removed += Number((await post(appUrl, apiKey, { mode: "remove", docEntries: gone })).removed ?? 0);
    refreshed += bundles.length;
  }
  console.log(`[sales-collections] Older invoices reconciled lately${dryRun ? " DRY RUN" : ""}: ${recent}; ${dryRun ? `${removed} cancelled in SAP` : `refreshed ${refreshed}, removed ${removed} cancelled`}.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[sales-collections] FAILED:", err);
    process.exit(1);
  });
