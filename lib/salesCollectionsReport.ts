// Database reads for Sales Collection (see lib/salesCollections.ts for the definitions). Every figure is worked out per invoice and
// then shared across the invoice's principals by their gross, in one SQL pass, so a year of invoices never loads into memory.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getGlobalAgeingReport, NO_FILTERS } from "@/lib/globalAgeing";
import {
  DETAIL_ROW_LIMIT,
  NO_SALES_PRINCIPAL,
  CURRENT_DAYS,
  UNALLOCATED_PRINCIPAL,
  buildCollectionReport,
  reportLabel,
  emptyFigures,
  finishFigures,
  type CollectionReportRow,
  type CollectionFigures,
  type CollectionPrincipalRow,
  type SalesCollectionFilters,
} from "@/lib/salesCollections";
import { toUncollectedLine, type UncollectedLine } from "@/lib/uncollected";

export interface SalesCollectionCoverage {
  /** Latest time any invoice was written by the sync; null when it has never run. */
  lastSyncedAt: string | null;
  /** Months of the period the tables do not hold in full (yyyy-mm). */
  missingMonths: string[];
}

export interface SalesCollectionSummary {
  filters: SalesCollectionFilters;
  byPrincipal: CollectionPrincipalRow[];
  total: CollectionFigures;
  availablePrincipals: string[];
  coverage: SalesCollectionCoverage;
  rules: { currentDays: number };
  /** The Sales Collection Report: one row per principal as Global Ageing names it, with its total debts today. */
  report: { rows: CollectionReportRow[]; total: CollectionReportRow; debtsAsOf: string | null };
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

function principalFilter(filters: SalesCollectionFilters, column: string): Prisma.Sql {
  return filters.principals.length > 0 ? Prisma.sql`AND ${Prisma.raw(column)} = ANY(${filters.principals}::text[])` : Prisma.empty;
}

/** Each invoice in the period, its figures as at the as-at day, one row per principal it carries (shared by gross). */
function invoiceFiguresCte(filters: SalesCollectionFilters): Prisma.Sql {
  return Prisma.sql`
    inv AS (
      SELECT i.* FROM "SalesCollectionInvoice" i
      WHERE i."docDate" BETWEEN ${filters.from}::date AND ${filters.to}::date AND i."docDate" <= ${filters.asAt}::date
    ),
    -- Each reconciliation of each invoice, shared across the documents on its other side by weight (a reconciliation with only
    -- invoices there counts whole as OTHER). The documents are stored once per reconciliation, so this is where they multiply out.
    pay_raw AS (
      SELECT r."docEntry", inv."docDate" AS "invoiceDate", r."reconNum", r."reconType", r."reconciledOn", r.amount AS "reconAmount",
        d."otherTransId", d.kind, d.weight, d.reference, d.means, d.memo, d."documentDate", d."paymentDate", d."postDatedShare", d."chequeDueOn",
        SUM(d.weight) OVER (PARTITION BY r."docEntry", r."reconNum") AS "totalWeight",
        ROW_NUMBER() OVER (PARTITION BY r."docEntry", r."reconNum" ORDER BY d."otherTransId") AS rn
      FROM "SalesCollectionRecon" r
      JOIN inv ON inv."docEntry" = r."docEntry"
      LEFT JOIN "SalesCollectionReconDoc" d ON d."reconNum" = r."reconNum"
    ),
    pay_amount AS (
      SELECT p.*,
        CASE WHEN p."otherTransId" IS NULL OR NOT (p."totalWeight" > 0) THEN p."reconAmount" ELSE p."reconAmount" * p.weight / p."totalWeight" END AS amount
      FROM pay_raw p
      -- With documents but a zero total weight, keep a single row so the amount is not counted once per document.
      WHERE p."totalWeight" > 0 OR p.rn = 1
    ),
    pay AS (
      SELECT p."docEntry", p."invoiceDate", p."reconNum", p."reconType", p."reconciledOn", p.amount,
        CASE WHEN p."otherTransId" IS NOT NULL AND p."totalWeight" > 0 THEN p.kind ELSE 'OTHER' END AS kind,
        COALESCE(p."otherTransId", 0) AS "otherTransId",
        COALESCE(p.reference, '') AS reference,
        CASE WHEN p."otherTransId" IS NULL THEN 'Matched to other invoices only' ELSE p.means END AS means,
        COALESCE(p.memo, '') AS memo, p."paymentDate", p."chequeDueOn",
        p.amount * COALESCE(p."postDatedShare", 0) AS "postDated",
        COALESCE(p."documentDate", p."reconciledOn") AS "receivedOn",
        (p."reconciledOn" <= ${filters.asAt}::date) AS counted
      FROM pay_amount p
    ),
    pay_by_invoice AS (
      SELECT "docEntry",
        COALESCE(SUM(amount), 0) AS "settledLive",
        COALESCE(SUM(amount) FILTER (WHERE counted), 0) AS settled,
        -- Current: proof of payment within CURRENT_DAYS of the invoice date: a payment received by then, or a post-dated cheque dated by then.
        COALESCE(SUM(amount - "postDated") FILTER (WHERE counted AND kind = 'PAYMENT' AND "receivedOn" <= "invoiceDate" + ${CURRENT_DAYS}::int), 0)
          + COALESCE(SUM("postDated") FILTER (WHERE counted AND "postDated" <> 0 AND "chequeDueOn" <= "invoiceDate" + ${CURRENT_DAYS}::int), 0) AS "current",
        COALESCE(SUM(amount - "postDated") FILTER (WHERE counted AND kind = 'PAYMENT' AND "receivedOn" > "invoiceDate" + ${CURRENT_DAYS}::int), 0) AS later,
        -- PDC: post-dated cheques dated beyond that (or with no date).
        COALESCE(SUM("postDated") FILTER (WHERE counted AND "postDated" <> 0 AND ("chequeDueOn" IS NULL OR "chequeDueOn" > "invoiceDate" + ${CURRENT_DAYS}::int)), 0) AS pdc,
        COALESCE(SUM("postDated") FILTER (WHERE counted AND "postDated" <> 0 AND "chequeDueOn" > ${filters.asAt}::date), 0) AS "pdcPending",
        COALESCE(SUM(amount) FILTER (WHERE counted AND kind = 'CREDIT_NOTE'), 0) AS "creditNotes",
        COALESCE(SUM(amount) FILTER (WHERE counted AND kind = 'JOURNAL'), 0) AS journals,
        COALESCE(SUM(amount) FILTER (WHERE counted AND kind = 'OTHER'), 0) AS other
      FROM pay GROUP BY "docEntry"
    ),
    figures AS (
      SELECT inv."docEntry", inv."docNum", inv."docDate", inv."dueDate", inv."cardCode", inv."cardName", inv."salesEmployee", inv."docTotal",
        COALESCE(b."current", 0) AS "current", COALESCE(b.later, 0) AS later,
        COALESCE(b.pdc, 0) AS pdc, COALESCE(b."pdcPending", 0) AS "pdcPending",
        COALESCE(b."creditNotes", 0) AS "creditNotes", COALESCE(b.journals, 0) AS journals,
        -- Anything else matched, plus any gap between what SAP marks paid and its reconciliations (dated today, so always counted).
        COALESCE(b.other, 0) + (inv."paidToDate" - COALESCE(b."settledLive", 0)) AS other,
        inv."docTotal" - COALESCE(b.settled, 0) - (inv."paidToDate" - COALESCE(b."settledLive", 0)) AS uncollected
      FROM inv LEFT JOIN pay_by_invoice b ON b."docEntry" = inv."docEntry"
    ),
    shares AS (
      SELECT s."docEntry", s.principal, s.gross / NULLIF(SUM(s.gross) OVER (PARTITION BY s."docEntry"), 0) AS share
      FROM "SalesCollectionShare" s JOIN inv ON inv."docEntry" = s."docEntry"
    ),
    split AS (
      SELECT f.*, COALESCE(sh.principal, ${UNALLOCATED_PRINCIPAL}) AS principal, COALESCE(sh.share, 1) AS share
      FROM figures f LEFT JOIN shares sh ON sh."docEntry" = f."docEntry"
    )`;
}

/** Payments nobody has applied to an invoice (SAP open payment lines, today), dated in the invoice period, shared across each
 *  customer's principals by its invoiced gross in the synced data. */
function unallocatedCte(filters: SalesCollectionFilters): Prisma.Sql {
  return Prisma.sql`
    ua AS (
      SELECT o.id, o."customerCode", o."documentRef", o."postingDate", -o."openBalance" AS amount
      FROM "ReceivableOpenItem" o
      WHERE o."transactionType" = 24 AND o."openBalance" < -0.005 AND o."postingDate" BETWEEN ${filters.from}::date AND ${filters.to}::date
    ),
    mix AS (
      SELECT i."cardCode", s.principal, SUM(s.gross) / NULLIF(SUM(SUM(s.gross)) OVER (PARTITION BY i."cardCode"), 0) AS share
      FROM "SalesCollectionInvoice" i JOIN "SalesCollectionShare" s ON s."docEntry" = i."docEntry"
      WHERE i."cardCode" IN (SELECT "customerCode" FROM ua) AND s.gross > 0
      GROUP BY i."cardCode", s.principal
    ),
    ua_split AS (
      -- A customer with no synced invoices goes under its SAP Property, as Global Ageing places it.
      SELECT ua.*, COALESCE(mix.principal, NULLIF(BTRIM(c.principal), ''), ${NO_SALES_PRINCIPAL}) AS principal, COALESCE(mix.share, 1) AS share
      FROM ua LEFT JOIN mix ON mix."cardCode" = ua."customerCode"
      LEFT JOIN "CustomerCreditProfile" c ON c."customerCode" = ua."customerCode"
    )`;
}

/** A principal's brand key ("Mars-Nairobi" and "MARS" are both "mars"), to apply the principal filter to Global Ageing's labels. */
const principalBrand = (name: string) => name.trim().split("-")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
/** Global Ageing spells Unilever "UKL" and Promasidor "Promasdar". */
const wantedByAlias = (wanted: Set<string>, label: string) => {
  const key = principalBrand(label);
  return (key === "ukl" && wanted.has("unilever")) || (key === "promasdar" && wanted.has("promasidor"));
};

function figuresFrom(row: Record<string, unknown>): CollectionFigures {
  const f = emptyFigures();
  f.invoices = num(row.invoices);
  f.customers = num(row.customers);
  f.sales = num(row.sales);
  f.current = num(row.current);
  f.pdc = num(row.pdc);
  f.collectedLater = num(row.later);
  f.creditNotes = num(row.creditNotes);
  f.journalEntries = num(row.journals);
  f.otherAdjustments = num(row.other);
  f.uncollected = num(row.uncollected);
  f.uncollectedInvoices = num(row.uncollectedInvoices);
  f.pdcNotYetDue = num(row.pdcPending);
  return f;
}

async function coverage(filters: SalesCollectionFilters): Promise<SalesCollectionCoverage> {
  const [months, last] = await Promise.all([
    prisma.salesCollectionMonth.findMany({ select: { year: true, monthIndex: true } }),
    prisma.salesCollectionInvoice.aggregate({ _max: { updatedAt: true } }),
  ]);
  const held = new Set(months.map((m) => `${m.year}-${String(m.monthIndex + 1).padStart(2, "0")}`));
  const missingMonths: string[] = [];
  let y = Number(filters.from.slice(0, 4));
  let m = Number(filters.from.slice(5, 7));
  const endKey = filters.to.slice(0, 7);
  for (let guard = 0; guard < 240; guard++) {
    const key = `${y}-${String(m).padStart(2, "0")}`;
    if (!held.has(key)) missingMonths.push(key);
    if (key >= endKey) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return { lastSyncedAt: last._max.updatedAt?.toISOString() ?? null, missingMonths };
}

export async function loadSalesCollectionSummary(filters: SalesCollectionFilters): Promise<SalesCollectionSummary> {
  const pf = principalFilter(filters, "principal");
  const [rows, unallocated, principals, cover, ageing] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${invoiceFiguresCte(filters)}
      SELECT CASE WHEN GROUPING(principal) = 1 THEN NULL ELSE principal END AS principal,
        COUNT(DISTINCT "docEntry") AS invoices, COUNT(DISTINCT "cardCode") AS customers,
        COUNT(DISTINCT "docEntry") FILTER (WHERE uncollected > 1) AS "uncollectedInvoices",
        SUM("docTotal" * share) AS sales, SUM("current" * share) AS "current", SUM(later * share) AS later,
        SUM(pdc * share) AS pdc, SUM("pdcPending" * share) AS "pdcPending",
        SUM("creditNotes" * share) AS "creditNotes", SUM(journals * share) AS journals, SUM(other * share) AS other,
        SUM(uncollected * share) AS uncollected
      FROM split WHERE true ${pf}
      GROUP BY GROUPING SETS ((principal), ())
    `,
    prisma.$queryRaw<{ principal: string; amount: number }[]>`
      WITH ${unallocatedCte(filters)}
      SELECT principal, SUM(amount * share) AS amount FROM ua_split WHERE true ${pf} GROUP BY principal
    `,
    prisma.$queryRaw<{ principal: string }[]>`SELECT DISTINCT principal FROM "SalesCollectionShare" ORDER BY principal`,
    coverage(filters),
    // Total debts as Global Ageing has them today, whatever the invoice dates (the report's first column).
    getGlobalAgeingReport(NO_FILTERS).catch((err) => {
      console.error("Sales Collection: Global Ageing unavailable", err);
      return null;
    }),
  ]);

  const unallocatedBy = new Map(unallocated.map((r) => [r.principal, num(r.amount)]));
  const byPrincipal = new Map<string, CollectionPrincipalRow>();
  let total = emptyFigures();
  for (const row of rows) {
    if (row.principal === null) total = figuresFrom(row);
    else byPrincipal.set(String(row.principal), { principal: String(row.principal), ...figuresFrom(row) });
  }
  // A principal with unallocated payments but no invoices in the period still gets its row, so the column adds up.
  for (const [principal, amount] of unallocatedBy) {
    const row = byPrincipal.get(principal) ?? { principal, ...emptyFigures() };
    row.unallocatedPayments = amount;
    byPrincipal.set(principal, row);
    total.unallocatedPayments += amount;
  }
  const list = [...byPrincipal.values()].map(finishFigures).sort((a, b) => b.sales - a.sales || a.principal.localeCompare(b.principal));
  const ageingRows = (ageing?.byPrincipal ?? []).map((r) => ({ principal: r.principal, totalDebts: r.totalDebts }));
  const wanted = filters.principals.length > 0 ? new Set(filters.principals.map(principalBrand)) : null;
  const report = buildCollectionReport(list, wanted ? ageingRows.filter((r) => wanted.has(principalBrand(r.principal)) || wantedByAlias(wanted, r.principal)) : ageingRows);
  return {
    filters,
    report: { ...report, debtsAsOf: ageing?.asOf ?? null },
    byPrincipal: list,
    total: finishFigures(total),
    availablePrincipals: principals.map((p) => p.principal),
    coverage: cover,
    rules: { currentDays: CURRENT_DAYS },
  };
}

export interface CollectionInvoiceRow {
  docNum: string;
  docDate: string;
  dueDate: string | null;
  cardCode: string;
  cardName: string;
  salesEmployee: string;
  principal: string;
  sharePct: number;
  sales: number;
  current: number;
  pdc: number;
  collectedLater: number;
  creditNotes: number;
  journalEntries: number;
  otherAdjustments: number;
  uncollected: number;
  pdcNotYetDue: number;
  daysOutstanding: number | null;
}

export interface CollectionSettlementRow {
  docNum: string;
  invoiceDate: string;
  cardCode: string;
  cardName: string;
  principals: string;
  kind: string;
  reference: string;
  means: string;
  receivedOn: string | null;
  paymentDate: string | null;
  reconNum: number;
  reconciledOn: string;
  amount: number;
  postDated: number;
  chequeDueOn: string | null;
  memo: string;
  treatedAs: string;
}

export interface UnallocatedPaymentRow {
  cardCode: string;
  cardName: string;
  paymentRef: string;
  paymentDate: string;
  principal: string;
  sharePct: number;
  amount: number;
  principalAmount: number;
}

const day = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
const r2 = (v: unknown) => Math.round(num(v) * 100) / 100;

/** The Excel report's detail: every invoice (per principal), everything that settled them and every unallocated payment, each
 *  capped at DETAIL_ROW_LIMIT rows (`truncated` says which). */
export async function loadSalesCollectionDetail(filters: SalesCollectionFilters): Promise<{
  invoices: CollectionInvoiceRow[];
  settlements: CollectionSettlementRow[];
  unallocated: UnallocatedPaymentRow[];
  truncated: { invoices: boolean; settlements: boolean; unallocated: boolean };
}> {
  const pf = principalFilter(filters, "principal");
  const limit = DETAIL_ROW_LIMIT + 1;
  const [invoiceRows, settlementRows, unallocatedRows] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${invoiceFiguresCte(filters)}
      SELECT * FROM split WHERE true ${pf}
      ORDER BY "docDate", "docNum", principal
      LIMIT ${limit}
    `,
    prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${invoiceFiguresCte(filters)},
      inv_principals AS (SELECT "docEntry", string_agg(principal, ', ' ORDER BY share DESC) AS principals FROM split GROUP BY "docEntry"),
      wanted AS (SELECT DISTINCT "docEntry" FROM split WHERE true ${pf})
      SELECT inv."docNum", inv."docDate" AS "invoiceDate", inv."cardCode", inv."cardName", ip.principals,
        p.kind, p.reference, p.means, p."receivedOn", p."paymentDate", p."reconNum", p."reconciledOn", p.amount, p."postDated", p."chequeDueOn", p.memo,
        CASE
          WHEN NOT p.counted THEN 'Matched after the as-at date'
          WHEN p."reconType" = 7 THEN 'Cancelled matching'
          WHEN p.kind = 'CREDIT_NOTE' THEN 'Credit note'
          WHEN p.kind = 'JOURNAL' THEN 'Journal entry'
          WHEN p.kind = 'OTHER' THEN 'Other adjustment'
          WHEN p."postDated" <> 0 AND abs(p."postDated") >= abs(p.amount) - 0.005 AND p."chequeDueOn" <= inv."docDate" + ${CURRENT_DAYS}::int THEN 'Current: post-dated cheque dated within ${Prisma.raw(String(CURRENT_DAYS))} days'
          WHEN p."postDated" <> 0 AND abs(p."postDated") >= abs(p.amount) - 0.005 THEN 'PDP: post-dated cheque dated over ${Prisma.raw(String(CURRENT_DAYS))} days'
          WHEN p."postDated" <> 0 THEN 'Part post-dated cheque'
          WHEN p."receivedOn" <= inv."docDate" + ${CURRENT_DAYS}::int THEN 'Current: paid within ${Prisma.raw(String(CURRENT_DAYS))} days'
          ELSE 'PDP: paid after ${Prisma.raw(String(CURRENT_DAYS))} days'
        END AS "treatedAs"
      FROM pay p
      JOIN inv ON inv."docEntry" = p."docEntry"
      JOIN wanted w ON w."docEntry" = p."docEntry"
      LEFT JOIN inv_principals ip ON ip."docEntry" = p."docEntry"
      ORDER BY p."receivedOn", p.reference
      LIMIT ${limit}
    `,
    prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${unallocatedCte(filters)}
      SELECT u."customerCode", c."customerName", u."documentRef", u."postingDate", u.principal, u.share, u.amount
      FROM ua_split u LEFT JOIN "CustomerCreditProfile" c ON c."customerCode" = u."customerCode"
      WHERE true ${principalFilter(filters, "u.principal")}
      ORDER BY u."postingDate", u."customerCode"
      LIMIT ${limit}
    `,
  ]);

