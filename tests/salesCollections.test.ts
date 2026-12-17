import { describe, expect, it } from "vitest";
import {
  currentWithTransfers,
  topPrincipalsWithOthers,
  UNALLOCATED_PRINCIPAL,
  buildBundles,
  describeSalesCollectionFilters,
  emptyFigures,
  finishFigures,
  invoiceStatus,
  parseSalesCollectionFilters,
  paymentMeans,
  pctOfSales,
  allocateRecons,
  buildCollectionReport,
  postDatedShare,
  reportLabel,
  readWindows,
  settlementKind,
  toReconDoc,
  totalRow,
  type SapReconDocRow, postDatedPayments } from "@/lib/salesCollections";

const docRow = (over: Partial<SapReconDocRow>): SapReconDocRow => ({
  reconNum: 10, otherTransId: 500, otherType: "24", weight: 300, reference: "9001", documentDate: "2026-11-05", memo: "", paymentDate: "2026-11-05",
  paymentTotal: 300, cash: 300, transfer: 0, cheque: 0, card: 0, postDatedCheques: 0, chequeDueOn: null, ...over,
});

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
  it("gives the fraction of a payment paid by post-dated cheques", () => {
    expect(postDatedShare(1000, 600)).toBe(0.6);
    expect(postDatedShare(500, 900)).toBe(1);
    expect(postDatedShare(0, 600)).toBe(0);
  });
});

describe("reconciliation documents", () => {
  it("names the settling document by its journal type", () => {
    expect(settlementKind("24")).toBe("PAYMENT");
    expect(settlementKind("14")).toBe("CREDIT_NOTE");
    expect(settlementKind("30")).toBe("JOURNAL");
    expect(settlementKind("46")).toBe("OTHER");
  });
  it("keeps a payment's received day, means and post-dated share", () => {
    expect(toReconDoc(docRow({}))).toMatchObject({ kind: "PAYMENT", documentDate: "2026-11-05", means: "Cash", postDatedShare: 0, chequeDueOn: null });
    expect(toReconDoc(docRow({ cash: 0, cheque: 300, postDatedCheques: 300, chequeDueOn: "2026-12-01" }))).toMatchObject({ postDatedShare: 1, chequeDueOn: "2026-12-01", means: "Post-dated cheque" });
    expect(toReconDoc(docRow({ otherType: "30", memo: "Withholding VAT" }))).toMatchObject({ kind: "JOURNAL", paymentDate: null, postDatedShare: 0, means: "Journal entry", memo: "Withholding VAT" });
  });
  it("shares each invoice's amount across a reconciliation's documents by weight, without multiplying rows", () => {
    // One reconciliation: two invoices (200 + 100) against a cash payment (weight 240) and a part post-dated cheque payment (weight 60).
    const docs = [toReconDoc(docRow({ otherTransId: 1, weight: 240 })), toReconDoc(docRow({ otherTransId: 2, weight: 60, paymentTotal: 60, cash: 30, cheque: 30, postDatedCheques: 30 }))];
    const split = allocateRecons([{ reconNum: 10, reconType: 0, reconciledOn: "2026-11-20", amount: 200 }, { reconNum: 10, reconType: 0, reconciledOn: "2026-11-20", amount: 100 }], docs);
    expect(split.PAYMENT).toBeCloseTo(300);
    expect(split.postDated).toBeCloseTo(30);
  });
  it("counts a reconciliation with nothing but invoices as OTHER, and nets out a cancellation", () => {
    const docs = [toReconDoc(docRow({ reconNum: 11, otherTransId: 3, otherType: "14", weight: 50 }))];
    const split = allocateRecons(
      [{ reconNum: 99, reconType: 0, reconciledOn: "2026-11-20", amount: 40 }, { reconNum: 11, reconType: 4, reconciledOn: "2026-11-20", amount: 50 }, { reconNum: 12, reconType: 7, reconciledOn: "2026-11-21", amount: -50 }],
      [...docs, toReconDoc(docRow({ reconNum: 12, otherTransId: 3, otherType: "14", weight: 50 }))]
    );
    expect(split).toMatchObject({ OTHER: 40, CREDIT_NOTE: 0, PAYMENT: 0 });
  });
});

