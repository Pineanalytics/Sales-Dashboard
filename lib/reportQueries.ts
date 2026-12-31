// How Admin > Report Queries lists the reports a workbook can pull (lib/dataFeedScript.ts): by subject, under short names. Client-safe.
import { type DataFeedDefinition, PRODUCT_SUPPLIER_COLUMNS } from "./dataFeedScript";

export const REPORT_GROUPS: { title: string; reports: { id: string; name: string }[] }[] = [
  {
    title: "Sales & customers",
    reports: [
      { id: "customer-performance", name: "Customer Performance" },
      { id: "sales-vs-actual", name: "Sales vs Actual Summary" },
      { id: "mars-sales", name: "Mars Sales" },
    ],
  },
  {
    title: "SAP vs SFA",
    reports: [
      { id: "sap-sfa-pack", name: "Whole report" },
      { id: "sap-sfa-combined", name: "Combined" },
      { id: "sap-sfa-sales", name: "Sales vs Target" },
      { id: "sap-sfa-coverage", name: "Coverage & Productivity" },
      { id: "sap-sfa-coverage-reps", name: "Coverage by Rep" },
      { id: "sap-sfa-compare", name: "Comparison" },
      { id: "sap-sfa-daily", name: "Daily Sales" },
      { id: "sap-sfa-classes", name: "Customer Classes" },
      { id: "sap-sfa-focus", name: "Focus Products" },
    ],
  },
  {
    title: "Principal performance",
    reports: [
      { id: "principal-pack", name: "Whole report" },
      { id: "principal-summary", name: "Summary" },
      { id: "principal-monthly", name: "Monthly Sales vs Target" },
      { id: "principal-daily", name: "Daily Performance" },
      { id: "principal-outlets", name: "Outlet Sales" },
      { id: "principal-skus", name: "SKU Performance & Stock" },
      { id: "principal-debt", name: "Debt (Global Ageing)" },
    ],
  },
  {
    title: "Reps & coverage",
    reports: [
      { id: "coverage-monthly", name: "Coverage & Productivity, monthly" },
      { id: "rep-universe", name: "Rep Outlet Universe" },
      { id: "rep-calls", name: "Rep Call Activity" },
      { id: "rep-days", name: "Rep Daily Activity" },
      { id: "eabl-timestamps", name: "EABL DMS Timestamps" },
    ],
  },
  {
    title: "Master data",
    reports: [
      { id: "outlet-master", name: "Outlet Master" },
      { id: "product-master", name: "Product Master" },
      { id: "unilever-products", name: "Unilever Product List" },
    ],
  },
];

export const reportName = (id: string): string | null => REPORT_GROUPS.flatMap((group) => group.reports).find((report) => report.id === id)?.name ?? null;

/** Every column a script can ask this report for: the usual ones first, in their usual order, then the optional ones. */
export function availableColumns(feed: DataFeedDefinition, extra: string[] = []): string[] {
  return [...new Set([...feed.defaultColumns, ...(feed.servedColumns ?? []), ...extra, ...(feed.prefixSuppliers ? PRODUCT_SUPPLIER_COLUMNS : [])])];
}
