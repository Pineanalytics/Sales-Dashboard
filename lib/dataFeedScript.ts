// The read-only data feeds an outside workbook can pull (see app/api/feeds/[feed]/route.ts), and the Power Query script that pulls one.
// Pure and client-safe: no keys are made or checked here (lib/dataFeeds.ts does that on the server).

import { MAX_SINCE_DAYS } from "./feedSince";
import { CUSTOMER_PERFORMANCE_FEED } from "@/lib/customerPerformance/definition";
import { REP_REPORT_FEEDS } from "./repReport/feedDefinitions";

export interface DataFeedDefinition {
  id: string;
  label: string;
  description: string;
  /** The columns the feed can serve, in their default order. */
  defaultColumns: string[];
  /** Workbook column names that differ from the feed's (feed name -> workbook name). */
  defaultRenames: Record<string, string>;
  /** Columns the script reads as numbers; every other column stays text. */
  numberColumns: string[];
  /** Columns the script reads as dates (served as yyyy-mm-dd). */
  dateColumns?: string[];
  /** Columns the script reads as times of day (served as hh:mm:ss). */
  timeColumns?: string[];
  /** The feed's default period; "" for a feed with no period (a master-data snapshot). */
  defaultPeriod: string;
  /** A pack: one key for several feeds (these ids). A pack is not fetched itself; its key works on each of its feeds, and creating it
   *  gives one script per feed. */
  bundle?: string[];
  /** False for a feed of a single principal (EABL, Unilever): its script has no Principals step. Every other feed can be limited to some
   *  principal brands, by the key and by the script (lib/feedPrincipals.ts). */
  principalFilter?: boolean;
  /** For a feed with no period: what one pull returns, shown on Admin > Data & sync instead of a period picker. */
  noPeriodNote?: string;
  /** Empty for a feed with no period. */
  periods: { value: string; label: string }[];
  /** A day-level feed whose script can refresh incrementally: it keeps the rows the workbook already holds and asks only for the days
   *  since its latest `dateColumn` less `repullDays` (?since=, lib/feedSince.ts), re-reading those last days because late documents and
   *  corrections still land on them. */
  incremental?: { dateColumn: string; repullDays: number };
  /** Every column the server can serve, when the list is client-safe (the outlet feed's lives with its extract). */
  servedColumns?: string[];
  /** Product Master only: supplier codes by item-code prefix, written into the script as an editable table. The script works out
   *  Supplier Code / Supplier / Supplier Code Source from SAP's preferred supplier, then this table, then the last goods receipt; those three columns are made in the
   *  workbook, not served. */
  prefixSuppliers?: PrefixSupplier[];
  /** Comment lines added at the top of this feed's script. */
  scriptNotes?: string[];
  /** Minutes Excel waits for the whole download; 10 when not given. */
  timeoutMinutes?: number;
  /** Further lines of the script the user can edit, each sent as its own request parameter. A date is null until one is set, and then not sent. */
  settings?: { name: string; param: string; type: "text" | "date"; value?: string; note: string }[];
}

export interface PrefixSupplier {
  prefix: string;
  supplierCode: string;
  supplier: string;
  /** True when the sheet's supplier replaces SAP's preferred supplier for these items (SAP's differs from the Suplier_Code sheet). */
  overridesSap?: boolean;
}

/** The Outlet Master: the Active Outlets coverage-frequency extract (one row per shop that bought in the period), cut to the columns of the
 *  approved Outlet Master Data workbook shared on SharePoint. */
export const OUTLET_MASTER_FEED: DataFeedDefinition = {
  id: "outlet-master",
  label: "Outlet Master Data",
  description: "Every shop that bought in the period (Active Outlets coverage-frequency extract), one row per shop.",
  defaultColumns: [
    "Source",
    "Outlet ID",
    "Outlet",
    "Shop ID",
    "Systems",
    "Channel",
    "Segment / Type",
    "Region",
    "Territory",
    "Latitude",
    "Longitude",
    "Classification",
    "Absolute Principal",
    "Principals",
    "Team Leader",
  ],
  defaultRenames: { Principals: "Principals Associated", "Team Leader": "Absolute Team Leader" },
  numberColumns: ["Latitude", "Longitude"],
  defaultPeriod: "last6",
  periods: [
    { value: "last6", label: "Last 6 months (rolling)" },
    { value: "year", label: "Year to date" },
  ],
};

/** The columns the script makes itself from SAP's supplier columns and the prefix table (see powerQueryScript). */
export const PRODUCT_SUPPLIER_COLUMNS = ["Supplier Code", "Supplier", "Supplier Code Source"];

/** What the script needs from the server to make the supplier columns, whatever columns were chosen. */
const PRODUCT_SUPPLIER_INPUTS = ["Item Code", "Preferred Supplier Code", "Preferred Supplier", "Last Received Supplier Code", "Last Received Supplier"];

/** Supplier codes by item-code prefix (Suplier_Code.xlsx, Nov 2026), for items SAP gives no preferred supplier for. SUN is listed once for both
 *  Bidco and Suntory (one code, S-0135); the sheet's HCM row says "Unallocated", which is Highchem. */
export const PRODUCT_SUPPLIER_PREFIXES: PrefixSupplier[] = [
  { prefix: "BNT", supplierCode: "S-0222", supplier: "Bennet" },
  { prefix: "BIC", supplierCode: "S-0156", supplier: "Bic" },
  { prefix: "SUN", supplierCode: "S-0135", supplier: "Bidco / Suntory", overridesSap: true },
  { prefix: "DEL", supplierCode: "S-0054", supplier: "Delmonte" },
  { prefix: "DKT", supplierCode: "S-0014", supplier: "DKT" },
  { prefix: "DUREX", supplierCode: "S-0077", supplier: "Durex" },
  { prefix: "KBL", supplierCode: "S-0075", supplier: "EABL" },
  { prefix: "CEY", supplierCode: "S-0176", supplier: "EFL" },
  { prefix: "ELX", supplierCode: "S-0038", supplier: "Elex" },
  { prefix: "EPL", supplierCode: "S-0188", supplier: "Energia" },
  { prefix: "GDJ", supplierCode: "S-0011", supplier: "Godrej", overridesSap: true },
  { prefix: "JMR", supplierCode: "S-0152", supplier: "Jumra" },
  { prefix: "MARS", supplierCode: "S-0124", supplier: "Mars" },
  { prefix: "PIC", supplierCode: "S-0220", supplier: "Milly Fruits" },
  { prefix: "MOV", supplierCode: "S-0092", supplier: "Movit", overridesSap: true },
  { prefix: "NES", supplierCode: "S-0058", supplier: "Nestle" },
  { prefix: "PREM", supplierCode: "S-0080", supplier: "Premier" },
  { prefix: "PROM", supplierCode: "S-0160", supplier: "Promasidor" },
  { prefix: "SIG", supplierCode: "S-0041", supplier: "Signify" },
  { prefix: "TPL", supplierCode: "S-0009", supplier: "Tropikal" },
  { prefix: "KMFY", supplierCode: "S-0171", supplier: "Ukl-Intl." },
  { prefix: "CER", supplierCode: "S-0099", supplier: "Weetabix" },
  { prefix: "HCM", supplierCode: "S-0230", supplier: "Highchem" },
  { prefix: "UKL", supplierCode: "S-0141", supplier: "Unilever" },
  { prefix: "UP", supplierCode: "S-0046", supplier: "Upfield", overridesSap: true },
  // Added from SAP's own receipts and AP invoices (every item of the prefix that SAP has a supplier for came from this one code), Nov 2026.
  { prefix: "TR", supplierCode: "S-0229", supplier: "Trade Roots" },
  { prefix: "WEET", supplierCode: "S-0099", supplier: "Weetabix" },
  { prefix: "MEGA", supplierCode: "S-0079", supplier: "Mega Wholesalers" },
  { prefix: "UDV", supplierCode: "S-0074", supplier: "UDV (Kenya)" },
];

