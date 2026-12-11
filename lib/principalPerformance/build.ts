// Principal performance feeds for a SharePoint workbook (/api/feeds principal-daily, principal-outlets, principal-skus, principal-debt):
// sales, collections, outlets, SKU performance and stock, by principal. Pure: periods, the Good / Average / Bad SKU rules and the CSV
// columns, so they are testable without a database. lib/principalPerformance/load.ts reads SAP's synced tables.
import { normalizePrincipalKey } from "@/lib/normalize";
import { PRINCIPAL_PERIODS } from "@/lib/dataFeedScript";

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

export const OUTLET_BUILDERS: Record<string, (r: OutletRow) => Cell> = {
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
  Invoices: (r) => r.invoices,
  Sales: (r) => round(r.sales),
  "Gross Profit": (r) => round(r.grossProfit),
  "SKUs Bought": (r) => r.skus,
  "Qty (Pieces)": (r) => round(r.qty),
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
