// The SAP vs SFA report as SharePoint feeds: one table per part of the report and a pack that gives them all on one key. Client-safe.
import type { Column } from "@/lib/excelTables";
import type { DataFeedDefinition } from "@/lib/dataFeedScript";
import { classColumns, columnContext, combinedColumns, compareColumns, coverageColumns, dailyColumns, focusColumns, salesColumns } from "./columns";

export const REP_FEED_PERIODS = [
  { value: "month", label: "This month" },
  { value: "lastmonth", label: "Last month" },
  { value: "last3", label: "Last 3 months (this month and the 2 before)" },
  { value: "last6", label: "Last 6 months (this month and the 5 before)" },
  { value: "ytd", label: "Year to date (each month from January)" },
  { value: "last12", label: "Last 12 months (this month and the 11 before)" },
];

const NOTES = [
  "Percentages are in percent units: 52.6 means 52.6%. Values are KES excluding VAT.",
  "To join a targets workbook, match UserID, Principal and the month, or build its Merge Key: UserID|Principal|yyyy-mm, e.g. 334|Suntory-Nairobi|2026-12.",
  "Afripop is under Bidco here (Bidco-Nairobi, Bidco-Nyeri): rename it in the targets workbook's query before joining.",
  "Target Measured On = SFA marks reps selling a distributor's stock: leave those rows out when setting target totals against SAP sales.",
  "The target columns come from the dashboard's Sales team targets (Admin). A daily target is the month's divided by its working days, Monday to Saturday less public holidays.",
];

const none = columnContext({ months: [], sales: [], dailyVisits: [] });

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- only the headers and formats are read here, whatever the row
function feed(id: string, label: string, description: string, columns: Column<any>[]): DataFeedDefinition {
  const headers = columns.map((column) => column.header);
  const isDate = (column: { fmt?: string }) => column.fmt === "date" || column.fmt === "month";
  return {
    id,
    label,
    description,
    defaultColumns: headers,
    defaultRenames: {},
    numberColumns: columns.filter((column) => column.fmt && column.fmt !== "text" && !isDate(column)).map((column) => column.header),
    dateColumns: columns.filter(isDate).map((column) => column.header),
    defaultPeriod: "month",
    periods: REP_FEED_PERIODS,
    servedColumns: headers,
    scriptNotes: NOTES,
  };
}

export const REP_COMBINED_FEED = feed(
  "sap-sfa-combined",
  "SAP vs SFA: Combined",
  "The three reports on one line per month, principal and sales rep: target, SAP actual sales, SFA sales, coverage, productive outlets, strike rate, LPPC and drop size.",
  combinedColumns(),
);
export const REP_SALES_FEED = feed(
  "sap-sfa-sales",
  "SAP vs SFA: Sales vs Target",
  "Actual sales in SAP (invoices less credit notes) against each rep's monthly target in cases and value, with the daily target, what each remaining day must bring, the projected month end and the pace.",
  salesColumns(none),
);
export const REP_COVERAGE_FEED = feed(
  "sap-sfa-coverage",
  "SAP vs SFA: Coverage & Productivity",
  "One line per month, principal and SFA rep from the reps' own systems: outlets called on, outlets that bought, strike rate, LPPC and drop size against target. Coverage counts different outlets, for everything the rep sells.",
  coverageColumns(),
);
export const REP_COMPARE_FEED = feed(
  "sap-sfa-compare",
  "SAP vs SFA: Comparison",
  "SFA sales (orders and van sales) beside SAP actual sales per month, principal and rep, with the difference, credit notes and the orders not in SAP. Vans are compared as a whole. Indirect sales are shown and not compared.",
  compareColumns(),
);
export const REP_DAILY_FEED = feed(
  "sap-sfa-daily",
  "SAP vs SFA: Daily Sales",
  "One line per day, principal and sales rep: the daily target, SAP actual sales, SFA sales, buying calls and lines. Calls Made is the rep's whole day, so do not add it up across principals.",
  dailyColumns(none),
);
export const REP_CLASS_FEED = feed(
  "sap-sfa-classes",
  "SAP vs SFA: Customer Classes",
  "The outlets that bought per month, principal and SFA rep, by channel, outlet type, region and territory, with cases, value, LPPC and drop size.",
  classColumns(),
);
export const REP_FOCUS_FEED = feed(
  "sap-sfa-focus",
  "SAP vs SFA: Focus Products",
  "PET, Aroma Pouch and the other product lines against their own targets, per month, principal and sales rep.",
  focusColumns(),
);

const TABLES = [REP_COMBINED_FEED, REP_SALES_FEED, REP_COVERAGE_FEED, REP_COMPARE_FEED, REP_DAILY_FEED, REP_CLASS_FEED, REP_FOCUS_FEED];

/** One key for the whole report. */
export const REP_REPORT_PACK: DataFeedDefinition = {
  id: "sap-sfa-pack",
  label: "SAP vs SFA Report (one key: combined + 6 detail tables)",
  description:
    "One key for the whole SAP vs SFA report, by month with a daily table. Creating it gives seven scripts, one per sheet: Combined (everything on one line per rep), Sales vs Target, Coverage & Productivity, Comparison, Daily Sales, Customer Classes and Focus Products. Tick principals to limit it to one or a few. If one table is enough, take SAP vs SFA: Combined on its own.",
  defaultColumns: [],
  defaultRenames: {},
  numberColumns: [],
  defaultPeriod: "month",
  periods: REP_FEED_PERIODS,
  bundle: TABLES.map((table) => table.id),
};

export const REP_REPORT_FEEDS: DataFeedDefinition[] = [REP_REPORT_PACK, ...TABLES];
