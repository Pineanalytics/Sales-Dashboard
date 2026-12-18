// Financials > Sales Collection > Unallocated Payments & Open Invoices: every customer payment SAP has not applied to an invoice and
// every A/R invoice still open, from the start of the ledger to today (the receivables sync's open journal lines, ReceivableOpenItem,
// refreshed every 30 minutes), matched by customer. A customer with both has money that can be applied now: the lesser of the two.

/** SAP journal transaction types (JDT1.TransType). */
export const OPEN_INVOICE_TYPE = 13; // A/R invoice
export const PAYMENT_TYPE = 24; // incoming payment

import { lineCustomerKey, splitSfaCustomer } from "@/lib/salesLines";

export type OpenItemKind = "Open invoice" | "Unallocated payment";

export interface OpenItemLine {
  kind: OpenItemKind;
  customerCode: string;
  /** SAP's customer (billing account) name, OCRD.CardName. */
  customerName: string;
  /** The SFA outlet name. Open invoices: the one on the invoice (SAP's U_CustomerName, without its trailing "(contact)"). Unallocated
   *  payments: SAP holds none on a payment, so the names on the invoices the same payment was applied to, joined by "; "; blank when it
   *  went wholly on account (SAP then ties it to no outlet). Never the account's whole list. */
  sfaCustomerName: string;
  /** SAP's customer Property, as the Global Ageing report names it. */
  principal: string;
  documentRef: string;
  postingDate: string;
  dueDate: string;
  /** Always positive: what is still owed on the invoice, or what is still unapplied of the payment. */
  amount: number;
  /** Days from the posting date to today. */
  daysOpen: number;
  /** Open invoices only: days past the due date; null when not yet due. */
  daysOverdue: number | null;
  /** Unallocated payments only, from the SAP payment (blank otherwise): its Reference and transfer reference, how it was paid, its
   *  cheque numbers and its remarks. */
  paymentReference: string;
  paymentMeans: string;
  chequeNumbers: string;
  paymentRemarks: string;
}

export interface OpenItemsGroup {
  name: string;
  /** Customer groups only. */
  code: string | null;
  principal: string | null;
  openInvoices: number;
  openInvoiceCount: number;
  unallocated: number;
  unallocatedCount: number;
  /** What can be applied now: the lesser of the customer's open invoices and unallocated payments (summed per customer for a principal). */
  allocatable: number;
  /** Open invoices less unallocated payments. */
  net: number;
  customers: number;
  oldestInvoiceDays: number;
  oldestPaymentDays: number;
  /** Customer groups only: the SFA outlet names on the account's open invoices (most owed first), or, when it has none, the names on
   *  its recent invoices; empty for other groups and accounts with no SFA name. */
  sfaNames: string[];
}

export interface OpenItemsSummary {
  asOf: string | null;
  totals: OpenItemsGroup & { customersWithBoth: number };
  byPrincipal: OpenItemsGroup[];
  topCustomers: OpenItemsGroup[];
  customerCount: number;
  /** The largest unallocated payments with their references (the Excel export lists every one). */
  topPayments: OpenItemLine[];
  paymentCount: number;
}

const DAY_MS = 86_400_000;
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface OpenItemInput {
  customerCode: string;
  customerName: string | null;
  principal: string | null;
  documentRef: string | null;
  transactionType: number;
  postingDate: string;
  dueDate: string;
  openBalance: number;
  paymentReference?: string | null;
  paymentMeans?: string | null;
  chequeNumbers?: string | null;
  paymentRemarks?: string | null;
  sfaCustomerName?: string | null;
}

/** The SFA outlet names in a stored value ("; " between names on a payment), each without its trailing "(contact)", each once. */
function sfaNames(value: string | null): string[] {
  const seen = new Map<string, string>();
  for (const part of (value ?? "").split(";")) {
    const name = splitSfaCustomer(part, "").sfaCustomer;
    if (name && !seen.has(lineCustomerKey(name))) seen.set(lineCustomerKey(name), name);
  }
  return [...seen.values()];
}

/** An open journal line as an open invoice or an unallocated payment; null for any other kind of line (or the wrong sign). */
export function toOpenItemLine(r: OpenItemInput, today: string): OpenItemLine | null {
  const isInvoice = r.transactionType === OPEN_INVOICE_TYPE && r.openBalance > 0.005;
  const isPayment = r.transactionType === PAYMENT_TYPE && r.openBalance < -0.005;
  if (!isInvoice && !isPayment) return null;
  const todayMs = new Date(`${today}T00:00:00.000Z`).getTime();
  const days = (day: string) => Math.round((todayMs - new Date(`${day}T00:00:00.000Z`).getTime()) / DAY_MS);
  const overdue = days(r.dueDate);
  return {
    kind: isInvoice ? "Open invoice" : "Unallocated payment",
    customerCode: r.customerCode,
    customerName: r.customerName?.trim() || r.customerCode,
    sfaCustomerName: sfaNames(r.sfaCustomerName ?? null).join("; "),
    principal: r.principal?.trim() || "Unclassified",
    documentRef: r.documentRef?.trim() || "",
    postingDate: r.postingDate,
    dueDate: r.dueDate,
    amount: round2(Math.abs(r.openBalance)),
    daysOpen: Math.max(0, days(r.postingDate)),
    daysOverdue: isInvoice && overdue > 0 ? overdue : null,
    paymentReference: isPayment ? r.paymentReference?.trim() || "" : "",
    paymentMeans: isPayment ? r.paymentMeans?.trim() || "" : "",
    chequeNumbers: isPayment ? r.chequeNumbers?.trim() || "" : "",
    paymentRemarks: isPayment ? r.paymentRemarks?.trim() || "" : "",
  };
}