/** Every column the Product Master feed serves (app/api/feeds/[feed]/route.ts builds them from SapItem). */
export const PRODUCT_FEED_COLUMNS = [
  "Item Code",
  "Item Name",
  "Foreign Name",
  "Item Group Code",
  "Item Group",
  "Manufacturer Code",
  "Manufacturer",
  "Principal",
  "Inventory UOM",
  "Sales UOM",
  "Purchase UOM",
  "Units Per Sales Unit",
  "Units Per Purchase Unit",
  "On Hand Qty",
  "Committed Qty",
  "On Order Qty",
  "Average Cost",
  "Last Purchase Price",
  "Preferred Supplier Code",
  "Preferred Supplier",
  "Supplier Product Code",
  "BP Catalog Number",
  "BP Catalog Supplier Code",
  "Last Received Supplier Code",
  "Last Received Supplier",
  "Last Received Date",
  "Active",
  "Frozen",
  "Created Date",
  "Last Updated Date",
  "Selling Price",
  "Selling Currency",
  "Purchase Price",
  "Purchase Currency",
];

/** The Product Master: SAP's item master (the Product_Query extract), refreshed from SAP every 30 minutes, with the dashboard principal
 *  and a supplier code for every item. */
export const PRODUCT_MASTER_FEED: DataFeedDefinition = {
  id: "product-master",
  label: "Product Master",
  description:
    "Every SAP item with its group, manufacturer, units, stock, costs and prices (SAP item master, refreshed every 30 minutes), plus the supplier's item codes in two columns: Supplier Product Code (SAP's SuppCatNum, else the SAP item field each brand uses, skipping values that are SAP's own item codes or zeros) and BP Catalog Number (the supplier's own item number from SAP's Business Partner Catalog Numbers, OSCN, the preferred supplier's first, with BP Catalog Supplier Code saying whose it is); blank where SAP has none, the dashboard principal and a supplier code: SAP's preferred supplier, else the item-code prefix list in the script, else the supplier of its last goods receipt.",
  defaultColumns: [
    "Item Code",
    "Item Name",
    "Foreign Name",
    "Item Group Code",
    "Item Group",
    "Manufacturer Code",
    "Manufacturer",
    "Principal",
    "Supplier Code",
    "Supplier",
    "Supplier Code Source",
    "Supplier Product Code",
  "BP Catalog Number",
  "BP Catalog Supplier Code",
    "Inventory UOM",
    "Sales UOM",
    "Purchase UOM",
    "Units Per Sales Unit",
    "Units Per Purchase Unit",
    "On Hand Qty",
    "Committed Qty",
    "On Order Qty",
    "Average Cost",
    "Last Purchase Price",
    "Active",
    "Frozen",
    "Created Date",
    "Last Updated Date",
    "Selling Price",
    "Selling Currency",
    "Purchase Price",
    "Purchase Currency",
  ],
  defaultRenames: {},
  numberColumns: [
    "Item Group Code",
    "Manufacturer Code",
    "Units Per Sales Unit",
    "Units Per Purchase Unit",
    "On Hand Qty",
    "Committed Qty",
    "On Order Qty",
    "Average Cost",
    "Last Purchase Price",
    "Selling Price",
    "Purchase Price",
  ],
  dateColumns: ["Created Date", "Last Updated Date", "Last Received Date"],
  defaultPeriod: "",
  periods: [],
  servedColumns: PRODUCT_FEED_COLUMNS,
  prefixSuppliers: PRODUCT_SUPPLIER_PREFIXES,
  noPeriodNote: "No period: always the whole list, as of the last SAP sync.",
};

/** Every column the EABL timestamp feed serves, in its default order (the server builds them in lib/eablTimestampFeed.ts). */
export const EABL_TIMESTAMP_COLUMNS = [
  "Call Date",
  "Salesman",
  "Agent",
  "Customer Code",
  "Customer",
  "Customer Type",
  "Segment",
  "Call No",
  "Time In",
  "Time Out",
  "Duration (Min)",
  "Gap From Previous Call (Min)",
  "First Call Of Day",
  "Last Call Of Day",
  "Calls In Day",
  "Productive Calls In Day",
  "Day Strike Rate %",
  "Productive",
  "Cash Sales",
  "Credit Sales",
  "Discounts",
  "Net Sales",
];

export const EABL_TIMESTAMP_PERIODS = [
  { value: "last30", label: "Last 30 days" },
  { value: "month", label: "This month" },
  { value: "last90", label: "Last 90 days" },
  { value: "ytd", label: "Year to date" },
];

/** The EABL DMS timestamp report as a feed: one row per customer call, with check-in and check-out, for the period. */
export const EABL_TIMESTAMPS_FEED: DataFeedDefinition = {
  id: "eabl-timestamps",
  label: "EABL DMS Timestamps",
  description:
    "Every EABL DMS call in the period, one row per customer visit: salesman, customer, check-in and check-out, duration, the call's number in the day and the gap since the previous call, the day's first and last call and strike rate, and the call's sales.",
  defaultColumns: EABL_TIMESTAMP_COLUMNS,
  defaultRenames: {},
  numberColumns: [
    "Call No",
    "Duration (Min)",
    "Gap From Previous Call (Min)",
    "Calls In Day",
    "Productive Calls In Day",
    "Day Strike Rate %",
    "Cash Sales",
    "Credit Sales",
    "Discounts",
    "Net Sales",
  ],
  dateColumns: ["Call Date"],
  timeColumns: ["Time In", "Time Out", "First Call Of Day", "Last Call Of Day"],
  principalFilter: false,
  defaultPeriod: "last30",
  periods: EABL_TIMESTAMP_PERIODS,
  servedColumns: EABL_TIMESTAMP_COLUMNS,
  incremental: { dateColumn: "Call Date", repullDays: 7 },
};

/** Every column the Unilever product list serves, in its default order (the server builds them in lib/unileverProductList.ts). */
export const UNILEVER_PRODUCT_COLUMNS = [
  "SKU Code",
  "SKU Description",
  "Category",
  "Brand",
  "Pieces per Case",
  "List Price per Case",
  "List Price per Piece",
  "In Assortment",
  "Status",
  "Branches",
  "First Sold",
  "Last Sold",
  "Pieces Sold (90 days)",
  "Net Sales (90 days)",
  "Outlets (90 days)",
];

/** Unilever's own product list, from Centegy (Unilever's field sales system) as the Sales & Returns sync stores it, not from SAP: Unilever's SKU
 *  codes with their description, category, brand, case size and list price, and how each sold in the last 90 days. */
export const UNILEVER_PRODUCTS_FEED: DataFeedDefinition = {
  id: "unilever-products",
  label: "Unilever Product List (Centegy)",
  description:
    "Every Unilever SKU Centegy has sold through Pinefrost, plus the Unilever assortment list: Unilever's SKU code, description, category, brand, pieces per case and list price (Centegy's own product and price tables, as of each SKU's latest sale), the branches selling it, first and last sale, and the last 90 days' pieces, net sales (after returns) and outlets.",
  defaultColumns: UNILEVER_PRODUCT_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Pieces per Case", "List Price per Case", "List Price per Piece", "Pieces Sold (90 days)", "Net Sales (90 days)", "Outlets (90 days)"],
  dateColumns: ["First Sold", "Last Sold"],
  principalFilter: false,
  defaultPeriod: "",
  periods: [],
  servedColumns: UNILEVER_PRODUCT_COLUMNS,
  noPeriodNote: "No period: always the whole list, as of the last Sales & Returns (Centegy) sync; the sales columns cover the last 90 days.",
};

