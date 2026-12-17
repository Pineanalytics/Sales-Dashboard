// Sales Collection (Financials > Sales Collection): what was invoiced in a period, per principal (product line), and what settled it -
// payments (paid on delivery, by post-dated cheque, later), credit notes, journal entries - what is still owed, and the payments nobody
// has matched to an invoice. Settlements come from SAP's reconciliations, so a payment taken on account and matched later counts by
// the day it was received. Pure helpers here; the database reads are in lib/salesCollectionsReport.ts, the SAP reads in
// scripts/db-bridge/sales-collections.

/** Proof of payment (a payment received, or a post-dated cheque dated) no later than this many days after the invoice date is "Current";
 *  a post-dated cheque dated later than that is "PDC". */
export const CURRENT_DAYS = 30;
/** Detail sheets of the Excel report stop at this many rows; the totals always cover everything. */
export const DETAIL_ROW_LIMIT = 150_000;
export const UNALLOCATED_PRINCIPAL = "Unallocated";
/** Unallocated payments of a customer with no synced invoices and no SAP Property: Global Ageing's name for such customers, so the rows merge. */
export const NO_SALES_PRINCIPAL = "Unclassified";

// ---------------------------------------------------------------------------------------------------------------------------
// What the sync uploads: one bundle per invoice.

export interface CollectionShare {
  principal: string;
  gross: number;
}

export type SettlementKind = "PAYMENT" | "CREDIT_NOTE" | "JOURNAL" | "OTHER";

/** An invoice's amount in one SAP reconciliation (negative for a cancellation, ReconType 7). */
export interface CollectionReconRecord {
  reconNum: number;
  reconType: number;
  reconciledOn: string;
  amount: number;
}

/** A document on the other side of a reconciliation, stored once per reconciliation (see SalesCollectionReconDoc). */
export interface CollectionReconDocRecord {
  reconNum: number;
  otherTransId: number;
  kind: SettlementKind;
  weight: number;
  reference: string;
  documentDate: string | null;
  paymentDate: string | null;
  postDatedShare: number;
  chequeDueOn: string | null;
  means: string;
  memo: string;
}

