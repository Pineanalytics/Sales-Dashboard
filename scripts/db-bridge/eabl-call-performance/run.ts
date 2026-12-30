// EABL Call Performance bridge. This is deliberately separate from the Pine
// MySQL timestamp worker: it reads the supplied Power Query's SQL Server
// source and preserves its call-level sales/time semantics.
//
// Every run compares each stored day with the source and loads the days that differ (days.ts), one request per day, so a report uploaded late
// or again is picked up whenever it arrives. A day the source no longer holds is left as it was. EABL_CALL_DRY_RUN=1 lists the days only.
process.loadEnvFile();

import sql from "mssql";
import { daysToLoad, keptFrom, type DayTotals } from "./days";

const APP_URL = process.env.EABL_CALL_APP_URL ?? "https://pinefrostdb.com";
const BRIDGE = "eabl-call-performance";

interface SourceCall {
  sourceCallKey: string; callDate: Date; salesman: string; agent: string | null; customerCode: string | null; customerName: string;
  customerType: string | null; segment: string | null; timeIn: Date | null; timeOut: Date | null; durationMinutes: number | null;
  firstCallOfDay: Date | null; lastCallOfDay: Date | null; callsInDay: number; productiveCallsInDay: number; dayStrikeRatePct: number | null;
  cashSales: number; creditSales: number; discounts: number; netSales: number; isProductive: boolean;
}

function required(name: string) { const value = process.env[name]; if (!value) throw new Error(`Missing ${name}. Configure the EABL SQL Server read-only connection.`); return value; }
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${APP_URL}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", "x-upload-api-key": required("UPLOAD_API_KEY") }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

async function main() {
  const now = new Date();
  const from = keptFrom(now);
  const pool = await new sql.ConnectionPool({ server: required("EABL_CALL_SQL_SERVER"), port: Number(process.env.EABL_CALL_SQL_PORT ?? 1433), database: required("EABL_CALL_SQL_DATABASE"), user: required("EABL_CALL_SQL_USER"), password: required("EABL_CALL_SQL_PASSWORD"), connectionTimeout: 30_000, requestTimeout: 10 * 60_000, options: { encrypt: (process.env.EABL_CALL_SQL_ENCRYPT ?? "false") === "true", trustServerCertificate: (process.env.EABL_CALL_SQL_TRUST_SERVER_CERT ?? "true") === "true" } }).connect();
  try {
    const [source, saved] = await Promise.all([
      pool.request().input("from", sql.VarChar, from).input("end", sql.DateTime2, now).query<DayTotals>(`
        SELECT CONVERT(varchar(10), c.CallDate, 23) AS day, COUNT(*) AS calls, CAST(SUM(CAST(c.Id AS bigint)) AS float) AS ids, CAST(SUM(ISNULL(c.NetSales, 0)) AS float) AS netSales
        FROM PinefrostAnalytics.Transactions.DSR_Calls c INNER JOIN PinefrostAnalytics.Transactions.DSR_SalesmanDay d ON d.Id = c.SalesmanDayId
        WHERE c.CallDate >= @from AND c.CallDate < @end
        GROUP BY CONVERT(varchar(10), c.CallDate, 23)
      `),
      request<{ days: DayTotals[] }>(`/api/eabl-call-performance/upload?from=${from}`),
    ]);
    const days = daysToLoad(source.recordset, saved.days);
    if (process.env.EABL_CALL_DRY_RUN === "1") {
      console.log(`[eabl-call-performance] Dry run: ${days.length} of ${source.recordset.length} days since ${from} would be loaded: ${days.join(", ") || "none"}.`);
      return;
    }
    let loaded = 0;
    // One day that will not load must not hold up the others.
    const failed: string[] = [];
    for (const day of days) {
      try { loaded += await loadDay(pool, day, from); } catch (error) { failed.push(`${day}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (failed.length > 0) throw new Error(`${failed.length} of ${days.length} days did not load. ${failed.join(" | ")}`);
    await request("/api/active-outlets/sync-state", { bridge: BRIDGE, lastIncrementalAt: now.toISOString() });
    console.log(`[eabl-call-performance] ${source.recordset.length} days compared since ${from}, ${days.length} loaded${days.length ? ` (${days.join(", ")}: ${loaded} calls)` : ""}.`);
  } finally { await pool.close(); }
}

/** Replaces one day with the source's calls. */
async function loadDay(pool: sql.ConnectionPool, day: string, retainFrom: string): Promise<number> {
  const result = await pool.request().input("day", sql.VarChar, day).query<SourceCall>(`
    SELECT CONCAT('eabl:', CONVERT(varchar(100), c.Id)) AS sourceCallKey,
      c.CallDate AS callDate, d.Salesman AS salesman, d.Agent AS agent, c.CustomerCode AS customerCode,
      COALESCE(NULLIF(LTRIM(RTRIM(c.CustomerName)), ''), (SELECT MAX(m.CustomerName) FROM PinefrostAnalytics.MasterData.Customers m WHERE m.DMSCustomerCode = c.CustomerCode), c.CustomerCode, 'Unknown customer') AS customerName, c.CustType AS customerType, c.Segment AS segment,
      c.TimeIn AS timeIn, c.TimeOut AS timeOut, DATEDIFF(minute, c.TimeIn, c.TimeOut) AS durationMinutes,
      MIN(c.TimeIn) OVER (PARTITION BY c.SalesmanDayId) AS firstCallOfDay, MAX(c.TimeOut) OVER (PARTITION BY c.SalesmanDayId) AS lastCallOfDay,
      COUNT(*) OVER (PARTITION BY c.SalesmanDayId) AS callsInDay, SUM(CASE WHEN c.NetSales > 0 THEN 1 ELSE 0 END) OVER (PARTITION BY c.SalesmanDayId) AS productiveCallsInDay,
      CAST(100.0 * SUM(CASE WHEN c.NetSales > 0 THEN 1 ELSE 0 END) OVER (PARTITION BY c.SalesmanDayId) / NULLIF(COUNT(*) OVER (PARTITION BY c.SalesmanDayId), 0) AS decimal(10,1)) AS dayStrikeRatePct,
      COALESCE(c.CashSales, 0) AS cashSales, COALESCE(c.CreditSales, 0) AS creditSales, COALESCE(c.Discounts, 0) AS discounts, COALESCE(c.NetSales, 0) AS netSales, CAST(CASE WHEN c.NetSales > 0 THEN 1 ELSE 0 END AS bit) AS isProductive
    FROM PinefrostAnalytics.Transactions.DSR_Calls c INNER JOIN PinefrostAnalytics.Transactions.DSR_SalesmanDay d ON d.Id = c.SalesmanDayId
    WHERE c.CallDate >= @day AND c.CallDate < DATEADD(day, 1, CONVERT(date, @day)) ORDER BY d.Salesman, c.TimeIn`);
  const rows = result.recordset.map((row) => ({ ...row, callDate: row.callDate.toISOString(), timeIn: row.timeIn?.toISOString() ?? null, timeOut: row.timeOut?.toISOString() ?? null, firstCallOfDay: row.firstCallOfDay?.toISOString() ?? null, lastCallOfDay: row.lastCallOfDay?.toISOString() ?? null, isProductive: Boolean(row.isProductive) }));
  // The report was taken down between the two reads: leave the day as it was.
  if (rows.length === 0) return 0;
  await request("/api/eabl-call-performance/upload", { calls: rows, day, retainFrom: `${retainFrom}T00:00:00.000Z` });
  return rows.length;
}

main().catch((error) => { console.error("[eabl-call-performance] FAILED:", error); process.exitCode = 1; });
