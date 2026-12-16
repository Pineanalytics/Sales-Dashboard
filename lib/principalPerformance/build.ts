// Principal performance feeds for a SharePoint workbook (/api/feeds principal-daily, principal-outlets, principal-skus, principal-debt):
// sales, collections, outlets, SKU performance and stock, by principal. Pure: periods, the Good / Average / Bad SKU rules and the CSV
// columns, so they are testable without a database. lib/principalPerformance/load.ts reads SAP's synced tables.
import { normalizePrincipalKey } from "@/lib/normalize";
import { isKenyaWorkingDay } from "@/lib/kenyaBusinessCalendar";
import { PRINCIPAL_MONTHLY_PERIODS, PRINCIPAL_PERIODS } from "@/lib/dataFeedScript";

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

export interface PrincipalPeriod {
  value: string;
  /** First day included and first day not included (UTC midnights, Nairobi calendar days). */
  start: Date;
  end: Date;
  /** The same number of days immediately before, for the SKU growth comparison. */
  previousStart: Date;
  label: string;
}

/** Today in Nairobi, as a UTC midnight. */
export function nairobiToday(now: Date = new Date()): Date {
  const local = new Date(now.getTime() + 3 * 3_600_000);
  return utc(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
}

/** A period cut at calendar-month boundaries, oldest first: [start, end) as UTC midnights. A feed too big to hold in memory is read one
 *  of these at a time. A document has one date, so no document straddles two windows. */
export function monthWindows(start: Date, end: Date): { start: Date; end: Date }[] {
  const windows: { start: Date; end: Date }[] = [];
  let from = start;
  while (from < end) {
    const next = utc(from.getUTCFullYear(), from.getUTCMonth() + 1, 1);
    const to = next < end ? next : end;
    windows.push({ start: from, end: to });
    from = to;
  }
  return windows;
}

/** The days a period covers, up to and including today. Unknown values fall back to this month. */
export function resolvePrincipalPeriod(value: string | null | undefined, now: Date = new Date()): PrincipalPeriod {
  const today = nairobiToday(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const known = PRINCIPAL_PERIODS.find((p) => p.value === value)?.value ?? "month";
  let start: Date;
  let end = tomorrow;
  let previousStart: Date | null = null;
  switch (known) {
    case "lastmonth":
      start = utc(y, m - 1, 1);
      end = utc(y, m, 1);
      previousStart = utc(y, m - 2, 1);
      break;
    case "last30":
      start = new Date(today.getTime() - 29 * DAY_MS);
      break;
    case "last90":
      start = new Date(today.getTime() - 89 * DAY_MS);
      break;
    case "quarter":
      start = utc(y, Math.floor(m / 3) * 3, 1);
      previousStart = utc(y, Math.floor(m / 3) * 3 - 3, 1);
      break;
    case "ytd":
      start = utc(y, 0, 1);
      previousStart = utc(y - 1, 0, 1);
      break;
    default:
      start = utc(y, m, 1);
      previousStart = utc(y, m - 1, 1);
  }
  // A calendar period compares with the same stretch of the one before (1-11 Dec with 1-11 Nov); a rolling one with the days just before.
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS);
  const prev = previousStart ?? new Date(start.getTime() - days * DAY_MS);
  const label = PRINCIPAL_PERIODS.find((p) => p.value === known)!.label;
  return { value: known, start, end, previousStart: prev, label: `${label} (${iso(start)} to ${iso(new Date(end.getTime() - DAY_MS))})` };
}

/** The end of the comparison stretch: as many days after previousStart as the period has, but never past the period's own start. */
export function previousEnd(period: PrincipalPeriod): Date {
  const days = Math.round((period.end.getTime() - period.start.getTime()) / DAY_MS);
  const end = new Date(period.previousStart.getTime() + days * DAY_MS);
  return end > period.start ? period.start : end;
}

export const brandOf = (principal: string) => principal.split("-")[0].trim();
export const brandKey = (principal: string) => normalizePrincipalKey(brandOf(principal));

// ---- SKUs: Good / Average / Bad ----

export interface SkuRow {
  principal: string;
  itemCode: string;
  itemName: string;
  itemGroup: string | null;
  soldQty: number;
  cases: number | null;
  sales: number;
  grossProfit: number | null;
  outlets: number;
  invoices: number;
  daysSold: number;
  lastSold: string | null;
  previousSales: number;
  purchasedQty: number;
  purchasedValue: number;
  onHandQty: number | null;
  onHandValue: number | null;
  daysCover: number | null;
  stockAction: string | null;
}

export type SkuStatus = "Good" | "Average" | "Bad";

export interface RankedSku extends SkuRow {
  rank: number | null;
  sharePct: number | null;
  cumulativePct: number | null;
  abcClass: "A" | "B" | "C" | null;
  growthPct: number | null;
  status: SkuStatus;
  reason: string;
}

/** A SKU falls this far against the comparison period before it is flagged as declining. */
export const DECLINE_FLAG_PCT = -30;
export const GROWTH_FLAG_PCT = 20;

/** Ranks each principal's SKUs by sales (A = the top 80% of the principal's sales, B = the next 15%, C = the rest) and labels each:
 *  Bad when it is not selling while there is stock or a purchase, sells at a loss, or fell 30%+ on the comparison period; Good when it
 *  is an A seller holding up, or grew 20%+; Average otherwise. */
export function rankSkus(rows: SkuRow[]): RankedSku[] {
  const byPrincipal = new Map<string, SkuRow[]>();
  for (const row of rows) {
    const list = byPrincipal.get(row.principal);
    if (list) list.push(row);
    else byPrincipal.set(row.principal, [row]);
  }
  const out: RankedSku[] = [];
  for (const list of byPrincipal.values()) {
    const selling = list.filter((r) => r.sales > 0).sort((a, b) => b.sales - a.sales || a.itemCode.localeCompare(b.itemCode));
    const total = selling.reduce((s, r) => s + r.sales, 0);
    let cumulative = 0;
    const ranked = new Map<SkuRow, { rank: number; share: number; cumulative: number; abc: "A" | "B" | "C" }>();
    selling.forEach((r, i) => {
      const before = cumulative;
      cumulative += r.sales;
      // A SKU belongs to the class its sales start in, so the seller that crosses 80% is still an A.
      const abc = (100 * before) / total < 80 ? "A" : (100 * before) / total < 95 ? "B" : "C";
      ranked.set(r, { rank: i + 1, share: (100 * r.sales) / total, cumulative: (100 * cumulative) / total, abc });
    });
    for (const r of list) {
      const rank = ranked.get(r);
      const growthPct = r.previousSales > 0 ? ((r.sales - r.previousSales) / r.previousSales) * 100 : null;
      const stockHeld = (r.onHandQty ?? 0) > 0;
      let status: SkuStatus = "Average";
      let reason = rank ? `Class ${rank.abc} seller` : "No sales in the period";
      if (r.sales <= 0 && (stockHeld || r.purchasedQty > 0)) {
        status = "Bad";
        reason = stockHeld ? "Not selling, stock on hand" : "Not selling, bought in the period";
      } else if (r.sales > 0 && r.grossProfit !== null && r.grossProfit < 0) {
        status = "Bad";
        reason = "Selling at a loss";
      } else if (growthPct !== null && growthPct <= DECLINE_FLAG_PCT) {
        status = "Bad";
        reason = `Sales down ${Math.round(-growthPct)}% on the comparison period`;
      } else if (rank?.abc === "A" && (growthPct === null || growthPct > -10)) {
        status = "Good";
        reason = growthPct !== null && growthPct >= GROWTH_FLAG_PCT ? `Top seller, up ${Math.round(growthPct)}%` : "Top seller (class A)";
      } else if (growthPct !== null && growthPct >= GROWTH_FLAG_PCT) {
        status = "Good";
        reason = `Sales up ${Math.round(growthPct)}% on the comparison period`;
      }
      out.push({
        ...r,
        rank: rank?.rank ?? null,
        sharePct: rank ? rank.share : null,
        cumulativePct: rank ? rank.cumulative : null,
        abcClass: rank?.abc ?? null,
        growthPct,
        status,
        reason,
      });
    }
  }
  return out.sort((a, b) => a.principal.localeCompare(b.principal) || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.itemCode.localeCompare(b.itemCode));
}

// ---- CSV columns ----

export type Cell = string | number | null;
const round = (value: number | null | undefined, places = 2): Cell => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 10 ** places) / 10 ** places);
const pct = (part: number | null, whole: number | null): Cell => (part === null || !whole ? null : round((100 * part) / whole, 1));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekStart = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return iso(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS));
};

