import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { periodsOfDays, readReplacementPeriods } from "@/lib/salesReplacement";
import { alignClosedMonths, replaceableMonths, replaceDays, replaceMonths } from "@/lib/salesTables";

export const runtime = "nodejs";

const CHUNK_SIZE = 500;

interface MonthlyRepSalesUploadRow {
  year: string;
  month: string;
  monthIndex: number;
  location: string;
  principal: string;
  sapName: string;
  employeeCode: string | null;
  employeeName: string | null;
  cases: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
}

interface DailyRepSalesUploadRow {
  date: string;
  location: string;
  principal: string;
  sapName: string;
  employeeCode: string | null;
  employeeName: string | null;
  cases: number;
  revenue: number;
  cogs: number;
  grossProfit: number;
}

function hasValidApiKey(req: NextRequest): boolean {
  const expected = process.env.UPLOAD_API_KEY;
  if (!expected) return false;
  const provided = req.headers.get("x-upload-api-key");
  if (!provided) return false;
  const expectedBuf = Buffer.from(expected);
  const providedBuf = Buffer.from(provided);
  return expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isMonthlyRow(value: unknown): value is MonthlyRepSalesUploadRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    isText(row.year) && isText(row.month) && Number.isInteger(row.monthIndex) && isText(row.location) && isText(row.principal) && isText(row.sapName) &&
    isNullableText(row.employeeCode) && isNullableText(row.employeeName) && isNumber(row.cases) && isNumber(row.revenue) && isNumber(row.cogs) && isNumber(row.grossProfit)
  );
}

function isDailyRow(value: unknown): value is DailyRepSalesUploadRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    isText(row.date) && isText(row.location) && isText(row.principal) && isText(row.sapName) && isNullableText(row.employeeCode) && isNullableText(row.employeeName) &&
    isNumber(row.cases) && isNumber(row.revenue) && isNumber(row.cogs) && isNumber(row.grossProfit)
  );
}

function invalidMonthlyFields(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return ["row"];
  const row = value as Record<string, unknown>;
  return [
    !isText(row.year) && "year",
    !isText(row.month) && "month",
    !Number.isInteger(row.monthIndex) && "monthIndex",
    !isText(row.location) && "location",
    !isText(row.principal) && "principal",
    !isText(row.sapName) && "sapName",
    !isNullableText(row.employeeCode) && "employeeCode",
    !isNullableText(row.employeeName) && "employeeName",
    !isNumber(row.cases) && "cases",
    !isNumber(row.revenue) && "revenue",
    !isNumber(row.cogs) && "cogs",
    !isNumber(row.grossProfit) && "grossProfit",
  ].filter(Boolean) as string[];
}

function invalidDailyFields(value: unknown): string[] {
  if (typeof value !== "object" || value === null) return ["row"];
  const row = value as Record<string, unknown>;
  return [
    !isText(row.date) && "date",
    !isText(row.location) && "location",
    !isText(row.principal) && "principal",
    !isText(row.sapName) && "sapName",
    !isNullableText(row.employeeCode) && "employeeCode",
    !isNullableText(row.employeeName) && "employeeName",
    !isNumber(row.cases) && "cases",
    !isNumber(row.revenue) && "revenue",
    !isNumber(row.cogs) && "cogs",
    !isNumber(row.grossProfit) && "grossProfit",
  ].filter(Boolean) as string[];
}

async function upsertMonthlyChunk(db: Prisma.TransactionClient, rows: MonthlyRepSalesUploadRow[]) {
  const values = rows.map(
    (row) =>
      Prisma.sql`(${randomUUID()}, ${row.year}, ${row.month}, ${row.monthIndex}, ${row.location}, ${row.principal}, ${row.sapName}, ${row.employeeCode}, ${row.employeeName}, ${row.cases}, ${row.revenue}, ${row.cogs}, ${row.grossProfit}, now(), now())`
  );
  await db.$executeRaw`
    INSERT INTO "SalesRepActual" (id, year, month, "monthIndex", location, principal, "sapName", "employeeCode", "employeeName", cases, revenue, cogs, "grossProfit", "createdAt", "updatedAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT (year, month, principal, "sapName")
    DO UPDATE SET
      "monthIndex" = EXCLUDED."monthIndex",
      location = EXCLUDED.location,
      "employeeCode" = EXCLUDED."employeeCode",
      "employeeName" = EXCLUDED."employeeName",
      cases = EXCLUDED.cases,
      revenue = EXCLUDED.revenue,
      cogs = EXCLUDED.cogs,
      "grossProfit" = EXCLUDED."grossProfit",
      "updatedAt" = now()
  `;
}

