// Global Ageing "As at": the debt as it stood at the end of a past month, per customer and invoice-month bucket.
//
// The open-item mirror (ReceivableOpenItem) only knows today, so its period filter answers "which invoices dated in
// that period are STILL unpaid today", not "what was owed then". The as-at view is rebuilt from SAP's payment
// reconciliation history instead (scripts/db-bridge/receivables/asAtAgeing.ts) and stored one row per customer and
// bucket in ReceivableAgeingAsAt. No imports, so the bridge scripts can share it with the app.

/** Bucket numbers as stored: -1 = dated after the snapshot date, 0 = the snapshot's own month, 1..12 = that many
 *  months before, 13 = more than 12 months before. They mirror Global Ageing's Future / Current month / 1-12 months
 *  ago / Over 12 columns. Bucket 14 is not an ageing bucket: it holds the customer's post-dated cheques held at the
 *  snapshot date (received by then, due after it, not yet deposited), which add to Total Debts but not to Balance Due. */
export const AS_AT_FUTURE = -1;
export const AS_AT_MONTHS_BACK = 12;
export const AS_AT_OVER_12 = AS_AT_MONTHS_BACK + 1;
export const AS_AT_CHEQUES = AS_AT_OVER_12 + 1;

/** The stored bucket for a month difference (snapshot month minus document month), by the same rule as
 *  Global Ageing's assignToBucket. */
export function asAtBucketIndex(monthsBetween: number): number {
  if (monthsBetween < 0) return AS_AT_FUTURE;
  if (monthsBetween <= AS_AT_MONTHS_BACK) return monthsBetween;
  return AS_AT_OVER_12;
}

export function isAsAtBucket(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= AS_AT_FUTURE && value <= AS_AT_CHEQUES;
}

/** The last day of each of the `count` months before the month `now` falls in, oldest first
 *  (on 3 Dec 2026 with 12: 31 Dec 2025 ... 30 Nov 2026). */
export function lastDaysOfPreviousMonths(now: Date, count = 12): Date[] {
  const days: Date[] = [];
  for (let back = count; back >= 1; back -= 1) days.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back + 1, 0)));
  return days;
}

/** yyyy-MM-dd */
export function asAtDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