// ---- The rep feeds: a rep's outlet universe, the calls measured against it, and each rep's day (lib/repUniverse). Rep Key and Universe Key
// join the three in a workbook.

export const REP_UNIVERSE_PERIODS = [
  { value: "last3m", label: "Last 3 full months" },
  { value: "last90", label: "Last 90 days (rolling)" },
];

export const REP_ACTIVITY_PERIODS = [
  { value: "month", label: "This month" },
  { value: "week", label: "This week (from Monday)" },
  { value: "lastmonth", label: "Last month" },
  { value: "last30", label: "Last 30 days" },
  { value: "last90", label: "Last 90 days" },
];

export const REP_UNIVERSE_COLUMNS = [
  "System",
  "Principal",
  "Principal Basis",
  "Universe Key",
  "Outlet ID",
  "Outlet",
  "Shop ID",
  "Channel",
  "Segment",
  "Region",
  "Territory",
  "Route",
  "Latitude",
  "Longitude",
  "Rep Key",
  "Rep Code",
  "Rep",
  "Team Leader",
  "Sales Role",
  "Rep Active",
  "Rep Last Active",
  "Allocated",
  "Universe Type",
  "Allocated Rep Key",
  "Allocated Rep",
  "Allocated Team Leader",
  "Reps Serving",
  "Visits",
  "Productive Visits",
  "Strike Rate %",
  "Weeks Visited",
  "Weeks In Window",
  "Visits Per Week",
  "Usual Visit Day",
  "First Visit",
  "Last Visit",
  "Sales Value",
  "Lines",
  "Last Purchase",
  "Days Since Last Purchase",
  "Outlet Status",
  "Window Start",
  "Window End",
];

/** Each rep's outlet universe from the last three months of calls, one row per rep and outlet, every outlet allocated to one rep per
 *  system, principal and sales profile (Primary or Secondary Sales). */
export const REP_UNIVERSE_FEED: DataFeedDefinition = {
  id: "rep-universe",
  label: "Rep Outlet Universe",
  description:
    "Every outlet each rep worked in the window (called on in Pine and EABL DMS; sold to in Upfield DataEdge and Unilever Leverage, which record only sales), one row per rep and outlet. Primary Sales (direct) and Secondary Sales (distributor) are separate profiles with separate universes: each outlet is allocated once per system, principal and sales profile, to the active rep who served it most (Allocated = Yes), so outlets add up across reps and Team Leaders; outlets that bought in the three months before the window but were not worked in it are the win-back pool, allocated to the rep of the last sale. With visits, strike rate, weeks visited, usual visit day, sales, last purchase and the outlet's status today (Active: bought in 30 days; Dormant: 31-90; Lapsed: 91-180). A Pine rep is in a principal's universe for their roster principal, for every principal their Team Leader is actively assigned (the dashboard's own rule when a principal is chosen), and for each brand they sold on a visit; Principal Basis says which (Roster principal, Team Leader assignment, Sold on the visit). A sold-on-the-visit row counts only the visits where the rep sold that principal and carries no sales value or lines, as a Pine visit's value is not split by principal.",
  defaultColumns: REP_UNIVERSE_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Latitude", "Longitude", "Reps Serving", "Visits", "Productive Visits", "Strike Rate %", "Weeks Visited", "Weeks In Window", "Visits Per Week", "Sales Value", "Lines", "Days Since Last Purchase"],
  dateColumns: ["Rep Last Active", "First Visit", "Last Visit", "Last Purchase", "Window Start", "Window End"],
  defaultPeriod: "last3m",
  periods: REP_UNIVERSE_PERIODS,
  servedColumns: REP_UNIVERSE_COLUMNS,
};

export const REP_CALL_COLUMNS = [
  "Date",
  "Week Start",
  "Weekday",
  "System",
  "Principal",
  "Principal Basis",
  "Universe Key",
  "Rep Key",
  "Rep Code",
  "Rep",
  "Team Leader",
  "Sales Role",
  "Outlet ID",
  "Outlet",
  "Channel",
  "Segment",
  "Territory",
  "Time In",
  "Time Out",
  "Productive",
  "Sales Value",
  "Lines",
  "Previous Purchase",
  "Days Since Previous Purchase",
  "Win-back",
  "In Universe",
  "Universe Type",
  "Allocated Rep Key",
  "Allocated Rep",
  "Own Universe",
];

/** Every call in the period, one row per rep, outlet and day, measured against the universe (last three full months). */
export const REP_CALLS_FEED: DataFeedDefinition = {
  id: "rep-calls",
  label: "Rep Call Activity",
  description:
    "Every call in the period, one row per rep, outlet and day, from all four systems: time in and out, productive or not, sales value and lines; the outlet's previous purchase of the principal and the days since, with Win-back = Yes for a sale to an outlet that had not bought in over 30 days; and whether the outlet is in the universe (last 3 full months), whose it is, and whether it is the calling rep's own. Primary and Secondary Sales are measured separately: the previous purchase, the win-back and the universe are those of the rep's own sales profile. A Pine visit also appears under each principal the rep's Team Leader is assigned and, for a sale, each brand bought on it (Principal Basis), so filter on Principal or Principal Basis before adding calls up across principals; a sold-on-the-visit row carries no value or lines.",
  defaultColumns: REP_CALL_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Sales Value", "Lines", "Days Since Previous Purchase"],
  dateColumns: ["Date", "Week Start", "Previous Purchase"],
  timeColumns: ["Time In", "Time Out"],
  defaultPeriod: "month",
  periods: REP_ACTIVITY_PERIODS,
  servedColumns: REP_CALL_COLUMNS,
  incremental: { dateColumn: "Date", repullDays: 7 },
};

export const REP_DAY_COLUMNS = [
  "Date",
  "Week Start",
  "Weekday",
  "System",
  "Principal",
  "Rep Key",
  "Rep Code",
  "Rep",
  "Team Leader",
  "Sales Role",
  "First Call",
  "Last Call",
  "Hours Worked",
  "Start Band",
  "Close Band",
  "Working Day",
  "Late Start (after 9:30)",
  "Calls",
  "Productive Calls",
  "Strike Rate %",
  "Outlets Visited",
  "Productive Outlets",
  "Sales Value",
  "Lines",
  "LPPC",
  "Avg Minutes Between Calls",
  "Universe Size",
  "Win-back Pool Size",
  "Universe Outlets Visited",
  "Universe Outlets Productive",
  "Universe Window",
];

/** One row per rep per working day: start and close, calls, strike rate, sales, and the rep's universe covered that day. */
export const REP_DAYS_FEED: DataFeedDefinition = {
  id: "rep-days",
  label: "Rep Daily Activity",
  description:
    "One row per rep per working day, as the dashboard's Coverage & Productivity counts it: first and last call, hours worked, start and close band, Working Day (No for a weekend or Kenyan public holiday: filter on Yes to match the dashboard's average start and close), Late Start (first call after 9:30, the dashboard's rule), calls, productive calls, strike rate, outlets visited, sales, lines per productive call and minutes between calls (Pine), with the rep's universe size (last 3 full months) and how many of their own universe outlets they visited and sold to that day.",
  defaultColumns: REP_DAY_COLUMNS,
  defaultRenames: {},
  numberColumns: [
    "Hours Worked",
    "Calls",
    "Productive Calls",
    "Strike Rate %",
    "Outlets Visited",
    "Productive Outlets",
    "Sales Value",
    "Lines",
    "LPPC",
    "Avg Minutes Between Calls",
    "Universe Size",
    "Win-back Pool Size",
    "Universe Outlets Visited",
    "Universe Outlets Productive",
  ],
  dateColumns: ["Date", "Week Start"],
  timeColumns: ["First Call", "Last Call"],
  defaultPeriod: "month",
  periods: REP_ACTIVITY_PERIODS,
  servedColumns: REP_DAY_COLUMNS,
  incremental: { dateColumn: "Date", repullDays: 7 },
};