async function upsertDailyChunk(db: Prisma.TransactionClient, rows: DailyRepSalesUploadRow[]) {
  const values = rows.map(
    (row) =>
      Prisma.sql`(${randomUUID()}, ${row.date}::date, ${row.location}, ${row.principal}, ${row.sapName}, ${row.employeeCode}, ${row.employeeName}, ${row.cases}, ${row.revenue}, ${row.cogs}, ${row.grossProfit}, now(), now())`
  );
  await db.$executeRaw`
    INSERT INTO "DailySalesRepActual" (id, date, location, principal, "sapName", "employeeCode", "employeeName", cases, revenue, cogs, "grossProfit", "createdAt", "updatedAt")
    VALUES ${Prisma.join(values)}
    ON CONFLICT (date, principal, "sapName")
    DO UPDATE SET
      location = EXCLUDED.location,
      "employeeCode" = EXCLUDED."employeeCode",
      "employeeName" = EXCLUDED."employeeName",
      cases = EXCLUDED.cases,
      revenue = EXCLUDED.revenue,
      cogs = EXCLUDED.cogs,
      "grossProfit" = EXCLUDED."grossProfit",
      "updatedAt" = now()
  `;
}

export async function POST(req: NextRequest) {
  if (!hasValidApiKey(req)) return NextResponse.json({ error: "Invalid or missing x-upload-api-key." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected JSON with "monthlyRows" and "dailyRows" arrays.' }, { status: 400 });
  }

  const monthlyRows = (body as { monthlyRows?: unknown })?.monthlyRows;
  const dailyRows = (body as { dailyRows?: unknown })?.dailyRows;
  if (!Array.isArray(monthlyRows) || !Array.isArray(dailyRows)) {
    return NextResponse.json({ error: 'Expected JSON with "monthlyRows" and "dailyRows" arrays.' }, { status: 400 });
  }
  const invalidMonthly = monthlyRows.findIndex((row) => !isMonthlyRow(row));
  const invalidDaily = dailyRows.findIndex((row) => !isDailyRow(row));
  if (invalidMonthly >= 0 || invalidDaily >= 0) {
    return NextResponse.json({
      error: "One or more rep-level SAP sales rows are invalid.",
      invalidMonthly: invalidMonthly >= 0 ? { index: invalidMonthly, fields: invalidMonthlyFields(monthlyRows[invalidMonthly]) } : null,
      invalidDaily: invalidDaily >= 0 ? { index: invalidDaily, fields: invalidDailyFields(dailyRows[invalidDaily]) } : null,
    }, { status: 400 });
  }

  const replacePeriods = readReplacementPeriods((body as { replacePeriods?: unknown })?.replacePeriods);
  if (!replacePeriods) return NextResponse.json({ error: "Replacement periods must contain a valid year and monthIndex." }, { status: 400 });

  try {
    // A rep renamed or moved in SAP comes back under the new name, so the month's rows are replaced, not only added to.
    const removed = await prisma.$transaction(async (tx) => {
      for (let index = 0; index < monthlyRows.length; index += CHUNK_SIZE) await upsertMonthlyChunk(tx, monthlyRows.slice(index, index + CHUNK_SIZE));
      for (let index = 0; index < dailyRows.length; index += CHUNK_SIZE) await upsertDailyChunk(tx, dailyRows.slice(index, index + CHUNK_SIZE));
      const months = await replaceMonths(tx, "SalesRepActual", replaceableMonths(replacePeriods, monthlyRows));
      const days = await replaceDays(tx, "DailySalesRepActual", replaceableMonths(replacePeriods, periodsOfDays(dailyRows)));
      await alignClosedMonths(tx, replacePeriods, ["SalesRepActual", "DailySalesRepActual"]);
      return months + days;
    }, { timeout: 120_000 });
    const unmatchedMonthlyRows = (monthlyRows as MonthlyRepSalesUploadRow[]).filter((row) => !row.employeeCode).length;
    return NextResponse.json({ monthlyRows: monthlyRows.length, dailyRows: dailyRows.length, unmatchedMonthlyRows, removed }, { status: 200 });
  } catch (err) {
    console.error("Failed to upsert rep-level SAP sales rows", err);
    return NextResponse.json({ error: "Failed to save rep-level SAP sales data." }, { status: 500 });
  }
}
