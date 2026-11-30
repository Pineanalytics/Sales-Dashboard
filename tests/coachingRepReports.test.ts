import { describe, expect, it, vi } from "vitest";

// The pure shaping only; nothing here reads a database.
vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  orderRepMatcher, repPrincipals, shapeDistributorReturns, shapeRepCreditNotes, shapeRepOrders, shapeRepStock, type RepCreditLine, type UniverseRep,
} from "@/lib/coachingRepReports";
import { reportMonth } from "@/lib/coachingRepReportsQuery";
import type { OrderRow } from "@/lib/orderDelivery/analysis";

const universe: UniverseRep[] = [
  { source: "PINE", repName: "Mary Wanjiku", repCode: "562", principal: "Mars-Nairobi" },
  { source: "PINE", repName: "John Otieno", repCode: "571", principal: "Mars-Nairobi" },
  { source: "PINE", repName: "John Otieno", repCode: "900", principal: "Suntory-Nairobi" },
  { source: "LEVERAGE", repName: "NY_VAN_A2_OB_18058585", repCode: "A2", principal: "Unilever-Nyeri" },
  { source: "UPFIELD", repName: "Peter Kamau", repCode: "UPF01", principal: "Upfield-Nairobi" },
];
const roster = [{ employeeCode: "700", pineName: "Grace Achieng", sapName: "VAN KDA 100" }];

describe("whose order it is", () => {
  it("matches the system's rep name to the asked code", () => {
    const match = orderRepMatcher(universe, roster, ["562"]);
    expect(match("PINE_ORDER", "MARY  WANJIKU")).toBe("562");
    expect(match("PINE_SALE", "Mary Wanjiku")).toBe("562");
    expect(match("PINE_ORDER", "John Otieno")).toBeNull();
  });

  it("matches a Centegy unit without its distributor suffix", () => {
    expect(orderRepMatcher(universe, roster, ["A2"])("LEVERAGE", "NY_VAN_A2_OB")).toBe("A2");
  });

  it("never gives a shared name to one of the people sharing it", () => {
    expect(orderRepMatcher(universe, [{ employeeCode: "571", pineName: "John Otieno", sapName: null }], ["571"])("PINE_ORDER", "John Otieno")).toBeNull();
    // The same person under two codes, both asked for.
    expect(orderRepMatcher(universe, roster, ["571", "900"])("PINE_ORDER", "John Otieno")).toBe("571");
  });

  it("falls back to the roster for a rep the universe does not name", () => {
    expect(orderRepMatcher(universe, roster, ["700"])("EABL", "Grace Achieng")).toBe("700");
    expect(orderRepMatcher(universe, roster, ["700"])("EABL", "")).toBeNull();
  });

  it("keeps a system to its own names", () => {
    expect(orderRepMatcher(universe, [], ["UPF01"])("PINE_ORDER", "Peter Kamau")).toBeNull();
  });
});

const order = (over: Partial<OrderRow>): OrderRow => ({
  id: "1", source: "PINE_ORDER", sourceLabel: "Pine order", ref: "OI-1", orderDate: "2026-11-27", customerCode: "10", customerName: "Shop", repName: "Mary Wanjiku",
  amount: 100, lineCount: 1, invoice: null, invoiceCount: 0, daysToInvoice: null, delivered: false, deliveryDate: null, deliveredVia: null, daysToDeliver: null,
  order360: null, status: "Not invoiced", duplicateGroup: null, duplicateScore: null, ...over,
});

describe("rep orders", () => {
  it("totals every order and lists each with its lines", () => {
    const invoiced = order({
      id: "2", amount: 250, status: "Delivered", delivered: true, deliveryDate: "2026-11-28", deliveredVia: "Order 360", invoiceCount: 2,
      invoice: { docNum: "9001", docDate: "2026-11-27", netSales: 240, sfaCustomer: "Shop", accountName: "Shop", repName: "Mary", principal: "Mars-Nairobi", matchedBy: "Reference", nameScore: 1 },
    });
    const report = shapeRepOrders([order({}), invoiced], new Map([["2", [{ code: "A", name: "Bar", qty: 2, amount: 50 }, { code: "B", name: "", qty: 1, amount: 200 }]]]));
    expect(report.summary).toMatchObject({ placed: 2, placedValue: 350, invoiced: 1, invoicedValue: 250, delivered: 1, notInvoiced: 1, notInvoicedValue: 100 });
    expect(report.orders[1]).toMatchObject({ invoiceNo: "9001", invoiceAmount: 240, principal: "Mars-Nairobi", invoicedTwice: true, status: "Delivered" });
    expect(report.orders[1].items.map((i) => i.name)).toEqual(["B", "Bar"]);
  });
});

