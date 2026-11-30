// The field systems whose orders the Order vs Delivery module follows, how their references appear in SAP, and how a delivery is known
// for each. Pure: shared by the sfa-orders sync (scripts/db-bridge/sfa-orders) and the analysis (lib/orderDelivery/analysis.ts).
import { normalizeReference, parseInvoiceReference } from "@/lib/invoiceReferences";

export const SFA_SOURCES = ["PINE_ORDER", "PINE_SALE", "UPFIELD", "LEVERAGE", "EABL"] as const;
export type SfaSource = (typeof SFA_SOURCES)[number];

export const SFA_SOURCE_LABELS: Record<SfaSource, string> = {
  PINE_ORDER: "Pine order",
  PINE_SALE: "Pine van sale",
  UPFIELD: "Upfield DataEdge",
  LEVERAGE: "Leverage (Centegy)",
  EABL: "EABL DMS",
};

export function isSfaSource(value: unknown): value is SfaSource {
  return typeof value === "string" && (SFA_SOURCES as readonly string[]).includes(value);
}

/** How a delivery is known when Order 360 has no record of it:
 *  - "AT_SALE": the system records the sale at the outlet, goods handed over (van sales: Pine SI-, DataEdge, EABL DMS cash bills);
 *  - "SOURCE_DATE": the system records its own delivery date (Centegy's cash memo delivery date);
 *  - "ORDER_360": a pre-order, delivered only once Order 360 shows it delivered (Pine OI- orders). */
export const DELIVERY_EVIDENCE: Record<SfaSource, "AT_SALE" | "SOURCE_DATE" | "ORDER_360"> = {
  PINE_ORDER: "ORDER_360",
  PINE_SALE: "AT_SALE",
  UPFIELD: "AT_SALE",
  LEVERAGE: "SOURCE_DATE",
  EABL: "AT_SALE",
};

/** The key an SFA document is stored and matched under: its reference as SAP carries it, normalized. EABL references can carry a suffix in
 *  SAP ("CSPFL009003300-OLKALAU"), so only the number counts. */
export function sfaRefKey(source: SfaSource, raw: string | null | undefined): string | null {
  const ref = normalizeReference(raw);
  if (!ref) return null;
  if (source === "EABL") return /^(C[A-Z]PFL\d+)/.exec(ref)?.[1] ?? ref;
  return ref;
}

/** Which SFA document a SAP reference (NumAtCard) points to: the source and the key its SfaOrder is stored under. Leverage references are
 *  Centegy's invoice number itself (doc no_outlet code_distributor); DataEdge ones add a line suffix to the DataEdge invoice. */
export function orderKeyForReference(numAtCard: string | null | undefined): { source: SfaSource; key: string } | null {
  const ref = normalizeReference(numAtCard);
  const parsed = parseInvoiceReference(ref);
  if (!parsed) return null;
  switch (parsed.system) {
    case "LEVERAGE":
      return { source: "LEVERAGE", key: ref };
    case "UPFIELD":
      return { source: "UPFIELD", key: parsed.key };
    case "PINE_ORDER":
      return { source: "PINE_ORDER", key: parsed.key };
    case "PINE_SALE":
      return { source: "PINE_SALE", key: parsed.key };
    case "EABL":
      return { source: "EABL", key: parsed.key };
  }
}

export interface SfaItem {
  code: string;
  name: string;
  qty: number;
  amount: number;
}

/** One source line, as the sync reads it, before lines are grouped into documents. */
export interface SfaLine {
  sourceKey: string;
  ref: string | null;
  orderTime: Date;
  customerCode: string | null;
  customerName: string;
  repName: string;
  itemCode: string;
  itemName: string;
  qty: number;
  amount: number;
  deliveryDate?: Date | null;
}

export interface SfaOrderRecord {
  source: SfaSource;
  sourceKey: string;
  ref: string | null;
  orderDate: Date;
  orderTime: Date;
  customerCode: string | null;
  customerName: string;
  repName: string;
  amount: number;
  lineCount: number;
  items: SfaItem[];
  deliveryDate: Date | null;
}

/** A Nairobi calendar day (UTC midnight) for a timestamp. Source times are Nairobi wall-clock values read as UTC, so the UTC date is it. */
const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Groups a source's lines into documents: one per sourceKey, with its items summed by item code, the earliest line's time, and the first
 *  non-blank customer, rep and reference seen. Lines with no quantity or amount are left out. */
export function buildSfaOrders(source: SfaSource, lines: SfaLine[]): SfaOrderRecord[] {
  const orders = new Map<string, SfaOrderRecord & { itemsByCode: Map<string, SfaItem> }>();
  for (const line of lines) {
    if (!(line.qty > 0) && !(line.amount > 0)) continue;
    const key = line.sourceKey.trim();
    if (!key) continue;
    let order = orders.get(key);
    if (!order) {
      order = {
        source,
        sourceKey: key,
        ref: sfaRefKey(source, line.ref),
        orderDate: dayOf(line.orderTime),
        orderTime: line.orderTime,
        customerCode: line.customerCode?.trim() || null,
        customerName: line.customerName.trim(),
        repName: line.repName.trim(),
        amount: 0,
        lineCount: 0,
        items: [],
        deliveryDate: line.deliveryDate ? dayOf(line.deliveryDate) : null,
        itemsByCode: new Map(),
      };
      orders.set(key, order);
    }
    if (line.orderTime < order.orderTime) {
      order.orderTime = line.orderTime;
      order.orderDate = dayOf(line.orderTime);
    }
    if (!order.ref) order.ref = sfaRefKey(source, line.ref);
    if (!order.customerName) order.customerName = line.customerName.trim();
    if (!order.customerCode) order.customerCode = line.customerCode?.trim() || null;
    if (!order.repName) order.repName = line.repName.trim();
    if (!order.deliveryDate && line.deliveryDate) order.deliveryDate = dayOf(line.deliveryDate);
    const code = line.itemCode.trim() || line.itemName.trim() || "?";
    const item = order.itemsByCode.get(code) ?? { code, name: line.itemName.trim(), qty: 0, amount: 0 };
    item.qty += line.qty;
    item.amount += line.amount;
    order.itemsByCode.set(code, item);
    order.amount += line.amount;
    order.lineCount += 1;
  }
  return [...orders.values()].map(({ itemsByCode, ...order }) => ({
    ...order,
    amount: Math.round(order.amount * 100) / 100,
    items: [...itemsByCode.values()].map((item) => ({ ...item, qty: Math.round(item.qty * 1000) / 1000, amount: Math.round(item.amount * 100) / 100 })),
  }));
}
