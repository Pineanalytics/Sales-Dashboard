// The rep outlet universe and the call-level raw data behind the Coverage & Productivity tracker that a workbook builds from the three
// rep feeds (rep-universe, rep-calls, rep-days on /api/feeds). Pure: the periods, the universe allocation, the outlet status and the
// CSV rows, so all of it is testable without a database. lib/repUniverse/load.ts reads the systems.
//
// A rep's universe is the outlets they worked in the universe window (by default the three full months before this one): every outlet
// a rep called on (Pine, EABL DMS) or sold to (Upfield DataEdge, Unilever Leverage, which record only sales). An outlet is allocated once
// per system, principal and sales profile (Primary or Secondary Sales), to the rep who served it most, so outlets add up across reps and
// Team Leaders without double counting; an outlet two principals, or both profiles of one principal, sell is in each of their universes. Outlets that bought in the three months before the window and were
// not worked in it form the win-back pool, allocated to the rep of the last sale.
import { csvCell } from "@/lib/outletUniverse/frequencyExport";
import type { CallSource } from "@/lib/callAnalysis/types";
import { LATE_START_AFTER_MINUTES } from "@/lib/callAnalysis/aggregate";
import { isKenyaWorkingDay } from "@/lib/kenyaBusinessCalendar";
import { COVERAGE_PERIODS, REP_ACTIVITY_PERIODS as ACTIVITY_PERIODS, REP_UNIVERSE_PERIODS as UNIVERSE_PERIODS } from "@/lib/dataFeedScript";

const DAY_MS = 86_400_000;

export const REP_SYSTEM_LABELS: Record<CallSource, string> = {
  pine: "Pine SalesEdge",
  eabl: "EABL DMS",
  upfield: "Upfield DataEdge",
  unilever: "Unilever Leverage",
};

/** Outlet status by days since the outlet last bought the principal (from any rep). */
export const ACTIVE_WITHIN_DAYS = 30;
export const DORMANT_WITHIN_DAYS = 90;
/** How far back purchases are read: the last purchase, the status, and the gap a win-back is measured on. */
export const PURCHASE_LOOKBACK_DAYS = 180;
/** A rep counts as active when they made a call this recently (and, in Pine, are active on the roster). */
export const REP_ACTIVE_WITHIN_DAYS = 30;

export type OutletStatus = "Active" | "Dormant" | "Lapsed" | "Not bought in 180 days";

export function outletStatus(daysSincePurchase: number | null): OutletStatus {
  if (daysSincePurchase === null || daysSincePurchase > PURCHASE_LOOKBACK_DAYS) return "Not bought in 180 days";
  if (daysSincePurchase <= ACTIVE_WITHIN_DAYS) return "Active";
  if (daysSincePurchase <= DORMANT_WITHIN_DAYS) return "Dormant";
  return "Lapsed";
}

/** A productive call is a win-back when the outlet had not bought the principal for more than ACTIVE_WITHIN_DAYS (or not at all in the
 *  look-back): it was dormant, lapsed or never bought, and now buys again. */
export function isWinBack(productive: boolean, daysSincePreviousPurchase: number | null): boolean {
  return productive && (daysSincePreviousPurchase === null || daysSincePreviousPurchase > ACTIVE_WITHIN_DAYS);
}

