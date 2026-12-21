// Order vs Delivery: follows every order or sale the field systems recorded (SfaOrder) to its SAP invoice (SalesDocument) and on to its
// delivery, flags orders that look entered twice, and SAP invoices no field order explains. Pure: lib/orderDelivery/load.ts reads the rows.
//
// Invoice: by reference first (SAP keeps the field system's number in NumAtCard: lib/orderDelivery/sources.ts), else, for an order with no
// reference match, the best unclaimed SAP invoice for a customer with a similar name, a matching amount (with or without VAT), the same
// rep (unless the names are near-identical) and a date up to MATCH_WINDOW_DAYS after the order. Each SAP invoice explains one order at most, except that a reference SAP invoiced twice counts
// against its one order as "invoiced more than once".
// Delivered: Order 360 shows it delivered (Pine's clear, pick, dispatch, deliver process, linked by SAP document number or reference); else
// the field system's own record: a van sale is delivered when sold, a Centegy cash memo on its delivery date. A Pine pre-order with no
// Order 360 delivery is not counted as delivered.
// Duplicates: two orders for the same customer in the same system within DUPLICATE_WINDOW_DAYS, with mostly the same items and amount.
import { DELIVERY_EVIDENCE, orderKeyForReference, SFA_SOURCE_LABELS, type SfaItem, type SfaSource } from "@/lib/orderDelivery/sources";
import { amountMatchesWithVat, amountSimilarity, createNameMatcher, itemSimilarity, nameTokens, VAT_RATE } from "@/lib/orderDelivery/similarity";
import { normalizeReference } from "@/lib/invoiceReferences";

export const MATCH_WINDOW_DAYS = 10;
export const NAME_MATCH_MIN = 0.6;
/** Without a reference, a similar name and amount are not enough on their own: the rep must agree too (SAP's sales employee against the
 *  field rep), unless the names are near-identical. Generic shop names ("Mama Njeri Shop") recur, and two shops can buy the same value. */
export const REP_MATCH_MIN = 0.5;
export const NAME_ALONE_MIN = 0.9;
export const AMOUNT_MATCH_MIN = 0.98;
export const NAME_MISMATCH_BELOW = 0.5;
export const DUPLICATE_WINDOW_DAYS = 2;
export const DUPLICATE_ITEMS_MIN = 0.8;
export const DUPLICATE_AMOUNT_MIN = 0.9;
const DAY_MS = 86_400_000;

export interface OrderInput {
  id: string;
  source: SfaSource;
  ref: string | null;
  orderDate: Date;
  orderTime: Date | null;
  customerCode: string | null;
  customerName: string;
  repName: string;
  amount: number;
  lineCount: number;
  items: SfaItem[];
  deliveryDate: Date | null;
}

export interface InvoiceInput {
  docNum: string;
  docDate: Date;
  numAtCard: string | null;
  sfaCustomer: string;
  accountName: string;
  cardCode: string;
  repName: string;
  principal: string;
  netSales: number;
}

export interface Order360Input {
  erpNumber: string;
  invoiceNumber: string | null;
  cleared: boolean;
  picked: boolean;
  dispatched: boolean;
  delivered: boolean;
  deliveryDate: Date | null;
  deliveredBy: string | null;
}

export type OrderStatus = "Delivered" | "Invoiced, not delivered" | "Delivered, not invoiced" | "Not invoiced";
export const ORDER_STATUSES: OrderStatus[] = ["Delivered", "Invoiced, not delivered", "Delivered, not invoiced", "Not invoiced"];
export type DeliveredVia = "Order 360" | "Van sale" | "Centegy delivery";

export interface OrderRow {
  id: string;
  source: SfaSource;
  sourceLabel: string;
  ref: string | null;
  orderDate: string;
  customerCode: string | null;
  customerName: string;
  repName: string;
  amount: number;
  lineCount: number;
  invoice: {
    docNum: string;
    docDate: string;
    netSales: number;
    sfaCustomer: string;
    accountName: string;
    repName: string;
    principal: string;
    matchedBy: "Reference" | "Customer & amount";
    nameScore: number;
  } | null;
  /** SAP invoices carrying this order's reference (2+ = invoiced more than once). */
  invoiceCount: number;
  daysToInvoice: number | null;
  delivered: boolean;
  deliveryDate: string | null;
  deliveredVia: DeliveredVia | null;
  daysToDeliver: number | null;
  order360: { erpNumber: string; stage: "Delivered" | "Dispatched" | "Picked" | "Cleared" | "Created"; deliveredBy: string | null } | null;
  status: OrderStatus;
  duplicateGroup: string | null;
  duplicateScore: number | null;
}