export interface DailyRow {
  date: string;
  principal: string;
  sales: number;
  cogs: number;
  grossProfit: number;
  invoiced: number;
  creditNotes: number;
  collected: number;
  invoices: number;
  outlets: number;
  skus: number;
  purchasedQty: number;
  purchasedValue: number;
}

export const DAILY_BUILDERS: Record<string, (r: DailyRow) => Cell> = {
  Date: (r) => r.date,
  "Week Start": (r) => weekStart(r.date),
  Month: (r) => r.date.slice(0, 7),
  Weekday: (r) => WEEKDAYS[new Date(`${r.date}T00:00:00Z`).getUTCDay()],
  Principal: (r) => r.principal,
  "Principal Brand": (r) => brandOf(r.principal),
  Sales: (r) => round(r.sales),
  COGS: (r) => round(r.cogs),
  "Gross Profit": (r) => round(r.grossProfit),
  "GP %": (r) => pct(r.grossProfit, r.sales),
  "Invoiced (Incl VAT)": (r) => round(r.invoiced),
  "Credit Notes (Incl VAT)": (r) => round(r.creditNotes),
  "Collected On These Invoices": (r) => round(r.collected),
  "Collection %": (r) => pct(r.collected, r.invoiced),
  "Still Owed On These Invoices": (r) => round(r.invoiced - r.collected),
  Invoices: (r) => r.invoices,
  "Outlets Bought": (r) => r.outlets,
  "SKUs Sold": (r) => r.skus,
  "Purchased Qty (Pieces)": (r) => round(r.purchasedQty),
  "Purchased Value": (r) => round(r.purchasedValue),
};

