// Lays the account-level P&L out as a statement: revenue, cost of sales, gross profit, other income, then the expenses SAP
// booked to the principal itself, then the principal's share of the costs SAP books to no principal (lib/plAllocation.ts),
// down to net profit. Pure, so the arithmetic is testable apart from the screen.
import type { AccountPLSummary } from "./timeIntelligence";

export type PLStatementLineKind = "line" | "subtotal" | "total" | "heading";

export interface PLStatementLine {
  kind: PLStatementLineKind;
  label: string;
  /** Where the line came from: SAP booked it to the principal, or it is the principal's share of a cost booked to no principal. */
  basis?: "Direct" | "Allocated";
  amount: number | null;
  /** Percent of revenue; null when there is no revenue or the line is a heading. */
  pctOfRevenue: number | null;
}

const byLargest = (a: AccountPLSummary, b: AccountPLSummary) => Math.abs(b.amount) - Math.abs(a.amount) || a.accountCode.localeCompare(b.accountCode);
const sum = (rows: AccountPLSummary[]) => rows.reduce((total, row) => total + row.amount, 0);
const label = (row: AccountPLSummary) => (row.accountName ? `${row.accountCode} — ${row.accountName}` : row.accountCode);

export function buildPLStatement(accounts: AccountPLSummary[]): PLStatementLine[] {
  const revenueRows = accounts.filter((a) => a.lineType === "REVENUE").sort(byLargest);
  const cogsRows = accounts.filter((a) => a.lineType === "COGS").sort(byLargest);
  const otherRows = accounts.filter((a) => a.lineType === "OTHER_INCOME").sort(byLargest);
  const directRows = accounts.filter((a) => a.lineType === "EXPENSE" && a.basis === "DIRECT").sort(byLargest);
  const allocatedRows = accounts.filter((a) => a.lineType === "EXPENSE" && a.basis === "ALLOCATED").sort(byLargest);

  const revenue = sum(revenueRows);
  const cogs = sum(cogsRows);
  const grossProfit = revenue - cogs;
  const otherIncome = sum(otherRows);
  const totalIncome = grossProfit + otherIncome;
  const directExpenses = sum(directRows);
  const allocatedExpenses = sum(allocatedRows);
  const netProfit = totalIncome - directExpenses - allocatedExpenses;

  const pct = (amount: number) => (revenue > 0 ? Math.round((amount / revenue) * 1000) / 10 : null);
  const lines: PLStatementLine[] = [];
  const heading = (text: string) => lines.push({ kind: "heading", label: text, amount: null, pctOfRevenue: null });
  const detail = (rows: AccountPLSummary[]) => {
    for (const row of rows) lines.push({ kind: "line", label: label(row), basis: row.basis === "ALLOCATED" ? "Allocated" : "Direct", amount: row.amount, pctOfRevenue: pct(row.amount) });
  };
  const total = (kind: "subtotal" | "total", text: string, amount: number) => lines.push({ kind, label: text, amount, pctOfRevenue: pct(amount) });

  heading("Revenue");
  detail(revenueRows);
  total("subtotal", "Total revenue", revenue);
  heading("Cost of sales");
  detail(cogsRows);
  total("subtotal", "Total cost of sales", cogs);
  total("total", "Gross profit", grossProfit);
  if (otherRows.length > 0) {
    heading("Other income");
    detail(otherRows);
    total("subtotal", "Total other income", otherIncome);
  }
  total("total", "Total income", totalIncome);
  heading("Expenses booked to this principal");
  detail(directRows);
  total("subtotal", "Direct expenses", directExpenses);
  if (allocatedRows.length > 0) {
    heading("Share of costs booked to no principal (allocated by revenue share)");
    detail(allocatedRows);
    total("subtotal", "Allocated shared costs", allocatedExpenses);
  }
  total("subtotal", "Total expenses", directExpenses + allocatedExpenses);
  total("total", "Net profit", netProfit);
  return lines;
}
