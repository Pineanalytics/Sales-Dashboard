import type sql from "mssql";

export interface SapCreditTermRow {
  groupNum: number;
  name: string;
  extraDays: number;
  extraMonths: number;
}

export interface SapCustomerCreditRow {
  customerCode: string;
  customerName: string;
  active: boolean;
  creditLimit: number;
  masterBalance: number;
  termGroupNum: number | null;
  // The Global Ageing report's "Property" (lib/globalAgeing.ts) — see the
  // query below's propertyResult for how this is resolved.
  principal: string | null;
  /** OCRD.SlpCode, the customer's assigned sales employee; null when none (SAP stores -1). */
  slpCode: number | null;
}

export interface SapReceivableOpenItemRow {
  id: string;
  customerCode: string;
  documentRef: string | null;
  transactionType: number;
  postingDate: Date;
  dueDate: Date;
  // JDT1.TaxDate — see ReceivableOpenItem.taxDate's schema comment.
  taxDate: Date | null;
  openBalance: number;
  /** Incoming payments only: see ReceivableOpenItem.paymentReference in the schema. */
  paymentReference: string | null;
  paymentMeans: string | null;
  chequeNumbers: string | null;
  paymentRemarks: string | null;
  /** A/R invoices: OINV.U_CustomerName, the SFA outlet name on the invoice. Incoming payments: the SFA names on the invoices the same
   *  payment was applied to (RCT2), joined by "; "; null when it went wholly on account (SAP then links it to no outlet). */
  sfaCustomerName: string | null;
}

interface PaymentDetails {
  appliedSfaNames: string | null;
  paymentReference: string | null;
  paymentMeans: string | null;
  chequeNumbers: string | null;
  paymentRemarks: string | null;
}

const NO_PAYMENT_DETAILS: PaymentDetails = { appliedSfaNames: null, paymentReference: null, paymentMeans: null, chequeNumbers: null, paymentRemarks: null };
const clean = (v: unknown): string | null => {
  const s = v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim();
  return s ? s : null;
};

/** A remark that is only a long hexadecimal string: the transaction hash the SFA integration writes, not something a reader can use. */
const isHash = (v: string) => /^[0-9a-f]{32,}$/i.test(v);
const list = (v: unknown) => (clean(v) ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** The payment's references and means for display. References, each once: the voucher numbers of its card lines (RCT3.VoucherNum,
 *  where M-Pesa payments from the SFA app keep their M-Pesa code), its Ref1 when that is not just the payment number, SAP's Reference
 *  (CounterRef) and the bank transfer reference. Means: cash, cheque, bank transfer, and each card line by its SAP card name (OCRC, e.g.
 *  the M-Pesa account; "Credit card" when unnamed). Remarks: the payment's remarks unless they are only a transaction hash, else its
 *  journal remark. Confirmed against SAP on 18 Dec 2026: 4,969 of 33,632 open payments are card (M-Pesa) payments. */
export function paymentDetailsFromRow(row: Record<string, unknown>, cardNames: ReadonlyMap<number, string> = new Map()): PaymentDetails {
  const ref1 = clean(row.Ref1);
  const refs = [...new Set([...list(row.Vouchers), ref1 && ref1 !== clean(row.DocNum) ? ref1 : null, clean(row.CounterRef), clean(row.TrsfrRef)].filter((v): v is string => !!v))];
  const cards = [...new Set(list(row.CardCodes).map((code) => cardNames.get(Number(code)) ?? "Credit card"))];
  const means = [
    [Number(row.CashSum) || 0, ["Cash"]],
    [Number(row.CheckSum) || 0, ["Cheque"]],
    [Number(row.TrsfrSum) || 0, ["Bank transfer"]],
    [Number(row.CreditSum) || 0, cards.length ? cards : ["Credit card"]],
  ]
    .filter(([amount]) => Math.abs(amount as number) > 0.005)
    .flatMap(([, labels]) => labels as string[]);
  const comments = clean(row.Comments);
  return {
    appliedSfaNames: clean(row.AppliedSfaNames),
    paymentReference: refs.length ? refs.join(" / ") : null,
    paymentMeans: means.length ? means.join(", ") : null,
    chequeNumbers: clean(row.ChequeNumbers),
    paymentRemarks: comments && !isHash(comments) ? comments : clean(row.JrnlMemo),
  };
}

