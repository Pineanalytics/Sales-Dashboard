// Database read for Unallocated Payments & Open Invoices (lib/openItems.ts has the rules). Server only.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { OPEN_INVOICE_TYPE, PAYMENT_TYPE, toOpenItemLine, type OpenItemLine } from "@/lib/openItems";

const day = (v: Date) => v.toISOString().slice(0, 10);

/** Every open A/R invoice and unallocated incoming payment in the receivables sync's open ledger, all dates, with the customer's name
 *  and Global Ageing principal; and when that ledger was last synced. */
export async function loadOpenItems(today: string): Promise<{ asOf: string | null; lines: OpenItemLine[] }> {
  const [rows, synced] = await Promise.all([
    prisma.$queryRaw<{ customerCode: string; customerName: string | null; principal: string | null; documentRef: string | null; transactionType: number; postingDate: Date; dueDate: Date; openBalance: number; paymentReference: string | null; paymentMeans: string | null; chequeNumbers: string | null; paymentRemarks: string | null }[]>(Prisma.sql`
      SELECT o."customerCode", c."customerName", c.principal, o."documentRef", o."transactionType", o."postingDate", o."dueDate", o."openBalance",
        o."paymentReference", o."paymentMeans", o."chequeNumbers", o."paymentRemarks"
      FROM "ReceivableOpenItem" o
      LEFT JOIN "CustomerCreditProfile" c ON c."customerCode" = o."customerCode"
      WHERE (o."transactionType" = ${OPEN_INVOICE_TYPE} AND o."openBalance" > 0.005)
         OR (o."transactionType" = ${PAYMENT_TYPE} AND o."openBalance" < -0.005)
      ORDER BY o."postingDate", o."customerCode"
    `),
    prisma.receivableOpenItem.aggregate({ _max: { updatedAt: true } }),
  ]);
  const lines = rows
    .map((r) =>
      toOpenItemLine(
        {
          customerCode: r.customerCode,
          customerName: r.customerName,
          principal: r.principal,
          documentRef: r.documentRef,
          transactionType: Number(r.transactionType),
          postingDate: day(r.postingDate),
          dueDate: day(r.dueDate),
          openBalance: Number(r.openBalance),
          paymentReference: r.paymentReference,
          paymentMeans: r.paymentMeans,
          chequeNumbers: r.chequeNumbers,
          paymentRemarks: r.paymentRemarks,
        },
        today
      )
    )
    .filter((l): l is OpenItemLine => l !== null);
  return { asOf: synced._max.updatedAt?.toISOString() ?? null, lines };
}