  const asAt = new Date(`${filters.asAt}T00:00:00.000Z`).getTime();
  const invoices = invoiceRows.slice(0, DETAIL_ROW_LIMIT).map((r) => {
    const share = num(r.share);
    const uncollected = r2(num(r.uncollected) * share);
    const docDate = day(r.docDate)!;
    return {
      docNum: String(r.docNum),
      docDate,
      dueDate: day(r.dueDate),
      cardCode: String(r.cardCode),
      cardName: String(r.cardName),
      salesEmployee: String(r.salesEmployee),
      principal: String(r.principal),
      sharePct: Math.round(share * 1000) / 10,
      sales: r2(num(r.docTotal) * share),
      current: r2(num(r.current) * share),
      pdc: r2(num(r.pdc) * share),
      collectedLater: r2(num(r.later) * share),
      creditNotes: r2(num(r.creditNotes) * share),
      journalEntries: r2(num(r.journals) * share),
      otherAdjustments: r2(num(r.other) * share),
      uncollected,
      pdcNotYetDue: r2(num(r.pdcPending) * share),
      daysOutstanding: uncollected > 1 ? Math.round((asAt - new Date(`${docDate}T00:00:00.000Z`).getTime()) / 86_400_000) : null,
    };
  });
  const kindLabel: Record<string, string> = { PAYMENT: "Payment", CREDIT_NOTE: "Credit note", JOURNAL: "Journal entry", OTHER: "Other" };
  const settlements = settlementRows.slice(0, DETAIL_ROW_LIMIT).map((r) => ({
    docNum: String(r.docNum),
    invoiceDate: day(r.invoiceDate)!,
    cardCode: String(r.cardCode),
    cardName: String(r.cardName),
    principals: String(r.principals ?? ""),
    kind: kindLabel[String(r.kind)] ?? String(r.kind),
    reference: String(r.reference ?? ""),
    means: String(r.means),
    receivedOn: day(r.receivedOn),
    paymentDate: day(r.paymentDate),
    reconNum: num(r.reconNum),
    reconciledOn: day(r.reconciledOn)!,
    amount: r2(r.amount),
    postDated: r2(r.postDated),
    chequeDueOn: day(r.chequeDueOn),
    memo: String(r.memo ?? ""),
    treatedAs: String(r.treatedAs),
  }));
  const unallocated = unallocatedRows.slice(0, DETAIL_ROW_LIMIT).map((r) => ({
    cardCode: String(r.customerCode),
    cardName: String(r.customerName ?? ""),
    paymentRef: String(r.documentRef ?? ""),
    paymentDate: day(r.postingDate)!,
    principal: String(r.principal),
    sharePct: Math.round(num(r.share) * 1000) / 10,
    amount: r2(r.amount),
    principalAmount: r2(num(r.amount) * num(r.share)),
  }));
  return {
    invoices,
    settlements,
    unallocated,
    truncated: { invoices: invoiceRows.length > DETAIL_ROW_LIMIT, settlements: settlementRows.length > DETAIL_ROW_LIMIT, unallocated: unallocatedRows.length > DETAIL_ROW_LIMIT },
  };
}

