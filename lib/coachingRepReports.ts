// A rep's own orders, stock and credit notes for the Coaching application (app/api/integrations/coaching/reference, resources "rep-orders",
// "rep-stock" and "rep-credits"). Each is the dashboard's own report cut to the asking rep's SFA codes:
//   orders   Order vs Delivery (lib/orderDelivery): only orders a field system recorded under the rep's name
//   stock    the opening quantities of Operations > Stock Balance (StockActual) for the principals the rep sells, available items only.
//            Quantities only: no values, run rates or cover.
//   credits  the SAP credit notes under the rep's salesperson name with the typed reason (Credit Notes & Returns), and for Leverage reps
//            the distributor's own (Centegy) returns. The two are kept apart: Centegy credit notes are also posted into SAP, so adding
//            them up would count some twice.
// Pure, so it is tested without a database; lib/coachingRepReportsQuery.ts reads the rows.

import { isEmptiesItem } from "@/lib/brandMapping";
import { nameKey, sapNameResolver, type RosterNames } from "@/lib/coachingRepActivity";
import { classifyReason, reasonLabel } from "@/lib/creditNotes/reasons";
import { funnel, type OrderRow, type OrderStatus } from "@/lib/orderDelivery/analysis";
import type { SfaItem, SfaSource } from "@/lib/orderDelivery/sources";
import { repKey } from "@/lib/outletUniverse/repIdentity";
import { splitSfaCustomer } from "@/lib/salesLines";

/** One distinct (system, rep, principal) of the outlet universe: where the Coaching app's rep codes come from. */
export interface UniverseRep {
  source: string;
  repName: string | null;
  repCode: string | null;
  principal: string;
}

export const MAX_REP_ORDERS = 1_500;
const MAX_ITEMS_PER_ORDER = 40;

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (values: number[]) => round2(values.reduce((s, v) => s + v, 0));
export const principalId = (principal: string) => principal.trim().toLowerCase();

// ---------------------------------------------------------------- whose order it is

const ORDER_SYSTEM: Record<SfaSource, string> = { PINE_ORDER: "PINE", PINE_SALE: "PINE", UPFIELD: "UPFIELD", LEVERAGE: "LEVERAGE", EABL: "EABL" };

const collect = (map: Map<string, Set<string>>, key: string, code: string) => {
  if (key) map.set(key, (map.get(key) ?? new Set()).add(code));
};

/** The salesman code an EABL DMS document number carries: a two-letter document kind, the code, then a six-digit number ("CSPFL038000118" is
 *  salesman PFL038's). Null for a number that is not built that way. */
export function eablSalesmanCode(ref: string | null | undefined): string | null {
  return /^C[A-Z](PFL\d+?)\d{6}(?!\d)/i.exec(ref?.trim() ?? "")?.[1].toUpperCase() ?? null;
}

/**
 * Which of the asked-for codes recorded an order. An EABL DMS document says so in its number. Otherwise the field systems give a rep's name,
 * not the code, so the name is looked up the way the outlet universe does it: the codes that system's outlets carry for the name, else the
 * roster's. A name that also belongs to a code that was not asked for (two people sharing it) matches nobody, so a rep is never shown
 * another's orders.
 */
export function orderRepMatcher(universe: UniverseRep[], roster: RosterNames[], codes: string[]): (source: SfaSource, repName: string, ref?: string | null) => string | null {
  const asked = new Set(codes);
  const bySystem = new Map<string, Set<string>>();
  for (const r of universe) {
    const name = repKey(r.repName);
    if (name && r.repCode) collect(bySystem, `${r.source}|${name}`, r.repCode.trim());
  }
  const byRoster = new Map<string, Set<string>>();
  for (const e of roster) for (const name of [e.pineName, e.sapName]) collect(byRoster, nameKey(name), e.employeeCode);

  const known = new Set([...universe.map((r) => r.repCode?.trim().toUpperCase()), ...roster.map((e) => e.employeeCode.toUpperCase())]);
  const askedUpper = new Map(codes.map((code) => [code.toUpperCase(), code]));
  const mine = (set: Set<string> | undefined) => (set && [...set].every((code) => asked.has(code)) ? [...set][0] : null);
  return (source, repName, ref) => {
    // The number settles it, as long as the code in it is one somebody holds.
    const numbered = source === "EABL" ? eablSalesmanCode(ref) : null;
    if (numbered && known.has(numbered)) return askedUpper.get(numbered) ?? null;
    const name = repKey(repName);
    if (!name) return null;
    const system = bySystem.get(`${ORDER_SYSTEM[source]}|${name}`);
    const found = mine(system);
    if (found) return found;
    // Two codes already share the name in this system: the roster cannot settle which of them placed the order.
    if (system && system.size > 1) return null;
    return mine(byRoster.get(nameKey(repName)));
  };
}

// ---------------------------------------------------------------- orders against deliveries