// ---- periods (Nairobi calendar days) ----

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utcDay = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** Today in Nairobi as a UTC midnight, the shape every call table's day takes. */
export function nairobiToday(now: Date = new Date()): Date {
  const local = new Date(now.getTime() + 3 * 3_600_000);
  return utcDay(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
}

export interface FeedPeriod {
  value: string;
  /** First day included and first day not included (UTC midnights). */
  start: Date;
  end: Date;
  label: string;
}

function labelled(value: string, label: string, start: Date, end: Date): FeedPeriod {
  return { value, start, end, label: `${label} (${iso(start)} to ${iso(new Date(end.getTime() - DAY_MS))})` };
}

/** The universe window. "last3m" stays the same all month, so targets set from it do not move; "last90" rolls daily and ends yesterday. */
export function resolveUniversePeriod(value: string | null | undefined, now: Date = new Date()): FeedPeriod {
  const today = nairobiToday(now);
  if (value === "last90") return labelled("last90", UNIVERSE_PERIODS[1].label, new Date(today.getTime() - 90 * DAY_MS), today);
  const monthStart = utcDay(today.getUTCFullYear(), today.getUTCMonth(), 1);
  return labelled("last3m", UNIVERSE_PERIODS[0].label, utcDay(today.getUTCFullYear(), today.getUTCMonth() - 3, 1), monthStart);
}

/** The days the call and rep-day feeds cover, up to and including today. */
export function resolveActivityPeriod(value: string | null | undefined, now: Date = new Date()): FeedPeriod {
  const today = nairobiToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const label = (v: string) => ACTIVITY_PERIODS.find((p) => p.value === v)!.label;
  switch (value) {
    case "week": {
      const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);
      return labelled("week", label("week"), monday, tomorrow);
    }
    case "lastmonth":
      return labelled("lastmonth", label("lastmonth"), utcDay(y, m - 1, 1), utcDay(y, m, 1));
    case "last30":
      return labelled("last30", label("last30"), new Date(today.getTime() - 29 * DAY_MS), tomorrow);
    case "last90":
      return labelled("last90", label("last90"), new Date(today.getTime() - 89 * DAY_MS), tomorrow);
    default:
      return labelled("month", label("month"), utcDay(y, m, 1), tomorrow);
  }
}

/** Monday of the day's week (yyyy-mm-dd). */
export function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return iso(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

// ---- the universe ----

/** One rep's dealings with one outlet over the purchase look-back, as load.ts reads them (window figures count the universe window only). */
export interface RepOutletPair {
  source: CallSource;
  repKey: string;
  repCode: string;
  repName: string;
  /** The principal brand ("Mars", "EABL", "Unilever"). */
  principal: string;
  role: string;
  teamLeader: string;
  /** Roster-active (Pine); always true where a system has no roster status. */
  rosterActive: boolean;
  outletId: string;
  outletName: string | null;
  visits: number;
  productiveVisits: number;
  weeksVisited: number;
  value: number;
  lines: number;
  firstVisit: string | null;
  lastVisit: string | null;
  /** ISO weekday (1 = Monday) the rep most often worked the outlet in the window. */
  usualDay: number | null;
  /** The rep's last call at the outlet up to today (any kind), last sale, and last sale before the window. */
  lastCall: string | null;
  lastPurchase: string | null;
  lastPurchaseBeforeWindow: string | null;
  /** Why the rep is under this principal (Pine): 1 roster (or a single-principal system), 2 Team Leader assignment, 3 sold it on a visit. */
  basisRank: number;
}

/** The Principal Basis column: why a Pine rep's visits count for the principal. */
export function principalBasis(source: CallSource, rank: number): string {
  if (source !== "pine") return "System principal";
  return rank === 2 ? "Team Leader assignment" : rank === 3 ? "Sold on the visit" : "Roster principal";
}

export interface OutletInfo {
  outletName: string | null;
  shopId: string | null;
  channel: string | null;
  segment: string | null;
  region: string | null;
  territory: string | null;
  route: string | null;
  latitude: number | null;
  longitude: number | null;
}

export type UniverseType = "Core" | "Win-back pool";

export interface UniverseRow {
  key: string;
  pair: RepOutletPair;
  info: OutletInfo | null;
  allocated: boolean;
  allocatedTo: RepOutletPair;
  repsServing: number;
  type: UniverseType;
  lastPurchase: string | null;
  daysSincePurchase: number | null;
  status: OutletStatus;
  repLastActive: string | null;
  repActive: boolean;
}

export type SalesRole = "Primary Sales" | "Secondary Sales";

/** Primary Sales (Pinefrost's own direct reps) or Secondary Sales (distributor reps), whatever spelling a system or the roster uses. The
 *  two are separate sales profiles: each has its own universe, allocation and win-backs. */
export function salesRole(value: string | null | undefined): SalesRole {
  return /secondary/i.test(value ?? "") ? "Secondary Sales" : "Primary Sales";
}

/** An outlet in one system, for one principal and one sales profile: the unit the universe allocates ("pine|mars|secondary|O1"). */
export const universeKey = (source: string, principal: string, role: string, outletId: string) =>
  `${source}|${principal.toLowerCase()}|${salesRole(role) === "Secondary Sales" ? "secondary" : "primary"}|${outletId}`;

const ISO_DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);