export const COVERAGE_PERIODS = [
  { value: "month", label: "This month" },
  { value: "lastmonth", label: "Last month" },
  { value: "last3", label: "Last 3 months (this month and the 2 before)" },
  { value: "ytd", label: "Year to date" },
];

export const COVERAGE_MONTH_COLUMNS = [
  "Month",
  "Month Start",
  "System",
  "Principal",
  "Principal Brand",
  "Team Leader",
  "Rep Key",
  "Rep Code",
  "Rep",
  "Sales Role",
  "Data Source",
  "Days Worked",
  "Calls",
  "Productive Calls",
  "Strike Rate %",
  "Coverage (Outlets Visited)",
  "Productive Outlets",
  "Productivity %",
  "Avg Outlets Per Day",
  "Sales Value",
  "Sales Per Productive Outlet",
  "LPPC",
  "Universe Size",
  "Universe Outlets Visited",
  "Universe Coverage %",
  "Universe Outlets Productive",
  "Universe Productivity %",
  "Universe Window",
];

/** One row per rep, principal and month: monthly coverage (distinct outlets) and productivity, with the team leader, for every system. */
export const COVERAGE_MONTHLY_FEED: DataFeedDefinition = {
  id: "coverage-monthly",
  label: "Coverage & Productivity (monthly)",
  description:
    "One row per rep, principal and month, for every call system (Pine, EABL DMS, Upfield DataEdge, Unilever Leverage), with the rep's Team Leader and Sales Role so it pivots by principal, team leader or employee: days worked, calls, productive calls and strike rate; Coverage = distinct outlets visited in the month (an outlet visited on several days counts once); Productive Outlets = distinct outlets that bought; Productivity % = productive outlets / coverage; average outlets per day, sales value, sales per productive outlet and lines per productive call (Pine); and against the rep's own outlet universe (last 3 full months, as Rep Outlet Universe allocates it): universe size, universe outlets visited and productive, with coverage and productivity %. The same rules as the dashboard's Coverage & Productivity. Every month of the period is served: the call systems keep the visits of recent months only (Pine 3 months, EABL DMS 6), so a Pine month older than that comes from the monthly coverage table the dashboard itself uses for those months (Data Source = Monthly coverage table): coverage, productive and productivity per rep, principal and role, with the visit-level columns (days, calls, sales, universe) left empty. Distinct outlets do not add across rows (an outlet two reps visited counts for each): sum Coverage for a team leader or principal total only as a sum of rep coverage.",
  defaultColumns: COVERAGE_MONTH_COLUMNS,
  defaultRenames: {},
  numberColumns: [
    "Days Worked",
    "Calls",
    "Productive Calls",
    "Strike Rate %",
    "Coverage (Outlets Visited)",
    "Productive Outlets",
    "Productivity %",
    "Avg Outlets Per Day",
    "Sales Value",
    "Sales Per Productive Outlet",
    "LPPC",
    "Universe Size",
    "Universe Outlets Visited",
    "Universe Coverage %",
    "Universe Outlets Productive",
    "Universe Productivity %",
  ],
  dateColumns: ["Month Start"],
  defaultPeriod: "last3",
  periods: COVERAGE_PERIODS,
  servedColumns: COVERAGE_MONTH_COLUMNS,
};

// ---- Principal performance (lib/principalPerformance): sales, collections, outlets, SKUs and stock by principal, and the Financials
// Global Ageing by principal. Principal and Principal Brand join them in a workbook.

export const PRINCIPAL_PERIODS = [
  { value: "month", label: "This month" },
  { value: "lastmonth", label: "Last month" },
  { value: "last30", label: "Last 30 days" },
  { value: "last90", label: "Last 90 days" },
  { value: "quarter", label: "This quarter" },
  { value: "ytd", label: "Year to date" },
];

export const PRINCIPAL_DAILY_COLUMNS = [
  "Date", "Week Start", "Month", "Weekday", "Principal", "Principal Brand", "Sales", "COGS", "Gross Profit", "GP %",
  "Invoiced (Incl VAT)", "Credit Notes (Incl VAT)", "Collected On These Invoices", "Collection %", "Still Owed On These Invoices",
  "Invoices", "Outlets Bought", "SKUs Sold", "Purchased Qty (Pieces)", "Purchased Value",
];

export const PRINCIPAL_DAILY_FEED: DataFeedDefinition = {
  id: "principal-daily",
  label: "Principal Daily Performance",
  description:
    "One row per principal per day: sales, COGS and gross profit as Sales Performance shows them (SAP daily sales); invoiced and credit notes incl. VAT and what has been collected on those invoices so far (SAP's paid amount on each invoice, shared across its lines by value, as of the last daily sync), with collection % and what is still owed; invoices, outlets that bought and SKUs sold (SAP invoice lines); and goods purchased (stock receipts less returns). Filter Date for any range inside the period.",
  defaultColumns: PRINCIPAL_DAILY_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Sales", "COGS", "Gross Profit", "GP %", "Invoiced (Incl VAT)", "Credit Notes (Incl VAT)", "Collected On These Invoices", "Collection %", "Still Owed On These Invoices", "Invoices", "Outlets Bought", "SKUs Sold", "Purchased Qty (Pieces)", "Purchased Value"],
  dateColumns: ["Date", "Week Start"],
  defaultPeriod: "month",
  periods: PRINCIPAL_PERIODS,
  servedColumns: PRINCIPAL_DAILY_COLUMNS,
  incremental: { dateColumn: "Date", repullDays: 62 },
};

export const PRINCIPAL_OUTLET_COLUMNS = [
  "Date", "Week Start", "Month", "Principal", "Principal Brand", "Outlet Key", "Outlet", "Account Code", "Account", "Sales Employee",
  "Item Code", "Item Name", "Item Group", "Invoices", "Sales", "Gross Profit", "SKUs Bought", "Qty (Pieces)", "Qty (Cases)",
];

export const PRINCIPAL_OUTLETS_FEED: DataFeedDefinition = {
  id: "principal-outlets",
  label: "Principal Outlet Sales",
  description:
    "One row per principal, outlet, day and product from SAP invoice and credit-note lines: the outlet (the SFA customer name on the invoice, else the billing account; Outlet Key matches it ignoring case and spacing), billing account, sales employee, the product (item code, name and group), net sales, gross profit (lines with a purchase price) and the quantity in pieces and in cases (quantity / pack size; blank when SAP has no pack size). Sales, gross profit, pieces, cases and SKUs Bought (1 per product bought) add up per outlet and day; Invoices counts that product's invoices. Outlets sold to so far = distinct Outlet Key with Invoices > 0 over the dates you filter; Invoices = 0 means only a return of that product that day.",
  defaultColumns: PRINCIPAL_OUTLET_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Invoices", "Sales", "Gross Profit", "SKUs Bought", "Qty (Pieces)", "Qty (Cases)"],
  dateColumns: ["Date", "Week Start"],
  defaultPeriod: "month",
  periods: PRINCIPAL_PERIODS,
  servedColumns: PRINCIPAL_OUTLET_COLUMNS,
  incremental: { dateColumn: "Date", repullDays: 7 },
};