describe("buildBundles", () => {
  const invoice = { docEntry: 1, docNum: "100", docDate: "2026-11-05", dueDate: null, cardCode: "C1", cardName: "Shop", salesEmployee: "Rep", docTotal: 300, paidToDate: 300, open: false };
  it("splits an invoice across principals by line gross and attaches its reconciliations", () => {
    const [bundle] = buildBundles(
      [invoice],
      [
        { docEntry: 1, itemCode: "M1", itemName: "", whsCode: null, gross: 100 },
        { docEntry: 1, itemCode: "M2", itemName: "", whsCode: null, gross: 100 },
        { docEntry: 1, itemCode: "N1", itemName: "", whsCode: null, gross: 100 },
      ],
      [{ docEntry: 1, reconNum: 10, reconType: 0, reconciledOn: "2026-11-20", amount: 300.004 }],
      (line) => (line.itemCode.startsWith("M") ? "Mars-Nairobi" : "Nestle-Nairobi")
    );
    expect(bundle.shares).toEqual([{ principal: "Mars-Nairobi", gross: 200 }, { principal: "Nestle-Nairobi", gross: 100 }]);
    expect(bundle.recons).toEqual([{ reconNum: 10, reconType: 0, reconciledOn: "2026-11-20", amount: 300 }]);
  });
  it("puts an invoice without lines under Unallocated", () => {
    const [bundle] = buildBundles([invoice], [], [], () => "x");
    expect(bundle.shares).toEqual([{ principal: UNALLOCATED_PRINCIPAL, gross: 300 }]);
    expect(bundle.recons).toEqual([]);
  });
});