/** The rep the outlet is allocated to: an active rep first, then the most visits, sales calls, latest visit; the rep key breaks a tie so
 *  the choice never changes between refreshes. */
function compareForAllocation(active: (repKey: string) => boolean) {
  return (a: RepOutletPair, b: RepOutletPair) =>
    Number(active(b.repKey)) - Number(active(a.repKey)) ||
    b.visits - a.visits ||
    b.productiveVisits - a.productiveVisits ||
    (b.lastVisit ?? "").localeCompare(a.lastVisit ?? "") ||
    a.repKey.localeCompare(b.repKey);
}

export function buildUniverse(pairs: RepOutletPair[], outlets: Map<string, OutletInfo>, today: Date): UniverseRow[] {
  const todayIso = iso(today);
  const lastActive = new Map<string, string>();
  const rosterActive = new Map<string, boolean>();
  for (const p of pairs) {
    const seen = later(p.lastCall, p.lastPurchase);
    if (seen) lastActive.set(p.repKey, later(lastActive.get(p.repKey) ?? null, seen)!);
    rosterActive.set(p.repKey, (rosterActive.get(p.repKey) ?? true) && p.rosterActive);
  }
  const isActive = (repKey: string) => {
    const seen = lastActive.get(repKey);
    return (rosterActive.get(repKey) ?? true) && seen !== undefined && daysBetween(seen, todayIso) <= REP_ACTIVE_WITHIN_DAYS;
  };

  const groups = new Map<string, RepOutletPair[]>();
  for (const p of pairs) {
    const key = universeKey(p.source, p.principal, p.role, p.outletId);
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }

  const rows: UniverseRow[] = [];
  const order = compareForAllocation(isActive);
  for (const [key, list] of groups) {
    const lastPurchase = list.reduce<string | null>((m, p) => later(m, p.lastPurchase), null);
    const daysSincePurchase = lastPurchase ? daysBetween(lastPurchase, todayIso) : null;
    const status = outletStatus(daysSincePurchase);
    const info = outlets.get(`${list[0].source}|${list[0].outletId}`) ?? null;
    const make = (pair: RepOutletPair, allocatedTo: RepOutletPair, repsServing: number, type: UniverseType): UniverseRow => ({
      key,
      pair,
      info,
      allocated: pair === allocatedTo,
      allocatedTo,
      repsServing,
      type,
      lastPurchase,
      daysSincePurchase,
      status,
      repLastActive: lastActive.get(pair.repKey) ?? null,
      repActive: isActive(pair.repKey),
    });
    const worked = list.filter((p) => p.visits > 0);
    if (worked.length > 0) {
      const owner = [...worked].sort(order)[0];
      for (const pair of worked) rows.push(make(pair, owner, worked.length, "Core"));
      continue;
    }
    // Not worked in the window: in the win-back pool when it bought before the window, with the rep of that last sale.
    const sellers = list.filter((p) => p.lastPurchaseBeforeWindow !== null);
    if (sellers.length === 0) continue;
    const owner = [...sellers].sort(
      (a, b) => b.lastPurchaseBeforeWindow!.localeCompare(a.lastPurchaseBeforeWindow!) || Number(isActive(b.repKey)) - Number(isActive(a.repKey)) || a.repKey.localeCompare(b.repKey)
    )[0];
    rows.push(make(owner, owner, 0, "Win-back pool"));
  }
  return rows.sort(
    (a, b) =>
      a.allocatedTo.teamLeader.localeCompare(b.allocatedTo.teamLeader) ||
      a.allocatedTo.repName.localeCompare(b.allocatedTo.repName) ||
      Number(b.allocated) - Number(a.allocated) ||
      (a.info?.outletName ?? a.pair.outletName ?? a.pair.outletId).localeCompare(b.info?.outletName ?? b.pair.outletName ?? b.pair.outletId, undefined, { numeric: true }) ||
      a.pair.repKey.localeCompare(b.pair.repKey)
  );
}

