// Sales Collection (Financials > Sales Collection): what was invoiced in a period, per principal (product line), and how it has been
// collected - paid on delivery, by post-dated cheque, later, by credit note - what is still owed, and the payments nobody has
// applied to an invoice. Pure helpers here; the database reads are in lib/salesCollectionsReport.ts, the SAP reads in
// scripts/db-bridge/sales-collections.

/** A payment received no later than this many days after the invoice date counts as paid on delivery. */
export const ON_DELIVERY_DAYS = 1;
/** A post-dated cheque dated no later than this many days after the invoice date is a "PDC within 30 days". */
export const PDC_WINDOW_DAYS = 30;
/** Detail sheets of the Excel report stop at this many rows; the totals always cover everything. */
export const DETAIL_ROW_LIMIT = 150_000;
export const UNALLOCATED_PRINCIPAL = "Unallocated";
/** Unallocated payments of a customer with no invoices in the synced data. */
export const NO_SALES_PRINCIPAL = "Customer with no synced invoices";

// ---------------------------------------------------------------------------------------------------------------------------
// What the sync uploads: one bundle per invoice.

export interface CollectionShare {
  principal: string;
  gross: number;
}

export interface CollectionPaymentRecord {
  paymentEntry: number;
  lineId: number;
  paymentNo: string;
  receivedOn: string;
  paymentDate: string;
  applied: number;
  postDated: number;
  chequeDueOn: string | null;
  canceledOn: string | null;
  means: string;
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
  payments: CollectionPaymentRecord[];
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

/** The part of an application paid by post-dated cheques: the payment's post-dated cheques shared pro rata over what it paid. */
export function postDatedPart(applied: number, paymentTotal: number, postDatedCheques: number): number {
  if (!(paymentTotal > 0) || !(postDatedCheques > 0) || !(applied > 0)) return 0;
  return round2(Math.min(applied, (applied * postDatedCheques) / paymentTotal));
}

/** Groups SAP's rows into one bundle per invoice; `principalOf` resolves a line's principal (the SalesLine rule). An invoice with
 *  no lines, or lines that net to nothing, goes to "Unallocated" whole. */
export function buildBundles(
  invoices: Omit<CollectionInvoiceBundle, "shares" | "payments">[],
  lines: { docEntry: number; itemCode: string; itemName: string; whsCode: string | null; gross: number }[],
  payments: { paymentEntry: number; lineId: number; docEntry: number; paymentNo: string; receivedOn: string; paymentDate: string; applied: number; paymentTotal: number; cash: number; transfer: number; cheque: number; card: number; postDatedCheques: number; chequeDueOn: string | null; canceledOn: string | null }[],
  principalOf: (line: { itemCode: string; itemName: string; whsCode: string | null }) => string
): CollectionInvoiceBundle[] {
  const sharesByDoc = new Map<number, Map<string, number>>();
  for (const line of lines) {
    const principal = principalOf(line) || UNALLOCATED_PRINCIPAL;
    const shares = sharesByDoc.get(line.docEntry) ?? new Map<string, number>();
    shares.set(principal, (shares.get(principal) ?? 0) + line.gross);
    sharesByDoc.set(line.docEntry, shares);
  }
  const paymentsByDoc = new Map<number, CollectionPaymentRecord[]>();
  for (const p of payments) {
    const list = paymentsByDoc.get(p.docEntry) ?? [];
    const postDated = postDatedPart(p.applied, p.paymentTotal, p.postDatedCheques);
    list.push({
      paymentEntry: p.paymentEntry,
      lineId: p.lineId,
      paymentNo: p.paymentNo,
      receivedOn: p.receivedOn,
      paymentDate: p.paymentDate,
      applied: round2(p.applied),
      postDated,
      chequeDueOn: postDated > 0 ? p.chequeDueOn : null,
      canceledOn: p.canceledOn,
      means: postDated > 0 && postDated >= p.applied - 0.005 ? "Post-dated cheque" : paymentMeans(p),
    });
    paymentsByDoc.set(p.docEntry, list);
  }
  return invoices.map((invoice) => {
    const raw = [...(sharesByDoc.get(invoice.docEntry) ?? new Map()).entries()].filter(([, gross]) => gross > 0.005);
    const shares = raw.length > 0 ? raw.map(([principal, gross]) => ({ principal, gross: round2(gross) })) : [{ principal: UNALLOCATED_PRINCIPAL, gross: round2(invoice.docTotal) }];
    return { ...invoice, docTotal: round2(invoice.docTotal), paidToDate: round2(invoice.paidToDate), shares, payments: paymentsByDoc.get(invoice.docEntry) ?? [] };
  });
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
// The figures. For each invoice, as at the as-at day:
//   sales          = the invoice total (incl. VAT)
//   paid on delivery = payments received within ON_DELIVERY_DAYS of the invoice date, except their post-dated cheques
//   PDC <= 30 days = post-dated cheques dated within PDC_WINDOW_DAYS of the invoice date; PDC > 30 days the rest
//   collected later = other payments received later, except their post-dated cheques
//   credit notes & adjustments = what SAP marks paid on the invoice that is not an incoming payment (credit notes, reconciliations)
//   uncollected    = sales - payments counted - credit notes & adjustments
//   PDC not yet due = post-dated cheques dated after the as-at day (held, not money yet)
//   total debts    = uncollected + PDC not yet due
//   collected      = sales - credit notes & adjustments - total debts
// so: sales = collected + credit notes & adjustments + total debts.

export interface CollectionFigures {
  invoices: number;
  customers: number;
  sales: number;
  paidOnDelivery: number;
  pdcWithin30: number;
  pdcOver30: number;
  collectedLater: number;
  creditsAndAdjustments: number;
  uncollected: number;
  uncollectedInvoices: number;
  pdcNotYetDue: number;
  totalDebts: number;
  collected: number;
  unallocatedPayments: number;
  netDebts: number;
}

export interface CollectionPrincipalRow extends CollectionFigures {
  principal: string;
}

export const MONEY_FIELDS = ["sales", "paidOnDelivery", "pdcWithin30", "pdcOver30", "collectedLater", "creditsAndAdjustments", "uncollected", "pdcNotYetDue", "totalDebts", "collected", "unallocatedPayments", "netDebts"] as const;

export function emptyFigures(): CollectionFigures {
  return { invoices: 0, customers: 0, sales: 0, paidOnDelivery: 0, pdcWithin30: 0, pdcOver30: 0, collectedLater: 0, creditsAndAdjustments: 0, uncollected: 0, uncollectedInvoices: 0, pdcNotYetDue: 0, totalDebts: 0, collected: 0, unallocatedPayments: 0, netDebts: 0 };
}

/** Fills the derived figures (total debts, collected, net debts) and rounds the money. */
export function finishFigures<T extends CollectionFigures>(row: T): T {
  row.totalDebts = row.uncollected + row.pdcNotYetDue;
  row.collected = row.sales - row.creditsAndAdjustments - row.totalDebts;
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