export interface SapOnlyRow {
  docNum: string;
  docDate: string;
  numAtCard: string | null;
  /** The field system the reference points to, when it is one; null for an invoice raised in SAP with no field reference. */
  source: SfaSource | null;
  sfaCustomer: string;
  accountName: string;
  repName: string;
  principal: string;
  netSales: number;
}

export interface DuplicateGroup {
  id: string;
  source: SfaSource;
  customerName: string;
  score: number;
  orders: { id: string; ref: string | null; orderDate: string; repName: string; amount: number; invoiced: boolean; docNum: string | null }[];
  /** Value beyond the largest order of the group: what a true duplicate would add. */
  extraValue: number;
  invoicedCount: number;
}

export interface Analysis {
  orders: OrderRow[];
  sapOnly: SapOnlyRow[];
  duplicates: DuplicateGroup[];
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const days = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY_MS);
const round2 = (n: number) => Math.round(n * 100) / 100;

function order360Stage(o: Order360Input): "Delivered" | "Dispatched" | "Picked" | "Cleared" | "Created" {
  return o.delivered ? "Delivered" : o.dispatched ? "Dispatched" : o.picked ? "Picked" : o.cleared ? "Cleared" : "Created";
}

/** Same customer: the system's own customer code when there is one, else the name's meaningful words. */
const customerKey = (o: OrderInput) => (o.customerCode ? `C:${o.customerCode.toUpperCase()}` : `N:${nameTokens(o.customerName).sort().join(" ")}`);

/** Groups orders that look entered twice (see the file comment). */
export function findDuplicates(orders: OrderInput[]): Map<string, { group: string; score: number }> {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const score = new Map<string, number>();
  const byCustomer = new Map<string, OrderInput[]>();
  for (const o of orders) {
    const key = `${o.source}|${customerKey(o)}`;
    const list = byCustomer.get(key) ?? [];
    list.push(o);
    byCustomer.set(key, list);
  }
  for (const list of byCustomer.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.orderDate.getTime() - b.orderDate.getTime());
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && days(list[i].orderDate, list[j].orderDate) <= DUPLICATE_WINDOW_DAYS; j++) {
        const a = list[i];
        const b = list[j];
        if (a.ref && b.ref && a.ref === b.ref) continue;
        const items = itemSimilarity(a.items, b.items);
        const amount = amountSimilarity(a.amount, b.amount);
        const sameRep = a.repName.trim().toLowerCase() === b.repName.trim().toLowerCase();
        if (items < DUPLICATE_ITEMS_MIN || amount < DUPLICATE_AMOUNT_MIN || (!sameRep && items < 0.95)) continue;
        const pairScore = Math.round((items * 0.5 + amount * 0.3 + (sameRep ? 0.2 : 0)) * 100) / 100;
        for (const id of [a.id, b.id]) if (!parent.has(id)) parent.set(id, id);
        const ra = find(a.id);
        const rb = find(b.id);
        if (ra !== rb) parent.set(rb, ra);
        score.set(a.id, Math.max(score.get(a.id) ?? 0, pairScore));
        score.set(b.id, Math.max(score.get(b.id) ?? 0, pairScore));
      }
    }
  }
  const groupIds = new Map<string, string>();
  const result = new Map<string, { group: string; score: number }>();
  for (const id of parent.keys()) {
    const root = find(id);
    if (!groupIds.has(root)) groupIds.set(root, `D${groupIds.size + 1}`);
    result.set(id, { group: groupIds.get(root)!, score: score.get(id) ?? 0 });
  }
  return result;
}

