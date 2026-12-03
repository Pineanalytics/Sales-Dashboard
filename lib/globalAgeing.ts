// "Global Ageing" - a per-customer, per-Principal aged-receivables report
// matching the business's own SAP B1 query (Future / Current month / 1-12
// months ago / Over 12 months ago, bucketed by JDT1.TaxDate against an as-of
// date). Distinct from the older days-past-due ageing in lib/receivables.ts
// and lib/receivablesAgeing.ts (Current/30/60/90/Over-90 off dueDate), which
// stay as they are - this is a new, separate view, not a replacement.
//
// "Property" in the source query is this business's Principal, resolved in
// SAP from OCRD's QryGroup1-64 flags joined to OCQG (see
// scripts/db-bridge/receivables/query.ts's PROPERTY_QUERY) - stored as
// CustomerCreditProfile.principal.
//
// PDQ Cheques are the post-dated cheques held: incoming-payment cheque lines in SAP
// whose due date is after the sync date and that are not yet in a deposit. The receivables
// sync stores them one row per cheque (ReceivablesPostDatedCheque). The invoices those
// cheques already settle have left the open ledger, so
//   Total Debts = Balance Due (open ledger) + PDQ Cheques.
//
// Filters (principal, and a period) narrow the report. A period filters the open items by
// their tax (document) date and the cheques by their due date; the month buckets stay
// relative to the sync date. Because the mirror only holds what is open TODAY, a period
// answers "which invoices dated then are still unpaid", not "what was owed then". For the
// latter, `asAt` reads a month-end snapshot rebuilt from SAP's reconciliation history
// (lib/globalAgeingAsAt.ts): the same buckets, relative to that date, and the post-dated
// cheques held then (stored per customer, not per cheque, so an as-at report has no cheque list).
import { prisma } from "@/lib/db";
import { inferPrincipals, type CustomerSales, type PrincipalSource } from "@/lib/ageingPrincipalFallback";
import { AS_AT_CHEQUES, AS_AT_FUTURE, AS_AT_MONTHS_BACK, AS_AT_OVER_12, asAtDay } from "@/lib/globalAgeingAsAt";

/** The customer's assigned sales employee, read straight from SAP: OCRD.SlpCode joined to OSLP (SAP has no separate employee record to
 *  link: OSLP.EmpID is empty and the HR employee master holds one row, so the Sales Employee is the employee). */
export interface CustomerRep {
  /** SAP SlpCode, the Sales Employee's code. Blank when no rep is assigned. */
  employeeCode: string;
  /** OSLP.SlpName. Blank when no rep is assigned, or when OSLP has no such code. */
  employeeName: string;
  /** "Inactive" when SAP has the salesperson switched off or locked (those customers need reassigning), "Unknown" when OSLP does not have
   *  the code, blank when no rep is assigned. */
  sapStatus: "Active" | "Inactive" | "Unknown" | "";
}

export const NO_REP: CustomerRep = { employeeCode: "", employeeName: "", sapStatus: "" };

/** Turns an OCRD.SlpCode into the assigned SAP employee, from the SAP salesperson list. Pure, so it is directly testable. */
export function buildCustomerRepResolver(sapReps: { slpCode: number; name: string; active: boolean }[]): (slpCode: number | null | undefined) => CustomerRep {
  const bySlp = new Map(sapReps.map((r) => [r.slpCode, r]));
  return (slpCode) => {
    if (slpCode === null || slpCode === undefined || slpCode <= 0) return NO_REP;
    const rep = bySlp.get(slpCode);
    if (!rep) return { employeeCode: String(slpCode), employeeName: "", sapStatus: "Unknown" };
    return { employeeCode: String(slpCode), employeeName: rep.name.trim(), sapStatus: rep.active ? "Active" : "Inactive" };
  };
}

export interface GlobalAgeingBuckets {
  future: number;
  currentMonth: number;
  /** Index 0 = 1 month ago ... index 11 = 12 months ago. */
  monthsAgo: number[];
  over12: number;
}

export interface GlobalAgeingRow {
  totalDebts: number;
  pdqCheques: number;
  balanceDue: number;
  buckets: GlobalAgeingBuckets;
}