/** The allocated rep of every universe outlet, and each rep's allocated universe size (core outlets), for the call and rep-day feeds. */
export interface UniverseIndex {
  allocatedRep: Map<string, { repKey: string; repName: string; type: UniverseType; status: OutletStatus }>;
  coreSize: Map<string, number>;
  winBackSize: Map<string, number>;
  windowLabel: string;
}

export function indexUniverse(rows: UniverseRow[], windowLabel: string): UniverseIndex {
  const allocatedRep: UniverseIndex["allocatedRep"] = new Map();
  const coreSize = new Map<string, number>();
  const winBackSize = new Map<string, number>();
  for (const row of rows) {
    if (!row.allocated) continue;
    allocatedRep.set(row.key, { repKey: row.pair.repKey, repName: row.pair.repName, type: row.type, status: row.status });
    const sizes = row.type === "Core" ? coreSize : winBackSize;
    sizes.set(row.pair.repKey, (sizes.get(row.pair.repKey) ?? 0) + 1);
  }
  return { allocatedRep, coreSize, winBackSize, windowLabel };
}

// ---- CSV ----

export type Cell = string | number | null;

const yesNo = (value: boolean) => (value ? "Yes" : "No");
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const pct = (part: number, whole: number) => (whole > 0 ? round((100 * part) / whole, 1) : null);

export function toCsv<T>(rows: T[], columns: string[], builders: Record<string, (row: T) => Cell>): string {
  return csvHeader(columns, builders) + csvRows(rows, columns, builders);
}

/** The header line of a CSV (the columns that have a builder), with its line break. */
export function csvHeader<T>(columns: string[], builders: Record<string, (row: T) => Cell>): string {
  return columns.filter((c) => builders[c]).map(csvCell).join(",") + "\r\n";
}

/** The data lines of a CSV, each with its line break; empty for no rows. A big feed is written a batch of rows at a time. */
export function csvRows<T>(rows: T[], columns: string[], builders: Record<string, (row: T) => Cell>): string {
  const chosen = columns.filter((c) => builders[c]);
  let text = "";
  for (const row of rows) text += chosen.map((c) => { const v = builders[c](row); return v === null ? "" : csvCell(v); }).join(",") + "\r\n";
  return text;
}

export function universeBuilders(window: FeedPeriod): Record<string, (r: UniverseRow) => Cell> {
  const weeks = Math.max(1, Math.round((window.end.getTime() - window.start.getTime()) / (7 * DAY_MS)));
  return {
    System: (r) => REP_SYSTEM_LABELS[r.pair.source],
    Principal: (r) => r.pair.principal,
    "Principal Basis": (r) => principalBasis(r.pair.source, r.pair.basisRank),
    "Universe Key": (r) => r.key,
    "Outlet ID": (r) => r.pair.outletId,
    Outlet: (r) => r.info?.outletName ?? r.pair.outletName ?? r.pair.outletId,
    "Shop ID": (r) => r.info?.shopId ?? null,
    Channel: (r) => r.info?.channel ?? null,
    Segment: (r) => r.info?.segment ?? null,
    Region: (r) => r.info?.region ?? null,
    Territory: (r) => r.info?.territory ?? null,
    Route: (r) => r.info?.route ?? null,
    Latitude: (r) => r.info?.latitude ?? null,
    Longitude: (r) => r.info?.longitude ?? null,
    "Rep Key": (r) => r.pair.repKey,
    "Rep Code": (r) => r.pair.repCode,
    Rep: (r) => r.pair.repName,
    "Team Leader": (r) => r.pair.teamLeader,
    "Sales Role": (r) => salesRole(r.pair.role),
    "Rep Active": (r) => yesNo(r.repActive),
    "Rep Last Active": (r) => r.repLastActive,
    Allocated: (r) => yesNo(r.allocated),
    "Universe Type": (r) => r.type,
    "Allocated Rep Key": (r) => r.allocatedTo.repKey,
    "Allocated Rep": (r) => r.allocatedTo.repName,
    "Allocated Team Leader": (r) => r.allocatedTo.teamLeader,
    "Reps Serving": (r) => r.repsServing,
    Visits: (r) => r.pair.visits,
    "Productive Visits": (r) => r.pair.productiveVisits,
    "Strike Rate %": (r) => pct(r.pair.productiveVisits, r.pair.visits),
    "Weeks Visited": (r) => r.pair.weeksVisited,
    "Weeks In Window": () => weeks,
    "Visits Per Week": (r) => round(r.pair.visits / weeks),
    "Usual Visit Day": (r) => (r.pair.usualDay ? ISO_DAYS[r.pair.usualDay] : null),
    "First Visit": (r) => r.pair.firstVisit,
    "Last Visit": (r) => r.pair.lastVisit,
    "Sales Value": (r) => round(r.pair.value),
    Lines: (r) => r.pair.lines,
    "Last Purchase": (r) => r.lastPurchase,
    "Days Since Last Purchase": (r) => r.daysSincePurchase,
    "Outlet Status": (r) => r.status,
    "Window Start": () => iso(window.start),
    "Window End": () => iso(new Date(window.end.getTime() - DAY_MS)),
  };
}