/** The whole analysis for orders placed in [from, toExclusive). Orders and invoices outside it (loaded with a margin) only help matching. */
export function analyzeOrders(input: {
  orders: OrderInput[];
  invoices: InvoiceInput[];
  order360: Order360Input[];
  from: Date;
  toExclusive: Date;
}): Analysis {
  const { orders, invoices, order360, from, toExclusive } = input;

  // SAP invoices by the SFA document their reference points to.
  const invoicesByKey = new Map<string, InvoiceInput[]>();
  const invoiceSource = new Map<InvoiceInput, SfaSource | null>();
  for (const inv of invoices) {
    const key = orderKeyForReference(inv.numAtCard);
    invoiceSource.set(inv, key?.source ?? null);
    if (!key) continue;
    const k = `${key.source}|${key.key}`;
    const list = invoicesByKey.get(k) ?? [];
    list.push(inv);
    invoicesByKey.set(k, list);
  }
  for (const list of invoicesByKey.values()) list.sort((a, b) => a.docDate.getTime() - b.docDate.getTime() || a.docNum.localeCompare(b.docNum));

  // 1. By reference.
  const claimed = new Set<InvoiceInput>();
  const matched = new Map<string, { invoice: InvoiceInput; by: "Reference" | "Customer & amount"; count: number }>();
  for (const o of orders) {
    if (!o.ref) continue;
    const list = invoicesByKey.get(`${o.source}|${o.ref}`);
    if (!list?.length) continue;
    matched.set(o.id, { invoice: list[0], by: "Reference", count: list.length });
    for (const inv of list) claimed.add(inv);
  }

  // 2. By customer name, amount and date, for orders with no reference match: best candidates first, each invoice used once. Unclaimed
  //    invoices are indexed by amount (2% wide buckets), the most selective test, so the name is compared only for the few invoices whose
  //    amount fits the order's, with or without VAT.
  const nameSimilarity = createNameMatcher();
  const bucketOf = (amount: number) => Math.floor(Math.log(amount) / Math.log(1.02));
  const byAmount = new Map<number, InvoiceInput[]>();
  for (const inv of invoices) {
    if (claimed.has(inv) || !(inv.netSales > 0)) continue;
    const b = bucketOf(inv.netSales);
    const list = byAmount.get(b) ?? [];
    list.push(inv);
    byAmount.set(b, list);
  }
  const candidates: { order: OrderInput; invoice: InvoiceInput; score: number }[] = [];
  for (const o of orders) {
    if (matched.has(o.id) || !(o.amount > 0)) continue;
    const seen = new Set<InvoiceInput>();
    for (const target of [o.amount, o.amount / (1 + VAT_RATE), o.amount * (1 + VAT_RATE)]) {
      const b = bucketOf(target);
      for (let k = b - 1; k <= b + 1; k++) {
        for (const inv of byAmount.get(k) ?? []) {
          if (seen.has(inv)) continue;
          seen.add(inv);
          const src = invoiceSource.get(inv);
          if (src && src !== o.source) continue;
          const lag = days(o.orderDate, inv.docDate);
          if (lag < 0 || lag > MATCH_WINDOW_DAYS) continue;
          const amount = amountMatchesWithVat(o.amount, inv.netSales);
          if (amount < AMOUNT_MATCH_MIN) continue;
          const name = Math.max(nameSimilarity(o.customerName, inv.sfaCustomer), nameSimilarity(o.customerName, inv.accountName));
          if (name < NAME_MATCH_MIN) continue;
          if (name < NAME_ALONE_MIN && nameSimilarity(o.repName, inv.repName) < REP_MATCH_MIN) continue;
          candidates.push({ order: o, invoice: inv, score: name * 0.6 + amount * 0.3 + (1 - lag / (MATCH_WINDOW_DAYS + 1)) * 0.1 });
        }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    if (matched.has(c.order.id) || claimed.has(c.invoice)) continue;
    matched.set(c.order.id, { invoice: c.invoice, by: "Customer & amount", count: 1 });
    claimed.add(c.invoice);
  }

  // Order 360, by SAP document number or by the order's reference.
  const o360ByDoc = new Map<string, Order360Input>();
  const o360ByRef = new Map<string, Order360Input>();
  for (const r of order360) {
    o360ByDoc.set(r.erpNumber.trim(), r);
    const ref = normalizeReference(r.invoiceNumber);
    if (ref) o360ByRef.set(ref, r);
  }

  const inWindow = (d: Date) => d >= from && d < toExclusive;
  const windowOrders = orders.filter((o) => inWindow(o.orderDate));
  const duplicates = findDuplicates(windowOrders);

  const rows: OrderRow[] = windowOrders.map((o) => {
    const m = matched.get(o.id);
    const inv = m?.invoice ?? null;
    const o360 = (inv ? o360ByDoc.get(inv.docNum.trim()) : undefined) ?? (o.ref ? o360ByRef.get(o.ref) : undefined) ?? null;
    let deliveredVia: DeliveredVia | null = null;
    let deliveryDate: Date | null = null;
    if (o360?.delivered) {
      deliveredVia = "Order 360";
      deliveryDate = o360.deliveryDate;
    } else if (DELIVERY_EVIDENCE[o.source] === "AT_SALE") {
      deliveredVia = "Van sale";
      deliveryDate = o.orderDate;
    } else if (DELIVERY_EVIDENCE[o.source] === "SOURCE_DATE" && o.deliveryDate) {
      deliveredVia = "Centegy delivery";
      deliveryDate = o.deliveryDate;
    }
    const delivered = deliveredVia !== null;
    const status: OrderStatus = inv ? (delivered ? "Delivered" : "Invoiced, not delivered") : delivered ? "Delivered, not invoiced" : "Not invoiced";
    const dup = duplicates.get(o.id);
    return {
      id: o.id,
      source: o.source,
      sourceLabel: SFA_SOURCE_LABELS[o.source],
      ref: o.ref,
      orderDate: ymd(o.orderDate),
      customerCode: o.customerCode,
      customerName: o.customerName,
      repName: o.repName,
      amount: round2(o.amount),
      lineCount: o.lineCount,
      invoice: inv
        ? {
            docNum: inv.docNum,
            docDate: ymd(inv.docDate),
            netSales: round2(inv.netSales),
            sfaCustomer: inv.sfaCustomer,
            accountName: inv.accountName,
            repName: inv.repName,
            principal: inv.principal,
            matchedBy: m!.by,
            nameScore: Math.round(Math.max(nameSimilarity(o.customerName, inv.sfaCustomer), nameSimilarity(o.customerName, inv.accountName)) * 100) / 100,
          }
        : null,
      invoiceCount: m?.count ?? 0,
      daysToInvoice: inv ? days(o.orderDate, inv.docDate) : null,
      delivered,
      deliveryDate: deliveryDate ? ymd(deliveryDate) : null,
      deliveredVia,
      daysToDeliver: deliveryDate ? days(o.orderDate, deliveryDate) : null,
      order360: o360 ? { erpNumber: o360.erpNumber, stage: order360Stage(o360), deliveredBy: o360.deliveredBy } : null,
      status,
      duplicateGroup: dup?.group ?? null,
      duplicateScore: dup ? dup.score : null,
    };
  });
  rows.sort((a, b) => b.orderDate.localeCompare(a.orderDate) || b.amount - a.amount);

  const sapOnly: SapOnlyRow[] = invoices
    .filter((inv) => !claimed.has(inv) && inWindow(inv.docDate))
    .map((inv) => ({
      docNum: inv.docNum,
      docDate: ymd(inv.docDate),
      numAtCard: inv.numAtCard,
      source: invoiceSource.get(inv) ?? null,
      sfaCustomer: inv.sfaCustomer,
      accountName: inv.accountName,
      repName: inv.repName,
      principal: inv.principal,
      netSales: round2(inv.netSales),
    }))
    .sort((a, b) => b.docDate.localeCompare(a.docDate) || b.netSales - a.netSales);

  return { orders: rows, sapOnly, duplicates: buildDuplicateGroups(rows) };
}

export function buildDuplicateGroups(rows: OrderRow[]): DuplicateGroup[] {
  const groups = new Map<string, OrderRow[]>();
  for (const r of rows) {
    if (!r.duplicateGroup) continue;
    const list = groups.get(r.duplicateGroup) ?? [];
    list.push(r);
    groups.set(r.duplicateGroup, list);
  }
  return [...groups.entries()]
    .map(([id, list]) => {
      const total = list.reduce((s, r) => s + r.amount, 0);
      const largest = Math.max(...list.map((r) => r.amount));
      return {
        id,
        source: list[0].source,
        customerName: list[0].customerName,
        score: Math.max(...list.map((r) => r.duplicateScore ?? 0)),
        orders: list
          .map((r) => ({ id: r.id, ref: r.ref, orderDate: r.orderDate, repName: r.repName, amount: r.amount, invoiced: Boolean(r.invoice), docNum: r.invoice?.docNum ?? null }))
          .sort((a, b) => a.orderDate.localeCompare(b.orderDate)),
        extraValue: round2(total - largest),
        invoicedCount: list.filter((r) => r.invoice).length,
      };
    })
    .sort((a, b) => b.extraValue - a.extraValue);
}

export interface FunnelRow {
  key: string;
  label: string;
  placed: number;
  placedValue: number;
  invoiced: number;
  invoicedValue: number;
  delivered: number;
  deliveredValue: number;
  viaOrder360: number;
  notInvoiced: number;
  notInvoicedValue: number;
  deliveredNotInvoiced: number;
  deliveredNotInvoicedValue: number;
  medianDaysToInvoice: number | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
}

export function funnel(key: string, label: string, rows: OrderRow[]): FunnelRow {
  const sum = (list: OrderRow[]) => round2(list.reduce((s, r) => s + r.amount, 0));
  const invoiced = rows.filter((r) => r.invoice);
  const delivered = rows.filter((r) => r.delivered);
  const notInvoiced = rows.filter((r) => !r.invoice);
  const deliveredNotInvoiced = rows.filter((r) => r.delivered && !r.invoice);
  return {
    key,
    label,
    placed: rows.length,
    placedValue: sum(rows),
    invoiced: invoiced.length,
    invoicedValue: sum(invoiced),
    delivered: delivered.length,
    deliveredValue: sum(delivered),
    viaOrder360: rows.filter((r) => r.deliveredVia === "Order 360").length,
    notInvoiced: notInvoiced.length,
    notInvoicedValue: sum(notInvoiced),
    deliveredNotInvoiced: deliveredNotInvoiced.length,
    deliveredNotInvoicedValue: sum(deliveredNotInvoiced),
    medianDaysToInvoice: median(invoiced.map((r) => r.daysToInvoice ?? 0)),
  };
}

/** One line of the Invoices vs Reconciled Sales summary. A field document counts as reconciled when it found its SAP invoice (the match
 *  rules at the top of this file): only a reconciled invoice turns into a sale. Values are the field document's own value; sapValue is what
 *  the matched SAP invoices carry as net sales. orderValue is set only where the system places an order ahead of the sale (Pine pre-orders),
 *  and is null where the invoice is raised at the sale. */
export interface ReconciliationRow {
  key: string;
  label: string;
  documents: number;
  documentValue: number;
  orderValue: number | null;
  reconciled: number;
  reconciledValue: number;
  sapValue: number;
  unreconciled: number;
  unreconciledValue: number;
  /** reconciled / documents, by count and by value (null when there are none). */
  countPct: number | null;
  valuePct: number | null;
}

/** Systems that place an order ahead of the sale: their documents are orders, not yet invoices. */
export const isPreOrderSource = (source: SfaSource) => DELIVERY_EVIDENCE[source] === "ORDER_360";

export function reconciliation(key: string, label: string, rows: OrderRow[]): ReconciliationRow {
  const sum = (list: OrderRow[]) => round2(list.reduce((s, r) => s + r.amount, 0));
  const reconciled = rows.filter((r) => r.invoice);
  const unreconciled = rows.filter((r) => !r.invoice);
  const preOrders = rows.filter((r) => isPreOrderSource(r.source));
  const documentValue = sum(rows);
  const reconciledValue = sum(reconciled);
  return {
    key,
    label,
    documents: rows.length,
    documentValue,
    orderValue: preOrders.length ? sum(preOrders) : null,
    reconciled: reconciled.length,
    reconciledValue,
    sapValue: round2(reconciled.reduce((s, r) => s + (r.invoice?.netSales ?? 0), 0)),
    unreconciled: unreconciled.length,
    unreconciledValue: sum(unreconciled),
    countPct: rows.length ? round2((reconciled.length / rows.length) * 100) : null,
    valuePct: documentValue > 0 ? round2((reconciledValue / documentValue) * 100) : null,
  };
}

/** The same summary per field rep, the most unreconciled value first. */
export function reconciliationByRep(rows: OrderRow[]): ReconciliationRow[] {
  const byRep = new Map<string, OrderRow[]>();
  for (const r of rows) {
    const rep = r.repName.trim() || "(no rep)";
    const list = byRep.get(rep) ?? [];
    list.push(r);
    byRep.set(rep, list);
  }
  return [...byRep.entries()]
    .map(([rep, list]) => reconciliation(rep, rep, list))
    .sort((x, y) => y.unreconciledValue - x.unreconciledValue || y.documentValue - x.documentValue || x.label.localeCompare(y.label));
}

export interface TrendPoint {
  date: string;
  placed: number;
  invoiced: number;
  delivered: number;
  placedValue: number;
  invoicedValue: number;
}

export function dailyTrend(rows: OrderRow[]): TrendPoint[] {
  const byDay = new Map<string, TrendPoint>();
  for (const r of rows) {
    const p = byDay.get(r.orderDate) ?? { date: r.orderDate, placed: 0, invoiced: 0, delivered: 0, placedValue: 0, invoicedValue: 0 };
    p.placed++;
    p.placedValue += r.amount;
    if (r.invoice) {
      p.invoiced++;
      p.invoicedValue += r.amount;
    }
    if (r.delivered) p.delivered++;
    byDay.set(r.orderDate, p);
  }
  return [...byDay.values()].map((p) => ({ ...p, placedValue: round2(p.placedValue), invoicedValue: round2(p.invoicedValue) })).sort((a, b) => a.date.localeCompare(b.date));
}