export interface GlobalAgeingCustomerRow extends GlobalAgeingRow {
  customerCode: string;
  customerName: string;
  principal: string;
  /** Where the principal came from: SAP's Property flag, inferred from what the customer buys, or still unclassified. */
  principalSource: PrincipalSource;
  /** The customer's assigned sales employee in SAP. Blank when none. */
  rep: CustomerRep;
}

export interface GlobalAgeingPrincipalRow extends GlobalAgeingRow {
  principal: string;
}

export interface GlobalAgeingChequeRow {
  customerCode: string;
  customerName: string;
  principal: string;
  rep: CustomerRep;
  paymentNo: number;
  chequeNumber: number | null;
  bankCode: string | null;
  /** yyyy-MM-dd */
  dueDate: string;
  amount: number;
}

/** Principal and period narrowing. No principals means all of them; a null bound is open-ended. */
export interface GlobalAgeingFilters {
  principals: string[];
  from: Date | null;
  to: Date | null;
  /** A stored month end to show the debt as at; when set, from/to do not apply. */
  asAt?: Date | null;
}

export const NO_FILTERS: GlobalAgeingFilters = { principals: [], from: null, to: null };

export interface GlobalAgeingReport {
  asOf: string;
  /** 12 labels, index 0 = 1 month ago ... index 11 = 12 months ago (e.g. "Sep 2026"). */
  monthLabels: string[];
  currentMonthLabel: string;
  byPrincipal: GlobalAgeingPrincipalRow[];
  byCustomer: GlobalAgeingCustomerRow[];
  cheques: GlobalAgeingChequeRow[];
  grandTotal: GlobalAgeingRow;
  /** Every principal that has a balance or a cheque, whatever the filters, for the filter's options. */
  availablePrincipals: string[];
  /** Month ends (yyyy-MM-dd) that have an as-at snapshot, oldest first. */
  asAtDates: string[];
  /** For an as-at report: whether the chosen snapshot has its post-dated cheques stored. Without them Total Debts and PDQ Cheques
   *  would read as if no cheque was held, so the screen and the export leave them out. Always true for a live report. */
  asAtChequesStored: boolean;
  filters: { principals: string[]; from: string | null; to: string | null; asAt?: string };
}

/** What the screen needs: the pivot and totals, without the thousands of customer and cheque rows (those go in the Excel report). */
export interface GlobalAgeingSummary {
  asOf: string;
  monthLabels: string[];
  currentMonthLabel: string;
  byPrincipal: GlobalAgeingPrincipalRow[];
  grandTotal: GlobalAgeingRow;
  availablePrincipals: string[];
  asAtDates: string[];
  asAtChequesStored: boolean;
  filters: GlobalAgeingReport["filters"];
  customerCount: number;
  chequeCount: number;
  /** Customers with a balance whose principal was inferred from their sales, or is still unclassified, and their total debts. */
  principalNotes: { inferredCustomers: number; inferredDebts: number; unclassifiedCustomers: number; unclassifiedDebts: number };
}

export const UNCLASSIFIED_PRINCIPAL = "Unclassified";
const ZERO_TOLERANCE = 0.005;

function emptyBuckets(): GlobalAgeingBuckets {
  return { future: 0, currentMonth: 0, monthsAgo: new Array(12).fill(0), over12: 0 };
}

function addBuckets(target: GlobalAgeingBuckets, from: GlobalAgeingBuckets): void {
  target.future += from.future;
  target.currentMonth += from.currentMonth;
  for (let i = 0; i < 12; i++) target.monthsAgo[i] += from.monthsAgo[i];
  target.over12 += from.over12;
}

function bucketSum(buckets: GlobalAgeingBuckets): number {
  return buckets.future + buckets.currentMonth + buckets.monthsAgo.reduce((sum, v) => sum + v, 0) + buckets.over12;
}

/** Calendar-month difference, asOf minus taxDate - 0 = same month, positive = taxDate in the past,
 *  negative = taxDate in the future. Matches the source SQL's DATEDIFF(MONTH, TaxDate, asOf). */