export interface UncollectedReport {
  filters: SalesCollectionFilters;
  lines: UncollectedLine[];
  /** Sales of the period for the same filters, so the uncollected can be shown as a % of it. */
  sales: number;
  availablePrincipals: string[];
  coverage: SalesCollectionCoverage;
}

/** Financials > Uncollected: every invoice of the period still uncollected at the as-at day (Sales Collection's Uncollected column),
 *  one line per principal on it. See lib/uncollected.ts for the ageing and grouping. */
export async function loadUncollectedReport(filters: SalesCollectionFilters): Promise<UncollectedReport> {
  const pf = principalFilter(filters, "principal");
  const [rows, salesRows, principals, cover] = await Promise.all([
    prisma.$queryRaw<Record<string, unknown>[]>`
      WITH ${invoiceFiguresCte(filters)}
      SELECT "docNum", "docDate", "dueDate", "cardCode", "cardName", "salesEmployee", principal, share, "docTotal", uncollected, "pdcPending"
      FROM split WHERE uncollected > 1 ${pf}
      ORDER BY "docDate", "docNum", principal
    `,
    prisma.$queryRaw<{ sales: unknown }[]>`
      WITH ${invoiceFiguresCte(filters)}
      SELECT SUM("docTotal" * share) AS sales FROM split WHERE true ${pf}
    `,
    prisma.$queryRaw<{ principal: string }[]>`SELECT DISTINCT principal FROM "SalesCollectionShare" ORDER BY principal`,
    coverage(filters),
  ]);
  const lines = rows.map((r) =>
    toUncollectedLine(
      {
        docNum: String(r.docNum),
        docDate: day(r.docDate)!,
        dueDate: day(r.dueDate),
        cardCode: String(r.cardCode),
        cardName: String(r.cardName ?? ""),
        salesEmployee: String(r.salesEmployee ?? ""),
        principal: String(r.principal),
        share: num(r.share),
        docTotal: num(r.docTotal),
        uncollected: num(r.uncollected),
        pdcPending: num(r.pdcPending),
      },
      filters.asAt
    )
  );
  return {
    filters,
    lines: lines.filter((l) => l.uncollected >= 0.005),
    sales: r2(salesRows[0]?.sales),
    availablePrincipals: principals.map((p) => p.principal),
    coverage: cover,
  };
}

