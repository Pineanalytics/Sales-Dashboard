import { describe, expect, it } from "vitest";
import {
  UNALLOCATED_PRINCIPAL,
  buildBundles,
  describeSalesCollectionFilters,
  emptyFigures,
  finishFigures,
  invoiceStatus,
  parseSalesCollectionFilters,
  paymentMeans,
  pctOfSales,
  postDatedPart,
  totalRow,
} from "@/lib/salesCollections";

const params = (q: string) => new URLSearchParams(q);

describe("parseSalesCollectionFilters", () => {
  it("defaults to this month to date, as at today", () => {
    expect(parseSalesCollectionFilters(params(""), "2026-12-11").filters).toEqual({ principals: [], from: "2026-12-01", to: "2026-12-11", asAt: "2026-12-11", asAtIsToday: true });
  });
  it("reads a month, principals and an as-at date", () => {
    const { filters } = parseSalesCollectionFilters(params("month=2026-11&principal=Mars-Nairobi,Nestle-Nairobi&asAt=2026-11-20"), "2026-12-11");
    expect(filters).toEqual({ principals: ["Mars-Nairobi", "Nestle-Nairobi"], from: "2026-11-01", to: "2026-11-30", asAt: "2026-11-20", asAtIsToday: false });
  });
  it("reads a date range and fills a missing end", () => {
    expect(parseSalesCollectionFilters(params("from=2026-10-15&to=2026-11-14"), "2026-12-11").filters?.from).toBe("2026-10-15");
    expect(parseSalesCollectionFilters(params("from=2026-10-15"), "2026-12-11").filters?.to).toBe("2026-12-11");
  });
  it("refuses bad or impossible dates", () => {
    expect(parseSalesCollectionFilters(params("month=2026-13"), "2026-12-11").error).toMatch(/month/);
    expect(parseSalesCollectionFilters(params("from=2026-02-30"), "2026-12-11").error).toMatch(/from/);
    expect(parseSalesCollectionFilters(params("from=2026-11-10&to=2026-11-01"), "2026-12-11").error).toMatch(/after/);
    expect(parseSalesCollectionFilters(params("asAt=2026-12-12"), "2026-12-11").error).toMatch(/future/);
    expect(parseSalesCollectionFilters(params("month=2026-11&asAt=2026-10-31"), "2026-12-11").error).toMatch(/before/);
  });
  it("describes the filters for the Excel file", () => {
    const { filters } = parseSalesCollectionFilters(params("month=2026-11&principal=Mars-Nairobi&asAt=2026-11-20"), "2026-12-11");
    expect(describeSalesCollectionFilters(filters!).slug).toBe("2026-11-01_2026-11-30-as-at-2026-11-20-mars-nairobi");
  });
});

describe("payments", () => {
  it("names how a payment was made", () => {
    expect(paymentMeans({ cash: 100, transfer: 0, cheque: 0, card: 0 })).toBe("Cash");
    expect(paymentMeans({ cash: 100, transfer: 50, cheque: 0, card: 0 })).toBe("Mixed");
    expect(paymentMeans({ cash: 0, transfer: 0, cheque: 0, card: 0 })).toBe("Other");
  });
  it("shares a payment's post-dated cheques over what it paid", () => {
    expect(postDatedPart(500, 1000, 600)).toBe(300);
    expect(postDatedPart(500, 500, 900)).toBe(500);
    expect(postDatedPart(500, 0, 600)).toBe(0);
  });
});

describe("buildBundles", () => {
  const invoice = { docEntry: 1, docNum: "100", docDate: "2026-11-05", dueDate: null, cardCode: "C1", cardName: "Shop", salesEmployee: "Rep", docTotal: 300, paidToDate: 300, open: false };
  it("splits an invoice across principals by line gross and attaches its payments", () => {
    const [bundle] = buildBundles(
      [invoice],
      [
        { docEntry: 1, itemCode: "M1", itemName: "", whsCode: null, gross: 100 },
        { docEntry: 1, itemCode: "M2", itemName: "", whsCode: null, gross: 100 },
        { docEntry: 1, itemCode: "N1", itemName: "", whsCode: null, gross: 100 },
      ],
      [{ paymentEntry: 7, lineId: 0, docEntry: 1, paymentNo: "9", receivedOn: "2026-11-05", paymentDate: "2026-11-30", applied: 300, paymentTotal: 300, cash: 0, transfer: 0, cheque: 300, card: 0, postDatedCheques: 300, chequeDueOn: "2026-11-30", canceledOn: null }],
      (line) => (line.itemCode.startsWith("M") ? "Mars-Nairobi" : "Nestle-Nairobi")
    );
    expect(bundle.shares).toEqual([{ principal: "Mars-Nairobi", gross: 200 }, { principal: "Nestle-Nairobi", gross: 100 }]);
    expect(bundle.payments[0]).toMatchObject({ postDated: 300, chequeDueOn: "2026-11-30", means: "Post-dated cheque" });
  });
  it("puts an invoice without lines under Unallocated", () => {
    const [bundle] = buildBundles([invoice], [], [], () => "x");
    expect(bundle.shares).toEqual([{ principal: UNALLOCATED_PRINCIPAL, gross: 300 }]);
    expect(bundle.payments).toEqual([]);
  });
});

describe("figures", () => {
  it("derives total debts, collected and net debts so sales add up", () => {
    const f = finishFigures({ ...emptyFigures(), sales: 1000, paidOnDelivery: 400, pdcWithin30: 200, collectedLater: 100, creditsAndAdjustments: 50, uncollected: 250, pdcNotYetDue: 150, unallocatedPayments: 30 });
    expect(f.totalDebts).toBe(400);
    expect(f.collected).toBe(550);
    expect(f.netDebts).toBe(370);
    expect(f.collected + f.creditsAndAdjustments + f.totalDebts).toBe(f.sales);
  });
  it("totals principal rows with distinct counts from the caller", () => {
    const a = finishFigures({ ...emptyFigures(), principal: "A", sales: 100, uncollected: 10 });
    const b = finishFigures({ ...emptyFigures(), principal: "B", sales: 50, uncollected: 5 });
    expect(totalRow([a, b], { invoices: 3, customers: 2, uncollectedInvoices: 1 })).toMatchObject({ sales: 150, uncollected: 15, totalDebts: 15, invoices: 3 });
  });
  it("gives percentages of sales and invoice statuses", () => {
    expect(pctOfSales(250, 1000)).toBe(25);
    expect(pctOfSales(5, 0)).toBeNull();
    expect(invoiceStatus(100, 0, 0)).toBe("Collected");
    expect(invoiceStatus(100, 0, 100)).toBe("Covered by post-dated cheque");
    expect(invoiceStatus(100, 100, 0)).toBe("Not collected");
    expect(invoiceStatus(100, 40, 0)).toBe("Part collected");
  });
});