export interface OutletRow {
  date: string;
  principal: string;
  outletKey: string;
  outlet: string;
  accountCode: string;
  account: string;
  salesEmployee: string;
  invoices: number;
  sales: number;
  grossProfit: number | null;
  skus: number;
  qty: number;
}

/** One row per principal, outlet, day and item: what the Principal Outlet Sales feed serves (with the products bought). */
export interface OutletItemRow {
  date: string;
  principal: string;
  outletKey: string;
  outlet: string;
  accountCode: string;
  account: string;
  salesEmployee: string;
  itemCode: string;
  itemName: string;
  itemGroup: string | null;
  invoices: number;
  sales: number;
  grossProfit: number | null;
  qty: number;
  cases: number | null;
}

export const OUTLET_ITEM_BUILDERS: Record<string, (r: OutletItemRow) => Cell> = {
  Date: (r) => r.date,
  "Week Start": (r) => weekStart(r.date),
  Month: (r) => r.date.slice(0, 7),
  Principal: (r) => r.principal,
  "Principal Brand": (r) => brandOf(r.principal),
  "Outlet Key": (r) => r.outletKey,
  Outlet: (r) => r.outlet,
  "Account Code": (r) => r.accountCode,
  Account: (r) => r.account,
  "Sales Employee": (r) => r.salesEmployee,
  "Item Code": (r) => r.itemCode,
  "Item Name": (r) => r.itemName,
  "Item Group": (r) => r.itemGroup,
  Invoices: (r) => r.invoices,
  Sales: (r) => round(r.sales),
  "Gross Profit": (r) => round(r.grossProfit),
  // 1 for a product bought (on an invoice) that day, so it adds up per outlet and day to the distinct SKUs the feed used to give.
  "SKUs Bought": (r) => (r.invoices > 0 ? 1 : 0),
  "Qty (Pieces)": (r) => round(r.qty),
  "Qty (Cases)": (r) => (r.cases === null ? null : Math.round(r.cases * 100) / 100),
};

