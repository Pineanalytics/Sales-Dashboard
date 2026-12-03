// Rebuilds the debt as it stood at past month ends, per customer and invoice-month bucket, for Global Ageing's
// "As at" view. Read-only on SAP: it replays the payment reconciliation history (OITR/ITR1) against every customer
// ledger line exactly as historicalAgeing.ts does (same cutoff on OITR.CreateDate, same sign rule), but groups the
// result by customer and by the invoice month instead of by due date. One date is about 35 s of SAP scanning, so
// the routine receivables sync only catches up a couple of missing month ends per run (it never holds the worker
// for long); `npm run receivables:backfill-as-at` fills every missing month end in one go.
import sql from "mssql";
import { loadConfigFromEnv, withConnection } from "../sql";
import { asAtDay, isAsAtBucket, lastDaysOfPreviousMonths } from "../../../lib/globalAgeingAsAt";

const DEFAULT_APP_URL = "https://pinefrostdb.com";

export interface AsAtRow {
  customerCode: string;
  bucket: number;
  amount: number;
}

/** What each customer owed at the end of `asOf`'s day, by invoice-month bucket (see lib/globalAgeingAsAt.ts). */
export async function fetchAsAtAgeing(pool: sql.ConnectionPool, asOf: Date): Promise<AsAtRow[]> {
  const endOfDay = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate(), 23, 59, 59));
  const result = await pool.request().input("asOf", sql.DateTime, endOfDay).query(`
    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
    SELECT ShortName, Bucket, SUM(Residual) AS Amount FROM (
      SELECT J.ShortName,
        CASE WHEN DATEDIFF(MONTH, COALESCE(J.TaxDate, J.RefDate), @asOf) < 0 THEN -1
             WHEN DATEDIFF(MONTH, COALESCE(J.TaxDate, J.RefDate), @asOf) <= 12 THEN DATEDIFF(MONTH, COALESCE(J.TaxDate, J.RefDate), @asOf)
             ELSE 13 END AS Bucket,
        (J.Debit - J.Credit) - COALESCE((
          SELECT SUM(CASE WHEN I.IsCredit = 'D' THEN I.ReconSum ELSE -I.ReconSum END)
          FROM ITR1 I INNER JOIN OITR R ON R.ReconNum = I.ReconNum
          WHERE I.TransId = J.TransId AND I.TransRowId = J.Line_ID AND R.CreateDate <= @asOf
        ), 0) AS Residual
      FROM JDT1 J
      INNER JOIN OCRD C ON C.CardCode = J.ShortName AND C.CardType = 'C'
      WHERE J.RefDate <= @asOf
    ) x
    WHERE ABS(Residual) > 0.005
    GROUP BY ShortName, Bucket
  `);
  return result.recordset
    .map((row) => ({ customerCode: String(row.ShortName).trim(), bucket: Number(row.Bucket), amount: Number(row.Amount) }))
    .filter((row) => isAsAtBucket(row.bucket) && Number.isFinite(row.amount) && Math.abs(row.amount) > 0.005);
}

/** Saves the month ends that have no snapshot yet, most recent first, at most `maxDates` of them. */
export async function backfillMissingAsAtAgeing({ maxDates = 2 }: { maxDates?: number } = {}): Promise<void> {
  const apiKey = process.env.UPLOAD_API_KEY;
  if (!apiKey) throw new Error("Missing UPLOAD_API_KEY — configure the same value as the dashboard API.");
  const appUrl = process.env.PL_BRIDGE_APP_URL || DEFAULT_APP_URL;
  const headers = { "Content-Type": "application/json", "x-upload-api-key": apiKey };

  const statusRes = await fetch(`${appUrl}/api/receivables/as-at-ageing`, { headers });
  if (!statusRes.ok) throw new Error(`Failed to list the stored as-at snapshots (HTTP ${statusRes.status}): ${await statusRes.text()}`);
  const { snapshotDates } = (await statusRes.json()) as { snapshotDates: string[] };
  const have = new Set(snapshotDates);

  const missing = lastDaysOfPreviousMonths(new Date()).filter((day) => !have.has(asAtDay(day))).reverse();
  if (missing.length === 0) {
    console.log("[as-at-ageing] Every recent month end already has a snapshot — nothing to do.");
    return;
  }
  const targets = missing.slice(0, Math.max(1, maxDates));
  console.log(`[as-at-ageing] ${missing.length} month end(s) missing; saving ${targets.map(asAtDay).join(", ")} now.`);

  await withConnection(loadConfigFromEnv(), async (pool) => {
    for (const day of targets) {
      const rows = await fetchAsAtAgeing(pool, day);
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      const res = await fetch(`${appUrl}/api/receivables/as-at-ageing`, { method: "POST", headers, body: JSON.stringify({ snapshotDate: asAtDay(day), rows }) });
      if (!res.ok) throw new Error(`As-at snapshot rejected for ${asAtDay(day)} (HTTP ${res.status}): ${await res.text()}`);
      console.log(`[as-at-ageing] ${asAtDay(day)}: ${rows.length} customer buckets, total ${total.toFixed(2)} — saved.`);
    }
  });
  const left = missing.length - targets.length;
  if (left > 0) console.log(`[as-at-ageing] ${left} older month end(s) will be saved on the next runs.`);
}
