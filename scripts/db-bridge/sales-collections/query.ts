// SAP reads for the Sales Collection module (lib/salesCollections.ts). Read-only SELECTs, with the provisioned read-only login.
//   - invoices: OINV, not cancelled, by TaxDate (the date every other sales module uses), with what SAP says is paid today
//   - lines:    INV1 gross (incl. VAT) per item and warehouse, so the sync can split each invoice across principals
//   - payments: every incoming-payment application to those invoices (RCT2 on ORCT), cancelled ones included (with the day they
//               were cancelled: ORCT.UpdateDate, as asAtAgeing.ts found), plus the part paid by post-dated cheques (RCT1 lines whose
//               due date is after the day the payment was received, ORCT.CreateDate; ORCT.DocDate is the cheque's own date)
import sql from "mssql";

export interface SapCollectionInvoice {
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
}

export interface SapCollectionLine {
  docEntry: number;
  itemCode: string;
  itemName: string;
  whsCode: string | null;
  gross: number;
}

export interface SapCollectionPayment {
  paymentEntry: number;
  lineId: number;
  docEntry: number;
  paymentNo: string;
  receivedOn: string;
  paymentDate: string;
  applied: number;
  /** The payment's own total and how it was paid, to share `applied` between the means. */
  paymentTotal: number;
  cash: number;
  transfer: number;
  cheque: number;
  card: number;
  postDatedCheques: number;
  chequeDueOn: string | null;
  canceledOn: string | null;
}

const ymd = (value: Date | string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
};
const text = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());
const num = (value: unknown) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** The invoices to read: by TaxDate window, or by DocEntry (integers only, so they can go straight into an IN list). */
export type InvoiceSelector = { start: Date; end: Date } | { docEntries: number[] };

function where(selector: InvoiceSelector, alias: string): string {
  if ("docEntries" in selector) {
    const ids = selector.docEntries.filter((id) => Number.isInteger(id));
    return `${alias}.CANCELED = 'N' AND ${alias}.DocEntry IN (${ids.length > 0 ? ids.join(",") : "-1"})`;
  }
  return `${alias}.CANCELED = 'N' AND ${alias}.TaxDate BETWEEN @StartDate AND @EndDate`;
}

function request(pool: sql.ConnectionPool, selector: InvoiceSelector): sql.Request {
  const req = pool.request();
  if (!("docEntries" in selector)) req.input("StartDate", sql.Date, selector.start).input("EndDate", sql.Date, selector.end);
  return req;
}

export async function fetchCollectionData(pool: sql.ConnectionPool, selector: InvoiceSelector): Promise<{ invoices: SapCollectionInvoice[]; lines: SapCollectionLine[]; payments: SapCollectionPayment[] }> {
  const [invoiceResult, lineResult, paymentResult] = await Promise.all([
    request(pool, selector).query(`
      SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
      SELECT T0.DocEntry, T0.DocNum, T0.TaxDate, T0.DocDueDate, T0.CardCode, T0.CardName, T0.DocTotal, T0.PaidToDate, T0.DocStatus, S.SlpName
      FROM OINV T0
      LEFT JOIN OSLP S ON S.SlpCode = T0.SlpCode
      WHERE ${where(selector, "T0")}
    `),
    request(pool, selector).query(`
      SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
      SELECT T1.DocEntry, T1.ItemCode, MAX(T1.Dscription) AS ItemName, T1.WhsCode, SUM(T1.GTotal) AS Gross
      FROM INV1 T1
      INNER JOIN OINV T0 ON T0.DocEntry = T1.DocEntry
      WHERE ${where(selector, "T0")}
      GROUP BY T1.DocEntry, T1.ItemCode, T1.WhsCode
    `),
    request(pool, selector).query(`
      SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
      SELECT A.DocNum AS PaymentEntry, A.InvoiceId AS LineId, A.DocEntry AS InvoiceEntry, A.SumApplied,
             P.DocNum AS PaymentNo, P.CreateDate, P.DocDate, P.Canceled, P.UpdateDate, P.DocTotal AS PaymentTotal,
             P.CashSum, P.TrsfrSum, P.CheckSum, P.CreditSum, C.PostDated, C.ChequeDue
      FROM RCT2 A
      INNER JOIN ORCT P ON P.DocEntry = A.DocNum
      INNER JOIN OINV T0 ON T0.DocEntry = A.DocEntry
      OUTER APPLY (
        SELECT SUM(R.CheckSum) AS PostDated, MAX(R.DueDate) AS ChequeDue
        FROM RCT1 R
        WHERE R.DocNum = P.DocEntry AND R.DueDate > CAST(P.CreateDate AS date)
      ) C
      WHERE A.InvType = '13' AND ${where(selector, "T0")}
    `),
  ]);

  return {
    invoices: invoiceResult.recordset.map((r) => ({
      docEntry: Number(r.DocEntry),
      docNum: text(r.DocNum),
      docDate: ymd(r.TaxDate)!,
      dueDate: ymd(r.DocDueDate),
      cardCode: text(r.CardCode),
      cardName: text(r.CardName),
      salesEmployee: text(r.SlpName) || "(none)",
      docTotal: num(r.DocTotal),
      paidToDate: num(r.PaidToDate),
      open: text(r.DocStatus).toUpperCase() === "O",
    })),
    lines: lineResult.recordset.map((r) => ({
      docEntry: Number(r.DocEntry),
      itemCode: text(r.ItemCode),
      itemName: text(r.ItemName),
      whsCode: text(r.WhsCode) || null,
      gross: num(r.Gross),
    })),
    payments: paymentResult.recordset.map((r) => ({
      paymentEntry: Number(r.PaymentEntry),
      lineId: Number(r.LineId),
      docEntry: Number(r.InvoiceEntry),
      paymentNo: text(r.PaymentNo),
      receivedOn: ymd(r.CreateDate)!,
      paymentDate: ymd(r.DocDate) ?? ymd(r.CreateDate)!,
      applied: num(r.SumApplied),
      paymentTotal: num(r.PaymentTotal),
      cash: num(r.CashSum),
      transfer: num(r.TrsfrSum),
      cheque: num(r.CheckSum),
      card: num(r.CreditSum),
      postDatedCheques: num(r.PostDated),
      chequeDueOn: ymd(r.ChequeDue),
      canceledOn: text(r.Canceled).toUpperCase() === "Y" ? ymd(r.UpdateDate) ?? ymd(r.CreateDate) : null,
    })),
  };
}

/** Invoices outside the regular window whose payments changed lately (a payment received, applied or cancelled on or after
 *  `since`), or that SAP itself updated (a credit note or reconciliation): their paid amounts are refreshed by DocEntry. */
export async function fetchRecentlyChangedInvoices(pool: sql.ConnectionPool, since: Date, before: Date): Promise<number[]> {
  const result = await pool.request().input("Since", sql.Date, since).input("Before", sql.Date, before).query(`
    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
    SELECT DISTINCT A.DocEntry
    FROM RCT2 A
    INNER JOIN ORCT P ON P.DocEntry = A.DocNum
    INNER JOIN OINV T0 ON T0.DocEntry = A.DocEntry
    WHERE A.InvType = '13' AND T0.TaxDate < @Before AND (P.CreateDate >= @Since OR P.UpdateDate >= @Since)
    UNION
    SELECT T0.DocEntry FROM OINV T0 WHERE T0.TaxDate < @Before AND T0.UpdateDate >= @Since
  `);
  return result.recordset.map((r) => Number(r.DocEntry)).filter((id) => Number.isInteger(id));
}
