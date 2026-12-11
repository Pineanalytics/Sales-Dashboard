import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import type { CollectionInvoiceBundle, CollectionSettlementRecord, CollectionShare } from "@/lib/salesCollections";

export const runtime = "nodejs";

// Receives SAP invoices with their principal split and what settled them (reconciliations) from scripts/db-bridge/sales-collections-sync.ts.
//   { mode: "chunk", syncToken, invoices: [...] }  upsert each invoice and replace its shares and settlements
//   { mode: "finalize", syncToken, period: { year, monthIndex }, invoiceCount }
//        when every invoice of the month read is stored under the token, delete the month's invoices from older runs (cancelled in
//        SAP) and mark the month as held
//   { mode: "remove", docEntries: [...] }  invoices SAP no longer has as live (cancelled), found by the recent-changes pass
// Each batch goes to the database as one JSON value (see /api/sales/upload-sales-lines for why).
const MAX_INVOICES_PER_CHUNK = 1000;
const MAX_REMOVE = 5000;

function hasValidApiKey(req: NextRequest): boolean {
  const expected = process.env.UPLOAD_API_KEY;
  const provided = req.headers.get("x-upload-api-key");
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isString = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isDayOrNull = (v: unknown) => v === null || isDay(v);

function isShare(v: unknown): v is CollectionShare {
  const r = v as Record<string, unknown>;
  return typeof v === "object" && v !== null && isText(r.principal) && isNum(r.gross);
}

const KINDS = new Set(["PAYMENT", "CREDIT_NOTE", "JOURNAL", "OTHER"]);

function isSettlement(v: unknown): v is CollectionSettlementRecord {
  const r = v as Record<string, unknown>;
  return (
    typeof v === "object" && v !== null && isInt(r.reconNum) && isInt(r.otherTransId) && isInt(r.reconType) && isDay(r.reconciledOn) &&
    typeof r.kind === "string" && KINDS.has(r.kind) && isNum(r.amount) && isString(r.reference) && isDayOrNull(r.documentDate) &&
    isDayOrNull(r.paymentDate) && isNum(r.postDated) && isDayOrNull(r.chequeDueOn) && isText(r.means) && isString(r.memo)
  );
}

function isInvoice(v: unknown): v is CollectionInvoiceBundle {
  const r = v as Record<string, unknown>;
  return (
    typeof v === "object" && v !== null && isInt(r.docEntry) && isString(r.docNum) && isDay(r.docDate) && isDayOrNull(r.dueDate) && isText(r.cardCode) &&
    isString(r.cardName) && isString(r.salesEmployee) && isNum(r.docTotal) && isNum(r.paidToDate) && typeof r.open === "boolean" &&
    Array.isArray(r.shares) && r.shares.length > 0 && r.shares.every(isShare) && Array.isArray(r.settlements) && r.settlements.every(isSettlement)
  );
}

export async function POST(req: NextRequest) {
  if (!hasValidApiKey(req)) return NextResponse.json({ error: "Invalid or missing x-upload-api-key." }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  if (body.mode === "remove") {
    const ids = body.docEntries;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REMOVE || !ids.every(isInt)) {
      return NextResponse.json({ error: `"docEntries" must be 1-${MAX_REMOVE} integers.` }, { status: 400 });
    }
    const docEntries = ids as number[];
    const [, , , removed] = await prisma.$transaction([
      prisma.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionPayment.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionShare.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionInvoice.deleteMany({ where: { docEntry: { in: docEntries } } }),
    ]);
    return NextResponse.json({ removed: removed.count });
  }

  const syncToken = body.syncToken;
  if (!isText(syncToken) || syncToken.length > 64) return NextResponse.json({ error: '"syncToken" is required (max 64 characters).' }, { status: 400 });

  if (body.mode === "finalize") {
    const period = body.period as { year?: unknown; monthIndex?: unknown } | undefined;
    const year = period?.year;
    const monthIndex = period?.monthIndex;
    const invoiceCount = body.invoiceCount;
    if (typeof year !== "string" || !/^\d{4}$/.test(year) || !isInt(monthIndex) || monthIndex < 0 || monthIndex > 11 || !isInt(invoiceCount) || invoiceCount < 1) {
      return NextResponse.json({ error: '"period" ({ year, monthIndex }) and "invoiceCount" are required.' }, { status: 400 });
    }
    const inMonth = { gte: new Date(Date.UTC(Number(year), monthIndex, 1)), lt: new Date(Date.UTC(Number(year), monthIndex + 1, 1)) };
    const stored = await prisma.salesCollectionInvoice.count({ where: { docDate: inMonth, syncToken } });
    if (stored !== invoiceCount) return NextResponse.json({ error: `The month is incomplete: ${stored} of ${invoiceCount} invoices are stored. Run it again.` }, { status: 409 });
    const stale = (await prisma.salesCollectionInvoice.findMany({ where: { docDate: inMonth, syncToken: { not: syncToken } }, select: { docEntry: true } })).map((r) => r.docEntry);
    if (stale.length > 0) {
      await prisma.$transaction([
        prisma.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionPayment.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionShare.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionInvoice.deleteMany({ where: { docEntry: { in: stale } } }),
      ]);
    }
    const held = { invoiceCount: stored, syncedAt: new Date() };
    await prisma.salesCollectionMonth.upsert({ where: { year_monthIndex: { year, monthIndex } }, create: { year, monthIndex, ...held }, update: held });
    return NextResponse.json({ pruned: stale.length });
  }

  const invoices = body.invoices;
  if (body.mode !== "chunk" || !Array.isArray(invoices) || invoices.length === 0 || invoices.length > MAX_INVOICES_PER_CHUNK || !invoices.every(isInvoice)) {
    return NextResponse.json({ error: `Send "mode": "chunk" with 1-${MAX_INVOICES_PER_CHUNK} valid "invoices".` }, { status: 400 });
  }
  const list = invoices as CollectionInvoiceBundle[];
  const docEntries = list.map((i) => i.docEntry);
  const headers = JSON.stringify(list.map((i) => ({ docEntry: i.docEntry, docNum: i.docNum, docDate: i.docDate, dueDate: i.dueDate, cardCode: i.cardCode, cardName: i.cardName, salesEmployee: i.salesEmployee, docTotal: i.docTotal, paidToDate: i.paidToDate, open: i.open })));
  const shares = JSON.stringify(list.flatMap((i) => i.shares.map((s) => ({ docEntry: i.docEntry, ...s }))));
  const settlements = JSON.stringify(list.flatMap((i) => i.settlements.map((p) => ({ docEntry: i.docEntry, ...p }))));
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO "SalesCollectionInvoice" ("docEntry", "docNum", "docDate", "dueDate", "cardCode", "cardName", "salesEmployee", "docTotal", "paidToDate", "open", "syncToken", "updatedAt")
          SELECT r."docEntry", r."docNum", r."docDate", r."dueDate", r."cardCode", r."cardName", r."salesEmployee", r."docTotal", r."paidToDate", r."open", ${syncToken}, now()
          FROM jsonb_to_recordset(${headers}::jsonb) AS r("docEntry" integer, "docNum" text, "docDate" date, "dueDate" date, "cardCode" text, "cardName" text, "salesEmployee" text, "docTotal" double precision, "paidToDate" double precision, "open" boolean)
          ON CONFLICT ("docEntry") DO UPDATE SET "docNum" = EXCLUDED."docNum", "docDate" = EXCLUDED."docDate", "dueDate" = EXCLUDED."dueDate", "cardCode" = EXCLUDED."cardCode",
            "cardName" = EXCLUDED."cardName", "salesEmployee" = EXCLUDED."salesEmployee", "docTotal" = EXCLUDED."docTotal", "paidToDate" = EXCLUDED."paidToDate",
            "open" = EXCLUDED."open", "syncToken" = EXCLUDED."syncToken", "updatedAt" = now()
        `;
        await tx.salesCollectionShare.deleteMany({ where: { docEntry: { in: docEntries } } });
        await tx.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: docEntries } } });
        // The superseded per-payment table: cleared as invoices are re-synced.
        await tx.salesCollectionPayment.deleteMany({ where: { docEntry: { in: docEntries } } });
        await tx.$executeRaw`
          INSERT INTO "SalesCollectionShare" ("docEntry", principal, gross)
          SELECT r."docEntry", r.principal, r.gross FROM jsonb_to_recordset(${shares}::jsonb) AS r("docEntry" integer, principal text, gross double precision)
        `;
        await tx.$executeRaw`
          INSERT INTO "SalesCollectionSettlement" ("docEntry", "reconNum", "otherTransId", "reconType", "reconciledOn", kind, amount, reference, "documentDate", "paymentDate", "postDated", "chequeDueOn", means, memo)
          SELECT r."docEntry", r."reconNum", r."otherTransId", r."reconType", r."reconciledOn", r.kind, r.amount, r.reference, r."documentDate", r."paymentDate", r."postDated", r."chequeDueOn", r.means, r.memo
          FROM jsonb_to_recordset(${settlements}::jsonb) AS r("docEntry" integer, "reconNum" integer, "otherTransId" integer, "reconType" integer, "reconciledOn" date, kind text, amount double precision, reference text, "documentDate" date, "paymentDate" date, "postDated" double precision, "chequeDueOn" date, means text, memo text)
          ON CONFLICT ("docEntry", "reconNum", "otherTransId") DO UPDATE SET "reconType" = EXCLUDED."reconType", "reconciledOn" = EXCLUDED."reconciledOn", kind = EXCLUDED.kind,
            amount = EXCLUDED.amount, reference = EXCLUDED.reference, "documentDate" = EXCLUDED."documentDate", "paymentDate" = EXCLUDED."paymentDate",
            "postDated" = EXCLUDED."postDated", "chequeDueOn" = EXCLUDED."chequeDueOn", means = EXCLUDED.means, memo = EXCLUDED.memo
        `;
      },
      { timeout: 60_000 }
    );
    return NextResponse.json({ invoices: list.length });
  } catch (err) {
    console.error("Failed to save Sales Collection invoices", err);
    return NextResponse.json({ error: "Failed to save the invoices." }, { status: 500 });
  }
}