// The incoming payments behind open payment lines (JDT1.CreatedBy = ORCT.DocEntry for TransType 24), with their cheque numbers.
const PAYMENT_DETAILS_QUERY = `
  SELECT P.DocEntry, P.DocNum, P.Ref1, P.CounterRef, P.TrsfrRef, P.CashSum, P.CheckSum, P.TrsfrSum, P.CreditSum, P.Comments, P.JrnlMemo,
    STUFF((SELECT ', ' + CAST(C.CheckNum AS nvarchar(20)) FROM RCT1 C WHERE C.DocNum = P.DocEntry FOR XML PATH('')), 1, 2, '') AS ChequeNumbers,
    STUFF((SELECT ', ' + LTRIM(RTRIM(V.VoucherNum)) FROM RCT3 V WHERE V.DocNum = P.DocEntry AND LTRIM(RTRIM(ISNULL(V.VoucherNum, ''))) <> ''
           FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, '') AS Vouchers,
    STUFF((SELECT ',' + CAST(V.CreditCard AS nvarchar(10)) FROM RCT3 V WHERE V.DocNum = P.DocEntry FOR XML PATH('')), 1, 1, '') AS CardCodes,
    STUFF((SELECT DISTINCT '; ' + LTRIM(RTRIM(I.U_CustomerName)) FROM RCT2 A INNER JOIN OINV I ON I.DocEntry = A.DocEntry
           WHERE A.DocNum = P.DocEntry AND A.InvType = '13' AND LTRIM(RTRIM(ISNULL(I.U_CustomerName, ''))) <> ''
           FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, '') AS AppliedSfaNames
  FROM ORCT P
  WHERE P.DocEntry IN (
    SELECT J.CreatedBy FROM JDT1 J
    INNER JOIN OCRD C ON C.CardCode = J.ShortName AND C.CardType = 'C'
    WHERE J.TransType = '24' AND ABS(J.BalDueDeb - J.BalDueCred) > 0.005
  )
`;

/** The payment columns stored on an open item (the applied invoices' SFA names go in sfaCustomerName instead). */
const paymentFields = (d: PaymentDetails) => ({ paymentReference: d.paymentReference, paymentMeans: d.paymentMeans, chequeNumbers: d.chequeNumbers, paymentRemarks: d.paymentRemarks });

export interface SapPostDatedChequeRow {
  customerCode: string;
  paymentNo: number;
  chequeNumber: number | null;
  bankCode: string | null;
  dueDate: Date;
  amount: number;
}

/**
 * SAP is queried with the provisioned read-only login. JDT1.BalDueDeb and
 * BalDueCred are SAP's residual/unreconciled values, so this reports open
 * receivables without re-implementing payment matching in the dashboard.
 */
// Resolves each customer's Global Ageing "Property" from OCRD's 64 QryGroup
// boolean flags joined to OCQG's group names — the same mechanism the
// business's own ageing query uses. Ranked per CardCode (lowest matching
// group number wins) so a customer with more than one flag set still
// produces exactly one row rather than silently duplicating that customer's
// balance across two properties.
const PROPERTY_QUERY = `
  WITH PropertyFlags AS (
    ${Array.from({ length: 64 }, (_, i) => `SELECT CardCode, ${i + 1} AS PrpCode FROM OCRD WHERE QryGroup${i + 1} = 'Y'`).join("\n    UNION ALL\n    ")}
  ),
  RankedProperties AS (
    SELECT CardCode, PrpCode, ROW_NUMBER() OVER (PARTITION BY CardCode ORDER BY PrpCode) AS rn
    FROM PropertyFlags
  )
  SELECT R.CardCode, G.GroupName AS Principal
  FROM RankedProperties R
  INNER JOIN OCQG G ON G.GroupCode = R.PrpCode
  WHERE R.rn = 1
`;