export interface CollectionAdjustmentRow {
  docNum: string;
  docDate: string;
  cardCode: string;
  cardName: string;
  salesEmployee: string;
  principal: string;
  /** The principal as the Sales Collection Report names it ("Mars"). */
  reportPrincipal: string;
  sharePct: number;
  type: string;
  reference: string;
  memo: string;
  receivedOn: string | null;
  reconciledOn: string | null;
  amount: number;
}

/** What makes up the Credit Notes & Journals column: every credit note, journal entry and other adjustment SAP matched to the period's
 *  invoices by the as-at day, plus any amount SAP marks paid that no reconciliation explains, each shared to the invoice's principals.
 *  Adds up to the column for the same filters. Largest first. */
export async function loadCollectionAdjustments(filters: SalesCollectionFilters): Promise<CollectionAdjustmentRow[]> {
  const pf = principalFilter(filters, "s.principal");
  const rows = await prisma.$queryRaw<Record<string, unknown>[]>`
    WITH ${invoiceFiguresCte(filters)},
    adj AS (
      SELECT p."docEntry",
        CASE p.kind WHEN 'CREDIT_NOTE' THEN 'Credit note' WHEN 'JOURNAL' THEN 'Journal entry' ELSE 'Other adjustment' END AS type,
        p.reference, p.memo, p."receivedOn", p."reconciledOn", p.amount
      FROM pay p
      WHERE p.counted AND p.kind IN ('CREDIT_NOTE', 'JOURNAL', 'OTHER')
      UNION ALL
      SELECT f."docEntry", 'Paid in SAP, no reconciliation' AS type, '' AS reference, '' AS memo, NULL AS "receivedOn", NULL AS "reconciledOn",
        f.other - COALESCE(b.other, 0) AS amount
      FROM figures f LEFT JOIN pay_by_invoice b ON b."docEntry" = f."docEntry"
      WHERE abs(f.other - COALESCE(b.other, 0)) > 0.005
    )
    SELECT s."docNum", s."docDate", s."cardCode", s."cardName", s."salesEmployee", s.principal, s.share,
      a.type, a.reference, a.memo, a."receivedOn", a."reconciledOn", a.amount * s.share AS amount
    FROM adj a JOIN split s ON s."docEntry" = a."docEntry"
    WHERE abs(a.amount * s.share) > 0.005 ${pf}
    ORDER BY abs(a.amount * s.share) DESC, s."docNum"
  `;
  return rows.map((r) => ({
    docNum: String(r.docNum),
    docDate: day(r.docDate)!,
    cardCode: String(r.cardCode),
    cardName: String(r.cardName ?? ""),
    salesEmployee: String(r.salesEmployee ?? ""),
    principal: String(r.principal),
    reportPrincipal: reportLabel(String(r.principal), []),
    sharePct: Math.round(num(r.share) * 1000) / 10,
    type: String(r.type),
    reference: String(r.reference ?? ""),
    memo: String(r.memo ?? ""),
    receivedOn: day(r.receivedOn),
    reconciledOn: day(r.reconciledOn),
    amount: r2(r.amount),
  }));
}