export function monthsBetween(asOf: Date, taxDate: Date): number {
  return (asOf.getUTCFullYear() * 12 + asOf.getUTCMonth()) - (taxDate.getUTCFullYear() * 12 + taxDate.getUTCMonth());
}

/** Adds one open item's balance into the right bucket, in place. */
export function assignToBucket(buckets: GlobalAgeingBuckets, asOf: Date, taxDate: Date, amount: number): void {
  const diff = monthsBetween(asOf, taxDate);
  if (diff < 0) buckets.future += amount;
  else if (diff === 0) buckets.currentMonth += amount;
  else if (diff <= 12) buckets.monthsAgo[diff - 1] += amount;
  else buckets.over12 += amount;
}

export function monthLabels(asOf: Date): string[] {
  const labels: string[] = [];
  for (let i = 1; i <= 12; i++) {
    const d = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - i, 1));
    labels.push(d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }));
  }
  return labels;
}

export function currentMonthLabel(asOf: Date): string {
  return asOf.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export interface GlobalAgeingOpenItemInput {
  customerCode: string;
  taxDate: Date | null;
  postingDate: Date;
  openBalance: number;
}
export interface GlobalAgeingCustomerInput {
  customerCode: string;
  customerName: string;
  principal: string | null;
  /** Set when the principal was inferred from sales rather than read from SAP's Property flags. */
  principalSource?: PrincipalSource;
  /** OCRD.SlpCode, the customer's assigned sales employee in SAP. */
  slpCode?: number | null;
}
export interface GlobalAgeingChequeInput {
  customerCode: string;
  paymentNo: number;
  chequeNumber: number | null;
  bankCode: string | null;
  dueDate: Date;
  amount: number;
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** Whether a date falls inside the period (inclusive of both days; a null bound is open). */
export function withinPeriod(date: Date, from: Date | null, to: Date | null): boolean {
  const t = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (from && t < from.getTime()) return false;
  if (to && t > to.getTime()) return false;
  return true;
}

/** Pure builder - no DB access, so the bucketing math is directly testable.
 *  getGlobalAgeingReport() below is the thin DB-reading wrapper. */
export function buildGlobalAgeingReport(
  asOf: Date,
  openItems: GlobalAgeingOpenItemInput[],
  customers: GlobalAgeingCustomerInput[],
  cheques: GlobalAgeingChequeInput[],
  filters: GlobalAgeingFilters = NO_FILTERS,
  repOf: (slpCode: number | null | undefined) => CustomerRep = () => NO_REP
): GlobalAgeingReport {
  const { principalAllowed } = principalTools(customers, filters);
  const withActivity = new Set<string>([...openItems.map((i) => i.customerCode), ...cheques.map((c) => c.customerCode)]);

  const bucketsByCustomer = new Map<string, GlobalAgeingBuckets>();
  for (const item of openItems) {
    if (!principalAllowed(item.customerCode)) continue;
    // Falls back to postingDate for any row synced before taxDate was added.
    const date = item.taxDate ?? item.postingDate;
    if (!withinPeriod(date, filters.from, filters.to)) continue;
    let buckets = bucketsByCustomer.get(item.customerCode);
    if (!buckets) {
      buckets = emptyBuckets();
      bucketsByCustomer.set(item.customerCode, buckets);
    }
    assignToBucket(buckets, asOf, date, item.openBalance);
  }

  return assembleReport(asOf, bucketsByCustomer, withActivity, customers, cheques, filters, repOf);
}

/** One customer's as-at buckets from the stored rows (bucket numbers as in lib/globalAgeingAsAt.ts). */
export function bucketsFromAsAtRows(rows: { customerCode: string; bucket: number; amount: number }[]): Map<string, GlobalAgeingBuckets> {
  const byCustomer = new Map<string, GlobalAgeingBuckets>();
  for (const row of rows) {
    const buckets = byCustomer.get(row.customerCode) ?? emptyBuckets();
    if (row.bucket === AS_AT_FUTURE) buckets.future += row.amount;
    else if (row.bucket === 0) buckets.currentMonth += row.amount;
    else if (row.bucket >= 1 && row.bucket <= AS_AT_MONTHS_BACK) buckets.monthsAgo[row.bucket - 1] += row.amount;
    else if (row.bucket === AS_AT_OVER_12) buckets.over12 += row.amount;
    else continue;
    byCustomer.set(row.customerCode, buckets);
  }
  return byCustomer;
}

/** Each customer's post-dated cheques held at the snapshot date, from the stored rows (bucket AS_AT_CHEQUES). */
export function chequesFromAsAtRows(rows: { customerCode: string; bucket: number; amount: number }[]): Map<string, number> {
  const byCustomer = new Map<string, number>();
  for (const row of rows) {
    if (row.bucket === AS_AT_CHEQUES) byCustomer.set(row.customerCode, (byCustomer.get(row.customerCode) ?? 0) + row.amount);
  }
  return byCustomer;
}

/** The report as at a stored month end: what customers owed then, in the same buckets, relative to that date, plus the
 *  post-dated cheques held then (per customer; there is no cheque list). A period does not apply, so only the principal
 *  filter does. A snapshot saved before cheques were stored has none, which `asAtChequesStored` reports. */
export function buildAsAtReport(
  asOf: Date,
  rows: { customerCode: string; bucket: number; amount: number }[],
  customers: GlobalAgeingCustomerInput[],
  filters: GlobalAgeingFilters = NO_FILTERS,
  repOf: (slpCode: number | null | undefined) => CustomerRep = () => NO_REP
): GlobalAgeingReport {
  const { principalAllowed } = principalTools(customers, filters);
  const all = bucketsFromAsAtRows(rows);
  const cheques = chequesFromAsAtRows(rows);
  const wanted = new Map(Array.from(all).filter(([code]) => principalAllowed(code)));
  const wantedCheques = new Map(Array.from(cheques).filter(([code]) => principalAllowed(code)));
  const withActivity = new Set<string>([...all.keys(), ...cheques.keys()]);
  const report = assembleReport(asOf, wanted, withActivity, customers, [], { ...filters, from: null, to: null, asAt: asOf }, repOf, wantedCheques);
  return { ...report, asAtChequesStored: rows.some((row) => row.bucket === AS_AT_CHEQUES) };
}

function principalTools(customers: GlobalAgeingCustomerInput[], filters: GlobalAgeingFilters) {
  const customerByCode = new Map(customers.map((c) => [c.customerCode, c]));
  const principalOf = (code: string) => customerByCode.get(code)?.principal?.trim() || UNCLASSIFIED_PRINCIPAL;
  const wanted = new Set(filters.principals.map((p) => p.trim().toLowerCase()).filter(Boolean));
  return { principalOf, principalAllowed: (code: string) => wanted.size === 0 || wanted.has(principalOf(code).toLowerCase()) };
}

/** The shared tail of both builders: cheques, per-customer rows, the per-principal pivot and the grand total. */
function assembleReport(
  asOf: Date,
  bucketsByCustomer: Map<string, GlobalAgeingBuckets>,
  withActivity: Set<string>,
  customers: GlobalAgeingCustomerInput[],
  cheques: GlobalAgeingChequeInput[],
  filters: GlobalAgeingFilters,
  repOf: (slpCode: number | null | undefined) => CustomerRep,
  /** An as-at report's cheques, already per customer and principal-filtered (it has no individual cheques). */
  storedPdqByCode: Map<string, number> | null = null
): GlobalAgeingReport {
  const customerByCode = new Map(customers.map((c) => [c.customerCode, c]));
  const { principalOf, principalAllowed } = principalTools(customers, filters);
  // Every principal that has anything, before any filter, so the filter always offers the full list.
  const availablePrincipals = Array.from(new Set(Array.from(withActivity).map(principalOf))).sort((a, b) => a.localeCompare(b));

  const chequeRows: GlobalAgeingChequeRow[] = [];
  const pdqByCode = new Map<string, number>(storedPdqByCode ?? []);
  for (const cheque of cheques) {
    if (!principalAllowed(cheque.customerCode) || !withinPeriod(cheque.dueDate, filters.from, filters.to)) continue;
    pdqByCode.set(cheque.customerCode, (pdqByCode.get(cheque.customerCode) ?? 0) + cheque.amount);
    chequeRows.push({
      customerCode: cheque.customerCode,
      customerName: customerByCode.get(cheque.customerCode)?.customerName ?? cheque.customerCode,
      principal: principalOf(cheque.customerCode),
      rep: repOf(customerByCode.get(cheque.customerCode)?.slpCode),
      paymentNo: cheque.paymentNo,
      chequeNumber: cheque.chequeNumber,
      bankCode: cheque.bankCode,
      dueDate: isoDay(cheque.dueDate),
      amount: cheque.amount,
    });
  }
  chequeRows.sort((a, b) => (a.principal === b.principal ? a.customerName.localeCompare(b.customerName) || a.dueDate.localeCompare(b.dueDate) : a.principal.localeCompare(b.principal)));

  const allCodes = new Set<string>([...bucketsByCustomer.keys(), ...pdqByCode.keys()]);
  const byCustomer: GlobalAgeingCustomerRow[] = [];
  for (const code of allCodes) {
    const buckets = bucketsByCustomer.get(code) ?? emptyBuckets();
    const balanceDue = bucketSum(buckets);
    const pdqCheques = pdqByCode.get(code) ?? 0;
    if (Math.abs(balanceDue) <= ZERO_TOLERANCE && Math.abs(pdqCheques) <= ZERO_TOLERANCE) continue;
    const customer = customerByCode.get(code);
    byCustomer.push({
      customerCode: code,
      customerName: customer?.customerName ?? code,
      principal: principalOf(code),
      principalSource: customer?.principalSource ?? (customer?.principal?.trim() ? "SAP Property" : "Unclassified"),
      rep: repOf(customer?.slpCode),
      totalDebts: balanceDue + pdqCheques,
      pdqCheques,
      balanceDue,
      buckets,
    });
  }
  byCustomer.sort((a, b) => (a.principal === b.principal ? a.customerName.localeCompare(b.customerName) : a.principal.localeCompare(b.principal)));

  const principalMap = new Map<string, GlobalAgeingPrincipalRow>();
  for (const row of byCustomer) {
    let principalRow = principalMap.get(row.principal);
    if (!principalRow) {
      principalRow = { principal: row.principal, totalDebts: 0, pdqCheques: 0, balanceDue: 0, buckets: emptyBuckets() };
      principalMap.set(row.principal, principalRow);
    }
    principalRow.totalDebts += row.totalDebts;
    principalRow.pdqCheques += row.pdqCheques;
    principalRow.balanceDue += row.balanceDue;
    addBuckets(principalRow.buckets, row.buckets);
  }
  const byPrincipal = Array.from(principalMap.values()).sort((a, b) => b.totalDebts - a.totalDebts);

  const grandTotal: GlobalAgeingRow = { totalDebts: 0, pdqCheques: 0, balanceDue: 0, buckets: emptyBuckets() };
  for (const row of byPrincipal) {
    grandTotal.totalDebts += row.totalDebts;
    grandTotal.pdqCheques += row.pdqCheques;
    grandTotal.balanceDue += row.balanceDue;
    addBuckets(grandTotal.buckets, row.buckets);
  }

  return {
    asOf: asOf.toISOString(),
    monthLabels: monthLabels(asOf),
    currentMonthLabel: currentMonthLabel(asOf),
    byPrincipal,
    byCustomer,
    cheques: chequeRows,
    grandTotal,
    availablePrincipals,
    asAtDates: [],
    asAtChequesStored: true,
    filters: {
      principals: [...filters.principals],
      from: filters.from ? isoDay(filters.from) : null,
      to: filters.to ? isoDay(filters.to) : null,
      ...(filters.asAt ? { asAt: isoDay(filters.asAt) } : {}),
    },
  };
}

/** The screen's view of a report: the pivot, without the customer and cheque rows. */
export function toSummary(report: GlobalAgeingReport): GlobalAgeingSummary {
  return {
    asOf: report.asOf,
    monthLabels: report.monthLabels,
    currentMonthLabel: report.currentMonthLabel,
    byPrincipal: report.byPrincipal,
    grandTotal: report.grandTotal,
    availablePrincipals: report.availablePrincipals,
    asAtDates: report.asAtDates,
    asAtChequesStored: report.asAtChequesStored,
    filters: report.filters,
    customerCount: report.byCustomer.length,
    chequeCount: report.cheques.length,
    principalNotes: {
      inferredCustomers: report.byCustomer.filter((c) => c.principalSource === "Inferred from sales").length,
      inferredDebts: report.byCustomer.filter((c) => c.principalSource === "Inferred from sales").reduce((sum, c) => sum + c.totalDebts, 0),
      unclassifiedCustomers: report.byCustomer.filter((c) => c.principalSource === "Unclassified").length,
      unclassifiedDebts: report.byCustomer.filter((c) => c.principalSource === "Unclassified").reduce((sum, c) => sum + c.totalDebts, 0),
    },
  };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_ONLY = /^\d{4}-(0[1-9]|1[0-2])$/;

function parseDay(value: string): Date | null {
  if (!DATE_ONLY.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || isoDay(date) !== value ? null : date;
}

/** Reads the filters off a request: `principal` (repeated or comma-separated), and a period as either `month=yyyy-MM` or `from` / `to`
 *  (yyyy-MM-dd, either may be left out). A month wins over from/to. */
export function parseGlobalAgeingFilters(params: URLSearchParams): { filters: GlobalAgeingFilters; error: string | null } {
  const principals = Array.from(new Set(params.getAll("principal").flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean)));
  const month = (params.get("month") ?? "").trim();
  const fromText = (params.get("from") ?? "").trim();
  const toText = (params.get("to") ?? "").trim();
  const asAtText = (params.get("asAt") ?? "").trim();
  let from: Date | null = null;
  let to: Date | null = null;
  if (asAtText) {
    // The debt as at a stored month end; a period does not apply to it.
    const asAt = parseDay(asAtText);
    if (!asAt) return { filters: NO_FILTERS, error: "The as-at date must look like 2026-10-31." };
    return { filters: { principals, from: null, to: null, asAt }, error: null };
  }
  if (month) {
    if (!MONTH_ONLY.test(month)) return { filters: NO_FILTERS, error: "The month must look like 2026-09." };
    const [year, monthNumber] = month.split("-").map(Number);
    from = new Date(Date.UTC(year, monthNumber - 1, 1));
    to = new Date(Date.UTC(year, monthNumber, 0));
  } else {
    if (fromText) {
      from = parseDay(fromText);
      if (!from) return { filters: NO_FILTERS, error: "The from date must look like 2026-09-01." };
    }
    if (toText) {
      to = parseDay(toText);
      if (!to) return { filters: NO_FILTERS, error: "The to date must look like 2026-09-30." };
    }
    if (from && to && from.getTime() > to.getTime()) return { filters: NO_FILTERS, error: "The from date is after the to date." };
  }
  return { filters: { principals, from, to }, error: null };
}

/** The filters in words, for the Excel report's cover sheet and the file name. */
export function describeFilters(filters: GlobalAgeingFilters): { principals: string; period: string; slug: string } {
  const principals = filters.principals.length === 0 ? "All principals" : filters.principals.join(", ");
  const period = filters.asAt ? `As at ${isoDay(filters.asAt)}` : filters.from && filters.to ? `${isoDay(filters.from)} to ${isoDay(filters.to)}` : filters.from ? `From ${isoDay(filters.from)}` : filters.to ? `Up to ${isoDay(filters.to)}` : "All dates";
  const parts: string[] = [];
  if (filters.principals.length > 0) parts.push(filters.principals.length === 1 ? filters.principals[0].toLowerCase().replace(/[^a-z0-9]+/g, "-") : `${filters.principals.length}-principals`);
  if (filters.asAt) parts.push(`as-at-${isoDay(filters.asAt)}`);
  else if (filters.from || filters.to) parts.push(`${filters.from ? isoDay(filters.from) : "start"}_${filters.to ? isoDay(filters.to) : "end"}`);
  return { principals, period, slug: parts.join("-") };
}

/** Whether the as-at month end that was asked for has no stored snapshot (the report would be empty, not zero). */
export function asAtSnapshotMissing(report: GlobalAgeingReport, filters: GlobalAgeingFilters): boolean {
  return !!filters.asAt && !report.asAtDates.includes(isoDay(filters.asAt));
}

export const AS_AT_MISSING_MESSAGE = "No month-end snapshot is stored for that date yet. Pick one of the listed month ends.";

/** The live report is "as of" the latest receivables sync: ReceivableOpenItem is a full-replace mirror of SAP's current
 *  state, so it cannot say what was owed on a past date. That is what `filters.asAt` is for: it reads the stored
 *  month-end snapshot (ReceivableAgeingAsAt), with customers placed under their principal as of today. */
export async function getGlobalAgeingReport(filters: GlobalAgeingFilters = NO_FILTERS): Promise<GlobalAgeingReport | null> {
  const latestRun = await prisma.receivablesSyncRun.findFirst({ orderBy: { completedAt: "desc" } });
  if (!latestRun) return null;

  const salesSince = new Date(latestRun.sourceDate.getTime() - 548 * 86_400_000);
  const asAt = filters.asAt ?? null;
  const [openItems, profiles, cheques, salesRows, sapReps, asAtDateRows, asAtRows] = await Promise.all([
    asAt ? Promise.resolve([]) : prisma.receivableOpenItem.findMany({ select: { customerCode: true, taxDate: true, postingDate: true, openBalance: true } }),
    prisma.customerCreditProfile.findMany({ select: { customerCode: true, customerName: true, principal: true, slpCode: true } }),
    asAt ? Promise.resolve([]) : prisma.receivablesPostDatedCheque.findMany({ select: { customerCode: true, paymentNo: true, chequeNumber: true, bankCode: true, dueDate: true, amount: true } }),
    // What each customer buys, to place the ones SAP has no Property for (see lib/ageingPrincipalFallback.ts).
    prisma.salesDocument.groupBy({ by: ["cardCode", "principal"], where: { docDate: { gte: salesSince } }, _sum: { netSales: true } }),
    // OSLP, the SAP salesperson list, as the rep directory's SAP sync keeps it (every 30 minutes).
    prisma.repDirectoryEntry.findMany({ where: { source: "SAP" }, select: { sourceKey: true, displayName: true, isActive: true } }),
    // The month ends that have a snapshot (for the "As at" choices), and the chosen one's rows.
    prisma.receivableAgeingAsAt.findMany({ distinct: ["snapshotDate"], select: { snapshotDate: true }, orderBy: { snapshotDate: "asc" } }),
    asAt ? prisma.receivableAgeingAsAt.findMany({ where: { snapshotDate: asAt }, select: { customerCode: true, bucket: true, amount: true } }) : Promise.resolve([]),
  ]);
  const repOf = buildCustomerRepResolver(sapReps.map((r) => ({ slpCode: Number(r.sourceKey), name: r.displayName, active: r.isActive })).filter((r) => Number.isInteger(r.slpCode)));
  const sales: CustomerSales[] = salesRows.map((r) => ({ cardCode: r.cardCode, principal: r.principal, netSales: r._sum.netSales ?? 0 }));
  const inferred = inferPrincipals(profiles.map((p) => ({ customerCode: p.customerCode, principal: p.principal })), sales);
  const customers: GlobalAgeingCustomerInput[] = profiles.map((p) => {
    const guess = inferred.get(p.customerCode);
    return guess ? { ...p, principal: guess.principal, principalSource: guess.source } : p;
  });

  const asAtDates = asAtDateRows.map((row) => asAtDay(row.snapshotDate));
  const report = asAt ? buildAsAtReport(asAt, asAtRows, customers, filters, repOf) : buildGlobalAgeingReport(latestRun.sourceDate, openItems, customers, cheques, filters, repOf);
  return { ...report, asAtDates };
}