describe("figures", () => {
  it("derives total debts, collected and net debts so sales add up", () => {
    const f = finishFigures({ ...emptyFigures(), sales: 1000, current: 600, collectedLater: 50, creditNotes: 30, journalEntries: 50, otherAdjustments: 20, uncollected: 250, pdcNotYetDue: 150, unallocatedPayments: 30 });
    expect(f.totalDebts).toBe(400);
    // Credit notes and journals are payments moved between vans and customers, so they are collected too.
    expect(f.collected).toBe(600);
    expect(f.netDebts).toBe(370);
    expect(f.collected + f.totalDebts).toBe(f.sales);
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

describe("readWindows", () => {
  const d = (day: string) => new Date(`${day}T00:00:00.000Z`);
  const iso = (w: { start: Date; end: Date }[]) => w.map((x) => `${x.start.toISOString().slice(0, 10)}..${x.end.toISOString().slice(0, 10)}`);
  it("covers every day of a month once, a week at a time", () => {
    expect(iso(readWindows(d("2026-01-01"), d("2026-01-31"), 7))).toEqual(["2026-01-01..2026-01-07", "2026-01-08..2026-01-14", "2026-01-15..2026-01-21", "2026-01-22..2026-01-28", "2026-01-29..2026-01-31"]);
  });
  it("handles a part month and a single day", () => {
    expect(iso(readWindows(d("2026-12-01"), d("2026-12-11"), 7))).toEqual(["2026-12-01..2026-12-07", "2026-12-08..2026-12-11"]);
    expect(iso(readWindows(d("2026-12-01"), d("2026-12-01"), 7))).toEqual(["2026-12-01..2026-12-01"]);
  });
});

describe("Sales Collection Report", () => {
  const labels = ["EABL", "UPFIELD", "Mars", "UKL", "Promasdar", "Reckitt"];
  it("names principals as Global Ageing does", () => {
    expect(reportLabel("Mars-Nairobi", labels)).toBe("Mars");
    expect(reportLabel("Mars-Mombasa", labels)).toBe("Mars");
    expect(reportLabel("Upfield-Nairobi", labels)).toBe("UPFIELD");
    expect(reportLabel("Ukl-Intl-Nairobi", labels)).toBe("UKL");
    expect(reportLabel("Unilever-Nyeri", labels)).toBe("UKL");
    expect(reportLabel("Promasidor-Nairobi", labels)).toBe("Promasdar");
    expect(reportLabel("Suntory-Nairobi", labels)).toBe("Suntory");
    expect(reportLabel("Acme-Nairobi", labels)).toBe("Acme");
  });
  it("groups branches, adds Global Ageing debt and keeps Finance's order", () => {
    const row = (principal: string, over: Partial<ReturnType<typeof emptyFigures>>) => finishFigures({ ...emptyFigures(), principal, ...over });
    const report = buildCollectionReport(
      [
        row("Suntory-Nairobi", { sales: 500, current: 100, uncollected: 50 }),
        row("Mars-Nairobi", { sales: 1000, current: 400, collectedLater: 50, pdc: 200, uncollected: 300, uncollectedInvoices: 2, unallocatedPayments: 10 }),
        row("Mars-Mombasa", { sales: 200, uncollected: 200, uncollectedInvoices: 1 }),
        row("Acme-Nairobi", { sales: 0 }),
      ],
      [{ principal: "Mars", totalDebts: 900 }, { principal: "EABL", totalDebts: 700 }, { principal: "Reckitt", totalDebts: 0 }]
    );
    expect(report.rows.map((r) => r.principal)).toEqual(["EABL", "Mars", "Suntory"]);
    expect(report.rows[1]).toMatchObject({ totalDebts: 900, sales: 1200, current: 400, pdp: 250, uncollected: 500, uncollectedInvoices: 3 });
    expect(report.rows[0]).toMatchObject({ totalDebts: 700, sales: 0 });
    expect(report.rows[1]).not.toHaveProperty("unallocatedPayments");
    expect(report.total.pdp).toBe(250);
    expect(postDatedPayments({ pdc: 200, collectedLater: 50.004 })).toBe(250);
    expect(report.total).toMatchObject({ principal: "Grand Total", totalDebts: 1600, sales: 1700, uncollected: 550 });
  });
  it("counts credit notes, journals and other adjustments in Current, so every row adds up to its sales", () => {
    const row = (principal: string, over: Partial<ReturnType<typeof emptyFigures>>) => finishFigures({ ...emptyFigures(), principal, ...over });
    const report = buildCollectionReport(
      [
        row("Mars-Nairobi", { sales: 1000, current: 400, collectedLater: 50, pdc: 100, creditNotes: 120, journalEntries: 30, otherAdjustments: 0.4, uncollected: 299.6 }),
        row("Mars-Mombasa", { sales: 300, current: 200, creditNotes: 100 }),
        row("EABL-Nyeri", { sales: 500, current: 500 }),
      ],
      []
    );
    const mars = report.rows.find((r) => r.principal === "Mars")!;
    expect(mars).toMatchObject({ sales: 1300, current: 850.4, pdp: 150, uncollected: 299.6 });
    expect(mars).not.toHaveProperty("adjustments");
    expect(report.rows.find((r) => r.principal === "EABL")!.current).toBe(500);
    expect(report.total.current).toBe(1350.4);
    for (const r of [...report.rows, report.total]) {
      expect(r.current + r.pdp + r.uncollected).toBeCloseTo(r.sales, 2);
    }
    expect(currentWithTransfers({ current: 400, creditNotes: 120, journalEntries: 30, otherAdjustments: 0.4 })).toBe(550.4);
  });
});

describe("topPrincipalsWithOthers", () => {
  const r = (principal: string, sales: number, totalDebts = 0) => ({ principal, totalDebts, sales, current: sales / 2 + 2, pdp: 1, uncollected: sales / 2 - 3, uncollectedInvoices: 1 });
  it("keeps the 5 largest by sales and sums the rest into Others", () => {
    const rows = [r("A", 100), r("B", 900), r("C", 50), r("D", 700), r("E", 300), r("F", 10), r("G", 0, 500), r("H", 20)];
    const view = topPrincipalsWithOthers(rows, 5);
    expect(view.top.map((x) => x.principal)).toEqual(["B", "D", "E", "A", "C"]);
    expect(view.rest.map((x) => x.principal)).toEqual(["H", "F", "G"]);
    expect(view.others).toMatchObject({ principal: "Others", sales: 30, totalDebts: 500, current: 21, pdp: 3, uncollected: 6, uncollectedInvoices: 3 });
    const sum = (k: "sales" | "totalDebts" | "uncollected") => [...view.top, view.others!].reduce((s, x) => s + x[k], 0);
    for (const k of ["sales", "totalDebts", "uncollected"] as const) expect(sum(k)).toBeCloseTo(rows.reduce((s, x) => s + x[k], 0), 2);
  });
  it("does not make an Others row for a single extra principal", () => {
    const view = topPrincipalsWithOthers([r("A", 1), r("B", 2), r("C", 3), r("D", 4), r("E", 5), r("F", 6)], 5);
    expect(view.others).toBeNull();
    expect(view.top).toHaveLength(6);
  });
});