export interface RepOrder {
  id: string;
  system: string;
  ref: string | null;
  date: string;
  customerName: string;
  repName: string;
  amount: number;
  status: OrderStatus;
  invoiceNo: string | null;
  invoiceDate: string | null;
  invoiceAmount: number | null;
  principal: string | null;
  deliveryDate: string | null;
  deliveredVia: string | null;
  /** Where Order 360 has it, for an order it knows. */
  stage: string | null;
  invoicedTwice: boolean;
  possibleDuplicate: boolean;
  items: { name: string; qty: number; amount: number }[];
}

export interface RepOrdersReport {
  /** False for a rep whose sales are not invoiced through SAP: the invoice figures mean nothing and are left empty. */
  sapInvoiced: boolean;
  summary: {
    placed: number;
    placedValue: number;
    invoiced: number;
    invoicedValue: number;
    delivered: number;
    deliveredValue: number;
    notInvoiced: number;
    notInvoicedValue: number;
  };
  /** Newest first, at most MAX_REP_ORDERS of the `summary.placed` orders. */
  orders: RepOrder[];
}

/**
 * Whether the rep's orders can be followed to SAP invoices. Not so for a rep who sells from stock SAP does not invoice under them (the Mars
 * indirect sellers): only van sales, none carried into SAP under its own number, and no SAP sales under the rep's codes or names. A match by
 * customer and amount alone does not count: among many small sales a few happen to look like some invoice.
 */
export function sapInvoicing(rows: OrderRow[], hasSapSales: boolean): boolean {
  return hasSapSales || rows.length === 0 || rows.some((r) => r.source !== "PINE_SALE" || r.invoice?.matchedBy === "Reference");
}

/** Whether any of these SAP sales rows, none carrying an employee code, is under a name that points to one of the asked-for codes and nobody
 *  else. A name several people share (a placeholder such as "Admin Nairobi", a van two reps are listed on) says nothing about who sold. */
export function soldUnderOwnName(rows: { sapName: string; principal: string }[], roster: RosterNames[], codes: string[]): boolean {
  const employeeFor = sapNameResolver(roster);
  return rows.some((r) => codes.includes(employeeFor(r.sapName, r.principal) ?? ""));
}

/** `rows` are already the rep's own, newest first (the analysis sorts them); `items` holds each listed order's lines. */
export function shapeRepOrders(rows: OrderRow[], items: Map<string, SfaItem[]>, sapInvoiced = true): RepOrdersReport {
  const f = funnel("rep", "Rep", rows);
  return {
    sapInvoiced,
    summary: {
      placed: f.placed, placedValue: f.placedValue, delivered: f.delivered, deliveredValue: f.deliveredValue,
      invoiced: sapInvoiced ? f.invoiced : 0, invoicedValue: sapInvoiced ? f.invoicedValue : 0,
      notInvoiced: sapInvoiced ? f.notInvoiced : 0, notInvoicedValue: sapInvoiced ? f.notInvoicedValue : 0,
    },
    orders: rows.slice(0, MAX_REP_ORDERS).map((r) => ({
      id: r.id,
      system: r.sourceLabel,
      ref: r.ref,
      date: r.orderDate,
      customerName: r.customerName,
      repName: r.repName,
      amount: r.amount,
      status: sapInvoiced || !r.delivered ? r.status : "Delivered",
      invoiceNo: (sapInvoiced ? r.invoice?.docNum : null) ?? null,
      invoiceDate: (sapInvoiced ? r.invoice?.docDate : null) ?? null,
      invoiceAmount: (sapInvoiced ? r.invoice?.netSales : null) ?? null,
      principal: (sapInvoiced ? r.invoice?.principal : null) ?? null,
      deliveryDate: r.deliveryDate,
      deliveredVia: r.deliveredVia,
      stage: r.order360?.stage ?? null,
      invoicedTwice: sapInvoiced && r.invoiceCount > 1,
      possibleDuplicate: r.duplicateGroup !== null,
      items: [...(items.get(r.id) ?? [])]
        .sort((a, b) => b.amount - a.amount)
        .slice(0, MAX_ITEMS_PER_ORDER)
        .map((i) => ({ name: i.name || i.code, qty: i.qty, amount: i.amount })),
    })),
  };
}

// ---------------------------------------------------------------- opening stock of what the rep sells