export function skuBuilders(period: PrincipalPeriod): Record<string, (r: RankedSku) => Cell> {
  return {
    Principal: (r) => r.principal,
    "Principal Brand": (r) => brandOf(r.principal),
    "Item Code": (r) => r.itemCode,
    "Item Name": (r) => r.itemName,
    "Item Group": (r) => r.itemGroup,
    Rank: (r) => r.rank,
    "ABC Class": (r) => r.abcClass,
    "SKU Status": (r) => r.status,
    "Status Reason": (r) => r.reason,
    Sales: (r) => round(r.sales),
    "Share Of Principal %": (r) => round(r.sharePct, 1),
    "Cumulative Share %": (r) => round(r.cumulativePct, 1),
    "Gross Profit": (r) => round(r.grossProfit),
    "GP %": (r) => pct(r.grossProfit, r.sales),
    "Sold Qty (Pieces)": (r) => round(r.soldQty),
    Cases: (r) => round(r.cases),
    Outlets: (r) => r.outlets,
    Invoices: (r) => r.invoices,
    "Days Sold": (r) => r.daysSold,
    "Last Sold": (r) => r.lastSold,
    "Comparison Sales": (r) => round(r.previousSales),
    "Growth %": (r) => round(r.growthPct, 1),
    "Purchased Qty (Pieces)": (r) => round(r.purchasedQty),
    "Purchased Value": (r) => round(r.purchasedValue),
    "Net Qty Movement (Purchased - Sold)": (r) => round(r.purchasedQty - r.soldQty),
    "Sell-through %": (r) => pct(r.soldQty, r.purchasedQty),
    "On Hand Qty (Pieces)": (r) => round(r.onHandQty),
    "On Hand Value": (r) => round(r.onHandValue),
    "Days Cover": (r) => round(r.daysCover, 1),
    "Stock Action": (r) => r.stockAction,
    "Period Start": () => iso(period.start),
    "Period End": () => iso(new Date(period.end.getTime() - DAY_MS)),
    "Comparison Start": () => iso(period.previousStart),
    "Comparison End": () => iso(new Date(previousEnd(period).getTime() - DAY_MS)),
  };
}

export interface DebtRow {
  principal: string;
  totalDebts: number;
  balanceDue: number;
  pdqCheques: number;
  future: number;
  currentMonth: number;
  monthsAgo: number[];
  over12: number;
}

export function debtBuilders(asOf: string, monthLabels: string[], currentMonthLabel: string): Record<string, (r: DebtRow) => Cell> {
  const builders: Record<string, (r: DebtRow) => Cell> = {
    "As Of": () => asOf,
    Principal: (r) => r.principal,
    "Principal Brand": (r) => brandOf(r.principal),
    "Total Debts": (r) => round(r.totalDebts),
    "Balance Due": (r) => round(r.balanceDue),
    "PDQ Cheques": (r) => round(r.pdqCheques),
    Future: (r) => round(r.future),
    "Current Month": (r) => round(r.currentMonth),
    "Current Month Label": () => currentMonthLabel,
  };
  for (let i = 0; i < 12; i++) {
    builders[`${i + 1} Month${i === 0 ? "" : "s"} Ago`] = (r) => round(r.monthsAgo[i]);
    builders[`${i + 1} Month${i === 0 ? "" : "s"} Ago Label`] = () => monthLabels[i] ?? null;
  }
  builders["Over 12 Months"] = (r) => round(r.over12);
  builders["Over 3 Months Share %"] = (r) => pct(r.monthsAgo.slice(3).reduce((s, v) => s + v, 0) + r.over12, r.balanceDue);
  return builders;
}

/** The principal rows with a Total row of just those principals (for a key limited to some principals). */
export function withTotal(rows: DebtRow[]): DebtRow[] {
  const total: DebtRow = { principal: "Total", totalDebts: 0, balanceDue: 0, pdqCheques: 0, future: 0, currentMonth: 0, monthsAgo: new Array(12).fill(0), over12: 0 };
  for (const r of rows) {
    total.totalDebts += r.totalDebts;
    total.balanceDue += r.balanceDue;
    total.pdqCheques += r.pdqCheques;
    total.future += r.future;
    total.currentMonth += r.currentMonth;
    r.monthsAgo.forEach((v, i) => (total.monthsAgo[i] += v));
    total.over12 += r.over12;
  }
  return [...rows, total];
}

// ---- One row per principal: the five parts side by side ----