describe("rep stock", () => {
  const day = new Date("2026-11-30T00:00:00Z");
  const row = (principal: string, item: string, openingPcs: number) => ({ principal, itemCode: item, item, openingVolume: openingPcs / 24, openingPcs, sourceDate: day });

  it("lists the principals from the outlets and the roster", () => {
    expect(repPrincipals(universe, [{ employeeCode: "562", principal: "Weetabix-Nairobi" }, { employeeCode: "999", principal: "Bic-Nairobi" }], ["562"])).toEqual(["Mars-Nairobi", "Weetabix-Nairobi"]);
  });

  it("shows available items of those principals, quantities only, without empties", () => {
    const report = shapeRepStock(
      [row("Mars-Nairobi", "Twix", 48), row("Mars-Nairobi", "Snickers", 0), row("Mars-Nyeri", "Twix", 24), row("Mars-Nairobi", "Empty crate", 5)],
      ["Mars-Nairobi", "Weetabix-Nairobi"],
    );
    expect(report.asOf).toBe("2026-11-30");
    expect(report.principals).toEqual(["Mars-Nairobi", "Weetabix-Nairobi"]);
    expect(report.items).toEqual([{ principal: "Mars-Nairobi", itemCode: "Twix", item: "Twix", cases: 2, pieces: 48 }]);
  });
});

describe("rep credit notes and returns", () => {
  const line = (over: Partial<RepCreditLine>): RepCreditLine => ({
    docEntry: 5, docNum: "7001", date: "2026-11-20", customerName: "Account", sfaName: null, principal: "Mars-Nairobi", itemName: "Twix",
    quantity: -24, packSize: 24, salesAmount: -1000, remarks: "Shop closed", ...over,
  });

  it("groups lines into one credit note with a positive amount and its reason", () => {
    const [note] = shapeRepCreditNotes([line({}), line({ itemName: "Bounty", quantity: -12, salesAmount: -500 })]);
    expect(note).toMatchObject({ docNo: "7001", customerName: "Account", amount: 1500, cases: 1.5, reason: "Shop closed or not found", remark: "Shop closed" });
    expect(note.lines).toHaveLength(2);
  });

  it("shapes Centegy returns", () => {
    const [doc] = shapeDistributorReturns([
      { invoiceNo: "R1", date: "2026-11-21", customerName: "Duka", principal: "Unilever-Nyeri", itemName: "Omo", qtyPieces: -6, piecesPerCase: null, netSale: -300, documentType: "Sales Return" },
    ]);
    expect(doc).toMatchObject({ amount: 300, cases: null, reason: "Sales Return", remark: null });
    expect(doc.lines[0]).toMatchObject({ pieces: 6, cases: null });
  });
});

describe("report month", () => {
  const now = new Date("2026-11-30T09:00:00Z");
  it("ends the current month today and a past month on its last day", () => {
    expect(reportMonth(null, now)).toMatchObject({ month: "2026-11" });
    expect(reportMonth("2026-11", now)!.lastDay.toISOString().slice(0, 10)).toBe("2026-11-30");
    expect(reportMonth("2026-09", now)!.lastDay.toISOString().slice(0, 10)).toBe("2026-09-30");
  });
  it("refuses the future, older than a year and rubbish", () => {
    expect(reportMonth("2026-12", now)).toBeNull();
    expect(reportMonth("2025-11", now)).toBeNull();
    expect(reportMonth("2025-12", now)).not.toBeNull();
    expect(reportMonth("november", now)).toBeNull();
  });
});
