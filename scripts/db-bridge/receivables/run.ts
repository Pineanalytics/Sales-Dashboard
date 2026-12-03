// Read-only SAP receivables bridge. It mirrors customer credit master data,
// payment terms and open ledger items into the dashboard; it never writes SAP.
process.loadEnvFile();

import { loadConfigFromEnv, withConnection } from "../sql";
import { fetchReceivables } from "./query";
import { backfillMissingAgeingSnapshots } from "./backfill-ageing";
import { backfillMissingAsAtAgeing, backfillMissingAsAtCheques } from "./asAtAgeing";

const DEFAULT_APP_URL = "https://pinefrostdb.com";

async function main() {
  const apiKey = process.env.UPLOAD_API_KEY;
  if (!apiKey) throw new Error("Missing UPLOAD_API_KEY — configure the same value as the dashboard API.");

  const sourceDate = new Date();
  const data = await withConnection(loadConfigFromEnv(), fetchReceivables);
  const masterBalance = data.customers.reduce((sum, row) => sum + row.masterBalance, 0);
  const ledgerBalance = data.openItems.reduce((sum, row) => sum + row.openBalance, 0);
  const appUrl = process.env.PL_BRIDGE_APP_URL || DEFAULT_APP_URL;

  const chequeTotal = data.postDatedCheques.reduce((sum, row) => sum + row.amount, 0);
  console.log(`[receivables-sync] Read ${data.customers.length} customers, ${data.terms.length} terms and ${data.openItems.length} open items from SAP.`);
  console.log(`[receivables-sync] Read ${data.postDatedCheques.length} post-dated cheques held, KES ${Math.round(chequeTotal)}.`);
  const response = await fetch(`${appUrl}/api/receivables/upload`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey },
    body: JSON.stringify({
      sourceDate: sourceDate.toISOString(),
      terms: data.terms,
      customers: data.customers,
      openItems: data.openItems.map((row) => ({
        ...row,
        postingDate: row.postingDate.toISOString(),
        dueDate: row.dueDate.toISOString(),
        taxDate: row.taxDate ? row.taxDate.toISOString() : null,
      })),
      postDatedCheques: data.postDatedCheques.map((row) => ({ ...row, dueDate: row.dueDate.toISOString() })),
      masterBalance,
      ledgerBalance,
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`Receivables upload rejected (HTTP ${response.status}): ${JSON.stringify(body)}`);
  console.log(`[receivables-sync] Upload succeeded: ${body.customerCount} customers, ${body.openItemCount} open items, ${body.postDatedChequeCount ?? 0} post-dated cheques, variance ${body.variance}.`);

  // Keeps every elapsed week/month-boundary snapshot real (never
  // "Approximate") without a separate scheduled job — cheap once caught up,
  // since it skips any date that already has a real snapshot.
  await backfillMissingAgeingSnapshots();

  // Month-end debt for Global Ageing's "As at" view. Two missing month ends per run at most, and a failure here
  // must not fail the receivables refresh that has already been saved.
  try {
    await backfillMissingAsAtAgeing({ maxDates: 2 });
    // Month ends saved before cheques were stored get them here (cheap, and a no-op once they all have them).
    await backfillMissingAsAtCheques();
  } catch (error) {
    console.error("[receivables-sync] As-at ageing snapshots failed (the refresh above is saved):", error);
  }
}

main().catch((error) => {
  console.error("[receivables-sync] FAILED:", error);
  process.exitCode = 1;
});