export async function fetchReceivables(pool: sql.ConnectionPool): Promise<{
  terms: SapCreditTermRow[];
  customers: SapCustomerCreditRow[];
  openItems: SapReceivableOpenItemRow[];
  postDatedCheques: SapPostDatedChequeRow[];
}> {
  const [termResult, customerResult, propertyResult, openItemResult, chequeResult] = await Promise.all([
    pool.request().query(`
      SELECT GroupNum, PymntGroup, ExtraDays, ExtraMonth
      FROM OCTG
    `),
    pool.request().query(`
      SELECT CardCode, CardName, ValidFor, CreditLine, Balance, GroupNum, SlpCode
      FROM OCRD
      WHERE CardType = 'C'
    `),
    pool.request().query(PROPERTY_QUERY),
    pool.request().query(`
      SELECT
        CONCAT(J.TransId, ':', J.Line_ID) AS ItemId,
        J.ShortName AS CardCode,
        NULLIF(LTRIM(RTRIM(J.BaseRef)), '') AS DocumentRef,
        J.TransType,
        J.RefDate,
        J.DueDate,
        J.TaxDate,
        J.CreatedBy,
        (J.BalDueDeb - J.BalDueCred) AS OpenBalance,
        I.U_CustomerName AS SfaName
      FROM JDT1 J
      INNER JOIN OCRD C ON C.CardCode = J.ShortName AND C.CardType = 'C'
      LEFT JOIN OINV I ON J.TransType = '13' AND I.DocEntry = J.CreatedBy
      WHERE ABS(J.BalDueDeb - J.BalDueCred) > 0.005
    `),
    // Post-dated cheques held: incoming-payment cheque lines (RCT1 on ORCT) not cancelled, due after today and not yet
    // in a deposit (DPS1 points at RCT1.CheckAbs). Confirmed against SAP on 18 Oct 2026: 159 cheques, none deposited.
    pool.request().query(`
      SELECT P.CardCode, P.DocNum AS PaymentNo, C.CheckNum, C.BankCode, C.DueDate, C.CheckSum
      FROM RCT1 C
      INNER JOIN ORCT P ON P.DocEntry = C.DocNum
      INNER JOIN OCRD O ON O.CardCode = P.CardCode AND O.CardType = 'C'
      LEFT JOIN (SELECT DISTINCT CheckKey FROM DPS1 WHERE DepCancel = 'N') D ON D.CheckKey = C.CheckAbs
      WHERE P.Canceled = 'N' AND C.DueDate > CAST(GETDATE() AS date) AND D.CheckKey IS NULL AND ABS(C.CheckSum) > 0.005
    `),
  ]);

  // Payment references are extra detail: if SAP refuses this read, the open items are still saved, without them.
  const paymentDetails = new Map<number, PaymentDetails>();
  // The names SAP gives its card payment methods (the M-Pesa accounts); without them a card line reads "Credit card".
  const cardNames = new Map<number, string>();
  try {
    for (const row of (await pool.request().query(`SELECT CreditCard, CardName FROM OCRC`)).recordset) {
      const name = clean(row.CardName);
      if (name) cardNames.set(Number(row.CreditCard), name);
    }
  } catch (error) {
    console.error("[receivables-sync] Card payment names (OCRC) could not be read; card payments show as Credit card:", error);
  }
  try {
    const result = await pool.request().query(PAYMENT_DETAILS_QUERY);
    for (const row of result.recordset) paymentDetails.set(Number(row.DocEntry), paymentDetailsFromRow(row, cardNames));
  } catch (error) {
    console.error("[receivables-sync] Payment references could not be read; open items are saved without them:", error);
  }

  const principalByCustomer = new Map<string, string>();
  for (const row of propertyResult.recordset) {
    principalByCustomer.set(String(row.CardCode).trim(), String(row.Principal).trim());
  }

  return {
    postDatedCheques: chequeResult.recordset.map((row) => ({
      customerCode: String(row.CardCode).trim(),
      paymentNo: Number(row.PaymentNo),
      chequeNumber: row.CheckNum === null || row.CheckNum === undefined ? null : Number(row.CheckNum),
      bankCode: row.BankCode ? String(row.BankCode).trim() : null,
      dueDate: new Date(row.DueDate),
      amount: Number(row.CheckSum),
    })),
    terms: termResult.recordset.map((row) => ({
      groupNum: Number(row.GroupNum),
      name: String(row.PymntGroup || "(Not assigned)").trim() || "(Not assigned)",
      extraDays: Number(row.ExtraDays || 0),
      extraMonths: Number(row.ExtraMonth || 0),
    })),
    customers: customerResult.recordset.map((row) => {
      const customerCode = String(row.CardCode).trim();
      return {
        customerCode,
        customerName: String(row.CardName).trim(),
        active: String(row.ValidFor).toUpperCase() === "Y",
        creditLimit: Number(row.CreditLine || 0),
        masterBalance: Number(row.Balance || 0),
        termGroupNum: row.GroupNum === null || row.GroupNum === undefined ? null : Number(row.GroupNum),
        principal: principalByCustomer.get(customerCode) ?? null,
        slpCode: row.SlpCode !== null && row.SlpCode !== undefined && Number(row.SlpCode) > 0 ? Number(row.SlpCode) : null,
      };
    }),
    openItems: openItemResult.recordset.map((row) => ({
      id: String(row.ItemId),
      customerCode: String(row.CardCode).trim(),
      documentRef: row.DocumentRef ? String(row.DocumentRef).trim() : null,
      transactionType: Number(row.TransType),
      postingDate: new Date(row.RefDate),
      dueDate: new Date(row.DueDate),
      taxDate: row.TaxDate ? new Date(row.TaxDate) : null,
      openBalance: Number(row.OpenBalance),
      ...paymentFields(Number(row.TransType) === 24 ? (paymentDetails.get(Number(row.CreatedBy)) ?? NO_PAYMENT_DETAILS) : NO_PAYMENT_DETAILS),
      sfaCustomerName: Number(row.TransType) === 24 ? (paymentDetails.get(Number(row.CreatedBy))?.appliedSfaNames ?? null) : clean(row.SfaName),
    })),
  };
}
