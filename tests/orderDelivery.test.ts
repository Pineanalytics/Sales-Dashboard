import { describe, expect, it } from "vitest";
import { analyzeOrders, findDuplicates, reconciliation, reconciliationByRep, type InvoiceInput, type Order360Input, type OrderInput } from "@/lib/orderDelivery/analysis";
import { buildSfaOrders, orderKeyForReference, sfaRefKey } from "@/lib/orderDelivery/sources";
import { amountMatchesWithVat, itemSimilarity, nameSimilarity } from "@/lib/orderDelivery/similarity";
import { summarize } from "@/lib/orderDelivery/load";

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe("references", () => {
  it("points each SAP reference at the field document it came from", () => {
    expect(orderKeyForReference(" oi-186249 ")).toEqual({ source: "PINE_ORDER", key: "OI-186249" });
    expect(orderKeyForReference("SI-250936-5621510")).toEqual({ source: "PINE_SALE", key: "SI-250936-5621510" });
    expect(orderKeyForReference("OI-0719-239013-7111233")).toEqual({ source: "UPFIELD", key: "OI-0719-239013" });
    expect(orderKeyForReference("CSPFL009003300-OLKALAU")).toEqual({ source: "EABL", key: "CSPFL009003300" });
    expect(orderKeyForReference("26W003008890_T005400900100105694_18058585")).toEqual({ source: "LEVERAGE", key: "26W003008890_T005400900100105694_18058585" });
    expect(orderKeyForReference("LPO 4471")).toBeNull();
    expect(sfaRefKey("EABL", "cspfl038000118")).toBe("CSPFL038000118");
  });

  it("groups source lines into documents, summing items", () => {
    const [order] = buildSfaOrders("PINE_ORDER", [
      { sourceKey: "9", ref: "oi-1", orderTime: new Date("2026-11-20T10:00:00Z"), customerCode: "77", customerName: "Mama Shop", repName: "Ann", itemCode: "MARS1", itemName: "Snickers", qty: 2, amount: 200 },
      { sourceKey: "9", ref: "oi-1", orderTime: new Date("2026-11-20T09:00:00Z"), customerCode: "77", customerName: "Mama Shop", repName: "Ann", itemCode: "MARS1", itemName: "Snickers", qty: 1, amount: 100 },
      { sourceKey: "9", ref: "oi-1", orderTime: new Date("2026-11-20T09:30:00Z"), customerCode: "77", customerName: "Mama Shop", repName: "Ann", itemCode: "MARS2", itemName: "Bounty", qty: 0, amount: 0 },
    ]);
    expect(order).toMatchObject({ sourceKey: "9", ref: "OI-1", amount: 300, lineCount: 2, items: [{ code: "MARS1", qty: 3, amount: 300 }] });
    expect(order.orderTime.toISOString()).toBe("2026-11-20T09:00:00.000Z");
  });
});

describe("similarity", () => {
  it("compares customer names on their meaningful words", () => {
    expect(nameSimilarity("MAMA NJERI GENERAL SHOP", "Mama Njeri Shop Ltd")).toBe(1);
    expect(nameSimilarity("Kamau Wholesalers", "KAMAUS WHOLESALE")).toBe(1);
    expect(nameSimilarity("Naivas Thika", "Quickmart Thika")).toBe(0.5);
    expect(nameSimilarity("", "x")).toBe(0);
  });

  it("compares items by quantity and amounts with or without VAT", () => {
    expect(itemSimilarity([{ code: "A", qty: 10 }, { code: "B", qty: 5 }], [{ code: "A", qty: 10 }, { code: "B", qty: 5 }])).toBe(1);
    expect(itemSimilarity([{ code: "A", qty: 10 }], [{ code: "A", qty: 5 }])).toBe(0.5);
    expect(amountMatchesWithVat(1160, 1000)).toBe(1);
    expect(amountMatchesWithVat(1000, 1000)).toBe(1);
  });
});