/** One rep at one outlet on one day, as load.ts reads it for the call feed. */
export interface OutletCall {
  source: CallSource;
  date: string;
  repKey: string;
  repCode: string;
  repName: string;
  principal: string;
  role: string;
  teamLeader: string;
  outletId: string;
  outletName: string | null;
  timeIn: string | null;
  timeOut: string | null;
  productive: boolean;
  value: number;
  lines: number;
  /** The outlet's last purchase of the principal before this day (any rep), within the look-back. */
  previousPurchase: string | null;
  /** See RepOutletPair.basisRank. */
  basisRank: number;
}

export function callBuilders(universe: UniverseIndex, outlets: Map<string, OutletInfo>): Record<string, (c: OutletCall) => Cell> {
  const info = (c: OutletCall) => outlets.get(`${c.source}|${c.outletId}`);
  const allocated = (c: OutletCall) => universe.allocatedRep.get(universeKey(c.source, c.principal, c.role, c.outletId));
  const gap = (c: OutletCall) => (c.previousPurchase ? daysBetween(c.previousPurchase, c.date) : null);
  return {
    Date: (c) => c.date,
    "Week Start": (c) => weekStart(c.date),
    Weekday: (c) => weekdayOf(c.date),
    System: (c) => REP_SYSTEM_LABELS[c.source],
    Principal: (c) => c.principal,
    "Principal Basis": (c) => principalBasis(c.source, c.basisRank),
    "Universe Key": (c) => universeKey(c.source, c.principal, c.role, c.outletId),
    "Rep Key": (c) => c.repKey,
    "Rep Code": (c) => c.repCode,
    Rep: (c) => c.repName,
    "Team Leader": (c) => c.teamLeader,
    "Sales Role": (c) => salesRole(c.role),
    "Outlet ID": (c) => c.outletId,
    Outlet: (c) => info(c)?.outletName ?? c.outletName ?? c.outletId,
    Channel: (c) => info(c)?.channel ?? null,
    Segment: (c) => info(c)?.segment ?? null,
    Territory: (c) => info(c)?.territory ?? null,
    "Time In": (c) => c.timeIn,
    "Time Out": (c) => c.timeOut,
    Productive: (c) => yesNo(c.productive),
    "Sales Value": (c) => round(c.value),
    Lines: (c) => c.lines,
    "Previous Purchase": (c) => c.previousPurchase,
    "Days Since Previous Purchase": (c) => gap(c),
    "Win-back": (c) => yesNo(isWinBack(c.productive, gap(c))),
    "In Universe": (c) => (allocated(c) ? "Yes" : "No"),
    "Universe Type": (c) => allocated(c)?.type ?? null,
    "Allocated Rep Key": (c) => allocated(c)?.repKey ?? null,
    "Allocated Rep": (c) => allocated(c)?.repName ?? null,
    "Own Universe": (c) => yesNo(allocated(c)?.repKey === c.repKey),
  };
}

