// The Customer Performance feed: one Power Query script that joins the SFA customer name to the SAP account and carries actual SAP sales by
// date, with who the customer is, where they are, who sells to them, what they buy and on what terms. Client-safe.
import type { DataFeedDefinition } from "@/lib/dataFeedScript";

export const GROUP_BY = ["Day", "Week", "Month", "Quarter", "Year", "Total"] as const;
export type GroupBy = (typeof GROUP_BY)[number];
export const DETAIL = ["Product", "Principal", "Customer"] as const;
export type Detail = (typeof DETAIL)[number];

/** Whose sales: Primary = direct sales by Pinefrost's own reps, Secondary = the distributor teams' reps. */
export const SALES_ROLE = ["Primary", "Secondary", "All"] as const;
export type RoleFilter = (typeof SALES_ROLE)[number];

export const CUSTOMER_PERIODS = [
  { value: "month", label: "This month" },
  { value: "lastmonth", label: "Last month" },
  { value: "last30", label: "Last 30 days" },
  { value: "last3", label: "Last 3 months (this month and the 2 before)" },
  { value: "last6", label: "Last 6 months (this month and the 5 before)" },
  { value: "ytd", label: "Year to date" },
];

type ColumnType = "text" | "number" | "date";
/** Every column in order. The last field is true for a column the feed serves but the script does not ask for at first. */
const COLUMNS: [name: string, type: ColumnType, extra?: true][] = [
  // When
  ["Date", "date"], ["Period", "text"], ["Year", "number", true], ["Quarter", "text", true], ["Month", "text"],
  // Who, once SFA and SAP are joined
  ["Customer ID", "text"], ["Customer", "text"], ["Customer Group ID", "text"], ["Customer Group", "text"], ["Shops In Group", "number"], ["Grouped By", "text", true],
  // As each system knows them
  ["SAP Customer Code", "text"], ["SAP Customer Name", "text"], ["SAP Account Type", "text"],
  ["SFA System", "text"], ["SFA Customer Code", "text"], ["SFA Customer Name", "text"], ["Matched By", "text"], ["Name Check", "text"],
  // What kind of customer
  ["Channel", "text"], ["Customer Type", "text"], ["SFA Channel", "text"], ["SFA Customer Type", "text"],
  // Where, and how to reach them
  ["Region", "text"], ["Territory", "text"], ["Location", "text"], ["Route", "text"], ["Visit Days", "text", true],
  ["Latitude", "number"], ["Longitude", "number"], ["Map Link", "text", true], ["Contact Name", "text"], ["Contact Phone", "text"],
  // Who sells what
  ["Sales Rep (SAP)", "text"], ["Sales Role", "text"], ["SFA Rep", "text"], ["Team Leader", "text"], ["Principal", "text"], ["Item Code", "text"], ["Item Name", "text"], ["Product Class", "text"],
  // Actual sales
  ["Quantity (Pieces)", "number"], ["Cases", "number"], ["Invoiced Value", "number"], ["Credit Notes", "number"], ["Sales Value", "number"], ["Invoices", "number"],
  // Credit
  ["Invoice Term", "text"], ["Cash or Credit", "text"], ["Account Terms", "text"], ["Credit Limit", "number"], ["Account Balance", "number"], ["Overdue Balance", "number"], ["Credit Available", "number"],
  // The customer over the whole range asked for
  ["Customer Sales In Range", "number"], ["Customer Rank", "number"], ["Sales Class", "text"], ["Invoices In Range", "number"], ["Buying Days In Range", "number"],
  ["First Purchase", "date"], ["Last Purchase", "date"], ["Days Since Last Purchase", "number"], ["Customer Status", "text"],
];
const named = (type: ColumnType) => COLUMNS.filter((column) => column[1] === type).map((column) => column[0]);

export const CUSTOMER_COLUMNS = COLUMNS.map((column) => column[0]);

export const CUSTOMER_PERFORMANCE_FEED: DataFeedDefinition = {
  id: "customer-performance",
  label: "Customer Performance",
  description:
    "Direct sales (Primary sales reps) by customer: every customer once, with the SFA customer name joined to its SAP account, and actual SAP sales by date, rep and product in value and volume. Carries customer type, location, contact, coordinates, credit terms and limit, and the customer's rank, class and last purchase. The script's GroupBy line turns days into weeks, months, quarters or years, and Detail chooses product, principal or customer lines. SAP sales are read each night, so today's sales show tomorrow.",
  defaultColumns: COLUMNS.filter((column) => !column[2]).map((column) => column[0]),
  defaultRenames: {},
  numberColumns: named("number"),
  dateColumns: named("date"),
  defaultPeriod: "month",
  periods: CUSTOMER_PERIODS,
  servedColumns: CUSTOMER_COLUMNS,
  settings: [
    { name: "FromDate", param: "from", type: "date", note: "Your own dates, e.g. #date(2026, 10, 1). They replace Period; null = use Period. Sales start on 1 January 2026." },
    { name: "ToDate", param: "to", type: "date", note: "Last day to include; null = today." },
    { name: "SalesRole", param: "role", type: "text", value: "Primary", note: "Whose sales: \"Primary\" = direct sales by Primary sales reps, \"Secondary\" = Secondary sales reps, \"All\" = both. Rank, class and purchase dates follow it." },
    { name: "GroupBy", param: "groupby", type: "text", value: "Day", note: `One line per: ${GROUP_BY.map((value) => `"${value}"`).join(", ")}. "Total" = the whole range on one line.` },
    { name: "Detail", param: "detail", type: "text", value: "Product", note: `How far down: ${DETAIL.map((value) => `"${value}"`).join(", ")}. "Customer" = one line per customer, with their principals and reps listed.` },
  ],
  scriptNotes: [
    "Size: Day and Product give about 110,000 rows a month, and an Excel sheet holds 1,048,576. For a long range use GroupBy = \"Month\" or Detail = \"Principal\", or load to the Data Model.",
    "Sales Role is the SAP salesperson's role on the dashboard's roster. Admin Nairobi and Isabellah Nderitu always count as Primary (direct sales), and so does a salesperson not on the roster.",
    "Values are KES excluding VAT, invoices less credit notes, as SAP invoiced them.",
    "Customer = one shop, whichever systems and SAP accounts it buys through. Customer Group = one owner: the shops billed to one SAP account, or sharing a phone number and name.",
    "Name Check = \"Different name\" marks an SFA customer invoiced on another customer's SAP account: worth correcting at the source.",
    "\"Customer not recorded\" = sales on a cash, van or counter account with no SFA customer name in SAP (mostly EABL vans before October 2026).",
    "Do not add up: Invoices across products, credit columns (one figure per SAP account) and the In Range columns (one figure per customer).",
    "Sales Class: A = the customers making the first 80% of sales, B = the next 15%, C = the rest. Customer Status: Active = bought in the last 90 days, Lapsed = 91 to 179, Lost = 180 or more.",
  ],
};
