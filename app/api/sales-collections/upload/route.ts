import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import type { CollectionInvoiceBundle, CollectionReconDocRecord, CollectionReconRecord, CollectionShare } from "@/lib/salesCollections";

export const runtime = "nodejs";

// Receives SAP invoices with their principal split and what settled them (reconciliations) from scripts/db-bridge/sales-collections-sync.ts.
//   { mode: "chunk", syncToken, invoices: [...] }  upsert each invoice and replace its shares and reconciliations
//   { mode: "docs", docs: [...] }  upsert the documents on the other side of reconciliations (stored once per reconciliation)
//   { mode: "finalize", syncToken, period: { year, monthIndex }, invoiceCount }
//        when every invoice of the month read is stored under the token, delete the month's invoices from older runs (cancelled in
//        SAP) and mark the month as held
//   { mode: "remove", docEntries: [...] }  invoices SAP no longer has as live (cancelled), found by the recent-changes pass
// Each batch goes to the database as one JSON value (see /api/sales/upload-sales-lines for why).
const MAX_INVOICES_PER_CHUNK = 1000;
const MAX_REMOVE = 5000;
const MAX_DOCS = 5000;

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

function isRecon(v: unknown): v is CollectionReconRecord {
  const r = v as Record<string, unknown>;
  return typeof v === "object" && v !== null && isInt(r.reconNum) && isInt(r.reconType) && isDay(r.reconciledOn) && isNum(r.amount);
}

function isReconDoc(v: unknown): v is CollectionReconDocRecord {
  const r = v as Record<string, unknown>;
  return (
    typeof v === "object" && v !== null && isInt(r.reconNum) && isInt(r.otherTransId) && typeof r.kind === "string" && KINDS.has(r.kind) &&
    isNum(r.weight) && isString(r.reference) && isDayOrNull(r.documentDate) && isDayOrNull(r.paymentDate) && isNum(r.postDatedShare) &&
    isDayOrNull(r.chequeDueOn) && isText(r.means) && isString(r.memo)
  );
}

function isInvoice(v: unknown): v is CollectionInvoiceBundle {
  const r = v as Record<string, unknown>;
  return (
    typeof v === "object" && v !== null && isInt(r.docEntry) && isString(r.docNum) && isDay(r.docDate) && isDayOrNull(r.dueDate) && isText(r.cardCode) &&
    isString(r.cardName) && isString(r.salesEmployee) && isNum(r.docTotal) && isNum(r.paidToDate) && typeof r.open === "boolean" &&
    Array.isArray(r.shares) && r.shares.length > 0 && r.shares.every(isShare) && Array.isArray(r.recons) && r.recons.every(isRecon)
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
    const [, , , , removed] = await prisma.$transaction([
      prisma.salesCollectionRecon.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionPayment.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionShare.deleteMany({ where: { docEntry: { in: docEntries } } }),
      prisma.salesCollectionInvoice.deleteMany({ where: { docEntry: { in: docEntries } } }),
    ]);
    return NextResponse.json({ removed: removed.count });
  }

  if (body.mode === "docs") {
    const docs = body.docs;
    if (!Array.isArray(docs) || docs.length === 0 || docs.length > MAX_DOCS || !docs.every(isReconDoc)) {
      return NextResponse.json({ error: `"docs" must be 1-${MAX_DOCS} valid reconciliation documents.` }, { status: 400 });
    }
    const payload = JSON.stringify(docs);
    try {
      await prisma.$executeRaw`
        INSERT INTO "SalesCollectionReconDoc" ("reconNum", "otherTransId", kind, weight, reference, "documentDate", "paymentDate", "postDatedShare", "chequeDueOn", means, memo)
        SELECT r."reconNum", r."otherTransId", r.kind, r.weight, r.reference, r."documentDate", r."paymentDate", r."postDatedShare", r."chequeDueOn", r.means, r.memo
        FROM jsonb_to_recordset(${payload}::jsonb) AS r("reconNum" integer, "otherTransId" integer, kind text, weight double precision, reference text, "documentDate" date, "paymentDate" date, "postDatedShare" double precision, "chequeDueOn" date, means text, memo text)
        ON CONFLICT ("reconNum", "otherTransId") DO UPDATE SET kind = EXCLUDED.kind, weight = EXCLUDED.weight, reference = EXCLUDED.reference,
          "documentDate" = EXCLUDED."documentDate", "paymentDate" = EXCLUDED."paymentDate", "postDatedShare" = EXCLUDED."postDatedShare",
          "chequeDueOn" = EXCLUDED."chequeDueOn", means = EXCLUDED.means, memo = EXCLUDED.memo
      `;
      return NextResponse.json({ docs: docs.length });
    } catch (err) {
      console.error("Failed to save Sales Collection reconciliation documents", err);
      return NextResponse.json({ error: "Failed to save the documents." }, { status: 500 });
    }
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
        prisma.salesCollectionRecon.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionPayment.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionShare.deleteMany({ where: { docEntry: { in: stale } } }),
        prisma.salesCollectionInvoice.deleteMany({ where: { docEntry: { in: stale } } }),
      ]);
    }
    // Documents of reconciliations no invoice points at any more (their invoices re-synced or removed).
    await prisma.$executeRaw`DELETE FROM "SalesCollectionReconDoc" d WHERE NOT EXISTS (SELECT 1 FROM "SalesCollectionRecon" r WHERE r."reconNum" = d."reconNum")`;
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
  const recons = JSON.stringify(list.flatMap((i) => i.recons.map((r) => ({ docEntry: i.docEntry, ...r }))));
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
        await tx.salesCollectionRecon.deleteMany({ where: { docEntry: { in: docEntries } } });
        // The superseded tables: cleared as invoices are re-synced.
        await tx.salesCollectionSettlement.deleteMany({ where: { docEntry: { in: docEntries } } });
        await tx.salesCollectionPayment.deleteMany({ where: { docEntry: { in: docEntries } } });
        await tx.$executeRaw`
          INSERT INTO "SalesCollectionShare" ("docEntry", principal, gross)
          SELECT r."docEntry", r.principal, r.gross FROM jsonb_to_recordset(${shares}::jsonb) AS r("docEntry" integer, principal text, gross double precision)
        `;
        await tx.$executeRaw`
          INSERT INTO "SalesCollectionRecon" ("docEntry", "reconNum", "reconType", "reconciledOn", amount)
          SELECT r."docEntry", r."reconNum", r."reconType", r."reconciledOn", r.amount
          FROM jsonb_to_recordset(${recons}::jsonb) AS r("docEntry" integer, "reconNum" integer, "reconType" integer, "reconciledOn" date, amount double precision)
          ON CONFLICT ("docEntry", "reconNum") DO UPDATE SET "reconType" = EXCLUDED."reconType", "reconciledOn" = EXCLUDED."reconciledOn", amount = EXCLUDED.amount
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