export const PRINCIPAL_SKU_COLUMNS = [
  "Principal", "Principal Brand", "Item Code", "Item Name", "Item Group", "Rank", "ABC Class", "SKU Status", "Status Reason",
  "Sales", "Share Of Principal %", "Cumulative Share %", "Gross Profit", "GP %", "Sold Qty (Pieces)", "Cases", "Outlets", "Invoices",
  "Days Sold", "Last Sold", "Comparison Sales", "Growth %", "Purchased Qty (Pieces)", "Purchased Value", "Net Qty Movement (Purchased - Sold)",
  "Sell-through %", "On Hand Qty (Pieces)", "On Hand Value", "Days Cover", "Stock Action", "Period Start", "Period End", "Comparison Start", "Comparison End",
];

export const PRINCIPAL_SKUS_FEED: DataFeedDefinition = {
  id: "principal-skus",
  label: "Principal SKU Performance & Stock",
  description:
    "One row per principal and SKU sold, bought or held: sales, share and ABC class within the principal (A = top 80% of its sales, B = next 15%, C = the rest), gross profit, pieces, cases, outlets, days sold, growth on the comparison period (the same days of the previous month, quarter or year; the days just before for a rolling period), and SKU Status: Bad when not selling while stock is held or was bought, selling at a loss, or down 30%+; Good when a class-A seller holding up, or up 20%+; Average otherwise. Stock: purchased (pieces and value) vs sold, net movement, sell-through, and on hand now with days cover and the Stock module's action.",
  defaultColumns: PRINCIPAL_SKU_COLUMNS,
  defaultRenames: {},
  numberColumns: [
    "Rank", "Sales", "Share Of Principal %", "Cumulative Share %", "Gross Profit", "GP %", "Sold Qty (Pieces)", "Cases", "Outlets", "Invoices", "Days Sold",
    "Comparison Sales", "Growth %", "Purchased Qty (Pieces)", "Purchased Value", "Net Qty Movement (Purchased - Sold)", "Sell-through %", "On Hand Qty (Pieces)",
    "On Hand Value", "Days Cover",
  ],
  dateColumns: ["Last Sold", "Period Start", "Period End", "Comparison Start", "Comparison End"],
  defaultPeriod: "month",
  periods: PRINCIPAL_PERIODS,
  servedColumns: PRINCIPAL_SKU_COLUMNS,
};

const AGEING_MONTH_COLUMNS = Array.from({ length: 12 }, (_, i) => `${i + 1} Month${i === 0 ? "" : "s"} Ago`);

export const PRINCIPAL_DEBT_COLUMNS = [
  "As Of", "Principal", "Principal Brand", "Total Debts", "Balance Due", "PDQ Cheques", "Future", "Current Month", "Current Month Label",
  ...AGEING_MONTH_COLUMNS.flatMap((c) => [c, `${c} Label`]),
  "Over 12 Months", "Over 3 Months Share %",
];

export const PRINCIPAL_DEBT_FEED: DataFeedDefinition = {
  id: "principal-debt",
  label: "Principal Debt (Global Ageing)",
  description:
    "The Financials module's Global Ageing report by principal, as at the last receivables sync: Total Debts (Balance Due + PDQ cheques held), Balance Due, PDQ Cheques, and the debt by the month of the invoice (Future, Current Month, 1 to 12 months ago, Over 12 months), each month column with its label, plus a Total row. The principal is SAP's customer Property, inferred from what the customer buys where SAP has none, as on the Financials page. No period: always today's position.",
  defaultColumns: PRINCIPAL_DEBT_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Total Debts", "Balance Due", "PDQ Cheques", "Future", "Current Month", ...AGEING_MONTH_COLUMNS, "Over 12 Months", "Over 3 Months Share %"],
  dateColumns: ["As Of"],
  defaultPeriod: "",
  periods: [],
  servedColumns: PRINCIPAL_DEBT_COLUMNS,
  noPeriodNote: "No period: always the debt as at the last receivables sync (every 30 minutes).",
};

export const PRINCIPAL_TARGET_COLUMNS = [
  "Target", "Achievement %", "Variance To Target", "Full Target", "Full Target Achievement %", "Balance To Full Target", "Working Days Left", "Required Sales Per Working Day",
];

export const PRINCIPAL_SUMMARY_COLUMNS = [
  "Principal", "Principal Brand", "Period Start", "Period End", "Sales", ...PRINCIPAL_TARGET_COLUMNS, "Gross Profit", "GP %",
  "Invoiced (Incl VAT)", "Credit Notes (Incl VAT)", "Collected On These Invoices", "Collection %", "Still Owed On These Invoices",
  "Total Debts", "Balance Due", "Debt Over 3 Months", "Debt Over 3 Months %", "Debt Basis", "Debt As Of",
  "Invoices", "Outlets Sold To", "Sales Per Outlet", "SKUs Sold", "Good SKUs", "Average SKUs", "Bad SKUs", "SKUs With Stock Not Selling", "Top SKU", "Top SKU Sales",
  "Purchased Qty (Pieces)", "Purchased Value", "Sold Qty (Pieces)", "Sell-through %", "On Hand Value",
];

export const PRINCIPAL_SUMMARY_FEED: DataFeedDefinition = {
  id: "principal-summary",
  label: "Principal Performance Summary",
  description:
    "One row per principal for the period, all five parts side by side: sales against target (Admin > Targets value targets, each month counted for its Kenyan working days inside the period: Target is the target to date and Achievement % / Variance compare sales with it; Full Target is the whole target of every month the period touches, with its achievement, the balance still to sell, the working days left and the sales needed per working day; a principal with a target and no sales still gets a row), gross profit and GP %; invoiced, collected on those invoices, collection % and still owed; debt from the Financials Global Ageing (the brand's debt, shared across its principals by sales, as of the last receivables sync), with the part over 3 months old; invoices and outlets sold to (each outlet counted once over the period); SKUs sold and how many are Good, Average and Bad, those with stock not selling, and the top SKU; purchased vs sold pieces, sell-through and stock on hand value. Built from the same figures as the four detail feeds.",
  defaultColumns: PRINCIPAL_SUMMARY_COLUMNS,
  defaultRenames: {},
  numberColumns: [
    "Sales", ...PRINCIPAL_TARGET_COLUMNS, "Gross Profit", "GP %", "Invoiced (Incl VAT)", "Credit Notes (Incl VAT)", "Collected On These Invoices", "Collection %", "Still Owed On These Invoices",
    "Total Debts", "Balance Due", "Debt Over 3 Months", "Debt Over 3 Months %", "Invoices", "Outlets Sold To", "Sales Per Outlet", "SKUs Sold", "Good SKUs",
    "Average SKUs", "Bad SKUs", "SKUs With Stock Not Selling", "Top SKU Sales", "Purchased Qty (Pieces)", "Purchased Value", "Sold Qty (Pieces)", "Sell-through %", "On Hand Value",
  ],
  dateColumns: ["Period Start", "Period End", "Debt As Of"],
  defaultPeriod: "month",
  periods: PRINCIPAL_PERIODS,
  servedColumns: PRINCIPAL_SUMMARY_COLUMNS,
};

export const PRINCIPAL_MONTHLY_PERIODS = [
  { value: "ytd", label: "Year to date (each month from January)" },
  { value: "last12", label: "Last 12 months (this month and the 11 before)" },
  { value: "last6", label: "Last 6 months (this month and the 5 before)" },
  { value: "last3", label: "Last 3 months (this month and the 2 before)" },
];

