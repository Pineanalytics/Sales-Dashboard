// Database side of transform/customerMargins.ts: reads what is stored for a closed month and applies it to freshly read rows.
import { prisma } from "@/lib/db";
import type { MonthlyCustomerSalesRow, DailyCustomerSalesRow } from "./transform/buildRepSales";
import { customerKey, keepMargins, matchMain, sumBy } from "./transform/customerMargins";
import { isClosedMonth } from "./transform/freezeClosedMonthCosts";

const day = (date: Date) => date.toISOString().slice(0, 10);

/** Fixes the profit of one closed month's rows in place; the month still running is left as read. "keep" gives rows their stored profit,
 *  "match" brings them to the main sales tables. */
export async function applyStoredMargins(month: { year: number; monthIndex: number }, asOf: Date, mode: "keep" | "match", monthly: MonthlyCustomerSalesRow[], daily: DailyCustomerSalesRow[]): Promise<string | null> {
  if (!isClosedMonth(month.year, month.monthIndex, asOf)) return null;
  const period = { year: String(month.year), monthIndex: month.monthIndex };
  const dates = { gte: new Date(Date.UTC(month.year, month.monthIndex, 1)), lt: new Date(Date.UTC(month.year, month.monthIndex + 1, 1)) };
  const select = { principal: true, brand: true, sapName: true, customerName: true, revenue: true, grossProfit: true } as const;
  const principals = sumBy(await prisma.salesRecord.findMany({ where: period, select: { principal: true, revenue: true, grossProfit: true } }), (row) => row.principal);

  if (mode === "match") {
    const days = daily.length > 0 ? await prisma.dailySalesActual.findMany({ where: { date: dates }, select: { date: true, principal: true, revenue: true, grossProfit: true } }) : [];
    const months = matchMain(monthly, (row) => row.principal, principals);
    const matched = matchMain(daily, (row) => `${row.date}|${row.principal}`, sumBy(days, (row) => `${day(row.date)}|${row.principal}`));
    return `profit matched to the main sales tables for ${months} principals and ${matched} principal-days`;
  }

  const [storedMonths, storedDays] = await Promise.all([
    monthly.length > 0 ? prisma.brandCustomerActual.findMany({ where: period, select }) : [],
    daily.length > 0 ? prisma.dailyBrandCustomerActual.findMany({ where: { date: dates }, select: { ...select, date: true } }) : [],
  ]);
  const months = keepMargins(monthly, (row) => customerKey(row), sumBy(storedMonths, (row) => customerKey(row)), principals);
  const days = keepMargins(daily, (row) => customerKey(row, row.date), sumBy(storedDays, (row) => customerKey(row, day(row.date))), principals);
  return `stored profit kept for ${months} monthly and ${days} daily rows`;
}