export interface CollectionInvoiceBundle {
  docEntry: number;
  docNum: string;
  docDate: string;
  dueDate: string | null;
  cardCode: string;
  cardName: string;
  salesEmployee: string;
  docTotal: number;
  paidToDate: number;
  open: boolean;
  shares: CollectionShare[];
  recons: CollectionReconRecord[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** How a payment was made, from its own split between cash, transfer, cheque and card. */
export function paymentMeans(payment: { cash: number; transfer: number; cheque: number; card: number }): string {
  const used = (
    [
      ["Cash", payment.cash],
      ["Transfer", payment.transfer],
      ["Cheque", payment.cheque],
      ["Card", payment.card],
    ] as const
  ).filter(([, amount]) => Math.abs(amount) > 0.005);
  if (used.length === 0) return "Other";
  return used.length === 1 ? used[0][0] : "Mixed";
}

/** The fraction of a payment paid by post-dated cheques (0 to 1). */
export function postDatedShare(paymentTotal: number, postDatedCheques: number): number {
  if (!(paymentTotal > 0) || !(postDatedCheques > 0)) return 0;
  return Math.min(1, Math.round((postDatedCheques / paymentTotal) * 1e6) / 1e6);
}

/** What kind of document settled the invoice, from its journal transaction type. */
export function settlementKind(otherType: string): SettlementKind {
  if (otherType === "24") return "PAYMENT";
  if (otherType === "14") return "CREDIT_NOTE";
  if (otherType === "30") return "JOURNAL";
  return "OTHER";
}

export interface SapReconDocRow {
  reconNum: number;
  otherTransId: number;
  otherType: string;
  weight: number;
  reference: string;
  documentDate: string | null;
  memo: string;
  paymentDate: string | null;
  paymentTotal: number;
  cash: number;
  transfer: number;
  cheque: number;
  card: number;
  postDatedCheques: number;
  chequeDueOn: string | null;
}

export function toReconDoc(row: SapReconDocRow): CollectionReconDocRecord {
  const kind = settlementKind(row.otherType);
  const share = kind === "PAYMENT" ? postDatedShare(row.paymentTotal, row.postDatedCheques) : 0;
  const means =
    kind === "PAYMENT" ? (share >= 0.9999 ? "Post-dated cheque" : paymentMeans(row)) : kind === "CREDIT_NOTE" ? "Credit note" : kind === "JOURNAL" ? "Journal entry" : `SAP document type ${row.otherType || "?"}`;
  return {
    reconNum: row.reconNum,
    otherTransId: row.otherTransId,
    kind,
    weight: round2(row.weight),
    reference: row.reference,
    documentDate: row.documentDate,
    paymentDate: kind === "PAYMENT" ? row.paymentDate : null,
    postDatedShare: share,
    chequeDueOn: share > 0 ? row.chequeDueOn : null,
    means,
    memo: row.memo,
  };
}

/** Shares each invoice's reconciled amounts across the documents on the other side by weight (a reconciliation with nothing but
 *  invoices there counts as OTHER), totalled by kind, with the post-dated part. The same rule the report's SQL applies. */
export function allocateRecons(recons: CollectionReconRecord[], docs: CollectionReconDocRecord[]): Record<SettlementKind, number> & { postDated: number } {
  const byRecon = new Map<number, CollectionReconDocRecord[]>();
  for (const doc of docs) byRecon.set(doc.reconNum, [...(byRecon.get(doc.reconNum) ?? []), doc]);
  const out = { PAYMENT: 0, CREDIT_NOTE: 0, JOURNAL: 0, OTHER: 0, postDated: 0 };
  for (const recon of recons) {
    const list = byRecon.get(recon.reconNum) ?? [];
    const total = list.reduce((sum, doc) => sum + doc.weight, 0);
    if (list.length === 0 || !(total > 0)) {
      out.OTHER += recon.amount;
      continue;
    }
    for (const doc of list) {
      const amount = (recon.amount * doc.weight) / total;
      out[doc.kind] += amount;
      out.postDated += amount * doc.postDatedShare;
    }
  }
  return out;
}

/** Groups SAP's rows into one bundle per invoice; `principalOf` resolves a line's principal (the SalesLine rule). An invoice with
 *  no lines, or lines that net to nothing, goes to "Unallocated" whole. */
export function buildBundles(
  invoices: Omit<CollectionInvoiceBundle, "shares" | "recons">[],
  lines: { docEntry: number; itemCode: string; itemName: string; whsCode: string | null; gross: number }[],
  recons: (CollectionReconRecord & { docEntry: number })[],
  principalOf: (line: { itemCode: string; itemName: string; whsCode: string | null }) => string
): CollectionInvoiceBundle[] {
  const sharesByDoc = new Map<number, Map<string, number>>();
  for (const line of lines) {
    const principal = principalOf(line) || UNALLOCATED_PRINCIPAL;
    const shares = sharesByDoc.get(line.docEntry) ?? new Map<string, number>();
    shares.set(principal, (shares.get(principal) ?? 0) + line.gross);
    sharesByDoc.set(line.docEntry, shares);
  }
  const reconsByDoc = new Map<number, CollectionReconRecord[]>();
  for (const { docEntry, ...recon } of recons) {
    const list = reconsByDoc.get(docEntry) ?? [];
    list.push({ ...recon, amount: round2(recon.amount) });
    reconsByDoc.set(docEntry, list);
  }
  return invoices.map((invoice) => {
    const raw = [...(sharesByDoc.get(invoice.docEntry) ?? new Map()).entries()].filter(([, gross]) => gross > 0.005);
    const shares = raw.length > 0 ? raw.map(([principal, gross]) => ({ principal, gross: round2(gross) })) : [{ principal: UNALLOCATED_PRINCIPAL, gross: round2(invoice.docTotal) }];
    return { ...invoice, docTotal: round2(invoice.docTotal), paidToDate: round2(invoice.paidToDate), shares, recons: reconsByDoc.get(invoice.docEntry) ?? [] };
  });
}

/** Splits [start, end] (whole days, UTC) into consecutive windows of at most `days` days, for reading SAP a little at a time. */
export function readWindows(start: Date, end: Date, days: number): { start: Date; end: Date }[] {
  const windows: { start: Date; end: Date }[] = [];
  const step = Math.max(1, Math.floor(days)) * 86_400_000;
  for (let from = start.getTime(); from <= end.getTime(); from += step) {
    windows.push({ start: new Date(from), end: new Date(Math.min(from + step - 86_400_000, end.getTime())) });
  }
  return windows;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Filters: as Global Ageing's - principals, an invoice month or date range, and the date the position is taken at.

export interface SalesCollectionFilters {
  principals: string[];
  from: string; // invoice dates, inclusive (yyyy-mm-dd)
  to: string;
  /** The day collections are counted up to; today when not given. */
  asAt: string;
  asAtIsToday: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function isRealDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** ?principal=A&principal=B, then ?month=2026-11 or ?from=2026-11-01&to=2026-11-30 (default: this month to date), and ?asAt=2026-11-30
 *  (default: today). `today` is the Nairobi calendar day. */
export function parseSalesCollectionFilters(params: URLSearchParams, today: string): { filters: SalesCollectionFilters | null; error: string | null } {
  const principals = Array.from(new Set(params.getAll("principal").flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean)));
  const month = (params.get("month") ?? "").trim();
  let from = (params.get("from") ?? "").trim();
  let to = (params.get("to") ?? "").trim();
  const asAtText = (params.get("asAt") ?? "").trim();

  if (month) {
    if (!MONTH.test(month)) return { filters: null, error: "The month must look like 2026-11." };
    const [y, m] = month.split("-").map(Number);
    from = `${month}-01`;
    to = isoDay(new Date(Date.UTC(y, m, 0)));
  } else {
    if (from && !isRealDay(from)) return { filters: null, error: "The from date must look like 2026-11-01." };
    if (to && !isRealDay(to)) return { filters: null, error: "The to date must look like 2026-11-30." };
    if (!from && !to) {
      from = `${today.slice(0, 7)}-01`;
      to = today;
    } else if (!from) from = `${to.slice(0, 7)}-01`;
    else if (!to) to = today < from ? from : today;
  }
  if (from > to) return { filters: null, error: "The from date is after the to date." };

  let asAt = today;
  if (asAtText) {
    if (!isRealDay(asAtText)) return { filters: null, error: "The as-at date must look like 2026-11-30." };
    if (asAtText > today) return { filters: null, error: "The as-at date cannot be in the future." };
    asAt = asAtText;
  }
  if (asAt < from) return { filters: null, error: "The as-at date is before the first invoice date, so there is nothing to show." };
  return { filters: { principals, from, to, asAt, asAtIsToday: asAt === today }, error: null };
}

export function describeSalesCollectionFilters(filters: SalesCollectionFilters): { principals: string; period: string; asAt: string; slug: string } {
  const principals = filters.principals.length === 0 ? "All principals" : filters.principals.join(", ");
  const period = `${filters.from} to ${filters.to}`;
  const asAt = filters.asAtIsToday ? `${filters.asAt} (today)` : filters.asAt;
  const parts = [`${filters.from}_${filters.to}`];
  if (!filters.asAtIsToday) parts.push(`as-at-${filters.asAt}`);
  if (filters.principals.length > 0) parts.push(filters.principals.length === 1 ? filters.principals[0].toLowerCase().replace(/[^a-z0-9]+/g, "-") : `${filters.principals.length}-principals`);
  return { principals, period, asAt, slug: parts.join("-") };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The figures. For each invoice, counting the reconciliations SAP made up to the as-at day:
//   sales            = the invoice total (incl. VAT)
//   current          = proof of payment within CURRENT_DAYS of the invoice date: payments received by then (applied directly or matched
//                      later, except their post-dated cheques) plus post-dated cheques dated by then
//   PDC              = post-dated cheques dated more than CURRENT_DAYS after the invoice date (or with no date)
//   collected later  = other payments received after that, except their post-dated cheques
//   PDP (the report's "Post Dated Payments") = PDC + collected later: every payment made past CURRENT_DAYS of its invoice
//   credit notes     = credit notes matched to the invoice
//   journal entries  = journal entries matched to the invoice
//   other adjustments = anything else matched to it, plus any gap between SAP's paid amount and the reconciliations (counted always)
//   uncollected      = sales - all of the above
//   PDC not yet due  = post-dated cheques dated after the as-at day (held, not money yet)
// What the report calls Uncollected is what has no defined payment details: an invoice nothing in SAP has settled.
//   total debts      = uncollected + PDC not yet due
//   collected        = sales - total debts
// The report's Current is current + credit notes + journal entries + other adjustments (currentWithTransfers): credit notes and
// journals are payments moved between vans and customers, so they count as current payments. So, on every report row:
//   sales = Current + PDP + uncollected (+ PDC not yet due, which is inside PDP or Current until its date).

export interface CollectionFigures {
  invoices: number;
  customers: number;
  sales: number;
  current: number;
  pdc: number;
  collectedLater: number;
  creditNotes: number;
  journalEntries: number;
  otherAdjustments: number;
  uncollected: number;
  uncollectedInvoices: number;
  pdcNotYetDue: number;
  totalDebts: number;
  collected: number;
  unallocatedPayments: number;
  netDebts: number;
}

/** The report's Current: payments within CURRENT_DAYS of the invoice date plus credit notes, journal entries and other adjustments
 *  matched to it (payments moved between vans and customers, which count as current payments). */
export const currentWithTransfers = (f: { current: number; creditNotes: number; journalEntries: number; otherAdjustments: number }) =>
  Math.round((f.current + f.creditNotes + f.journalEntries + f.otherAdjustments) * 100) / 100;

/** Post Dated Payments (PDP): everything paid past CURRENT_DAYS of its invoice date, whether a post-dated cheque or a later payment. */
export const postDatedPayments = (f: { pdc: number; collectedLater: number }) => Math.round((f.pdc + f.collectedLater) * 100) / 100;

export interface CollectionPrincipalRow extends CollectionFigures {
  principal: string;
}

export const MONEY_FIELDS = ["sales", "current", "pdc", "collectedLater", "creditNotes", "journalEntries", "otherAdjustments", "uncollected", "pdcNotYetDue", "totalDebts", "collected", "unallocatedPayments", "netDebts"] as const;

export function emptyFigures(): CollectionFigures {
  return { invoices: 0, customers: 0, sales: 0, current: 0, pdc: 0, collectedLater: 0, creditNotes: 0, journalEntries: 0, otherAdjustments: 0, uncollected: 0, uncollectedInvoices: 0, pdcNotYetDue: 0, totalDebts: 0, collected: 0, unallocatedPayments: 0, netDebts: 0 };
}

/** Fills the derived figures (total debts, collected, net debts) and rounds the money. */
export function finishFigures<T extends CollectionFigures>(row: T): T {
  row.totalDebts = row.uncollected + row.pdcNotYetDue;
  row.collected = row.sales - row.totalDebts;
  row.netDebts = row.totalDebts - row.unallocatedPayments;
  for (const field of MONEY_FIELDS) row[field] = round2(Math.abs(row[field]) < 0.005 ? 0 : row[field]);
  return row;
}

/** Share of sales, as a percentage with one decimal; null when there are no sales. */
export function pctOfSales(value: number, sales: number): number | null {
  if (!(Math.abs(sales) > 0.005)) return null;
  return Math.round((value / sales) * 1000) / 10;
}

/** Adds the principal rows into a total. Invoice and customer counts are distinct across principals, so they come from the caller. */
export function totalRow(rows: CollectionPrincipalRow[], counts: { invoices: number; customers: number; uncollectedInvoices: number }): CollectionFigures {
  const total = emptyFigures();
  for (const row of rows) {
    for (const field of MONEY_FIELDS) total[field] += row[field];
  }
  total.invoices = counts.invoices;
  total.customers = counts.customers;
  total.uncollectedInvoices = counts.uncollectedInvoices;
  return finishFigures(total);
}

/** Per-invoice status for the detail sheet. */
export function invoiceStatus(sales: number, uncollected: number, pdcNotYetDue: number): string {
  if (uncollected <= 1 && pdcNotYetDue <= 1) return "Collected";
  if (uncollected <= 1) return "Covered by post-dated cheque";
  if (uncollected >= sales - 1) return "Not collected";
  return "Part collected";
}

// ---------------------------------------------------------------------------------------------------------------------------
// The Sales Collection Report (the summary Finance reads): one row per principal as SAP's customer Property names it (the Global
// Ageing labels: EABL, UPFIELD, Mars, UKL...), with the debt as Global Ageing has it today and the period's collections.

/** Sales brands whose SAP Property label is spelled differently. */
const PROPERTY_ALIASES: Record<string, string> = { unilever: "ukl", promasidor: "promasdar" };

/** Finance's own order of principals on the report; any other comes after, by name. */
export const REPORT_ORDER = ["EABL", "UPFIELD", "Mars", "Weetabix", "Suntory", "UKL", "Tropikal", "Movit", "Signify", "Bennet", "Nestle", "Godrej", "Reckitt", "Jumra", "EFL", "Energia", "Highchem", "Premier", "BIC", "Promasdar"];

const keyOf = (name: string) => name.trim().split("-")[0].toLowerCase().replace(/[^a-z0-9]/g, "");

/** The report label of a sales principal ("Mars-Nairobi", "Ukl-Intl-Nairobi", "Unilever-Nyeri"): the Global Ageing label of the same
 *  brand when there is one, else the brand as sales spell it. */
export function reportLabel(principal: string, ageingLabels: string[]): string {
  const raw = keyOf(principal);
  const key = PROPERTY_ALIASES[raw] ?? raw;
  const match = ageingLabels.find((label) => keyOf(label) === key);
  if (match) return match;
  const fromOrder = REPORT_ORDER.find((label) => keyOf(label) === key);
  return fromOrder ?? (principal.split("-")[0].trim() || principal);
}

export interface CollectionReportRow {
  principal: string;
  /** Global Ageing total debts today (balance due + post-dated cheques held), whatever the invoice dates. */
  totalDebts: number;
  sales: number;
  /** Current: paid within 30 days of the invoice, plus credit notes, journal entries and other adjustments (currentWithTransfers). */
  current: number;
  /** Post Dated Payments: paid past 30 days of the invoice. */
  pdp: number;
  uncollected: number;
  uncollectedInvoices: number;
}

/** Groups the per-principal figures under their report label, adds the Global Ageing debt and orders the rows as Finance lists them.
 *  A principal with debt but no sales in the period keeps its row; rows that are all zero are left out. */
export function buildCollectionReport(
  rows: CollectionPrincipalRow[],
  ageing: { principal: string; totalDebts: number }[]
): { rows: CollectionReportRow[]; total: CollectionReportRow } {
  const labels = ageing.map((a) => a.principal);
  const byLabel = new Map<string, CollectionReportRow>();
  const row = (label: string) => {
    let r = byLabel.get(label);
    if (!r) {
      r = { principal: label, totalDebts: 0, sales: 0, current: 0, pdp: 0, uncollected: 0, uncollectedInvoices: 0 };
      byLabel.set(label, r);
    }
    return r;
  };
  for (const r of rows) {
    const target = row(reportLabel(r.principal, labels));
    target.sales += r.sales;
    target.current += currentWithTransfers(r);
    target.pdp += postDatedPayments(r);
    target.uncollected += r.uncollected;
    target.uncollectedInvoices += r.uncollectedInvoices;
  }
  for (const a of ageing) row(a.principal).totalDebts += a.totalDebts;
  const rank = (label: string) => {
    const i = REPORT_ORDER.findIndex((name) => keyOf(name) === keyOf(label));
    return i < 0 ? REPORT_ORDER.length : i;
  };
  const list = [...byLabel.values()]
    .map((r) => ({ ...r, totalDebts: round2(r.totalDebts), sales: round2(r.sales), current: round2(r.current), pdp: round2(r.pdp), uncollected: round2(r.uncollected) }))
    .filter((r) => [r.totalDebts, r.sales, r.current, r.pdp, r.uncollected].some((v) => Math.abs(v) >= 0.5))
    .sort((a, b) => rank(a.principal) - rank(b.principal) || a.principal.localeCompare(b.principal));
  const total: CollectionReportRow = { principal: "Grand Total", totalDebts: 0, sales: 0, current: 0, pdp: 0, uncollected: 0, uncollectedInvoices: 0 };
  for (const r of list) {
    total.totalDebts += r.totalDebts;
    total.sales += r.sales;
    total.current += r.current;
    total.pdp += r.pdp;
    total.uncollected += r.uncollected;
    total.uncollectedInvoices += r.uncollectedInvoices;
  }
  for (const k of ["totalDebts", "sales", "current", "pdp", "uncollected"] as const) total[k] = round2(total[k]);
  return { rows: list, total };
}

/** Principals shown by name on the Sales Collection Report screen; the rest are grouped into one "Others" row. */
export const TOP_PRINCIPALS = 5;
export const OTHERS_LABEL = "Others";

/** The report's rows as the screen shows them: the TOP_PRINCIPALS largest by sales (then by debt), largest first, and the rest summed
 *  into one Others row. The Grand Total is unchanged. With only one principal beyond the top, it is shown by name instead. */
export function topPrincipalsWithOthers(
  rows: CollectionReportRow[],
  n: number = TOP_PRINCIPALS
): { top: CollectionReportRow[]; others: CollectionReportRow | null; rest: CollectionReportRow[] } {
  const ranked = [...rows].sort((a, b) => b.sales - a.sales || b.totalDebts - a.totalDebts || a.principal.localeCompare(b.principal));
  if (ranked.length <= n + 1) return { top: ranked, others: null, rest: [] };
  const top = ranked.slice(0, n);
  const rest = ranked.slice(n);
  const others: CollectionReportRow = { principal: OTHERS_LABEL, totalDebts: 0, sales: 0, current: 0, pdp: 0, uncollected: 0, uncollectedInvoices: 0 };
  for (const r of rest) {
    others.totalDebts += r.totalDebts;
    others.sales += r.sales;
    others.current += r.current;
    others.pdp += r.pdp;
    others.uncollected += r.uncollected;
    others.uncollectedInvoices += r.uncollectedInvoices;
  }
  for (const k of ["totalDebts", "sales", "current", "pdp", "uncollected"] as const) others[k] = round2(others[k]);
  return { top, others, rest };
}