export const PRINCIPAL_MONTHLY_COLUMNS = [
  "Month", "Month Start", "Month Status", "Principal", "Principal Brand", "Sales", "Target", "Achievement %", "Variance To Target",
  "Target To Date", "Achievement To Date %", "Variance To Date", "Gross Profit", "GP %", "Working Days", "Working Days Elapsed",
];

/** One row per principal per month: that month's sales against that month's target, so each month stands on its own. */
export const PRINCIPAL_MONTHLY_FEED: DataFeedDefinition = {
  id: "principal-monthly",
  label: "Principal Monthly Sales vs Target",
  description:
    "One row per principal per month, each month on its own: Sales (Sales Performance's net sales, SAP daily sales) against that month's Admin > Targets value target, with Achievement % and Variance To Target on the whole month's target; for the month still running also Target To Date (the target prorated by the Kenyan working days elapsed, to today), Achievement To Date % and Variance To Date (equal to the full figures for a finished month); gross profit and GP %; and the month's working days and how many have passed. Month Status is Complete or In progress. A principal with a target and no sales that month still gets a row; one with sales and no target shows the target columns empty. Targets are matched to principals by name (\"Mars-Nairobi\"), ignoring case.",
  defaultColumns: PRINCIPAL_MONTHLY_COLUMNS,
  defaultRenames: {},
  numberColumns: ["Sales", "Target", "Achievement %", "Variance To Target", "Target To Date", "Achievement To Date %", "Variance To Date", "Gross Profit", "GP %", "Working Days", "Working Days Elapsed"],
  dateColumns: ["Month Start"],
  defaultPeriod: "ytd",
  periods: PRINCIPAL_MONTHLY_PERIODS,
  servedColumns: PRINCIPAL_MONTHLY_COLUMNS,
};

/** One key for the whole principal performance report: the summary, the monthly sales vs target and the four detail tables. */
export const PRINCIPAL_PACK: DataFeedDefinition = {
  id: "principal-pack",
  label: "Principal Performance (one key: summary + monthly vs target + 4 detail tables)",
  description:
    "One key for the whole principal performance report. Creating it gives six scripts, one per sheet: Principal Performance Summary (one row per principal), Principal Monthly Sales vs Target (one row per principal per month), Principal Daily Performance, Principal Outlet Sales (with the products bought), Principal SKU Performance & Stock and Principal Debt. Paste each into its own query; revoking the key stops all six.",
  defaultColumns: [],
  defaultRenames: {},
  numberColumns: [],
  defaultPeriod: "month",
  periods: PRINCIPAL_PERIODS,
  bundle: ["principal-summary", "principal-monthly", "principal-daily", "principal-outlets", "principal-skus", "principal-debt"],
};

export const MARS_SALES_COLUMNS = [
  "Year",
  "Month",
  "Month Start",
  "Mars Year",
  "Mars Period",
  "Sales Type",
  "Sales Level",
  "Sales Team",
  "Stockpoint",
  "Customer ID",
  "Customer Name",
  "Customer Type",
  "Customer Tier",
  "Customer Rank",
  "Channel",
  "Trade Channel",
  "Pine Channel",
  "Main Region",
  "Region",
  "Territory",
  "Location",
  "Outlet Status",
  "Category",
  "Brand",
  "Item Code",
  "Item",
  "Units",
  "Cases",
  "SSU",
  "Volume (kg)",
  "Revenue (KES)",
];

/** How far down the Mars sales feed goes for each customer. */
export const MARS_SALES_DETAIL = ["Product", "Category", "Customer"] as const;

/** Mars sales volume and value from Pine, one row per customer, month and item (lib/marsPineSales.ts has the rules). */
export const MARS_SALES_FEED: DataFeedDefinition = {
  id: "mars-sales",
  label: "Mars Sales (Pine)",
  description:
    "Mars sales volume (SSU, cases, kg) and value from Pine for 2025 and 2026: one row per customer, calendar month and item (the Mars year and period are columns beside it), with the category (Big G, 4P, 2P, 10P, Orbit), the customer's tier (Gold, Silver, Bronze, ranked separately for Direct and Indirect), the main region (Nairobi, Central, Eastern), the customer's area, territory and location, customer type and channel. Van sales and orders net of returns, excluding VAT. Refreshed nightly.",
  defaultColumns: MARS_SALES_COLUMNS.filter((column) => column !== "Pine Channel"),
  defaultRenames: {},
  numberColumns: ["Mars Year", "Year", "Customer Rank", "Units", "Cases", "SSU", "Volume (kg)", "Revenue (KES)"],
  dateColumns: ["Month Start"],
  principalFilter: false,
  defaultPeriod: "2025-2026",
  periods: [
    { value: "2025-2026", label: "Calendar years 2025 and 2026" },
    { value: "2026", label: "Calendar year 2026" },
    { value: "2025", label: "Calendar year 2025" },
    { value: "mars-2025-2026", label: "Mars years 2025 and 2026" },
    { value: "mars-2026", label: "Mars year 2026" },
    { value: "mars-2025", label: "Mars year 2025" },
  ],
  servedColumns: MARS_SALES_COLUMNS,
  timeoutMinutes: 40,
  settings: [
    { name: "Detail", param: "detail", type: "text", value: "Product", note: `One line per customer and: "Product" = each item, "Category" = Big G, 4P, 2P, 10P or Orbit, "Customer" = all items together.` },
    { name: "GoldShare", param: "gold", type: "text", value: "50", note: "Customer Tier: Gold = the biggest customers who together make this percent of sales." },
    { name: "SilverShare", param: "silver", type: "text", value: "30", note: "Silver = the customers who make the next percent of sales; Bronze = everyone else." },
  ],
  scriptNotes: [
    "Main Region is the selling rep's region (Nairobi, Central, Eastern); Region, Territory and Location are the customer's area in Pine.",
    "Year, Month and Month Start are the normal calendar; Mars Year and Mars Period (P01 to P13) are the Mars fiscal calendar. A month that",
    "crosses two Mars periods has a line for each, so both calendars add up exactly. A calendar period holds whole calendar years,",
    "so its Mars Year 2025 is short the three days 29-31 Dec 2024: choose a mars- period for exact Mars year totals.",
    "Customer Tier and Customer Rank are by revenue, separately for Direct (Primary: DSR, KAMs) and Indirect (Secondary: MBSR, TDR), and separately",
    "for each year (the Mars year for a mars- period). A customer who buys from both has a tier in each, so keep Sales Level in the PivotTable.",
    "Count customers with Distinct Count of Customer ID. The current year's tiers move as sales come in.",
    "SSU = units x the SSU factor of the Mars KPI report (Big G 0.5, 4P 1.3334, 2P 0.6667, 10P 2 or 1 by pack, Orbit single tablets 0.6).",
    "Size: about 1 million rows a year by Product, and an Excel sheet holds 1,048,576. A single year, or Detail = \"Category\", loads faster.",
    "Load with Close & Load To > Only Create Connection + Add this data to the Data Model, then build",
    "PivotTables from the model. Sum revenue and volume by Sales Level: Indirect (MBSR, TDR) is reported alongside Direct (DSR, KAMs), and",
    "only Direct compares with Pinefrost's SAP invoices.",
  ],
};

/** The feeds a key made for `keyFeed` may read: the feed itself, or every feed of a pack. */
export function feedsForKey(keyFeed: string): string[] {
  const feed = DATA_FEEDS.find((item) => item.id === keyFeed);
  return feed?.bundle ?? [keyFeed];
}