/** The rep-day row the rep-day feed serves: the dashboard's own rep-day figures (lib/callAnalysis), plus the rep's universe. */
export interface RepDayRow {
  source: CallSource;
  date: string;
  repKey: string;
  repName: string;
  principal: string;
  teamLeader: string;
  role: string;
  firstMinutes: number | null;
  lastMinutes: number | null;
  calls: number | null;
  productive: number;
  outlets: string[];
  productiveOutlets: string[];
  lines: number;
  linesCalls: number;
  value: number;
  intervalSum: number;
  intervalCount: number;
}

export const START_BANDS: [string, number][] = [
  ["Before 8:00", 480], ["8:00 - 8:30", 510], ["8:30 - 9:00", 540], ["9:00 - 9:30", 570], ["9:30 - 10:00", 600], ["10:00 - 10:30", 630], ["10:30 - 11:00", 660], ["Past 11:00", Infinity],
];
export const CLOSE_BANDS: [string, number][] = [
  ["Before 3:00 pm", 900], ["3:00 - 3:30 pm", 930], ["3:30 - 4:00 pm", 960], ["4:00 - 4:30 pm", 990], ["4:30 - 5:00 pm", 1020], ["5:00 - 5:30 pm", 1050], ["5:30 - 6:00 pm", 1080], ["Past 6:00 pm", Infinity],
];
export const band = (minutes: number | null, bands: [string, number][]) => (minutes === null ? null : bands.find(([, below]) => minutes < below)![0]);
const clock = (minutes: number | null) => (minutes === null ? null : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`);

export function repDayBuilders(universe: UniverseIndex): Record<string, (r: RepDayRow) => Cell> {
  const own = (r: RepDayRow, ids: string[]) =>
    new Set(ids.filter((id) => universe.allocatedRep.get(universeKey(r.source, r.principal, r.role, id))?.repKey === r.repKey)).size;
  const timed = (r: RepDayRow) => r.firstMinutes !== null && r.lastMinutes !== null;
  return {
    Date: (r) => r.date,
    "Week Start": (r) => weekStart(r.date),
    Weekday: (r) => weekdayOf(r.date),
    System: (r) => REP_SYSTEM_LABELS[r.source],
    Principal: (r) => r.principal,
    "Rep Key": (r) => r.repKey,
    "Rep Code": (r) => r.repKey.slice(r.repKey.indexOf(":") + 1),
    Rep: (r) => r.repName,
    "Team Leader": (r) => r.teamLeader,
    "Sales Role": (r) => salesRole(r.role),
    "First Call": (r) => clock(r.firstMinutes),
    "Last Call": (r) => clock(r.lastMinutes),
    "Hours Worked": (r) => (timed(r) ? round((r.lastMinutes! - r.firstMinutes!) / 60) : null),
    "Start Band": (r) => band(r.firstMinutes, START_BANDS),
    "Close Band": (r) => band(r.lastMinutes, CLOSE_BANDS),
    // The dashboard leaves weekends and public holidays out of its average start and close, and counts a start after 9:30 as late.
    "Working Day": (r) => yesNo(isKenyaWorkingDay(r.date)),
    "Late Start (after 9:30)": (r) => (r.firstMinutes === null ? null : yesNo(r.firstMinutes > LATE_START_AFTER_MINUTES)),
    Calls: (r) => r.calls,
    "Productive Calls": (r) => r.productive,
    "Strike Rate %": (r) => (r.calls ? pct(r.productive, r.calls) : null),
    "Outlets Visited": (r) => new Set(r.outlets).size,
    "Productive Outlets": (r) => new Set(r.productiveOutlets).size,
    "Sales Value": (r) => round(r.value),
    Lines: (r) => r.lines,
    LPPC: (r) => (r.linesCalls > 0 ? round(r.lines / r.linesCalls) : null),
    "Avg Minutes Between Calls": (r) => (r.intervalCount > 0 ? round(r.intervalSum / r.intervalCount, 1) : null),
    "Universe Size": (r) => universe.coreSize.get(r.repKey) ?? 0,
    "Win-back Pool Size": (r) => universe.winBackSize.get(r.repKey) ?? 0,
    "Universe Outlets Visited": (r) => own(r, r.outlets),
    "Universe Outlets Productive": (r) => own(r, r.productiveOutlets),
    "Universe Window": () => universe.windowLabel,
  };
}

// ---- Monthly coverage and productivity (the coverage-monthly feed) ----

/** Whole months up to today: this month, last month, this month and the 2 before, or the year to date. */
export function resolveCoveragePeriod(value: string | null | undefined, now: Date = new Date()): FeedPeriod {
  const today = nairobiToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const known = COVERAGE_PERIODS.find((p) => p.value === value)?.value ?? "last3";
  const label = COVERAGE_PERIODS.find((p) => p.value === known)!.label;
  if (known === "month") return labelled(known, label, utcDay(y, m, 1), tomorrow);
  if (known === "lastmonth") return labelled(known, label, utcDay(y, m - 1, 1), utcDay(y, m, 1));
  if (known === "ytd") return labelled(known, label, utcDay(y, 0, 1), tomorrow);
  return labelled(known, label, utcDay(y, m - 2, 1), tomorrow);
}

export interface CoverageMonthRow {
  month: string;
  source: CallSource;
  principal: string;
  teamLeader: string;
  repKey: string;
  repName: string;
  role: string;
  days: Set<string>;
  calls: number | null;
  productive: number;
  outlets: Set<string>;
  productiveOutlets: Set<string>;
  /** Sum of each day's distinct outlets, for the average per day. */
  dailyOutlets: number;
  value: number;
  lines: number;
  linesCalls: number;
  /** The latest day seen, so the team leader is the one the rep had last in the month. */
  lastDate: string;
  /** Where the row comes from: the call systems' visits, or (Pine months older than the visits kept) the monthly coverage table. */
  dataSource: CoverageDataSource;
  /** Monthly coverage table rows only: the month's coverage and productive figures as stored (no outlet list behind them). */
  stored?: { coverage: number; productive: number };
}

export type CoverageDataSource = "Visits" | "Monthly coverage table";

/** A Pine month older than the visits kept (Timestamps keeps 3 months), from the monthly coverage table (CoverageActual) the dashboard's
 *  Coverage & Productivity uses for those months: coverage and productive per rep, principal and role, without calls, days or outlets. */
export function storedCoverageRow(input: { month: string; principal: string; role: string; repKey: string; repName: string; teamLeader: string; coverage: number; productive: number }): CoverageMonthRow {
  return {
    month: input.month, source: "pine", principal: input.principal, teamLeader: input.teamLeader, repKey: input.repKey, repName: input.repName, role: input.role,
    days: new Set(), calls: null, productive: 0, outlets: new Set(), productiveOutlets: new Set(), dailyOutlets: 0, value: 0, lines: 0, linesCalls: 0,
    lastDate: `${input.month}-01`, dataSource: "Monthly coverage table", stored: { coverage: input.coverage, productive: input.productive },
  };
}

/** Rolls rep-days up to one row per rep, principal, sales role, system and month. Outlets are counted once per month however many days
 *  they were visited. */
export function rollupCoverageMonths(days: RepDayRow[]): CoverageMonthRow[] {
  const rows = new Map<string, CoverageMonthRow>();
  for (const d of days) {
    const month = d.date.slice(0, 7);
    const key = `${month}|${d.source}|${d.principal}|${d.role}|${d.repKey}`;
    let r = rows.get(key);
    if (!r) {
      r = {
        month, source: d.source, principal: d.principal, teamLeader: d.teamLeader, repKey: d.repKey, repName: d.repName, role: d.role,
        days: new Set(), calls: null, productive: 0, outlets: new Set(), productiveOutlets: new Set(), dailyOutlets: 0, value: 0, lines: 0, linesCalls: 0, lastDate: d.date,
        dataSource: "Visits",
      };
      rows.set(key, r);
    }
    r.days.add(d.date);
    if (d.calls !== null) r.calls = (r.calls ?? 0) + d.calls;
    r.productive += d.productive;
    for (const o of d.outlets) r.outlets.add(o);
    for (const o of d.productiveOutlets) r.productiveOutlets.add(o);
    r.dailyOutlets += new Set(d.outlets).size;
    r.value += d.value;
    r.lines += d.lines;
    r.linesCalls += d.linesCalls;
    if (d.date >= r.lastDate) {
      r.lastDate = d.date;
      r.teamLeader = d.teamLeader;
      r.repName = d.repName;
    }
  }
  return [...rows.values()].sort(
    (a, b) => a.month.localeCompare(b.month) || a.principal.localeCompare(b.principal) || a.teamLeader.localeCompare(b.teamLeader) || a.repName.localeCompare(b.repName)
  );
}

export function coverageMonthBuilders(universe: UniverseIndex): Record<string, (r: CoverageMonthRow) => Cell> {
  const own = (r: CoverageMonthRow, ids: Set<string>) => {
    let n = 0;
    for (const id of ids) if (universe.allocatedRep.get(universeKey(r.source, r.principal, r.role, id))?.repKey === r.repKey) n += 1;
    return n;
  };
  const size = (r: CoverageMonthRow) => universe.coreSize.get(r.repKey) ?? 0;
  const coverage = (r: CoverageMonthRow) => r.stored?.coverage ?? r.outlets.size;
  const productiveOutlets = (r: CoverageMonthRow) => r.stored?.productive ?? r.productiveOutlets.size;
  // A stored month has only coverage and productive: every figure that needs the visits is left empty rather than shown as 0.
  const visits = <T,>(r: CoverageMonthRow, value: () => T): T | null => (r.stored ? null : value());
  return {
    Month: (r) => r.month,
    "Month Start": (r) => `${r.month}-01`,
    System: (r) => REP_SYSTEM_LABELS[r.source],
    Principal: (r) => r.principal,
    "Principal Brand": (r) => r.principal.split("-")[0].trim(),
    "Team Leader": (r) => r.teamLeader,
    "Rep Key": (r) => r.repKey,
    "Rep Code": (r) => r.repKey.slice(r.repKey.indexOf(":") + 1),
    Rep: (r) => r.repName,
    "Sales Role": (r) => salesRole(r.role),
    "Data Source": (r) => r.dataSource,
    "Days Worked": (r) => visits(r, () => r.days.size),
    Calls: (r) => visits(r, () => r.calls),
    "Productive Calls": (r) => visits(r, () => r.productive),
    "Strike Rate %": (r) => visits(r, () => (r.calls ? pct(r.productive, r.calls) : null)),
    "Coverage (Outlets Visited)": (r) => coverage(r),
    "Productive Outlets": (r) => productiveOutlets(r),
    "Productivity %": (r) => pct(productiveOutlets(r), coverage(r)),
    "Avg Outlets Per Day": (r) => visits(r, () => (r.days.size > 0 ? round(r.dailyOutlets / r.days.size, 1) : null)),
    "Sales Value": (r) => visits(r, () => round(r.value)),
    "Sales Per Productive Outlet": (r) => visits(r, () => (r.productiveOutlets.size > 0 ? round(r.value / r.productiveOutlets.size) : null)),
    LPPC: (r) => visits(r, () => (r.linesCalls > 0 ? round(r.lines / r.linesCalls) : null)),
    "Universe Size": (r) => visits(r, () => size(r)),
    "Universe Outlets Visited": (r) => visits(r, () => own(r, r.outlets)),
    "Universe Coverage %": (r) => visits(r, () => pct(own(r, r.outlets), size(r))),
    "Universe Outlets Productive": (r) => visits(r, () => own(r, r.productiveOutlets)),
    "Universe Productivity %": (r) => visits(r, () => pct(own(r, r.productiveOutlets), own(r, r.outlets))),
    "Universe Window": (r) => visits(r, () => universe.windowLabel),
  };
}
