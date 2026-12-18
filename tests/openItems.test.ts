import { describe, expect, it } from "vitest";
import { sfaNameList, summariseOpenItems, toOpenItemLine, withRecentSfaNames, type OpenItemInput } from "@/lib/openItems";
import { paymentDetailsFromRow } from "../scripts/db-bridge/receivables/query";

const today = "2026-12-17";
const row = (over: Partial<OpenItemInput>): OpenItemInput => ({
  customerCode: "C1", customerName: "Shop One", principal: "MARS", documentRef: "INV 1", transactionType: 13, postingDate: "2026-11-17", dueDate: "2026-12-01", openBalance: 1000,
  ...over,
});

describe("toOpenItemLine", () => {
  it("keeps open invoices and unallocated payments, as positive amounts, and drops every other kind of line", () => {
    expect(toOpenItemLine(row({}), today)).toMatchObject({ kind: "Open invoice", amount: 1000, daysOpen: 30, daysOverdue: 16 });
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: -400, documentRef: "RCT 9" }), today)).toMatchObject({ kind: "Unallocated payment", amount: 400, daysOverdue: null });
    expect(toOpenItemLine(row({ transactionType: 14, openBalance: -50 }), today)).toBeNull(); // credit note
    expect(toOpenItemLine(row({ transactionType: 30, openBalance: 50 }), today)).toBeNull(); // journal entry
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: 20 }), today)).toBeNull(); // a payment with a debit balance is not unallocated money
    expect(toOpenItemLine(row({ dueDate: "2026-12-30" }), today)!.daysOverdue).toBeNull();
    expect(toOpenItemLine(row({ principal: null, customerName: null }), today)).toMatchObject({ principal: "Unclassified", customerName: "C1" });
  });
});

describe("payment references", () => {
  it("carries the SAP payment's reference, means, cheque numbers and remarks on unallocated payments only", () => {
    const details = { paymentReference: " QKX12AB / FT2611 ", paymentMeans: "Bank transfer", chequeNumbers: "", paymentRemarks: "M-Pesa paybill" };
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: -400, ...details }), today)).toMatchObject({
      paymentReference: "QKX12AB / FT2611", paymentMeans: "Bank transfer", chequeNumbers: "", paymentRemarks: "M-Pesa paybill",
    });
    expect(toOpenItemLine(row(details), today)).toMatchObject({ paymentReference: "", paymentMeans: "", paymentRemarks: "" }); // an invoice
    expect(toOpenItemLine(row({ transactionType: 24, openBalance: -400 }), today)).toMatchObject({ paymentReference: "", chequeNumbers: "" }); // synced before
  });

  it("reads M-Pesa (card) payments from the SFA app: the voucher number as reference, the card's name as means, hash remarks skipped", () => {
    const cards = new Map([[26, "MPESA TILL 5123"]]);
    const mpesa = { DocNum: 835776, Ref1: "ULIKI771RC", CreditSum: 40802, Vouchers: "ULIKI771RC", CardCodes: "26", Comments: "8391c791a69447674328e4f1efee3f97b0d2e411a2feae08767b436288ab0604", JrnlMemo: "Payment from Cash Customer-Benrodgers;" };
    expect(paymentDetailsFromRow({ ...mpesa, AppliedSfaNames: "Benrodgers Shop (0711)" }, cards)).toMatchObject({ appliedSfaNames: "Benrodgers Shop (0711)" });
    expect(paymentDetailsFromRow(mpesa, cards)).toEqual({ appliedSfaNames: null, paymentReference: "ULIKI771RC", paymentMeans: "MPESA TILL 5123", chequeNumbers: null, paymentRemarks: "Payment from Cash Customer-Benrodgers;" });
    // Ref1 that is only the payment number is not a reference; an unnamed card reads "Credit card".
    expect(paymentDetailsFromRow({ DocNum: 835778, Ref1: "835778", CreditSum: 1070, Vouchers: "ULI9X6YSSM", CardCodes: "22", JrnlMemo: "Incoming Payments - C-60011" }, cards)).toMatchObject({ paymentReference: "ULI9X6YSSM", paymentMeans: "Credit card" });
    expect(paymentDetailsFromRow({ DocNum: 9, Ref1: "MP-77", CashSum: 100, CreditSum: 50, Vouchers: "QX1, QX2", CardCodes: "26,26" }, cards)).toMatchObject({ paymentReference: "QX1 / QX2 / MP-77", paymentMeans: "Cash, MPESA TILL 5123" });
  });

  it("reads them from the SAP payment: both references once, every means used, remarks falling back to the journal remark", () => {
    expect(
      paymentDetailsFromRow({ CounterRef: "QKX12AB", TrsfrRef: "QKX12AB", CashSum: 0, CheckSum: 5000, TrsfrSum: 2000, CreditSum: 0, ChequeNumbers: "10234, 10235", Comments: null, JrnlMemo: "Incoming Payments - C1" })
    ).toEqual({ appliedSfaNames: null, paymentReference: "QKX12AB", paymentMeans: "Cheque, Bank transfer", chequeNumbers: "10234, 10235", paymentRemarks: "Incoming Payments - C1" });
    expect(paymentDetailsFromRow({ CounterRef: " ", TrsfrRef: "FT2611", CashSum: 300, Comments: "  paid at\n branch " })).toEqual({
      appliedSfaNames: null,
      paymentReference: "FT2611", paymentMeans: "Cash", chequeNumbers: null, paymentRemarks: "paid at branch",
    });
  });
});