export const DATA_FEEDS: DataFeedDefinition[] = [
  OUTLET_MASTER_FEED,
  PRODUCT_MASTER_FEED,
  EABL_TIMESTAMPS_FEED,
  UNILEVER_PRODUCTS_FEED,
  MARS_SALES_FEED,
  ...REP_REPORT_FEEDS,
  CUSTOMER_PERFORMANCE_FEED,
  REP_UNIVERSE_FEED,
  REP_CALLS_FEED,
  REP_DAYS_FEED,
  COVERAGE_MONTHLY_FEED,
  PRINCIPAL_PACK,
  PRINCIPAL_SUMMARY_FEED,
  PRINCIPAL_MONTHLY_FEED,
  PRINCIPAL_DAILY_FEED,
  PRINCIPAL_OUTLETS_FEED,
  PRINCIPAL_SKUS_FEED,
  PRINCIPAL_DEBT_FEED,
];

export function dataFeedById(id: string): DataFeedDefinition | null {
  return DATA_FEEDS.find((feed) => feed.id === id) ?? null;
}

/** A Power Query (M) text literal. */
function mText(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/** A Power Query record field name: plain when it is a simple identifier, quoted (#"...") otherwise. */
function mField(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `#${mText(name)}`;
}

function mColumnType(feed: DataFeedDefinition, column: string): string {
  if (feed.numberColumns.includes(column)) return "type number";
  if (feed.dateColumns?.includes(column)) return "type date";
  if (feed.timeColumns?.includes(column)) return "type time";
  return "type text";
}

/** The steps that make Supplier Code / Supplier / Supplier Code Source: the prefix list first for the prefixes marked "Overrides SAP" (MOV, GDJ,
 *  SUN, UP: SAP's preferred supplier differs from the Suplier_Code sheet and the sheet is right), else SAP's preferred supplier (a deliberate
 *  master-data choice), else the longest item-code prefix in SupplierCodes (a whole prefix: UP matches UP00012, not UPLIFT01), else the supplier of the item's last goods
 *  receipt. The receipt comes last because it is the weakest evidence: it can be a freight or trading vendor (CEY items arrive via Expolanka
 *  Freight, S-0191), which would hide the principal's own supplier. */
function supplierSteps(prefixes: PrefixSupplier[]): string[] {
  return [
    `    // The supplier columns. SupplierCodes: add or change rows to set the supplier of a whole range of item codes (the longest matching`,
    `    // prefix wins, matched whole: UP matches UP00012, not UPLIFT01). A row with Overrides SAP = true beats SAP's preferred supplier; any`,
    `    // other row only fills items SAP gives no preferred supplier. Last, the supplier of the item's last goods receipt (it can be a freight`,
    `    // vendor, so it only fills what the above leave blank).`,
    `    SupplierCodes = #table(type table [Prefix = text, #"Supplier Code" = text, Supplier = text, #"Overrides SAP" = logical], {`,
    prefixes.map((p) => `        {${mText(p.prefix)}, ${mText(p.supplierCode)}, ${mText(p.supplier)}, ${p.overridesSap ? "true" : "false"}}`).join(",\n"),
    `    }),`,
    `    Prefixes = List.Sort(Table.ToRecords(SupplierCodes), (a, b) => Value.Compare(Text.Length(b[Prefix]), Text.Length(a[Prefix]))),`,
    `    PrefixMatch = (code as nullable text) as nullable record =>`,
    `        let`,
    `            upper = if code = null then "" else Text.Upper(Text.Trim(code)),`,
    `            hits = List.Select(Prefixes, (p) => Text.StartsWith(upper, Text.Upper(p[Prefix])) and not List.Contains({"A".."Z"}, Text.Middle(upper, Text.Length(p[Prefix]), 1)))`,
    `        in`,
    `            List.First(hits, null),`,
    `    IsBlank = (value) => value = null or Text.Trim(Text.From(value)) = "",`,
    `    WithSupplier = Table.AddColumn(Promoted, "Supplier Match", each`,
    `        let match = PrefixMatch([Item Code]) in`,
    `            if match <> null and match[Overrides SAP] then [Code = match[Supplier Code], Name = match[Supplier], Source = "Prefix list (overrides SAP)"]`,
    `            else if not IsBlank([Preferred Supplier Code]) then [Code = [Preferred Supplier Code], Name = [Preferred Supplier], Source = "SAP preferred supplier"]`,
    `            else if match <> null then [Code = match[Supplier Code], Name = match[Supplier], Source = "Prefix list"]`,
    `            else if not IsBlank([Last Received Supplier Code]) then [Code = [Last Received Supplier Code], Name = [Last Received Supplier], Source = "SAP last goods receipt"]`,
    `            else [Code = null, Name = null, Source = "Not found"]),`,
    `    Suppliers = Table.ExpandRecordColumn(WithSupplier, "Supplier Match", {"Code", "Name", "Source"}, {"Supplier Code", "Supplier", "Supplier Code Source"}),`,
    `    Selected = Table.SelectColumns(Suppliers, Columns, MissingField.UseNull),`,
  ];
}

/** The Power Query script for a workbook that pulls a feed. Every choice sits in a named step at the top (Period, Columns, Renames, and the
 *  Product Master's SupplierCodes), so it can be changed in Excel's Advanced Editor without touching the rest. The key goes in a header,
 *  not the address. */
export function powerQueryScript(input: {
  baseUrl: string;
  feed: DataFeedDefinition;
  key: string;
  period?: string;
  columns?: string[];
  renames?: Record<string, string>;
  /** Principal brands the script asks for (its Principals step); none = everything the key allows. */
  principals?: string[];
}): string {
  const { feed } = input;
  const columns = input.columns ?? feed.defaultColumns;
  const renames = input.renames ?? feed.defaultRenames;
  const hasPeriod = feed.periods.length > 0;
  const period = input.period ?? feed.defaultPeriod;
  const base = input.baseUrl.replace(/\/$/, "");
  const suppliers = feed.prefixSuppliers;
  const renamePairs = Object.entries(renames).filter(([from]) => columns.includes(from));
  const typed = columns.map((column) => `{${mText(renames[column] ?? column)}, ${mColumnType(feed, column)}}`);
  // Blank number and date cells come through as "", which would be a conversion error, so they become empty (null) first.
  const nonText = columns.filter((column) => mColumnType(feed, column) !== "type text").map((column) => mText(renames[column] ?? column));
  const byPrincipal = feed.principalFilter !== false;
  const query = [
    hasPeriod ? "period = Period" : null,
    `columns = Text.Combine(${suppliers ? "Requested" : "Columns"}, "|")`,
    byPrincipal ? `principals = Text.Combine(Principals, "|")` : null,
  ].filter(Boolean).join(", ");
  const settings = feed.settings ?? [];
  const texts = settings.filter((setting) => setting.type === "text").map((setting) => `, ${setting.param} = ${setting.name}`).join("");
  const dates = settings.filter((setting) => setting.type === "date").map((setting) => ` & (if ${setting.name} = null then [] else [${mField(setting.param)} = Date.ToText(Date.From(${setting.name}), "yyyy-MM-dd", "en-US")])`).join("");
  const editable = [hasPeriod ? "Period" : null, ...settings.map((setting) => setting.name), byPrincipal ? "Principals" : null, "Columns", "Renames", suppliers ? "SupplierCodes" : null].filter(Boolean).join(", ");
  const inc = feed.incremental;
  const typedList = `{${typed.join(", ")}}`;
  return [
    `// ${feed.label} — live from the Pinefrost dashboard (${base}).`,
    `// Refresh: Data > Refresh All. To change what comes in, edit ${editable} below.`,
    ...(hasPeriod ? [`// Periods: ${feed.periods.map((p) => `"${p.value}" = ${p.label}`).join(", ")}.`] : []),
    ...(byPrincipal
      ? [`// Principals: principal brands to keep, e.g. {"Mars", "EABL"}; {} = every principal this key allows (a key limited to some principals never returns others).`]
      : []),
    `// Columns: any of the feed's column names, in the order you want them. Renames: feed name -> name in this workbook.`,
    ...(feed.scriptNotes ?? []).map((note) => `// ${note}`),
    ...(feed.servedColumns ? [`// The feed's columns: ${[...feed.servedColumns, ...(suppliers ? PRODUCT_SUPPLIER_COLUMNS : [])].join(", ")}.`] : []),
    `let`,
    `    FeedKey = ${mText(input.key)},`,
    ...(hasPeriod ? [`    Period = ${mText(period)},`] : []),
    ...settings.flatMap((setting) => [`    // ${setting.note}`, `    ${setting.name} = ${setting.type === "date" ? "null" : mText(setting.value ?? "")},`]),
    ...(byPrincipal ? [`    Principals = {${(input.principals ?? []).map(mText).join(", ")}},`] : []),
    `    Columns = {${columns.map(mText).join(", ")}},`,
    `    Renames = {${renamePairs.map(([from, to]) => `{${mText(from)}, ${mText(to)}}`).join(", ")}},`,
    ...(inc ? incrementalSettings(feed, inc, byPrincipal) : []),
    ...(suppliers
      ? [`    Requested = List.Distinct(List.RemoveItems(Columns, {${PRODUCT_SUPPLIER_COLUMNS.map(mText).join(", ")}}) & {${PRODUCT_SUPPLIER_INPUTS.map(mText).join(", ")}}),`]
      : []),
    `    Source = Csv.Document(`,
    `        Web.Contents(${mText(base)}, [`,
    `            RelativePath = ${mText(`api/feeds/${feed.id}`)},`,
    `            Query = [${query}${texts}]${dates}${inc ? ` & (if Since = null then [] else [since = SinceText])` : ""},`,
    `            Headers = [${mField("X-Feed-Key")} = FeedKey],`,
    `            Timeout = #duration(0, 0, ${feed.timeoutMinutes ?? 10}, 0)`,
    `        ]),`,
    `        [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]`,
    `    ),`,
    `    Raw = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),`,
    `    // Column names exactly as sent: drops a byte-order mark (U+FEFF) Excel may keep on the first name, which would hide that column.`,
    `    Promoted = Table.TransformColumnNames(Raw, each Text.Trim(Text.Replace(_, Character.FromNumber(65279), ""))),`,
    ...(suppliers ? supplierSteps(suppliers) : []),
    `    Renamed = Table.RenameColumns(${suppliers ? "Selected" : "Promoted"}, Renames, MissingField.Ignore),`,
    ...(nonText.length > 0 ? [`    Blanks = Table.ReplaceValue(Renamed, "", null, Replacer.ReplaceValue, {${nonText.join(", ")}}),`] : []),
    `    Typed = Table.TransformColumnTypes(${nonText.length > 0 ? "Blanks" : "Renamed"}, ${typedList}, "en-US")${inc ? "," : ""}`,
    ...(inc ? incrementalSteps(typedList) : []),
    `in`,
    `    ${inc ? "Result" : "Typed"}`,
  ].join("\n");
}

/** The settings and history steps of an incremental script, placed before Source: the rows the sheet already holds (read back from its
 *  own table), and the day to ask from (their latest date less RepullDays). No history, an unreadable one, or one older than the feed
 *  serves (lib/feedSince.ts MAX_SINCE_DAYS) means a full pull of Period. */
function incrementalSettings(feed: DataFeedDefinition, inc: NonNullable<DataFeedDefinition["incremental"]>, byPrincipal: boolean): string[] {
  const table = feed.label.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return [
    `    // Incremental refresh: keeps the rows this sheet already holds and asks only for the days since its latest ${inc.dateColumn} less`,
    `    // RepullDays (late documents and corrections still land on recent days), then drops rows older than KeepMonths. Period decides`,
    `    // the first, full load; after that the sheet keeps growing. Incremental = false: a full refresh of Period (do one after changing`,
    `    // Columns, Renames${byPrincipal ? " or Principals" : ""}, and now and then to pick up older corrections).`,
    `    // HistoryTable must be the name of the table this query loads to (click in it: Table Design > Table Name); a wrong name only`,
    `    // means a full pull every time. Once per workbook: Data > Get Data > Query Options > Current Workbook > Privacy >`,
    `    // "Ignore the Privacy Levels", or Excel refuses to combine the sheet with the feed (Formula.Firewall).`,
    `    Incremental = true,`,
    `    RepullDays = ${inc.repullDays},`,
    `    KeepMonths = 12,`,
    `    HistoryTable = ${mText(table)},`,
    `    DateColumn = List.Last({${mText(inc.dateColumn)}} & List.Transform(List.Select(Renames, each _{0} = ${mText(inc.dateColumn)}), each _{1})),`,
    `    History = if Incremental then (try Excel.CurrentWorkbook(){[Name = HistoryTable]}[Content] otherwise null) else null,`,
    `    HistoryDates = if History = null or not Table.HasColumns(History, DateColumn) then {}`,
    `        else List.RemoveNulls(List.Transform(Table.Column(History, DateColumn), each try Date.From(_) otherwise null)),`,
    `    Today = Date.From(DateTime.LocalNow()),`,
    `    Since = if List.IsEmpty(HistoryDates) then null`,
    `        else let From = Date.AddDays(List.Max(HistoryDates), -RepullDays) in if From < Date.AddDays(Today, -${MAX_SINCE_DAYS - 10}) or From > Today then null else From,`,
    `    SinceText = if Since = null then null`,
    `        else Text.From(Date.Year(Since)) & "-" & Text.PadStart(Text.From(Date.Month(Since)), 2, "0") & "-" & Text.PadStart(Text.From(Date.Day(Since)), 2, "0"),`,
  ];
}

/** The steps after Typed: the kept history (rows before Since, in this script's columns and types) with the new rows appended, cut to
 *  KeepMonths. A full pull (Since = null) is just the new rows, cut the same way. */
function incrementalSteps(typedList: string): string[] {
  return [
    `    Kept = if Since = null then null`,
    `        else Table.SelectRows(History, each let D = try Date.From(Record.Field(_, DateColumn)) otherwise null in D <> null and D < Since),`,
    `    KeptTyped = if Kept = null then null`,
    `        else Table.TransformColumnTypes(Table.SelectColumns(Kept, Table.ColumnNames(Typed), MissingField.UseNull), ${typedList}, "en-US"),`,
    `    Combined = if KeptTyped = null then Typed else Table.Combine({KeptTyped, Typed}),`,
    `    Cutoff = Date.AddMonths(Today, -KeepMonths),`,
    `    Result = if Incremental and Table.HasColumns(Combined, DateColumn)`,
    `        then Table.SelectRows(Combined, each Record.Field(_, DateColumn) = null or Record.Field(_, DateColumn) >= Cutoff)`,
    `        else Typed`,
  ];
}

/** Parses a feed request's column list ("A|B|C"): known columns only, in the order asked, no repeats; the defaults when none is asked. */
export function parseFeedColumns(raw: string | null, available: string[], defaults: string[]): string[] {
  if (!raw || !raw.trim()) return defaults;
  const known = new Set(available);
  const chosen: string[] = [];
  for (const name of raw.split("|").map((part) => part.trim())) {
    if (known.has(name) && !chosen.includes(name)) chosen.push(name);
  }
  return chosen.length > 0 ? chosen : defaults;
}
