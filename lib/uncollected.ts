// Financials > Uncollected: the invoices of a period that SAP still shows as unpaid (Sales Collection's Uncollected column), aged and
// grouped by principal, sales rep and customer. The figures come from the same per-invoice pass as Sales Collection
// (lib/salesCollectionsReport.ts), so this tab's total always equals that tab's Uncollected for the same filters.

import { reportLabel, type SalesCollectionFilters } from "@/lib/salesCollections";

/** Age of an uncollected invoice: days from its invoice date to the as-at day. The first band is Sales Collection's "current" window. */
export const AGE_BUCKETS = ["0–30 days", "31–60 days", "61–90 days", "Over 90 days"] as const;
export type AgeBuckets = [number, number, number, number];

export function ageBucket(days: number): 0 | 1 | 2 | 3 {
  if (days <= 30) return 0;
  if (days <= 60) return 1;
  if (days <= 90) return 2;
  return 3;
}

/** One uncollected invoice, for one of the principals on it (its share of the invoice by gross). */
export interface UncollectedLine {
  docNum: string;
  docDate: string;
  dueDate: string | null;
  cardCode: string;
  cardName: string;
  salesEmployee: string;
  /** The principal as sales name it ("Mars-Nairobi"). */
  principal: string;
  /** The principal as the Sales Collection Report names it ("Mars"). */
  reportPrincipal: string;
  sharePct: number;
  invoiceAmount: number;
  uncollected: number;
  pdcNotYetDue: number;
  daysOutstanding: number;
  /** Days past the due date; null when not yet due or no due date. */
  daysOverdue: number | null;
}

const DAY_MS = 86_400_000;
const round2 = (v: number) => Math.round(v * 100) / 100;
const dayMs = (day: string) => new Date(`${day}T00:00:00.000Z`).getTime();

export interface UncollectedLineInput {
  docNum: string;
  docDate: string;
  dueDate: string | null;
  cardCode: string;
  cardName: string;
  salesEmployee: string;
  principal: string;
  share: number;
  docTotal: number;
  uncollected: number;
  pdcPending: number;
}

/** Shares one invoice's figures to a principal and works out its age as at the as-at day. */
export function toUncollectedLine(r: UncollectedLineInput, asAt: string): UncollectedLine {
  const asAtMs = dayMs(asAt);
  const overdue = r.dueDate ? Math.round((asAtMs - dayMs(r.dueDate)) / DAY_MS) : null;
  return {
    docNum: r.docNum,
    docDate: r.docDate,
    dueDate: r.dueDate,
    cardCode: r.cardCode,
    cardName: r.cardName,
    salesEmployee: r.salesEmployee.trim() || "No sales employee",
    principal: r.principal,
    reportPrincipal: reportLabel(r.principal, []),
    sharePct: Math.round(r.share * 1000) / 10,
    invoiceAmount: round2(r.docTotal * r.share),
    uncollected: round2(r.uncollected * r.share),
    pdcNotYetDue: round2(r.pdcPending * r.share),
    daysOutstanding: Math.max(0, Math.round((asAtMs - dayMs(r.docDate)) / DAY_MS)),
    daysOverdue: overdue !== null && overdue > 0 ? overdue : null,
  };
}

export interface UncollectedGroup {
  name: string;
  /** The customer's BP code (customer groups only). */
  code: string | null;
  invoices: number;
  customers: number;
  invoiceAmount: number;
  uncollected: number;
  /** Uncollected on invoices past their due date. */
  overdue: number;
  buckets: AgeBuckets;
  oldestDays: number;
}

interface GroupAcc {
  name: string;
  code: string | null;
  invoices: Set<string>;
  customers: Set<string>;
  invoiceAmount: number;
  uncollected: number;
  overdue: number;
  buckets: AgeBuckets;
  oldestDays: number;
}