export interface SummaryRow {
  principal: string;
  sales: number;
  grossProfit: number;
  invoiced: number;
  creditNotes: number;
  collected: number;
  invoices: number;
  outlets: number;
  purchasedQty: number;
  purchasedValue: number;
  soldQty: number;
  skusSold: number;
  goodSkus: number;
  averageSkus: number;
  badSkus: number;
  stuckSkus: number;
  topSku: string | null;
  topSkuSales: number | null;
  onHandValue: number;
  totalDebts: number;
  balanceDue: number;
  debtOver3Months: number;
  /** How the debt row was found: the brand's own Global Ageing row ("Brand debt"), shared across its principals by sales, or none. */
  debtBasis: string;
  /** Sales targets (see periodTargets); null when the principal has no value target for any month of the period. */
  target: PeriodTarget | null;
}

// ---- Sales vs target ----

/** A principal's sales value target for one month (Admin > Targets, Target.valueTarget), month as yyyy-mm. */
export interface MonthTarget {
  principal: string;
  month: string;
  target: number;
}

export interface PeriodTarget {
  /** The months' targets for the period's working days up to today (Kenyan working days): the target to date for a running period. */
  toDate: number;
  /** The whole target of every month the period touches, from its first day to the end of the month it ends in. */
  full: number;
  /** Working days after today up to the end of the period's last month (0 once that month is over). */
  daysLeft: number;
}

const targetKey = (principal: string) => principal.trim().toLowerCase().replace(/\s+/g, " ");

/** Each principal's targets for the period. A month counts in proportion to its working days (Kenyan calendar) inside the period:
 *  for the target to date, up to today or the period's end; for the full target, up to the end of that month. */
export function periodTargets(period: { start: Date; end: Date }, targets: MonthTarget[], now: Date = new Date()): Map<string, PeriodTarget & { principal: string }> {
  const tomorrow = new Date(nairobiToday(now).getTime() + DAY_MS);
  const toDateEnd = period.end < tomorrow ? period.end : tomorrow;
  const lastDay = new Date(period.end.getTime() - DAY_MS);
  const lastMonthEnd = utc(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 1, 1);
  // Working days of each month: in the month, inside the period to date, inside the period to the end of its last month.
  const months = new Map<string, { total: number; toDate: number; full: number }>();
  for (let d = utc(period.start.getUTCFullYear(), period.start.getUTCMonth(), 1); d < lastMonthEnd; d = new Date(d.getTime() + DAY_MS)) {
    if (!isKenyaWorkingDay(iso(d))) continue;
    const key = iso(d).slice(0, 7);
    const m = months.get(key) ?? { total: 0, toDate: 0, full: 0 };
    m.total += 1;
    if (d >= period.start && d < toDateEnd) m.toDate += 1;
    if (d >= period.start) m.full += 1;
    months.set(key, m);
  }
  let daysLeft = 0;
  for (let d = tomorrow; d < lastMonthEnd; d = new Date(d.getTime() + DAY_MS)) if (d >= period.start && isKenyaWorkingDay(iso(d))) daysLeft += 1;

  const out = new Map<string, PeriodTarget & { principal: string }>();
  for (const t of targets) {
    const m = months.get(t.month);
    if (!m || m.total === 0 || !Number.isFinite(t.target)) continue;
    const key = targetKey(t.principal);
    const acc = out.get(key) ?? { principal: t.principal.trim(), toDate: 0, full: 0, daysLeft };
    acc.toDate += (t.target * m.toDate) / m.total;
    acc.full += (t.target * m.full) / m.total;
    out.set(key, acc);
  }
  return out;
}

/** Puts the period targets on the summary rows. A principal with a target and no sales in the period gets a row of its own (sales 0),
 *  so every target shows; its other figures stay empty. */
export function withTargets(rows: SummaryRow[], targets: Map<string, PeriodTarget & { principal: string }>): SummaryRow[] {
  const seen = new Set<string>();
  const out = rows.map((r) => {
    const key = targetKey(r.principal);
    seen.add(key);
    const t = targets.get(key);
    return { ...r, target: t ? { toDate: t.toDate, full: t.full, daysLeft: t.daysLeft } : null };
  });
  for (const [key, t] of targets) {
    if (seen.has(key)) continue;
    out.push({
      principal: t.principal, sales: 0, grossProfit: 0, invoiced: 0, creditNotes: 0, collected: 0, invoices: 0, outlets: 0, purchasedQty: 0, purchasedValue: 0, soldQty: 0,
      skusSold: 0, goodSkus: 0, averageSkus: 0, badSkus: 0, stuckSkus: 0, topSku: null, topSkuSales: null, onHandValue: 0, totalDebts: 0, balanceDue: 0, debtOver3Months: 0,
      debtBasis: "No debt", target: { toDate: t.toDate, full: t.full, daysLeft: t.daysLeft },
    });
  }
  return out;
}

