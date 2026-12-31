// Keeps a closed month's gross profit when its Customer & Brands rows are reloaded. Pure.
//
// SAP prices gross profit from today's purchase price list, so a reload rewrites a closed month's profit. The principal and rep tables keep
// their stored margin percentage (freezeClosedMonthCosts.ts). That does not work here: a customer's net revenue can be next to nothing after
// returns, and its percentage, applied to new sales, would be absurd. A row therefore keeps its stored profit, and only the change in its
// revenue is costed, at the principal's stored margin for the month.
import { normalizeCustomerName as normalizeName } from "@/lib/normalize";

export interface CustomerRow {
  principal: string;
  brand: string;
  sapName: string;
  customerName: string;
  revenue: number;
  grossProfit: number;
}

export interface Money {
  revenue: number;
  grossProfit: number;
}

/** One row's identity within a period, as buildRepSales.ts groups it; `period` is the day, or "" for a month. */
export const customerKey = (row: Omit<CustomerRow, "revenue" | "grossProfit">, period = "") =>
  [period, row.principal, normalizeName(row.brand), normalizeName(row.sapName), normalizeName(row.customerName)].join("|");

export function sumBy<T extends Money>(rows: T[], keyOf: (row: T) => string): Map<string, Money> {
  const sums = new Map<string, Money>();
  for (const row of rows) {
    const at = sums.get(keyOf(row)) ?? { revenue: 0, grossProfit: 0 };
    at.revenue += row.revenue;
    at.grossProfit += row.grossProfit;
    sums.set(keyOf(row), at);
  }
  return sums;
}

/** Gives every row its stored profit back. A principal with no stored margin is left as read. Mutates `rows`; returns how many were kept. */
export function keepMargins<T extends CustomerRow>(rows: T[], keyOf: (row: T) => string, stored: Map<string, Money>, principals: Map<string, Money>): number {
  let kept = 0;
  for (const row of rows) {
    const principal = principals.get(row.principal);
    if (!principal || Math.abs(principal.revenue) < 1) continue;
    const before = stored.get(keyOf(row)) ?? { revenue: 0, grossProfit: 0 };
    row.grossProfit = before.grossProfit + (row.revenue - before.revenue) * (principal.grossProfit / principal.revenue);
    kept += 1;
  }
  return kept;
}

/** Brings each group's profit to the main sales table's margin, for a month whose own profit was re-costed. The difference is spread over the
 *  group's rows by the size of their revenue. Mutates `rows`; returns how many groups were matched. */
export function matchMain<T extends CustomerRow>(rows: T[], groupOf: (row: T) => string, main: Map<string, Money>): number {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const members = groups.get(groupOf(row));
    if (members) members.push(row);
    else groups.set(groupOf(row), [row]);
  }
  let matched = 0;
  for (const [key, members] of groups) {
    const target = main.get(key);
    const size = members.reduce((sum, row) => sum + Math.abs(row.revenue), 0);
    if (!target || Math.abs(target.revenue) < 1 || size === 0) continue;
    const revenue = members.reduce((sum, row) => sum + row.revenue, 0);
    const profit = members.reduce((sum, row) => sum + row.grossProfit, 0);
    const change = (revenue / target.revenue) * target.grossProfit - profit;
    for (const row of members) row.grossProfit += change * (Math.abs(row.revenue) / size);
    matched += 1;
  }
  return matched;
}