interface Acc {
  name: string;
  code: string | null;
  principal: string | null;
  openInvoices: number;
  openInvoiceCount: number;
  unallocated: number;
  unallocatedCount: number;
  allocatable: number;
  customers: Set<string>;
  oldestInvoiceDays: number;
  oldestPaymentDays: number;
  /** SFA name (as first seen) by its comparison key, with the amount owed on open invoices under it. */
  sfa: Map<string, { name: string; owed: number }>;
}

const acc = (name: string, code: string | null, principal: string | null): Acc => ({
  name, code, principal, openInvoices: 0, openInvoiceCount: 0, unallocated: 0, unallocatedCount: 0, allocatable: 0, customers: new Set(), oldestInvoiceDays: 0, oldestPaymentDays: 0, sfa: new Map(),
});

function add(a: Acc, l: OpenItemLine) {
  a.customers.add(l.customerCode);
  if (l.kind === "Open invoice") {
    if (l.sfaCustomerName && a.code) {
      const key = lineCustomerKey(l.sfaCustomerName);
      const s = a.sfa.get(key) ?? { name: l.sfaCustomerName, owed: 0 };
      s.owed += l.amount;
      a.sfa.set(key, s);
    }
    a.openInvoices += l.amount;
    a.openInvoiceCount += 1;
    a.oldestInvoiceDays = Math.max(a.oldestInvoiceDays, l.daysOpen);
  } else {
    a.unallocated += l.amount;
    a.unallocatedCount += 1;
    a.oldestPaymentDays = Math.max(a.oldestPaymentDays, l.daysOpen);
  }
}

const finish = (a: Acc): OpenItemsGroup => ({
  name: a.name,
  code: a.code,
  principal: a.principal,
  openInvoices: round2(a.openInvoices),
  openInvoiceCount: a.openInvoiceCount,
  unallocated: round2(a.unallocated),
  unallocatedCount: a.unallocatedCount,
  allocatable: round2(a.allocatable),
  net: round2(a.openInvoices - a.unallocated),
  customers: a.customers.size,
  oldestInvoiceDays: a.oldestInvoiceDays,
  oldestPaymentDays: a.oldestPaymentDays,
  sfaNames: [...a.sfa.values()].sort((x, y) => y.owed - x.owed || x.name.localeCompare(y.name)).map((s) => s.name),
});

/** Names for customers whose open invoices carry no SFA name: the SFA names on their recent invoices, by customer code. */
export function withRecentSfaNames(byCustomer: OpenItemsGroup[], recent: ReadonlyMap<string, string[]>): OpenItemsGroup[] {
  return byCustomer.map((c) => (c.sfaNames.length || !c.code || !recent.get(c.code)?.length ? c : { ...c, sfaNames: recent.get(c.code)! }));
}

/** A list of SFA names for one cell: the first `max`, then how many more. */
export function sfaNameList(names: string[], max: number): string {
  return names.length > max ? `${names.slice(0, max).join("; ")} (+${names.length - max} more)` : names.join("; ");
}



/** Customers first (allocatable = the lesser of their two sides), then principals and the total add up their customers. Customers are
 *  ordered by what can be applied now, then by unallocated payments, then by open invoices. */
export function summariseOpenItems(lines: OpenItemLine[]): { totals: OpenItemsGroup & { customersWithBoth: number }; byPrincipal: OpenItemsGroup[]; byCustomer: OpenItemsGroup[] } {
  const customers = new Map<string, Acc>();
  for (const l of lines) {
    let a = customers.get(l.customerCode);
    if (!a) {
      a = acc(l.customerName, l.customerCode, l.principal);
      customers.set(l.customerCode, a);
    }
    add(a, l);
  }
  for (const a of customers.values()) a.allocatable = Math.min(a.openInvoices, a.unallocated);

  const principals = new Map<string, Acc>();
  const total = acc("Total", null, null);
  for (const l of lines) {
    let p = principals.get(l.principal);
    if (!p) {
      p = acc(l.principal, null, null);
      principals.set(l.principal, p);
    }
    add(p, l);
    add(total, l);
  }
  for (const c of customers.values()) {
    principals.get(c.principal ?? "Unclassified")!.allocatable += c.allocatable;
    total.allocatable += c.allocatable;
  }

  const byCustomer = [...customers.values()]
    .map(finish)
    .sort((a, b) => b.allocatable - a.allocatable || b.unallocated - a.unallocated || b.openInvoices - a.openInvoices || a.name.localeCompare(b.name));
  const byPrincipal = [...principals.values()]
    .map(finish)
    .sort((a, b) => b.openInvoices + b.unallocated - (a.openInvoices + a.unallocated) || a.name.localeCompare(b.name));
  const customersWithBoth = byCustomer.filter((c) => c.allocatable > 0.005).length;
  return { totals: { ...finish(total), customersWithBoth }, byPrincipal, byCustomer };
}