/** Puts the four feeds together per principal. Distinct outlets are counted over the whole period (an outlet buying on several days
 *  counts once). Debt comes from the Global Ageing report by SAP customer Property, which is a brand ("MARS"), so a brand's debt is
 *  shared across its principals by their sales in the period (equally when none sold); brands with debt and no sales keep their own
 *  row, so the debt adds up to the report's. */
export function buildSummary(daily: DailyRow[], outlets: OutletRow[], skus: RankedSku[], debt: DebtRow[]): SummaryRow[] {
  const rows = new Map<string, SummaryRow>();
  const row = (principal: string) => {
    let r = rows.get(principal);
    if (!r) {
      r = {
        principal, sales: 0, grossProfit: 0, invoiced: 0, creditNotes: 0, collected: 0, invoices: 0, outlets: 0, purchasedQty: 0, purchasedValue: 0, soldQty: 0,
        skusSold: 0, goodSkus: 0, averageSkus: 0, badSkus: 0, stuckSkus: 0, topSku: null, topSkuSales: null, onHandValue: 0, totalDebts: 0, balanceDue: 0, debtOver3Months: 0, debtBasis: "No debt",
        target: null,
      };
      rows.set(principal, r);
    }
    return r;
  };
  for (const d of daily) {
    const r = row(d.principal);
    r.sales += d.sales;
    r.grossProfit += d.grossProfit;
    r.invoiced += d.invoiced;
    r.creditNotes += d.creditNotes;
    r.collected += d.collected;
    r.invoices += d.invoices;
    r.purchasedQty += d.purchasedQty;
    r.purchasedValue += d.purchasedValue;
  }
  const outletSets = new Map<string, Set<string>>();
  for (const o of outlets) {
    if (o.invoices <= 0) continue;
    const set = outletSets.get(o.principal) ?? new Set<string>();
    set.add(o.outletKey);
    outletSets.set(o.principal, set);
  }
  for (const [principal, set] of outletSets) row(principal).outlets = set.size;
  for (const s of skus) {
    const r = row(s.principal);
    r.soldQty += s.soldQty;
    r.onHandValue += s.onHandValue ?? 0;
    if (s.sales > 0) r.skusSold += 1;
    if (s.status === "Good") r.goodSkus += 1;
    else if (s.status === "Bad") r.badSkus += 1;
    else r.averageSkus += 1;
    if (s.sales <= 0 && (s.onHandQty ?? 0) > 0) r.stuckSkus += 1;
    if (s.rank === 1) {
      r.topSku = `${s.itemCode} ${s.itemName}`.trim();
      r.topSkuSales = s.sales;
    }
  }

  // Debt: per brand, shared across the brand's principals by sales.
  const principalsByBrand = new Map<string, SummaryRow[]>();
  for (const r of rows.values()) {
    const list = principalsByBrand.get(brandKey(r.principal)) ?? [];
    list.push(r);
    principalsByBrand.set(brandKey(r.principal), list);
  }
  for (const d of debt) {
    if (d.principal === "Total") continue;
    const over3 = d.monthsAgo.slice(3).reduce((s, v) => s + v, 0) + d.over12;
    const targets = principalsByBrand.get(brandKey(d.principal));
    if (!targets || targets.length === 0) {
      Object.assign(row(d.principal), { totalDebts: d.totalDebts, balanceDue: d.balanceDue, debtOver3Months: over3, debtBasis: "Brand debt, no sales in the period" });
      continue;
    }
    const brandSales = targets.reduce((s, r) => s + Math.max(0, r.sales), 0);
    for (const r of targets) {
      const share = brandSales > 0 ? Math.max(0, r.sales) / brandSales : 1 / targets.length;
      r.totalDebts += d.totalDebts * share;
      r.balanceDue += d.balanceDue * share;
      r.debtOver3Months += over3 * share;
      r.debtBasis = targets.length === 1 ? "Brand debt" : `Brand debt shared by sales (${Math.round(share * 100)}%)`;
    }
  }
  return [...rows.values()].sort((a, b) => b.sales - a.sales || a.principal.localeCompare(b.principal));
}