describe("customer names", () => {
  it("keeps the invoice's SFA outlet name (without its trailing contact) on open invoices only", () => {
    expect(toOpenItemLine(row({ sfaCustomerName: " Kamau Shop (0722 000111) " }), today)).toMatchObject({ customerName: "Shop One", sfaCustomerName: "Kamau Shop" });
    expect(toOpenItemLine(row({}), today)!.sfaCustomerName).toBe("");
  });

  it("lists an account's SFA names by amount owed and falls back to recent invoices; a payment keeps only the names of invoices it paid", () => {
    const lines = [
      row({ sfaCustomerName: "Kamau Shop", openBalance: 100 }),
      row({ sfaCustomerName: "WANJIKU  STORES", openBalance: 900 }),
      row({ sfaCustomerName: "Wanjiku Stores", openBalance: 50 }),
      row({ transactionType: 24, openBalance: -400, sfaCustomerName: "Kamau Shop (0722 1); Kamau shop; Otieno Kiosk" }),
      row({ customerCode: "C9", customerName: "Cash Account", transactionType: 24, openBalance: -70 }),
    ].map((r) => toOpenItemLine(r, today)!);
    const s = summariseOpenItems(lines);
    expect(s.byCustomer.find((c) => c.code === "C1")!.sfaNames).toEqual(["WANJIKU  STORES", "Kamau Shop"]);
    expect(s.byPrincipal[0].sfaNames).toEqual([]);
    const named = withRecentSfaNames(s.byCustomer, new Map([["C9", ["Otieno Kiosk"]], ["C1", ["Ignored"]]]));
    expect(named.find((c) => c.code === "C9")!.sfaNames).toEqual(["Otieno Kiosk"]);
    expect(named.find((c) => c.code === "C1")!.sfaNames).toEqual(["WANJIKU  STORES", "Kamau Shop"]);
    // Payments: the names SAP links them to through the invoices they paid, each once; blank when wholly on account.
    expect(lines.filter((l) => l.kind === "Unallocated payment").map((l) => l.sfaCustomerName)).toEqual(["Kamau Shop; Otieno Kiosk", ""]);
    expect(sfaNameList(["a", "b", "c", "d"], 2)).toBe("a; b (+2 more)");
  });
});

describe("summariseOpenItems", () => {
  const lines = [
    row({}),
    row({ documentRef: "INV 2", openBalance: 500 }),
    row({ transactionType: 24, openBalance: -900, postingDate: "2026-12-07" }),
    row({ customerCode: "C2", customerName: "Shop Two", transactionType: 24, openBalance: -300 }),
    row({ customerCode: "C3", customerName: "Shop Three", principal: "EABL", openBalance: 2000 }),
  ].map((r) => toOpenItemLine(r, today)!);
  const s = summariseOpenItems(lines);

  it("works out per customer what can be allocated now: the lesser of open invoices and unallocated payments", () => {
    expect(s.byCustomer.map((c) => [c.code, c.openInvoices, c.unallocated, c.allocatable, c.net])).toEqual([
      ["C1", 1500, 900, 900, 600],
      ["C2", 0, 300, 0, -300],
      ["C3", 2000, 0, 0, 2000],
    ]);
  });

  it("adds customers up per principal and in total, counting allocatable per customer", () => {
    expect(s.totals).toMatchObject({ openInvoices: 3500, openInvoiceCount: 3, unallocated: 1200, unallocatedCount: 2, allocatable: 900, net: 2300, customers: 3, customersWithBoth: 1 });
    expect(s.byPrincipal.map((p) => [p.name, p.openInvoices, p.unallocated, p.allocatable, p.customers])).toEqual([
      ["MARS", 1500, 1200, 900, 2],
      ["EABL", 2000, 0, 0, 1],
    ]);
  });
});
