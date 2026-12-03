// Standalone CLI entry for the as-at ageing snapshots: `npm run receivables:backfill-as-at` saves every missing
// month end of the last twelve months, one after another (about 35 s of read-only SAP scanning each). The routine
// receivables sync only saves two per run, so this is for an on-demand catch-up. Safe to re-run: dates that already
// have a snapshot are skipped. It then adds the post-dated cheques to any stored month end that lacks them (a few
// seconds a date).
process.loadEnvFile();

import { backfillMissingAsAtAgeing, backfillMissingAsAtCheques } from "./asAtAgeing";

backfillMissingAsAtAgeing({ maxDates: 12 })
  .then(() => backfillMissingAsAtCheques())
  .catch((error) => {
  console.error("[as-at-ageing] FAILED:", error);
  process.exitCode = 1;
});
