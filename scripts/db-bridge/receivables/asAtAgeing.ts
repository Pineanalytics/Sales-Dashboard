// Rebuilds the debt as it stood at past month ends, per customer and invoice-month bucket, for Global Ageing's
// "As at" view. Read-only on SAP: it replays the payment reconciliation history (OITR/ITR1) against every customer
// ledger line exactly as historicalAgeing.ts does (same cutoff on OITR.CreateDate, same sign rule), but groups the
// result by customer and by the invoice month instead of by due date. One date is about 35 s of SAP scanning, so
// the routine receivables sync only catches up a couple of missing month ends per run (it never holds the worker
// for long); `npm run receivables:backfill-as-at` fills every missing month end in one go.
import sql from "mssql";
import { loadConfigFromEnv, withConnection } from "../sql";
import { AS_AT_CHEQUES, asAtDay, isAsAtBucket, lastDaysOfPreviousMonths } from "../../../lib/globalAgeingAsAt";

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

/** The post-dated cheques each customer held at the end of `asOf`'s day, one AS_AT_CHEQUES row per customer. Same definition as
 *  the live "PDQ Cheques" (query.ts: incoming-payment cheque lines, not cancelled, due after the date, not in a deposit), replayed:
 *   - received by then: ORCT.CreateDate. (ORCT.DocDate is NOT the received date: for a post-dated cheque SAP sets it to the
 *     cheque's due date, so it lies in the future.)
 *   - not cancelled by then: Canceled = 'N', or cancelled after the date. ORCT.CancelDate just repeats DocDate, so the real
 *     cancellation time is ORCT.UpdateDate.
 *   - not deposited by then: no live deposit (DPS1.DepCancel = 'N') dated on or before the date. A deposit cancelled later is
 *     treated as never made, the same as live; that is the one approximation.
 *  Checked against SAP on 3 Dec 2026: replayed as at that day it gives the live 224 cheques / KES 34,774,574 exactly. */
export async function fetchAsAtCheques(pool: sql.ConnectionPool, asOf: Date): Promise<AsAtRow[]> {
  const endOfDay = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate(), 23, 59, 59));
  const result = await pool.request().input("asOf", sql.DateTime, endOfDay).query(`
    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
    SELECT P.CardCode, SUM(C.CheckSum) AS Amount
    FROM RCT1 C
    INNER JOIN ORCT P ON P.DocEntry = C.DocNum
    INNER JOIN OCRD O ON O.CardCode = P.CardCode AND O.CardType = 'C'
    LEFT JOIN (
      SELECT DISTINCT S.CheckKey FROM DPS1 S INNER JOIN ODPS H ON H.DeposId = S.DepositId
      WHERE S.DepCancel = 'N' AND H.DeposDate <= @asOf
    ) D ON D.CheckKey = C.CheckAbs
    WHERE (P.Canceled = 'N' OR (P.Canceled = 'Y' AND P.UpdateDate > @asOf))
      AND P.CreateDate <= @asOf AND C.DueDate > @asOf AND D.CheckKey IS NULL AND ABS(C.CheckSum) > 0.005
    GROUP BY P.CardCode
  `);
  return result.recordset
    .map((row) => ({ customerCode: String(row.CardCode).trim(), bucket: AS_AT_CHEQUES, amount: Number(row.Amount) }))
    .filter((row) => Number.isFinite(row.amount) && Math.abs(row.amount) > 0.005);
}

interface SnapshotStatus {
  snapshotDates: string[];
  /** Snapshot dates that already have their post-dated cheques (absent in an older API). */
  chequeDates?: string[];
}

async function listStored(appUrl: string, headers: Record<string, string>): Promise<SnapshotStatus> {
  const statusRes = await fetch(`${appUrl}/api/receivables/as-at-ageing`, { headers });
  if (!statusRes.ok) throw new Error(`Failed to list the stored as-at snapshots (HTTP ${statusRes.status}): ${await statusRes.text()}`);
  return (await statusRes.json()) as SnapshotStatus;
}

