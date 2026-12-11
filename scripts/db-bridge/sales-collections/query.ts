// SAP reads for the Sales Collection module (lib/salesCollections.ts). Read-only SELECTs, with the provisioned read-only login.
//   - invoices:    OINV, not cancelled, by TaxDate (the date every other sales module uses), with what SAP says is paid today
//   - lines:       INV1 gross (incl. VAT) per item and warehouse, so the sync can split each invoice across principals
//   - settlements: what settled each invoice, from SAP's reconciliations (ITR1 on OITR), whatever their type. Checked against SAP
//                  for November 2026: of the invoices' reconciliations, 249M were manual matches to payments taken on account,
//                  85M payments applied directly (the only part RCT2 holds), 70M journal entries and 59M credit notes. Each
//                  reconciliation's invoice amount is shared across the documents on its other side by their reconciled amounts.
//                  A payment carries the day it was received (ORCT.CreateDate; ORCT.DocDate is a post-dated cheque's own date) and
//                  the part paid by cheques dated after that day (RCT1).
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

/** An invoice's amount in one reconciliation (negative for a cancellation, ReconType 7). */
export interface SapCollectionRecon {
  docEntry: number;
  reconNum: number;
  reconType: number;
  reconciledOn: string;
  amount: number;
}

/** A document on the other side of a reconciliation (never an invoice), once per reconciliation. */
export interface SapCollectionReconDoc {
  reconNum: number;
  otherTransId: number;
  otherType: string;
  /** Its absolute reconciled amount: the reconciliation's invoice amounts are shared across its documents by this. */
  weight: number;
  reference: string;
  documentDate: string | null;
  memo: string;
  /** Payment only. */
  paymentDate: string | null;
  paymentTotal: number;
  cash: number;
  transfer: number;
  cheque: number;
  card: number;
  postDatedCheques: number;
  chequeDueOn: string | null;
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

export async function fetchCollectionData(pool: sql.ConnectionPool, selector: InvoiceSelector): Promise<{ invoices: SapCollectionInvoice[]; lines: SapCollectionLine[]; recons: SapCollectionRecon[]; reconDocs: SapCollectionReconDoc[] }> {
  const [invoiceResult, lineResult, reconResult, docResult] = await Promise.all([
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
      WITH inv AS (SELECT T0.DocEntry, T0.TransId FROM OINV T0 WHERE ${where(selector, "T0")})
      SELECT inv.DocEntry, I.ReconNum, R.ReconType, R.CreateDate AS ReconciledOn, SUM(I.ReconSum) AS Amount
      FROM ITR1 I
      INNER JOIN inv ON inv.TransId = I.TransId
      INNER JOIN OITR R ON R.ReconNum = I.ReconNum
      GROUP BY inv.DocEntry, I.ReconNum, R.ReconType, R.CreateDate
    `),
    request(pool, selector).query(`
      SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
      WITH inv AS (SELECT T0.DocEntry, T0.TransId FROM OINV T0 WHERE ${where(selector, "T0")}),
      rn AS (SELECT DISTINCT I.ReconNum FROM ITR1 I INNER JOIN inv ON inv.TransId = I.TransId),
      other AS (
        SELECT C.ReconNum, C.TransId, J.TransType, SUM(ABS(C.ReconSum)) AS Weight
        FROM rn
        INNER JOIN ITR1 C ON C.ReconNum = rn.ReconNum
        INNER JOIN OJDT J ON J.TransId = C.TransId
        WHERE J.TransType <> '13'
        GROUP BY C.ReconNum, C.TransId, J.TransType
      )
      SELECT o.ReconNum, o.TransId AS OtherTransId, o.TransType AS OtherType, o.Weight, J.BaseRef, J.RefDate, J.Memo,
             P.DocNum AS PaymentNo, P.CreateDate AS ReceivedOn, P.DocDate AS PaymentDate, P.DocTotal AS PaymentTotal,
             P.CashSum, P.TrsfrSum, P.CheckSum, P.CreditSum, PD.PostDated, PD.ChequeDue
      FROM other o
      INNER JOIN OJDT J ON J.TransId = o.TransId
      LEFT JOIN ORCT P ON o.TransType = '24' AND P.TransId = o.TransId
      OUTER APPLY (
        SELECT SUM(C1.CheckSum) AS PostDated, MAX(C1.DueDate) AS ChequeDue
        FROM RCT1 C1
        WHERE P.DocEntry IS NOT NULL AND C1.DocNum = P.DocEntry AND C1.DueDate > CAST(P.CreateDate AS date)
      ) PD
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
    recons: reconResult.recordset.map((r) => ({
      docEntry: Number(r.DocEntry),
      reconNum: Number(r.ReconNum),
      reconType: Number(r.ReconType),
      reconciledOn: ymd(r.ReconciledOn)!,
      amount: num(r.Amount),
    })),
    reconDocs: docResult.recordset.map((r) => {
      const isPayment = r.PaymentNo !== null && r.PaymentNo !== undefined;
      return {
        reconNum: Number(r.ReconNum),
        otherTransId: Number(r.OtherTransId),
        otherType: text(r.OtherType),
        weight: num(r.Weight),
        reference: isPayment ? text(r.PaymentNo) : text(r.BaseRef),
        documentDate: isPayment ? ymd(r.ReceivedOn) : ymd(r.RefDate),
        memo: text(r.Memo).slice(0, 200),
        paymentDate: isPayment ? ymd(r.PaymentDate) : null,
        paymentTotal: num(r.PaymentTotal),
        cash: num(r.CashSum),
        transfer: num(r.TrsfrSum),
        cheque: num(r.CheckSum),
        card: num(r.CreditSum),
        postDatedCheques: num(r.PostDated),
        chequeDueOn: ymd(r.ChequeDue),
      };
    }),
  };
}

/** Invoices outside the regular window that SAP reconciled (or un-reconciled) on or after `since`, or updated itself: their settled
 *  and outstanding amounts are refreshed by DocEntry. */
export async function fetchRecentlyChangedInvoices(pool: sql.ConnectionPool, since: Date, before: Date): Promise<number[]> {
  const result = await pool.request().input("Since", sql.Date, since).input("Before", sql.Date, before).query(`
    SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
    SELECT DISTINCT T0.DocEntry
    FROM OITR R
    INNER JOIN ITR1 I ON I.ReconNum = R.ReconNum
    INNER JOIN OINV T0 ON T0.TransId = I.TransId
    WHERE R.CreateDate >= @Since AND T0.TaxDate < @Before
    UNION
    SELECT T0.DocEntry FROM OINV T0 WHERE T0.TaxDate < @Before AND T0.UpdateDate >= @Since
  `);
  return result.recordset.map((r) => Number(r.DocEntry)).filter((id) => Number.isInteger(id));
}
