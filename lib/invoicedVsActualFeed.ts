// The Sales vs Actual Summary feed: the table of Order vs Delivery > Invoiced vs actual sales for a workbook, a line per month and principal
// or per month. The definition is client-safe; loadSalesVsActual in lib/invoicedVsActualLoad.ts builds the rows.
import type { DataFeedDefinition } from "@/lib/dataFeedScript";
import { REP_FEED_PERIODS } from "@/lib/repReport/feedDefinitions";

export const SALES_VS_ACTUAL_DETAIL = ["Principal", "Month"] as const;
export type SalesVsActualDetail = (typeof SALES_VS_ACTUAL_DETAIL)[number];

const NUMBERS = [
  "Order Value", "Invoiced incl VAT", "VAT", "Invoiced Net", "Credit Notes", "Other Adjustments", "Actual Sales",
  "Actual % of Invoiced incl VAT", "Actual % of Invoiced Net", "Credit Notes % of Invoiced Net",
];
export const SALES_VS_ACTUAL_COLUMNS = ["Month", "Month Start", "Principal", "Principal Brand", ...NUMBERS, "Status"];

export const SALES_VS_ACTUAL_FEED: DataFeedDefinition = {
  id: "sales-vs-actual",
  label: "Sales vs Actual Summary",
  description:
    "What SAP invoiced against the sales actually counted, one line per month and principal: order value, invoiced with and without VAT, credit notes, other adjustments and actual sales, as on Order vs Delivery > Invoiced vs actual sales. Refreshed every 30 minutes.",
  defaultColumns: SALES_VS_ACTUAL_COLUMNS,
  defaultRenames: {},
  numberColumns: NUMBERS,
  dateColumns: ["Month Start"],
  defaultPeriod: "ytd",
  periods: REP_FEED_PERIODS,
  servedColumns: SALES_VS_ACTUAL_COLUMNS,
  settings: [
    { name: "Detail", label: "One line per", param: "detail", type: "text", value: "Principal", options: SALES_VS_ACTUAL_DETAIL, note: "Principal gives a line per month and principal. Month adds the principals together." },
  ],
  notes: [
    "Actual Sales = Invoiced Net + Other Adjustments + Credit Notes, excluding VAT. It is the sales figure of the Executive dashboard.",
    "There is no total line, so a PivotTable adds up correctly. The % columns do not add up: use the Month lines for a month's own %.",
    "Status says when a month's invoiced amounts have not been read from SAP yet: only its credit notes and actual sales are filled.",
    "Order Value is empty where no invoice came from a sales order.",
  ],
};