const order = (over: Partial<OrderInput>): OrderInput => ({
  id: "o1", source: "PINE_ORDER", ref: "OI-1", orderDate: d("2026-11-20"), orderTime: null, customerCode: "77", customerName: "Mama Njeri Shop", repName: "Ann",
  amount: 1000, lineCount: 1, items: [{ code: "A", name: "A", qty: 10, amount: 1000 }], deliveryDate: null, ...over,
});
const invoice = (over: Partial<InvoiceInput>): InvoiceInput => ({
  docNum: "500", docDate: d("2026-11-21"), numAtCard: "OI-1", sfaCustomer: "MAMA NJERI SHOP", accountName: "CASH SALES", cardCode: "C1", repName: "Ann", principal: "Mars-Nairobi", netSales: 862.07, ...over,
});
const o360 = (over: Partial<Order360Input>): Order360Input => ({ erpNumber: "500", invoiceNumber: "OI-1", cleared: true, picked: true, dispatched: true, delivered: true, deliveryDate: d("2026-11-22"), deliveredBy: "Van 1", ...over });
const run = (orders: OrderInput[], invoices: InvoiceInput[], order360: Order360Input[] = []) =>
  analyzeOrders({ orders, invoices, order360, from: d("2026-11-01"), toExclusive: d("2026-12-01") });

describe("order vs delivery", () => {
  it("follows a Pine order by reference to its invoice and its Order 360 delivery", () => {
    const [row] = run([order({})], [invoice({})], [o360({})]).orders;
    expect(row).toMatchObject({ status: "Delivered", deliveredVia: "Order 360", deliveryDate: "2026-11-22", daysToInvoice: 1, daysToDeliver: 2, invoiceCount: 1 });
    expect(row.invoice).toMatchObject({ docNum: "500", matchedBy: "Reference", nameScore: 1 });
    expect(row.order360).toMatchObject({ stage: "Delivered", deliveredBy: "Van 1" });
  });

  it("does not count a Pine pre-order as delivered without Order 360", () => {
    const [row] = run([order({})], [invoice({})], [o360({ delivered: false, deliveryDate: null })]).orders;
    expect(row).toMatchObject({ status: "Invoiced, not delivered", delivered: false });
    expect(row.order360?.stage).toBe("Dispatched");
  });

  it("treats a van sale as delivered when sold, and flags it when SAP never invoiced it", () => {
    const [row] = run([order({ source: "PINE_SALE", ref: "SI-1-2" })], []).orders;
    expect(row).toMatchObject({ status: "Delivered, not invoiced", deliveredVia: "Van sale", deliveryDate: "2026-11-20" });
  });

  it("uses Centegy's delivery date for Leverage", () => {
    const ref = "26W003008890_T005400900100105694_18058585";
    const [row] = run([order({ source: "LEVERAGE", ref, deliveryDate: d("2026-11-23") })], [invoice({ numAtCard: ref })]).orders;
    expect(row).toMatchObject({ status: "Delivered", deliveredVia: "Centegy delivery", deliveryDate: "2026-11-23" });
  });

  it("falls back to customer, amount (with VAT) and date when the reference is missing", () => {
    const result = run([order({ ref: null })], [invoice({ numAtCard: null, docNum: "777", docDate: d("2026-11-24") })]);
    expect(result.orders[0].invoice).toMatchObject({ docNum: "777", matchedBy: "Customer & amount" });
    expect(result.sapOnly).toHaveLength(0);
  });

  it("needs the rep to agree too when the names are only similar", () => {
    const otherRep = invoice({ numAtCard: null, docNum: "778", sfaCustomer: "MAMA NJERI KIOSK RUAKA", accountName: "CASH", repName: "Office" });
    expect(run([order({ ref: null })], [otherRep]).orders[0].invoice).toBeNull();
    const sameName = invoice({ numAtCard: null, docNum: "779", sfaCustomer: "Mama Njeri Shop", accountName: "CASH", repName: "Office" });
    expect(run([order({ ref: null })], [sameName]).orders[0].invoice?.docNum).toBe("779");
  });

  it("does not fall back across systems, outside the window or on a different amount", () => {
    const leverageInvoice = invoice({ numAtCard: "26W003008890_T005400900100105694_18058585", docNum: "1" });
    const late = invoice({ numAtCard: null, docNum: "2", docDate: d("2026-12-05") });
    const otherAmount = invoice({ numAtCard: null, docNum: "3", netSales: 500 });
    const result = run([order({ ref: null })], [leverageInvoice, late, otherAmount]);
    expect(result.orders[0].invoice).toBeNull();
    expect(result.sapOnly.map((r) => r.docNum).sort()).toEqual(["1", "3"]);
    expect(result.sapOnly.find((r) => r.docNum === "1")?.source).toBe("LEVERAGE");
  });

  it("flags a reference SAP invoiced twice and a name that does not agree", () => {
    const result = run([order({})], [invoice({ docNum: "500" }), invoice({ docNum: "501", sfaCustomer: "QUICKMART", accountName: "QUICKMART" })]);
    expect(result.orders[0].invoiceCount).toBe(2);
    expect(result.sapOnly).toHaveLength(0);
    const mismatch = run([order({})], [invoice({ sfaCustomer: "QUICKMART THIKA", accountName: "QUICKMART" })]).orders[0];
    expect(mismatch.invoice?.nameScore).toBe(0);
    const summary = summarize(mismatch ? [mismatch] : [], [], []);
    expect(summary.nameMismatches).toBe(1);
  });

  it("finds orders entered twice: same customer and system, close dates, same items and amount", () => {
    const a = order({ id: "a", ref: "OI-1" });
    const b = order({ id: "b", ref: "OI-2", orderDate: d("2026-11-21") });
    const otherCustomer = order({ id: "c", ref: "OI-3", customerCode: "88" });
    const later = order({ id: "e", ref: "OI-5", orderDate: d("2026-11-25") });
    const different = order({ id: "f", ref: "OI-6", items: [{ code: "Z", name: "Z", qty: 10, amount: 1000 }] });
    const dup = findDuplicates([a, b, otherCustomer, later, different]);
    expect([...dup.keys()].sort()).toEqual(["a", "b"]);
    expect(dup.get("a")?.group).toBe(dup.get("b")?.group);
    const result = run([a, b], [invoice({ numAtCard: "OI-1" }), invoice({ numAtCard: "OI-2", docNum: "501" })]);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]).toMatchObject({ extraValue: 1000, invoicedCount: 2 });
  });

  it("lists SAP invoices no field order explains, and keeps orders outside the window out of the list", () => {
    const result = run([order({ id: "old", ref: "OI-9", orderDate: d("2026-10-25") })], [invoice({ numAtCard: "OI-9", docDate: d("2026-11-02") }), invoice({ numAtCard: null, docNum: "900", sfaCustomer: "Walk in", accountName: "Walk in" })]);
    expect(result.orders).toHaveLength(0);
    expect(result.sapOnly).toEqual([expect.objectContaining({ docNum: "900", source: null })]);
  });
});

