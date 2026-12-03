import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { AS_AT_MISSING_MESSAGE, asAtSnapshotMissing, describeFilters, getGlobalAgeingReport, parseGlobalAgeingFilters, type GlobalAgeingBuckets, type GlobalAgeingRow } from "@/lib/globalAgeing";
import { extractToXlsxBuffer } from "@/lib/extractWorkbook";
import type { ExtractSheet } from "@/lib/brandCustomerExtract";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function bucketCells(buckets: GlobalAgeingBuckets): number[] {
  return [buckets.future, buckets.currentMonth, ...buckets.monthsAgo, buckets.over12];
}

function monthColumns(currentMonthLabel: string, monthLabels: string[]): string[] {
  return ["Future", currentMonthLabel, ...monthLabels, "Over 12 Months Ago"];
}

// `hideCheques`: a month-end snapshot saved before cheques were stored has none, so its Total Debts and PDQ Cheques are left blank.
function rowCells(label: string, row: GlobalAgeingRow, hideCheques: boolean): (string | number)[] {
  return [label, hideCheques ? "" : row.totalDebts, hideCheques ? "" : row.pdqCheques, row.balanceDue, ...bucketCells(row.buckets)];
}

// The Global Ageing Excel report: a cover sheet with the filters, the per-Principal
// pivot, the customer detail (the screen shows the pivot only) and the post-dated cheques held.
// Filters: ?principal=A&principal=B and a period as ?month=2026-09 or ?from=&to= (yyyy-MM-dd).
export async function GET(request: NextRequest) {
  const session = await auth();
  const canView = session?.user && (session.user.role === "ADMIN" || (session.user.allowedPages ?? []).includes("receivables"));
  if (!canView) return NextResponse.json({ error: "You do not have access to Receivables." }, { status: 403 });

  const { filters, error } = parseGlobalAgeingFilters(request.nextUrl.searchParams);
  if (error) return NextResponse.json({ error }, { status: 400 });

  const report = await getGlobalAgeingReport(filters);
  if (!report) return NextResponse.json({ error: "Receivables have not synced yet." }, { status: 404 });
  if (asAtSnapshotMissing(report, filters)) return NextResponse.json({ error: AS_AT_MISSING_MESSAGE }, { status: 404 });

  const described = describeFilters(filters);
  const asAt = !!filters.asAt;
  const hideCheques = asAt && !report.asAtChequesStored;
  const monthCols = monthColumns(report.currentMonthLabel, report.monthLabels);
  const baseColumns = ["Total Debts", "PDQ Cheques", "Balance Due", ...monthCols];

  const coverSheet: ExtractSheet = {
    name: "Summary",
    columns: ["Item", "Value"],
    rows: [
      ["Report", "Global Ageing"],
      [asAt ? "As at (month end)" : "As of (latest SAP receivables sync)", report.asOf.slice(0, 10)],
      ["Principals", described.principals],
      ["Period", described.period],
      [
        asAt ? "Basis" : "Period applies to",
        asAt
          ? "The debt as it stood at that month end, rebuilt from SAP's payment reconciliation history, in invoice-month buckets relative to that date, with the post-dated cheques held then (received by that date, due after it, not yet deposited). Customers sit under their principal as of today. The cheques are totalled per customer, so there is no cheque list."
          : "Open items by tax (document) date, still open today; post-dated cheques by cheque due date. Month columns stay relative to the as-of date.",
      ],
      ["Customers with a balance or cheque", report.byCustomer.length],
      ...(asAt ? [] : [["Post-dated cheques held", report.cheques.length]]),
      ...(hideCheques
        ? [["Balance Due", report.grandTotal.balanceDue], ["Total Debts and PDQ Cheques", "Not available yet: the cheques for this month end have not been added."]]
        : [
            ["Total Debts", report.grandTotal.totalDebts],
            ["PDQ Cheques", report.grandTotal.pdqCheques],
            ["Balance Due", report.grandTotal.balanceDue],
            ["Total Debts is", "Balance Due (SAP receivables ledger) plus PDQ Cheques (post-dated cheques held, not yet deposited)."],
          ]),
    ],
  };

  const principalSheet: ExtractSheet = {
    name: "Ageing by Principal",
    columns: ["Principal", ...baseColumns],
    rows: [...report.byPrincipal.map((row) => rowCells(row.principal, row, hideCheques)), rowCells("Grand Total", report.grandTotal, hideCheques)],
  };

  const customerSheet: ExtractSheet = {
    name: "Customer Detail",
    columns: ["BP Code", "Principal", "Principal Source", "BP Name", "Employee Code (SAP)", "Employee Name (SAP)", "SAP Rep Status", ...baseColumns],
    rows: report.byCustomer.map((row) => [row.customerCode, row.principal, row.principalSource, row.customerName, row.rep.employeeCode, row.rep.employeeName, row.rep.sapStatus, hideCheques ? "" : row.totalDebts, hideCheques ? "" : row.pdqCheques, row.balanceDue, ...bucketCells(row.buckets)]),
  };

  const chequeSheet: ExtractSheet = {
    name: "PDQ Cheques",
    columns: ["BP Code", "Principal", "BP Name", "Employee Code (SAP)", "Employee Name (SAP)", "SAP Rep Status", "Payment No", "Cheque No", "Bank", "Due Date", "Amount"],
    rows: report.cheques.map((row) => [row.customerCode, row.principal, row.customerName, row.rep.employeeCode, row.rep.employeeName, row.rep.sapStatus, row.paymentNo, row.chequeNumber ?? "", row.bankCode ?? "", row.dueDate, row.amount]),
  };

  // An as-at report keeps its cheques per customer, not one by one, so it has no cheque sheet.
  const buffer = extractToXlsxBuffer(asAt ? [coverSheet, principalSheet, customerSheet] : [coverSheet, principalSheet, customerSheet, chequeSheet]);
  const asOfSlug = report.asOf.slice(0, 10);
  const filename = `global-ageing-${asOfSlug}${described.slug ? `-${described.slug}` : ""}.xlsx`;
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