export function summaryBuilders(period: PrincipalPeriod, debtAsOf: string | null): Record<string, (r: SummaryRow) => Cell> {
  return {
    Principal: (r) => r.principal,
    "Principal Brand": (r) => brandOf(r.principal),
    "Period Start": () => iso(period.start),
    "Period End": () => iso(new Date(period.end.getTime() - DAY_MS)),
    Sales: (r) => round(r.sales),
    Target: (r) => (r.target ? round(r.target.toDate) : null),
    "Achievement %": (r) => (r.target ? pct(r.sales, r.target.toDate) : null),
    "Variance To Target": (r) => (r.target ? round(r.sales - r.target.toDate) : null),
    "Full Target": (r) => (r.target ? round(r.target.full) : null),
    "Full Target Achievement %": (r) => (r.target ? pct(r.sales, r.target.full) : null),
    "Balance To Full Target": (r) => (r.target ? round(Math.max(0, r.target.full - r.sales)) : null),
    "Working Days Left": (r) => (r.target ? r.target.daysLeft : null),
    "Required Sales Per Working Day": (r) =>
      r.target && r.target.daysLeft > 0 ? round(Math.max(0, r.target.full - r.sales) / r.target.daysLeft) : null,
    "Gross Profit": (r) => round(r.grossProfit),
    "GP %": (r) => pct(r.grossProfit, r.sales),
    "Invoiced (Incl VAT)": (r) => round(r.invoiced),
    "Credit Notes (Incl VAT)": (r) => round(r.creditNotes),
    "Collected On These Invoices": (r) => round(r.collected),
    "Collection %": (r) => pct(r.collected, r.invoiced),
    "Still Owed On These Invoices": (r) => round(r.invoiced - r.collected),
    "Total Debts": (r) => round(r.totalDebts),
    "Balance Due": (r) => round(r.balanceDue),
    "Debt Over 3 Months": (r) => round(r.debtOver3Months),
    "Debt Over 3 Months %": (r) => pct(r.debtOver3Months, r.balanceDue),
    "Debt Basis": (r) => r.debtBasis,
    "Debt As Of": () => debtAsOf,
    Invoices: (r) => r.invoices,
    "Outlets Sold To": (r) => r.outlets,
    "Sales Per Outlet": (r) => (r.outlets > 0 ? round(r.sales / r.outlets) : null),
    "SKUs Sold": (r) => r.skusSold,
    "Good SKUs": (r) => r.goodSkus,
    "Average SKUs": (r) => r.averageSkus,
    "Bad SKUs": (r) => r.badSkus,
    "SKUs With Stock Not Selling": (r) => r.stuckSkus,
    "Top SKU": (r) => r.topSku,
    "Top SKU Sales": (r) => round(r.topSkuSales),
    "Purchased Qty (Pieces)": (r) => round(r.purchasedQty),
    "Purchased Value": (r) => round(r.purchasedValue),
    "Sold Qty (Pieces)": (r) => round(r.soldQty),
    "Sell-through %": (r) => pct(r.soldQty, r.purchasedQty),
    "On Hand Value": (r) => round(r.onHandValue),
  };
}

// ---- Monthly sales vs target (the principal-monthly feed) ----

export interface MonthlyPeriod {
  value: string;
  /** First day of the first month, and tomorrow (Nairobi). */
  start: Date;
  end: Date;
  /** The months covered, yyyy-mm, oldest first; the last is the running month. */
  months: string[];
  label: string;
}

/** Whole months up to and including this one: the year to date, or the last 12, 6 or 3. */
export function resolveMonthlyPeriod(value: string | null | undefined, now: Date = new Date()): MonthlyPeriod {
  const today = nairobiToday(now);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const known = PRINCIPAL_MONTHLY_PERIODS.find((p) => p.value === value)?.value ?? "ytd";
  const count = known === "last12" ? 12 : known === "last6" ? 6 : known === "last3" ? 3 : m + 1;
  const start = utc(y, m - count + 1, 1);
  const months = Array.from({ length: count }, (_, i) => iso(utc(y, m - count + 1 + i, 1)).slice(0, 7));
  const label = PRINCIPAL_MONTHLY_PERIODS.find((p) => p.value === known)!.label;
  return { value: known, start, end: new Date(today.getTime() + DAY_MS), months, label: `${label} (${months[0]} to ${months[months.length - 1]})` };
}

