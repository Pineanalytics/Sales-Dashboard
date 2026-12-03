import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { AS_AT_CHEQUES, isAsAtBucket } from "@/lib/globalAgeingAsAt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Row = { customerCode: string; bucket: number; amount: number };

function validApiKey(req: NextRequest) {
  const expected = process.env.UPLOAD_API_KEY;
  const provided = req.headers.get("x-upload-api-key");
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 5_000;

function validRow(row: unknown): row is Row {
  const r = row as Record<string, unknown> | null;
  return !!r && typeof r.customerCode === "string" && r.customerCode.length > 0 && isAsAtBucket(r.bucket) && typeof r.amount === "number" && Number.isFinite(r.amount);
}

/** The month ends that already have an as-at snapshot, so the bridge only reads SAP for the missing ones, and the ones that
 *  already have their post-dated cheques (a snapshot can be saved without them, from before cheques were stored). */
export async function GET(req: NextRequest) {
  if (!validApiKey(req)) return NextResponse.json({ error: "Invalid receivables sync credential." }, { status: 401 });
  const [rows, chequeRows] = await Promise.all([
    prisma.receivableAgeingAsAt.findMany({ distinct: ["snapshotDate"], select: { snapshotDate: true }, orderBy: { snapshotDate: "asc" } }),
    prisma.receivableAgeingAsAt.findMany({ where: { bucket: AS_AT_CHEQUES }, distinct: ["snapshotDate"], select: { snapshotDate: true }, orderBy: { snapshotDate: "asc" } }),
  ]);
  const day = (row: { snapshotDate: Date }) => row.snapshotDate.toISOString().slice(0, 10);
  return NextResponse.json({ snapshotDates: rows.map(day), chequeDates: chequeRows.map(day) });
}

/** Replaces one month end's snapshot: { snapshotDate: "2026-10-31", rows: [{ customerCode, bucket, amount }] }.
 *  With `mode: "cheques"` only the post-dated cheques (bucket 14) are replaced, for a snapshot that already exists, and every
 *  row must be a cheque row. */
export async function POST(req: NextRequest) {
  if (!validApiKey(req)) return NextResponse.json({ error: "Invalid receivables sync credential." }, { status: 401 });

  const body: unknown = await req.json().catch(() => null);
  const payload = body as { snapshotDate?: unknown; rows?: unknown; mode?: unknown } | null;
  const day = payload?.snapshotDate;
  if (!payload || typeof day !== "string" || !DAY.test(day) || Number.isNaN(Date.parse(day)) || !Array.isArray(payload.rows) || !payload.rows.every(validRow)) {
    return NextResponse.json({ error: "Invalid as-at ageing payload." }, { status: 400 });
  }
  const chequesOnly = payload.mode === "cheques";
  if (payload.mode !== undefined && !chequesOnly) return NextResponse.json({ error: "Unknown as-at ageing mode." }, { status: 400 });
  if (chequesOnly && !(payload.rows as Row[]).every((row) => row.bucket === AS_AT_CHEQUES)) {
    return NextResponse.json({ error: "A cheques-only update may only hold cheque rows." }, { status: 400 });
  }

  const snapshotDate = new Date(`${day}T00:00:00.000Z`);
  // One row per customer and bucket, whatever the sender repeats.
  const merged = new Map<string, Row>();
  for (const row of payload.rows as Row[]) {
    const key = `${row.customerCode}|${row.bucket}`;
    const existing = merged.get(key);
    if (existing) existing.amount += row.amount;
    else merged.set(key, { customerCode: row.customerCode, bucket: row.bucket, amount: row.amount });
  }
  const rows = Array.from(merged.values());

  try {
    if (chequesOnly && (await prisma.receivableAgeingAsAt.count({ where: { snapshotDate, bucket: { not: AS_AT_CHEQUES } } })) === 0) {
      return NextResponse.json({ error: "That month end has no snapshot to add cheques to." }, { status: 409 });
    }
    await prisma.$transaction(
      async (tx) => {
        await tx.receivableAgeingAsAt.deleteMany({ where: chequesOnly ? { snapshotDate, bucket: AS_AT_CHEQUES } : { snapshotDate } });
        for (let i = 0; i < rows.length; i += CHUNK) {
          await tx.receivableAgeingAsAt.createMany({ data: rows.slice(i, i + CHUNK).map((row) => ({ snapshotDate, ...row })) });
        }
      },
      { timeout: 120_000, maxWait: 30_000 }
    );
    return NextResponse.json({ snapshotDate: day, rowCount: rows.length });
  } catch (error) {
    console.error("Failed to save the as-at ageing snapshot", error);
    return NextResponse.json({ error: "Failed to save the as-at ageing snapshot." }, { status: 500 });
  }
}