function bridgeConfig() {
  const apiKey = process.env.UPLOAD_API_KEY;
  if (!apiKey) throw new Error("Missing UPLOAD_API_KEY — configure the same value as the dashboard API.");
  const appUrl = process.env.PL_BRIDGE_APP_URL || DEFAULT_APP_URL;
  return { appUrl, headers: { "Content-Type": "application/json", "x-upload-api-key": apiKey } };
}

/** Saves the month ends that have no snapshot yet (ageing and cheques together), most recent first, at most `maxDates` of them. */
export async function backfillMissingAsAtAgeing({ maxDates = 2 }: { maxDates?: number } = {}): Promise<void> {
  const { appUrl, headers } = bridgeConfig();
  const have = new Set((await listStored(appUrl, headers)).snapshotDates);

  const missing = lastDaysOfPreviousMonths(new Date()).filter((day) => !have.has(asAtDay(day))).reverse();
  if (missing.length === 0) {
    console.log("[as-at-ageing] Every recent month end already has a snapshot — nothing to do.");
    return;
  }
  const targets = missing.slice(0, Math.max(1, maxDates));
  console.log(`[as-at-ageing] ${missing.length} month end(s) missing; saving ${targets.map(asAtDay).join(", ")} now.`);

  await withConnection(loadConfigFromEnv(), async (pool) => {
    for (const day of targets) {
      const ageing = await fetchAsAtAgeing(pool, day);
      const cheques = await fetchAsAtCheques(pool, day);
      const rows = [...ageing, ...cheques];
      const total = ageing.reduce((sum, row) => sum + row.amount, 0);
      const chequeTotal = cheques.reduce((sum, row) => sum + row.amount, 0);
      const res = await fetch(`${appUrl}/api/receivables/as-at-ageing`, { method: "POST", headers, body: JSON.stringify({ snapshotDate: asAtDay(day), rows }) });
      if (!res.ok) throw new Error(`As-at snapshot rejected for ${asAtDay(day)} (HTTP ${res.status}): ${await res.text()}`);
      console.log(`[as-at-ageing] ${asAtDay(day)}: ${ageing.length} customer buckets, total ${total.toFixed(2)}; ${cheques.length} customers with cheques, ${chequeTotal.toFixed(2)} — saved.`);
    }
  });
  const left = missing.length - targets.length;
  if (left > 0) console.log(`[as-at-ageing] ${left} older month end(s) will be saved on the next runs.`);
}

/** Adds the post-dated cheques to month-end snapshots that were saved without them, leaving their ageing rows alone. Cheques are
 *  cheap to read (a few seconds a date), so every such date is done in one call. */
export async function backfillMissingAsAtCheques(): Promise<void> {
  const { appUrl, headers } = bridgeConfig();
  const status = await listStored(appUrl, headers);
  const withCheques = new Set(status.chequeDates ?? []);
  const targets = status.snapshotDates.filter((day) => !withCheques.has(day));
  if (targets.length === 0) {
    console.log("[as-at-cheques] Every stored month end already has its cheques — nothing to do.");
    return;
  }
  console.log(`[as-at-cheques] Adding cheques to ${targets.length} month end(s): ${targets.join(", ")}.`);
  await withConnection(loadConfigFromEnv(), async (pool) => {
    for (const day of targets) {
      const cheques = await fetchAsAtCheques(pool, new Date(`${day}T00:00:00.000Z`));
      const total = cheques.reduce((sum, row) => sum + row.amount, 0);
      const res = await fetch(`${appUrl}/api/receivables/as-at-ageing`, { method: "POST", headers, body: JSON.stringify({ snapshotDate: day, mode: "cheques", rows: cheques }) });
      if (!res.ok) throw new Error(`As-at cheques rejected for ${day} (HTTP ${res.status}): ${await res.text()}`);
      console.log(`[as-at-cheques] ${day}: ${cheques.length} customers with cheques, total ${total.toFixed(2)} — saved.`);
    }
  });
}