export interface MonthlySales {
  month: string;
  principal: string;
  sales: number;
  grossProfit: number;
}

export interface MonthlyTargetRow {
  month: string;
  principal: string;
  sales: number;
  grossProfit: number;
  /** The month's whole value target; null when the principal has none that month. */
  target: number | null;
  workingDays: number;
  elapsed: number;
  complete: boolean;
}

/** One row per principal per month: the month's sales against its own target. Each month's working days (Kenyan calendar) and how many
 *  have passed by today give the target to date of the running month. A principal with a target and no sales that month still gets a row. */
export function monthlyVsTarget(sales: MonthlySales[], targets: MonthTarget[], months: string[], now: Date = new Date()): MonthlyTargetRow[] {
  const today = iso(nairobiToday(now));
  const wanted = new Set(months);
  const calendar = new Map<string, { total: number; elapsed: number; complete: boolean }>();
  for (const month of months) {
    const [y, m] = month.split("-").map(Number);
    let total = 0;
    let elapsed = 0;
    for (let d = utc(y, m - 1, 1); d < utc(y, m, 1); d = new Date(d.getTime() + DAY_MS)) {
      if (!isKenyaWorkingDay(iso(d))) continue;
      total += 1;
      if (iso(d) <= today) elapsed += 1;
    }
    calendar.set(month, { total, elapsed, complete: iso(new Date(utc(y, m, 1).getTime() - DAY_MS)) < today });
  }
  const rows = new Map<string, MonthlyTargetRow>();
  const row = (month: string, principal: string) => {
    const key = `${month}|${targetKey(principal)}`;
    let r = rows.get(key);
    if (!r) {
      const c = calendar.get(month)!;
      r = { month, principal: principal.trim(), sales: 0, grossProfit: 0, target: null, workingDays: c.total, elapsed: c.elapsed, complete: c.complete };
      rows.set(key, r);
    }
    return r;
  };
  for (const s of sales) {
    if (!wanted.has(s.month)) continue;
    const r = row(s.month, s.principal);
    r.sales += s.sales;
    r.grossProfit += s.grossProfit;
  }
  for (const t of targets) {
    if (!wanted.has(t.month) || !Number.isFinite(t.target)) continue;
    const r = row(t.month, t.principal);
    r.target = (r.target ?? 0) + t.target;
  }
  return [...rows.values()].sort((a, b) => a.month.localeCompare(b.month) || a.principal.localeCompare(b.principal));
}

export const MONTHLY_TARGET_BUILDERS: Record<string, (r: MonthlyTargetRow) => Cell> = (() => {
  const toDate = (r: MonthlyTargetRow) => (r.target === null ? null : r.complete || r.workingDays === 0 ? r.target : (r.target * r.elapsed) / r.workingDays);
  return {
    Month: (r) => r.month,
    "Month Start": (r) => `${r.month}-01`,
    "Month Status": (r) => (r.complete ? "Complete" : "In progress"),
    Principal: (r) => r.principal,
    "Principal Brand": (r) => brandOf(r.principal),
    Sales: (r) => round(r.sales),
    Target: (r) => round(r.target),
    "Achievement %": (r) => (r.target === null ? null : pct(r.sales, r.target)),
    "Variance To Target": (r) => (r.target === null ? null : round(r.sales - r.target)),
    "Target To Date": (r) => round(toDate(r)),
    "Achievement To Date %": (r) => (r.target === null ? null : pct(r.sales, toDate(r))),
    "Variance To Date": (r) => (r.target === null ? null : round(r.sales - toDate(r)!)),
    "Gross Profit": (r) => round(r.grossProfit),
    "GP %": (r) => pct(r.grossProfit, r.sales),
    "Working Days": (r) => r.workingDays,
    "Working Days Elapsed": (r) => r.elapsed,
  };
})();
