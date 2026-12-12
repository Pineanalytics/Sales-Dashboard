// Incremental refresh of the day-level data feeds (lib/dataFeedScript.ts `incremental`): the workbook's script keeps the rows it already
// holds and asks only for the days from `?since=yyyy-mm-dd` to today, instead of its whole period.

const DAY_MS = 86_400_000;
/** How far back `since` may reach: a little over a year, the most an incremental sheet keeps. */
export const MAX_SINCE_DAYS = 400;

/** Today in Nairobi as a UTC midnight. */
function nairobiMidnight(now: Date): Date {
  const n = new Date(now.getTime() + 3 * 3_600_000);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
}

/** Reads ?since=: null when absent; an error when it is not a real day, is after today or is more than MAX_SINCE_DAYS back. */
export function parseSince(raw: string | null, now: Date = new Date()): { since: Date | null; error: string | null } {
  const text = (raw ?? "").trim();
  if (!text) return { since: null, error: null };
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) return { since: null, error: "since must be a date like 2026-12-01." };
  const today = nairobiMidnight(now);
  if (date.getTime() > today.getTime()) return { since: null, error: "since cannot be after today." };
  if (today.getTime() - date.getTime() > MAX_SINCE_DAYS * DAY_MS) return { since: null, error: `since can reach back at most ${MAX_SINCE_DAYS} days; do a full refresh instead.` };
  return { since: date, error: null };
}

/** The window an incremental pull covers: `since` up to and including today (end exclusive), with a label for the feed header. */
export function sinceWindow(since: Date, now: Date = new Date()): { value: string; start: Date; end: Date; label: string } {
  const today = nairobiMidnight(now);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { value: `since-${iso(since)}`, start: since, end: new Date(today.getTime() + DAY_MS), label: `Since ${iso(since)} (${iso(since)} to ${iso(today)})` };
}