function finish(acc: GroupAcc): UncollectedGroup {
  return {
    name: acc.name,
    code: acc.code,
    invoices: acc.invoices.size,
    customers: acc.customers.size,
    invoiceAmount: round2(acc.invoiceAmount),
    uncollected: round2(acc.uncollected),
    overdue: round2(acc.overdue),
    buckets: acc.buckets.map(round2) as AgeBuckets,
    oldestDays: acc.oldestDays,
  };
}

function emptyAcc(name: string, code: string | null): GroupAcc {
  return { name, code, invoices: new Set(), customers: new Set(), invoiceAmount: 0, uncollected: 0, overdue: 0, buckets: [0, 0, 0, 0], oldestDays: 0 };
}

function add(acc: GroupAcc, line: UncollectedLine) {
  acc.invoices.add(line.docNum);
  acc.customers.add(line.cardCode);
  acc.invoiceAmount += line.invoiceAmount;
  acc.uncollected += line.uncollected;
  if (line.daysOverdue !== null) acc.overdue += line.uncollected;
  acc.buckets[ageBucket(line.daysOutstanding)] += line.uncollected;
  acc.oldestDays = Math.max(acc.oldestDays, line.daysOutstanding);
}

/** Groups lines by a key, largest uncollected first. */
export function groupUncollected(lines: UncollectedLine[], keyOf: (l: UncollectedLine) => { key: string; name: string; code?: string }): UncollectedGroup[] {
  const groups = new Map<string, GroupAcc>();
  for (const line of lines) {
    const { key, name, code } = keyOf(line);
    let acc = groups.get(key);
    if (!acc) {
      acc = emptyAcc(name, code ?? null);
      groups.set(key, acc);
    }
    add(acc, line);
  }
  return [...groups.values()].map(finish).sort((a, b) => b.uncollected - a.uncollected || a.name.localeCompare(b.name));
}

export interface UncollectedBreakdown {
  total: UncollectedGroup;
  byPrincipal: UncollectedGroup[];
  bySalesRep: UncollectedGroup[];
  byCustomer: UncollectedGroup[];
}

/** Principals shown by name on the Uncollected screen; the rest are grouped into one "Others" row. */
export const TOP_UNCOLLECTED_PRINCIPALS = 5;

/** The principals beyond the top n (by uncollected) as one "Others" group, worked out from the lines so its invoice and customer
 *  counts are distinct (an invoice shared by two of those principals counts once). Null when at most one principal is beyond the top. */
export function principalOthers(lines: UncollectedLine[], byPrincipal: UncollectedGroup[], n: number = TOP_UNCOLLECTED_PRINCIPALS): UncollectedGroup | null {
  if (byPrincipal.length <= n + 1) return null;
  const top = new Set(byPrincipal.slice(0, n).map((g) => g.name));
  const rest = lines.filter((l) => !top.has(l.reportPrincipal));
  return groupUncollected(rest, () => ({ key: "others", name: "Others" }))[0] ?? null;
}

export function summariseUncollected(lines: UncollectedLine[]): UncollectedBreakdown {
  const total = emptyAcc("Total", null);
  for (const line of lines) add(total, line);
  return {
    total: finish(total),
    byPrincipal: groupUncollected(lines, (l) => ({ key: l.reportPrincipal, name: l.reportPrincipal })),
    bySalesRep: groupUncollected(lines, (l) => ({ key: l.salesEmployee, name: l.salesEmployee })),
    byCustomer: groupUncollected(lines, (l) => ({ key: l.cardCode, name: l.cardName || l.cardCode, code: l.cardCode })),
  };
}

/** What /api/receivables/uncollected sends the screen. */
export interface UncollectedSummary {
  filters: SalesCollectionFilters;
  buckets: readonly string[];
  sales: number;
  total: UncollectedGroup;
  byPrincipal: UncollectedGroup[];
  /** Principals beyond the top TOP_UNCOLLECTED_PRINCIPALS, as one row (null when there are not enough to group). */
  principalOthers: UncollectedGroup | null;
  bySalesRep: UncollectedGroup[];
  topCustomers: UncollectedGroup[];
  customerCount: number;
  availablePrincipals: string[];
  coverage: { lastSyncedAt: string | null; missingMonths: string[] };
}