/** The principals the codes sell: the ones their outlets are sold under, and the ones the roster assigns them. */
export function repPrincipals(universe: UniverseRep[], assignments: { employeeCode: string; principal: string }[], codes: string[]): string[] {
  const asked = new Set(codes);
  const found = new Map<string, string>();
  const add = (principal: string) => {
    if (principal.trim() && !found.has(principalId(principal))) found.set(principalId(principal), principal.trim());
  };
  for (const r of universe) if (r.repCode && asked.has(r.repCode.trim())) add(r.principal);
  for (const a of assignments) if (asked.has(a.employeeCode)) add(a.principal);
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

export interface RepStockRow {
  principal: string;
  itemCode: string;
  item: string;
  openingVolume: number;
  openingPcs: number;
  sourceDate: Date;
}

export interface RepStockReport {
  /** The day of the stock snapshot; null when none is stored. */
  asOf: string | null;
  /** Every principal the rep sells, including one with nothing in stock. */
  principals: string[];
  items: { principal: string; itemCode: string; item: string; cases: number; pieces: number }[];
}

export function shapeRepStock(rows: RepStockRow[], principals: string[]): RepStockReport {
  const sold = new Map(principals.map((p) => [principalId(p), p]));
  const latest = rows.reduce<Date | null>((max, r) => (max === null || r.sourceDate > max ? r.sourceDate : max), null);
  return {
    asOf: latest ? latest.toISOString().slice(0, 10) : null,
    principals,
    items: rows
      .filter((r) => sold.has(principalId(r.principal)) && r.openingPcs > 0 && !isEmptiesItem(r.item))
      .map((r) => ({ principal: sold.get(principalId(r.principal))!, itemCode: r.itemCode, item: r.item, cases: round2(r.openingVolume), pieces: round2(r.openingPcs) }))
      .sort((a, b) => a.principal.localeCompare(b.principal) || a.item.localeCompare(b.item)),
  };
}

// ---------------------------------------------------------------- credit notes and returns

export interface RepCreditLine {
  docEntry: number;
  docNum: string;
  date: string;
  customerName: string;
  sfaName: string | null;
  principal: string;
  itemName: string;
  quantity: number;
  packSize: number | null;
  /** Negative on a credit note, as SAP holds it. */
  salesAmount: number;
  remarks: string | null;
}

export interface DistributorReturnLine {
  invoiceNo: string;
  date: string;
  customerName: string;
  principal: string;
  itemName: string;
  qtyPieces: number;
  piecesPerCase: number | null;
  netSale: number;
  documentType: string;
}

export interface RepReturnDocument {
  docNo: string;
  date: string;
  customerName: string;
  principal: string;
  /** Positive: what was credited back, excluding VAT. */
  amount: number;
  /** Null when no line carries a pack size. */
  cases: number | null;
  /** SAP: the reason group of the typed remark. Centegy: the document type. */
  reason: string;
  remark: string | null;
  lines: { item: string; cases: number | null; pieces: number; amount: number }[];
}

function documents<T>(lines: T[], keyOf: (l: T) => string, head: (l: T) => Omit<RepReturnDocument, "amount" | "cases" | "lines">, line: (l: T) => RepReturnDocument["lines"][number]): RepReturnDocument[] {
  const grouped = new Map<string, T[]>();
  for (const l of lines) grouped.set(keyOf(l), [...(grouped.get(keyOf(l)) ?? []), l]);
  return [...grouped.values()]
    .map((list) => {
      const detail = list.map(line);
      const withCases = detail.filter((d) => d.cases !== null);
      return {
        ...head(list[0]),
        amount: sum(detail.map((d) => d.amount)),
        cases: withCases.length ? sum(withCases.map((d) => d.cases as number)) : null,
        lines: detail.sort((a, b) => b.amount - a.amount),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);
}

/** SAP credit-note lines, one document per credit note and principal. */
export function shapeRepCreditNotes(lines: RepCreditLine[]): RepReturnDocument[] {
  return documents(
    lines,
    (l) => `${l.docEntry}|${l.principal}`,
    (l) => {
      const reason = classifyReason(l.remarks);
      return {
        docNo: l.docNum, date: l.date, customerName: splitSfaCustomer(l.sfaName, l.customerName).sfaCustomer, principal: l.principal,
        reason: reasonLabel(reason.id), remark: reason.typed || null,
      };
    },
    (l) => {
      const pieces = Math.abs(l.quantity);
      return { item: l.itemName, pieces: round2(pieces), cases: l.packSize && l.packSize > 0 ? round2(pieces / l.packSize) : null, amount: round2(-l.salesAmount) };
    },
  );
}

/** Centegy's own return documents, one per document and principal. */
export function shapeDistributorReturns(lines: DistributorReturnLine[]): RepReturnDocument[] {
  return documents(
    lines,
    (l) => `${l.invoiceNo}|${l.principal}`,
    (l) => ({ docNo: l.invoiceNo, date: l.date, customerName: l.customerName, principal: l.principal, reason: l.documentType, remark: null }),
    (l) => {
      const pieces = Math.abs(l.qtyPieces);
      return { item: l.itemName, pieces: round2(pieces), cases: l.piecesPerCase && l.piecesPerCase > 0 ? round2(pieces / l.piecesPerCase) : null, amount: round2(Math.abs(l.netSale)) };
    },
  );
}
