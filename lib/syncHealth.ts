import { prisma } from "./db";
import { SALES_RETURNS_BRANCH_LABELS } from "./salesReturnsControl";
import { SYNC_JOB_INFO, type SyncJobName } from "./syncJobs";
import { getScheduleStates } from "./syncSchedule";
import { getLatestSyncRequests, getSyncJobRuns, SYNC_REQUEST_LOST_AFTER_MS, type SyncJobRunView, type SyncRunRequestView } from "./syncRunRequests";

export interface SyncHealthRow {
  key: string;
  label: string;
  cadenceLabel: string;
  lastUpdated: Date | null;
  staleAfterHours: number;
  isStale: boolean;
  expectedBy: Date | null;
  manualOnly?: boolean;
  /** The worker job behind this row. Set for every row that offers "Refresh now" (POST /api/sync/run). */
  job?: SyncJobName;
  heavyWarning?: string;
  /** A manual refresh already queued or running, so the button reflects it after a page reload. */
  activeRefresh?: "PENDING" | "RUNNING";
  /** The worker's own record of its latest run. A failure shows even while the data is still inside its freshness window. */
  jobRun?: { lastOk: boolean | null; lastError: string | null; lastFinishedAt: Date | null };
  /** True when this job's scheduled runs are switched off on Admin > Data & sync. Its data is then expected to go stale; "Refresh now" still works. */
  scheduledRunsOff?: boolean;
  /** A job that has not completed a run since the run record was introduced: neither fresh nor stale yet. */
  awaitingFirstRun?: boolean;
  // Set only for rows with a manual "Trigger now" option (currently just
  // Sales & Returns branches) — the distributor code to queue against via
  // POST /api/sales-returns/trigger. See SalesReturnsTriggerRequest's schema
  // comment for why this has to be a queue rather than a direct call.
  triggerDistributor?: string;
  salesReturnsControl?: {
    desiredMode: string;
    status: string;
    requestedAt: Date | null;
    acknowledgedAt: Date | null;
    resultSummary: string | null;
  };
  extractionRun?: {
    serial: string;
    status: string;
    windowStart: Date;
    windowEnd: Date;
    completedAt: Date | null;
  };
  eablSalesExport?: {
    latestVpsTransactionDate: Date | null;
    latestAvailableReportDate: Date | null;
    lastDeliveredFile: string | null;
    deliveredLocation: string | null;
    lastError: string | null;
    nextScheduledRunAt: Date | null;
  };
  triggerEablSalesExport?: boolean;
  triggerUklSalesExport?: boolean;
  uklSalesExport?: {
    pendingCount: number;
    claimedCount: number;
    lastCompletedAt: Date | null;
    lastSummary: string | null;
  };
}

/** Surfaces whether each scheduled sync job is actually landing fresh data —
 *  built after SalesDashboard-SalesSync failed silently for 5 days (2026-07-16
 *  to 2026-07-21) while Task Scheduler kept reporting a task existed and every
 *  other part of the app looked fine. A missed run is otherwise invisible
 *  until someone notices stale numbers on a live page. Sales/PL use
 *  `updatedAt` (real upsert-on-conflict tables, bumped on every sync whether
 *  or not values changed); JP Adherence uses `createdAt` since that table is
 *  fully replaced (delete + insert) each run.
 *
 *  Active Outlets/Timestamps use `SyncWatermark.updatedAt` instead of either
 *  data table's own timestamp — since the incremental-sync redesign, a
 *  perfectly healthy hourly run can legitimately touch zero rows (e.g.
 *  overnight, when Pine has no new field-force activity), which would
 *  otherwise look identical to a missed/failed run under the old
 *  data-table-timestamp check. SyncWatermark is bumped on every *successful*
 *  run regardless of whether there was anything new to write, so it's the
 *  correct freshness signal now. PJP ownership adherence joins those
 *  ActiveOutlet owner fields to RepCall, so it shares their source freshness.
 *
 *  Sales & Returns gets one row PER BRANCH (Nairobi/Nyeri). Smart checks can
 *  legitimately find no changed day and skip all data writes, so freshness
 *  comes from a per-distributor SyncWatermark heartbeat updated only after
 *  reconciliation/repair verification succeeds. Existing data createdAt is
 *  retained as a fallback until each machine has completed its first smart
 *  run. A single combined timestamp would let one live branch mask another.
 *  SALES_RETURNS_BRANCH_LABELS (see lib/salesReturnsControl.ts) is just
 *  cosmetic — an unrecognized distributor code still shows up, just labeled
 *  by its raw code instead of a friendly name. */