describe("invoices vs reconciled sales", () => {
  it("counts a document as reconciled once it finds its SAP invoice, by count and by value", () => {
    const { orders } = run(
      [
        order({ id: "a", ref: "OI-1", amount: 1000 }),
        order({ id: "b", ref: "OI-2", amount: 3000, customerName: "Other Shop", customerCode: "88" }),
        order({ id: "c", source: "PINE_SALE", ref: "SI-1-2", amount: 500, customerName: "Third Shop", customerCode: "99", repName: "Ben" }),
      ],
      [invoice({ numAtCard: "OI-1", netSales: 862.07 })],
    );
    const all = reconciliation("all", "All systems", orders);
    expect(all).toMatchObject({ documents: 3, documentValue: 4500, reconciled: 1, reconciledValue: 1000, sapValue: 862.07, unreconciled: 2, unreconciledValue: 3500, countPct: 33.33, valuePct: 22.22 });
  });

  it("shows an order value only for systems that place an order ahead of the sale", () => {
    const { orders } = run(
      [order({ id: "a", ref: "OI-1", amount: 1000 }), order({ id: "c", source: "PINE_SALE", ref: "SI-1-2", amount: 500, customerName: "Third Shop", customerCode: "99" })],
      [],
    );
    expect(reconciliation("PINE_ORDER", "Pine order", orders.filter((o) => o.source === "PINE_ORDER")).orderValue).toBe(1000);
    expect(reconciliation("PINE_SALE", "Pine van sale", orders.filter((o) => o.source === "PINE_SALE")).orderValue).toBeNull();
    expect(reconciliation("all", "All", orders).orderValue).toBe(1000);
  });

  it("handles an empty selection and ranks reps by what is still unreconciled", () => {
    expect(reconciliation("all", "All", [])).toMatchObject({ documents: 0, countPct: null, valuePct: null, orderValue: null });
    const { orders } = run(
      [
        order({ id: "a", ref: "OI-1", amount: 1000, repName: "Ann" }),
        order({ id: "b", ref: "OI-2", amount: 3000, repName: "Ben", customerName: "Other Shop", customerCode: "88" }),
      ],
      [invoice({ numAtCard: "OI-1" })],
    );
    expect(reconciliationByRep(orders).map((r) => [r.label, r.unreconciledValue])).toEqual([["Ben", 3000], ["Ann", 0]]);
  });
});