/** The new run records are additive; if the schema push for them has not reached this database yet the
 *  panel must still render, just without "Refresh now" state. */
async function loadWorkerRunState(): Promise<{ requests: Map<string, SyncRunRequestView>; runs: Map<string, SyncJobRunView>; off: Set<string> }> {
  try {
    const [requests, runs] = await Promise.all([getLatestSyncRequests(), getSyncJobRuns()]);
    // The switch table is newer than the run records; if it cannot be read, every job is shown as on.
    const off = await getScheduleStates().then((states) => new Set([...states.entries()].filter(([, state]) => !state.enabled).map(([job]) => job))).catch(() => new Set<string>());
    return { requests, runs, off };
  } catch (error) {
    console.error("[sync-health] worker run records unavailable:", error instanceof Error ? error.message : error);
    return { requests: new Map(), runs: new Map(), off: new Set() };
  }
}

export async function getSyncHealth(): Promise<SyncHealthRow[]> {
  const [sales, stock, pl, receivables, activeOutletsWatermark, timestampsWatermark, upfieldWatermark, upfieldVisitsWatermark, order360Watermark, salesReturnsBranches, salesReturnsWatermarks, salesReturnsControls, eablExportStatuses, uklTriggerCounts, latestUklTrigger] = await Promise.all([
    prisma.salesRecord.aggregate({ _max: { updatedAt: true } }),
    prisma.stockSyncRun.findFirst({ orderBy: { completedAt: "desc" }, select: { completedAt: true } }),
    prisma.pLEntry.aggregate({ _max: { updatedAt: true } }),
    prisma.receivablesSyncRun.findFirst({ orderBy: { completedAt: "desc" }, select: { completedAt: true } }),
    prisma.syncWatermark.findUnique({ where: { bridge: "active-outlets" } }),
    prisma.syncWatermark.findUnique({ where: { bridge: "timestamps" } }),
    prisma.syncWatermark.findUnique({ where: { bridge: "upfield-timestamps" } }),
    prisma.syncWatermark.findUnique({ where: { bridge: "upfield-visits" } }),
    prisma.syncWatermark.findUnique({ where: { bridge: "order-360" } }),
    prisma.salesReturnLine.groupBy({ by: ["storageLocation"], _max: { createdAt: true } }),
    prisma.syncWatermark.findMany({ where: { bridge: { startsWith: "sales-returns:" } } }),
    prisma.salesReturnsControl.findMany(),
    prisma.eablSalesExportStatus.findMany(),
    prisma.uklSalesExportTriggerRequest.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.uklSalesExportTriggerRequest.findFirst({ where: { status: "COMPLETED" }, orderBy: { completedAt: "desc" }, select: { completedAt: true, resultSummary: true } }),
  ]);

  const { requests: latestRequests, runs: jobRuns, off: scheduleOff } = await loadWorkerRunState();

  /** Adds the worker job behind a row: the Refresh now button, its state, and the last run's outcome. */
  function withJob(base: SyncHealthRow, job: SyncJobName): SyncHealthRow {
    const request = latestRequests.get(job);
    const active = request && (request.status === "PENDING" || request.status === "RUNNING") && Date.now() - request.requestedAt.getTime() < SYNC_REQUEST_LOST_AFTER_MS ? request.status : undefined;
    const run = jobRuns.get(job);
    return {
      ...base,
      job,
      heavyWarning: SYNC_JOB_INFO[job].heavyWarning,
      activeRefresh: active,
      scheduledRunsOff: scheduleOff.has(job),
      jobRun: run ? { lastOk: run.lastOk, lastError: run.lastError, lastFinishedAt: run.lastFinishedAt } : undefined,
    };
  }

  /** A row for a worker job with no data table to read freshness from: the worker's own last success is the signal. */
  function jobRow(job: SyncJobName, cadenceLabel: string, staleAfterHours: number): SyncHealthRow {
    const run = jobRuns.get(job);
    const base = row(job, SYNC_JOB_INFO[job].label, cadenceLabel, run?.lastSuccessAt ?? null, staleAfterHours);
    // No success on record: a job that has run and failed is stale; one that has not run yet is just waiting.
    const neverSucceeded = !run?.lastSuccessAt;
    return withJob({ ...base, isStale: neverSucceeded ? run?.lastOk === false : base.isStale, awaitingFirstRun: neverSucceeded && !run }, job);
  }

  function row(
    key: string,
    label: string,
    cadenceLabel: string,
    lastUpdated: Date | null,
    staleAfterHours: number,
    triggerDistributor?: string
  ): SyncHealthRow {
    const isStale = !lastUpdated || Date.now() - lastUpdated.getTime() > staleAfterHours * 3600_000;
    const expectedBy = lastUpdated ? new Date(lastUpdated.getTime() + staleAfterHours * 3600_000) : null;
    return { key, label, cadenceLabel, lastUpdated, staleAfterHours, isStale, expectedBy, triggerDistributor };
  }

  const salesReturnsByDistributor = new Map(
    salesReturnsBranches.map((branch) => [branch.storageLocation, branch._max.createdAt] as const)
  );
  const salesReturnsHeartbeatByDistributor = new Map(
    salesReturnsWatermarks.map((watermark) => [watermark.bridge.slice("sales-returns:".length), watermark.updatedAt] as const)
  );
  const salesReturnsControlByDistributor = new Map(salesReturnsControls.map((control) => [control.distributor, control] as const));
  const salesReturnsDistributors = [
    ...Object.keys(SALES_RETURNS_BRANCH_LABELS),
    ...salesReturnsBranches
      .map((branch) => branch.storageLocation)
      .filter((distributor) => !(distributor in SALES_RETURNS_BRANCH_LABELS)),
    ...salesReturnsWatermarks
      .map((watermark) => watermark.bridge.slice("sales-returns:".length))
      .filter((distributor) => !(distributor in SALES_RETURNS_BRANCH_LABELS)),
  ];
  const uniqueSalesReturnsDistributors = Array.from(new Set(salesReturnsDistributors));
  const latestExtractions = await Promise.all(
    uniqueSalesReturnsDistributors.map((distributor) =>
      prisma.salesReturnsExtractionRun.findFirst({ where: { distributor }, orderBy: { startedAt: "desc" } })
    )
  );
  const latestExtractionByDistributor = new Map(
    latestExtractions.filter((run) => run !== null).map((run) => [run.distributor, run] as const)
  );
  const salesReturnsRows = uniqueSalesReturnsDistributors
    .map((distributor) => {
      const control = salesReturnsControlByDistributor.get(distributor);
      const extraction = latestExtractionByDistributor.get(distributor);
      return {
        ...row(
        `salesReturns:${distributor}`,
        `Sales & Returns (${SALES_RETURNS_BRANCH_LABELS[distributor] ?? distributor})`,
        control?.desiredMode === "CATCHUP" ? "Every 5 minutes · yesterday + today" : "Every 5 minutes · Smart repair",
        salesReturnsHeartbeatByDistributor.get(distributor) ?? salesReturnsByDistributor.get(distributor) ?? null,
        20 / 60,
        distributor
        ),
        salesReturnsControl: control
          ? {
              desiredMode: control.desiredMode,
              status: control.status,
              requestedAt: control.requestedAt,
              acknowledgedAt: control.acknowledgedAt,
              resultSummary: control.resultSummary,
            }
          : undefined,
        extractionRun: extraction
          ? {
              serial: extraction.extractionSerial,
              status: extraction.status,
              windowStart: extraction.windowStart,
              windowEnd: extraction.windowEnd,
              completedAt: extraction.completedAt,
            }
          : undefined,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  const eabl = eablExportStatuses.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null;
  const eablRow: SyncHealthRow = {
    ...row("eablSalesExport", "EABL Sales Export Download", "Every 5 minutes · yesterday + today", eabl?.lastSuccessfulDownloadAt ?? null, 20 / 60),
    triggerEablSalesExport: true,
    eablSalesExport: eabl ? {
      latestVpsTransactionDate: eabl.latestVpsTransactionDate,
      latestAvailableReportDate: eabl.latestAvailableReportDate,
      lastDeliveredFile: eabl.lastDeliveredFile,
      deliveredLocation: eabl.deliveredLocation,
      lastError: eabl.lastError,
      nextScheduledRunAt: eabl.nextScheduledRunAt,
    } : undefined,
  };
  const uklCountByStatus = new Map(uklTriggerCounts.map((count) => [count.status, count._count._all] as const));
  const uklRow: SyncHealthRow = {
    key: "uklSalesExport",
    label: "Sales & Returns Export (Server PC)",
    cadenceLabel: "Manual selected month · one file per hour",
    lastUpdated: latestUklTrigger?.completedAt ?? null,
    staleAfterHours: 0,
    isStale: false,
    expectedBy: null,
    manualOnly: true,
    triggerUklSalesExport: true,
    uklSalesExport: {
      pendingCount: uklCountByStatus.get("PENDING") ?? 0,
      claimedCount: uklCountByStatus.get("CLAIMED") ?? 0,
      lastCompletedAt: latestUklTrigger?.completedAt ?? null,
      lastSummary: latestUklTrigger?.resultSummary ?? null,
    },
  };

  return [
    withJob(row("sales", "Sales (SAP)", "Every 30 minutes", sales._max.updatedAt, 90 / 60), "sales"),
    withJob(row("stock", "Stock (SAP direct, parallel)", "Every 30 minutes", stock?.completedAt ?? null, 2), "stock"),
    withJob(row("pl", "P&L (SAP)", "Every 30 minutes", pl._max.updatedAt, 18), "pl"),
    withJob(row("receivables", "Receivables (SAP)", "Every 30 minutes", receivables?.completedAt ?? null, 90 / 60), "receivables"),
    jobRow("sfa-sales", "Every 30 minutes (current + previous month)", 90 / 60),
    jobRow("purchases", "Every 30 minutes (current + previous month)", 90 / 60),
    jobRow("performance", "Every 30 minutes (from the stored invoice lines)", 90 / 60),
    withJob(row("activeOutlets", "Active Outlets (Pine)", "Hourly (incremental; full resync ~daily)", activeOutletsWatermark?.updatedAt ?? null, 3), "active-outlets"),
    withJob(row("timestamps", "Timestamps (Pine)", "Every 5 minutes (rolling 2-day window)", timestampsWatermark?.updatedAt ?? null, 20 / 60), "timestamps"),
    jobRow("coverage", "Every 30 minutes (current month)", 90 / 60),
    jobRow("mars-kpis", "Every 30 minutes (full resync ~daily)", 90 / 60),
    jobRow("eabl", "Every minute", 20 / 60),
    jobRow("eabl-customers", "Every 6 hours", 8),
    jobRow("sap-reps", "Every 30 minutes (SAP salesperson list)", 90 / 60),
    jobRow("pine-reps", "Every 30 minutes (Pine user list)", 90 / 60),
    jobRow("rep-directory", "Every 30 minutes (from stored sales rows)", 90 / 60),
    jobRow("sap-items", "Every 30 minutes (SAP item master, for the Product Master feed)", 90 / 60),
    jobRow("sales-lines", "Every 30 minutes (changed days); current + previous month in full after 21:30 Africa/Nairobi", 90 / 60),
    jobRow("customer-outlets", "Daily at 22:15 Africa/Nairobi (current + previous month)", 30),
    jobRow("sales-collections", "Every 2 hours (current + previous month, plus older invoices paid lately)", 5),
    jobRow("sfa-orders", "Every 30 minutes (last 45 days: Pine, EABL DMS, DataEdge, Centegy)", 90 / 60),
    jobRow("mars-pine-sales", "Daily at 23:00 Africa/Nairobi (current + previous month)", 30),
    jobRow("data-check", "Daily at 22:00 Africa/Nairobi (Product Master against SAP, and missed sales)", 30),
    row("upfieldTimestamps", "Timestamp & Coverage (Upfield DataEdge)", "Every 5 minutes", upfieldWatermark?.updatedAt ?? null, 20 / 60),
    // 4 fixed times/day (10:00/12:00/17:00/20:00 Africa/Nairobi); the
    // overnight 20:00->10:00 gap is ~14h, so the threshold allows a 1h buffer
    // past that longest expected gap rather than the tighter between-run gaps.
    row("upfieldVisits", "Outlet Visits (Upfield DataEdge)", "4x daily (10:00/12:00/17:00/20:00)", upfieldVisitsWatermark?.updatedAt ?? null, 15),
    row("jpAdherence", "PJP Ownership Adherence (Pine)", "Active Outlets hourly + Timestamps every 5 minutes", activeOutletsWatermark?.updatedAt ?? null, 3),
    // Runs once/day via Windows Task Scheduler (scripts/order-360-sync.ps1,
    // 18:30 Africa/Nairobi) on a machine outside the VPS/Docker deploy
    // pipeline — see docs/automation-registry.md. 30h allows the daily
    // cadence plus a buffer for a late-running task before flagging stale;
    // this is the only place that reads the SyncWatermark row run.ts already
    // writes to, so it was previously invisible on this page entirely.
    withJob(row("order360", "Order 360 (Pine)", "Daily at 18:30 Africa/Nairobi", order360Watermark?.updatedAt ?? null, 30), "order-360"),
    ...salesReturnsRows,
    uklRow,
    eablRow,
  ];
}
