// Turns SAP sales, summed by the database, into the Customer Performance feed's rows. Pure: load.ts reads.
import { DORMANT_LOST_AFTER_DAYS, OUTLET_ACTIVE_WINDOW_DAYS, OUTLET_SOURCE_LABELS, type OutletSource } from "@/lib/outletUniverse/normalize";
import { allocatePrincipal, UNALLOCATED_PRINCIPAL } from "@/lib/principalRules";
import { salesRole, type SalesRole } from "@/lib/repUniverse/build";
import { rawCsvCell } from "@/lib/salesLines";
import { termClass, termName } from "@/lib/tradingTerms";
import { CUSTOMER_PERIODS, DETAIL, GROUP_BY, SALES_ROLE, type Detail, type GroupBy, type RoleFilter } from "./definition";
import { canonicalPrincipal, nameKey, type Roster } from "@/lib/repReport/names";
import { accountType, type Customer, type CustomerDirectory, type OutletRecord } from "./identity";

const DAY_MS = 86_400_000;
/** The first day SAP's invoice lines are held. */
export const SALES_START = "2026-01-01";
const NOT_LISTED = "Not listed";
const NOT_RECORDED = "Customer not recorded";

const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
export const addDays = (day: string, days: number) => iso(new Date(utc(day).getTime() + days * DAY_MS));
const monthsBack = (day: string, months: number) => iso(new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 - months, 1)));

export interface CustomerRequest {
  from: string;
  to: string;
  groupBy: GroupBy;
  detail: Detail;
  role: RoleFilter;
  label: string;
}

const choice = <T extends string>(raw: string | null, options: readonly T[], fallback: T): T | null =>
  raw === null || raw.trim() === "" ? fallback : options.find((option) => option.toLowerCase() === raw.trim().toLowerCase()) ?? null;
const realDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(utc(text).getTime()) && iso(utc(text)) === text;

/** The dates, grouping and detail a script asked for, or what is wrong with them. */
export function parseCustomerRequest(params: URLSearchParams, now = new Date()): { request: CustomerRequest; error: null } | { request: null; error: string } {
  const fail = (error: string) => ({ request: null, error });
  const today = iso(new Date(now.getTime() + 3 * 3_600_000));
  const groupBy = choice(params.get("groupby"), GROUP_BY, "Day");
  if (!groupBy) return fail(`GroupBy must be one of: ${GROUP_BY.join(", ")}.`);
  const detail = choice(params.get("detail"), DETAIL, "Product");
  if (!detail) return fail(`Detail must be one of: ${DETAIL.join(", ")}.`);
  const role = choice(params.get("role"), SALES_ROLE, "Primary");
  if (!role) return fail(`SalesRole must be one of: ${SALES_ROLE.join(", ")}.`);
  const [ownFrom, ownTo] = [params.get("from")?.trim() ?? "", params.get("to")?.trim() ?? ""];
  for (const [name, value] of [["FromDate", ownFrom], ["ToDate", ownTo]]) if (value && !realDay(value)) return fail(`${name} must be a date like 2026-12-01.`);

  const period = params.get("period") ?? "month";
  const starts: Record<string, string> = { month: monthsBack(today, 0), lastmonth: monthsBack(today, 1), last30: addDays(today, -29), last3: monthsBack(today, 2), last6: monthsBack(today, 5), ytd: `${today.slice(0, 4)}-01-01` };
  let from = ownFrom || (ownTo ? SALES_START : starts[period] ?? starts.month);
  let to = ownTo || (!ownFrom && period === "lastmonth" ? addDays(monthsBack(today, 0), -1) : today);
  if (from > to) return fail("FromDate is after ToDate.");
  if (to > today) to = today;
  if (from < SALES_START) from = SALES_START;
  if (from > to) return fail(`There are no sales in those dates: they run from ${SALES_START} to today.`);
  const name = ownFrom || ownTo ? "Own dates" : CUSTOMER_PERIODS.find((option) => option.value === period)?.label ?? period;
  return { request: { from, to, groupBy, detail, role, label: `${name}: ${from} to ${to}, ${role === "All" ? "all" : role} sales reps, by ${groupBy.toLowerCase()} and ${detail.toLowerCase()}` }, error: null };
}

/** The first day of the week (Monday), month, quarter or year a day falls in. */
export function bucketStart(day: string, groupBy: GroupBy): string {
  const [year, month] = [day.slice(0, 4), Number(day.slice(5, 7))];
  if (groupBy === "Week") return addDays(day, -((utc(day).getUTCDay() + 6) % 7));
  if (groupBy === "Month") return `${day.slice(0, 7)}-01`;
  if (groupBy === "Quarter") return `${year}-${String(Math.floor((month - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  return groupBy === "Year" ? `${year}-01-01` : day;
}

export interface Chunk {
  from: string;
  to: string;
  /** The date shown on every row; null = each row's own day. */
  date: string | null;
  /** Read one principal at a time: a long range at product level is too much to hold at once. */
  byPrincipal: boolean;
}

/** The range cut into pieces small enough to hold: a week of days, or one bucket. A bucket cut short by the range keeps its own first day. */
export function chunks(request: CustomerRequest): Chunk[] {
  const { from, to, groupBy, detail } = request;
  if (groupBy === "Total") return [{ from, to, date: from, byPrincipal: detail === "Product" }];
  const list: Chunk[] = [];
  for (let start = from; start <= to; ) {
    let end = start;
    if (groupBy === "Day") end = addDays(start, 6);
    else {
      const date = bucketStart(start, groupBy);
      const next = groupBy === "Week" ? addDays(date, 7) : monthsBack(date, groupBy === "Month" ? -1 : groupBy === "Quarter" ? -3 : -12);
      end = addDays(next, -1);
    }
    if (end > to) end = to;
    list.push({ from: start, to: end, date: groupBy === "Day" ? null : bucketStart(start, groupBy), byPrincipal: detail === "Product" && (groupBy === "Quarter" || groupBy === "Year") });
    start = addDays(end, 1);
  }
  return list;
}

/** Sales summed by the database: one account, SFA name, outlet, reps, term and principal (and product) on a day or over a chunk. */
export interface SalesFact {
  date: string | null;
  cardCode: string;
  sfaName: string | null;
  source: string | null;
  outletKey: string | null;
  salesRep: string;
  sfaRep: string | null;
  principal: string;
  itemCode: string | null;
  itemName: string | null;
  productClass: string | null;
  term: string | null;
  quantity: number;
  cases: number;
  invoiced: number;
  credited: number;
  /** SAP document numbers of the invoices. */
  invoices: number[];
}

/** SAP salespeople whose sales are direct sales here whatever the roster calls them (user, 29 Dec 2026). */
const DIRECT_SELLERS = new Set(["Admin Nairobi", "Isabellah Nderitu"].map(nameKey));

/** A SAP salesperson's role on the roster. Several people can sell under one SAP name: the name's own row decides, else Secondary only when all are. */
export function salespersonRole(roster: Roster, salesRep: string): SalesRole {
  if (DIRECT_SELLERS.has(nameKey(salesRep))) return "Primary Sales";
  const entries = roster.bySapName.get(nameKey(salesRep)) ?? [];
  const own = entries.filter((entry) => nameKey(entry.pineName) === nameKey(salesRep));
  const deciding = own.length > 0 ? own : entries;
  return deciding.length > 0 && deciding.every((entry) => salesRole(entry.salesRole) === "Secondary Sales") ? "Secondary Sales" : "Primary Sales";
}

/** One account, SFA name and outlet on one day, for the customer's figures over the range. */
export interface ActivityFact {
  date: string;
  cardCode: string;
  sfaName: string | null;
  source: string | null;
  outletKey: string | null;
  value: number;
  invoices: number;
}

export interface CustomerStanding {
  sales: number;
  rank: number;
  salesClass: "A" | "B" | "C";
  invoices: number;
  buyingDays: number;
}

/** Rank, class, invoices and buying days per customer. Sales with no customer are not ranked. */
export function customerStandings(facts: Iterable<ActivityFact>, directory: CustomerDirectory): Map<Customer, CustomerStanding> {
  const totals = new Map<Customer, { sales: number; invoices: number; days: Set<string> }>();
  for (const fact of facts) {
    const { customer } = directory.resolve(fact.cardCode, fact.sfaName, fact.source, fact.outletKey);
    if (!customer.recorded) continue;
    let total = totals.get(customer);
    if (!total) totals.set(customer, (total = { sales: 0, invoices: 0, days: new Set() }));
    total.sales += fact.value;
    total.invoices += fact.invoices;
    if (fact.invoices > 0) total.days.add(fact.date);
  }
  const ordered = [...totals].sort((a, b) => b[1].sales - a[1].sales || a[0].id.localeCompare(b[0].id));
  const all = ordered.reduce((sum, [, total]) => sum + Math.max(total.sales, 0), 0);
  let before = 0;
  return new Map(ordered.map(([customer, total], index) => {
    const share = all > 0 ? before / all : 1;
    before += Math.max(total.sales, 0);
    return [customer, { sales: total.sales, rank: index + 1, salesClass: total.sales <= 0 || share >= 0.95 ? "C" : share < 0.8 ? "A" : "B", invoices: total.invoices, buyingDays: total.days.size }];
  }));
}

export interface AccountCredit {
  terms: string;
  limit: number;
  balance: number;
  overdue: number;
}

export interface BuildContext {
  directory: CustomerDirectory;
  standings: Map<Customer, CustomerStanding>;
  credit: Map<string, AccountCredit>;
  /** Each customer's first and last purchase from the reps and principals asked for. */
  purchases: Map<Customer, { first: string; last: string }>;
  /** Balances are for everything the account buys, so a key limited to some principals does not get them. */
  showBalances: boolean;
  salesRole(salesRep: string): SalesRole;
  /** The roster's team leader for a SAP salesperson; "" where the roster does not say. */
  teamLeader(salesRep: string, principal: string): string;
  today: string;
}

export interface CustomerRow {
  date: string;
  customer: Customer;
  cardCode: string;
  outletId: string | null;
  sfaName: string;
  matchedBy: string;
  nameCheck: string;
  salesReps: Map<string, number>;
  sfaReps: Map<string, number>;
  principals: Map<string, number>;
  terms: Map<string, number>;
  itemCode: string;
  itemName: string;
  productClass: string;
  quantity: number;
  cases: number;
  invoiced: number;
  credited: number;
  invoices: Set<number>;
}

const weigh = (map: Map<string, number>, key: string, value: number) => { if (key) map.set(key, (map.get(key) ?? 0) + Math.abs(value)); };
/** The principal a line counts under: items SAP holds without one go by the dashboard's item rules (Afripop is Bidco's). */
export const placedPrincipal = (fact: Pick<SalesFact, "principal" | "itemCode" | "itemName">): string => {
  if (!fact.principal.toLowerCase().startsWith("unallocated")) return fact.principal;
  const brand = allocatePrincipal(fact.itemCode, fact.itemName).principal;
  return brand === UNALLOCATED_PRINCIPAL ? fact.principal : canonicalPrincipal(brand);
};

/** One chunk's rows. `Detail = Customer` puts a customer's accounts, outlets, reps and principals on one line. */
export function customerRows(facts: SalesFact[], chunk: Pick<Chunk, "date">, detail: Detail, directory: CustomerDirectory): CustomerRow[] {
  const rows = new Map<string, CustomerRow>();
  for (const fact of facts) {
    const found = directory.resolve(fact.cardCode, fact.sfaName, fact.source, fact.outletKey);
    const { customer } = found;
    const date = chunk.date ?? fact.date!;
    const principal = placedPrincipal(fact);
    const sfaRep = fact.sfaRep?.trim() || (found.outletId ? directory.outlet(found.outletId)?.reps.get(fact.principal) ?? "" : "");
    const whole = detail === "Customer";
    const item = detail === "Product" ? fact.itemCode ?? "" : "";
    const key = whole ? `${date}|${customer.id}|${customer.recorded}` : [date, customer.id, customer.recorded, fact.cardCode, found.outletId, found.sfaName, fact.salesRep, sfaRep, principal, fact.term, item].join("|");
    let row = rows.get(key);
    if (!row) {
      row = {
        date, customer, cardCode: whole ? customer.mainAccount : fact.cardCode, outletId: whole ? customer.mainOutlet : found.outletId, sfaName: found.sfaName, matchedBy: found.basis, nameCheck: found.nameCheck,
        salesReps: new Map(), sfaReps: new Map(), principals: new Map(), terms: new Map(), itemCode: item, itemName: item ? fact.itemName ?? "" : "", productClass: item ? fact.productClass ?? "" : "",
        quantity: 0, cases: 0, invoiced: 0, credited: 0, invoices: new Set(),
      };
      rows.set(key, row);
    }
    // One line for the customer shows the match of its main account and outlet.
    if (whole && fact.cardCode === row.cardCode && found.outletId === row.outletId) Object.assign(row, { sfaName: found.sfaName, matchedBy: found.basis, nameCheck: found.nameCheck });
    const value = fact.invoiced + fact.credited;
    weigh(row.salesReps, fact.salesRep, value);
    weigh(row.sfaReps, sfaRep, value);
    weigh(row.principals, principal, value);
    weigh(row.terms, termName(fact.term), value);
    row.quantity += fact.quantity;
    row.cases += fact.cases;
    row.invoiced += fact.invoiced;
    row.credited += fact.credited;
    for (const invoice of fact.invoices) row.invoices.add(invoice);
  }
  return [...rows.values()];
}

type Cell = string | number | null;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places || 0;
const listed = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name).join(", ");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const quarter = (day: string) => `Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1} ${day.slice(0, 4)}`;
const month = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

export function periodName(date: string, request: CustomerRequest): string {
  switch (request.groupBy) {
    case "Day": return date;
    case "Week": return `Week of ${date}`;
    case "Month": return month(date);
    case "Quarter": return quarter(date);
    case "Year": return date.slice(0, 4);
    case "Total": return `${request.from} to ${request.to}`;
  }
}

export function customerStatus(lastPurchase: string, today: string): { days: number; status: string } {
  const days = Math.max(0, Math.round((utc(today).getTime() - utc(lastPurchase).getTime()) / DAY_MS));
  return { days, status: days <= OUTLET_ACTIVE_WINDOW_DAYS ? "Active" : days < DORMANT_LOST_AFTER_DAYS ? "Lapsed" : "Lost" };
}

export function customerBuilders(context: BuildContext, request: CustomerRequest): Record<string, (row: CustomerRow) => Cell> {
  const { directory, today } = context;
  const recorded = (value: (row: CustomerRow) => Cell) => (row: CustomerRow) => (row.customer.recorded ? value(row) : null);
  // The outlet on the line; a line known only by its SAP account borrows the details of the customer's main outlet.
  const outlet = (row: CustomerRow): OutletRecord | undefined => directory.outlet(row.outletId) ?? directory.outlet(row.customer.mainOutlet);
  const kind = (pick: (record: OutletRecord) => string) => (row: CustomerRow) => {
    if (!row.customer.recorded) return NOT_RECORDED;
    const record = outlet(row);
    return record ? pick(record) || NOT_LISTED : NOT_LISTED;
  };
  const detail = (pick: (record: OutletRecord) => string) => recorded((row) => { const record = outlet(row); return record ? pick(record) : ""; });
  // A cash or van account's limit and balance are the rep's, so they are left out.
  const own = (row: CustomerRow) => (accountType(row.cardCode, directory.accountName(row.cardCode)) === "Own account" ? context.credit.get(row.cardCode) : undefined);
  // SAP holds a limit of 1 on accounts that have none.
  const limit = (row: CustomerRow) => { const credit = own(row); return credit && credit.limit > 1 ? credit.limit : null; };
  const balance = (pick: (credit: AccountCredit) => number) => (row: CustomerRow) => { const credit = context.showBalances ? own(row) : undefined; return credit ? round(pick(credit)) : null; };
  const standing = (pick: (value: CustomerStanding) => Cell) => (row: CustomerRow) => { const value = context.standings.get(row.customer); return value ? pick(value) : null; };
  const purchases = (row: CustomerRow) => context.purchases.get(row.customer);
  const sinceLast = (pick: (value: { days: number; status: string }) => Cell) => recorded((row) => { const bought = purchases(row); return bought ? pick(customerStatus(bought.last, today)) : null; });
  const whole = request.groupBy !== "Total";

  return {
    Date: (row) => row.date,
    Period: (row) => periodName(row.date, request),
    Year: (row) => (whole ? Number(row.date.slice(0, 4)) : null),
    Quarter: (row) => (whole && request.groupBy !== "Year" ? quarter(row.date) : null),
    Month: (row) => (whole && request.groupBy !== "Year" && request.groupBy !== "Quarter" ? month(row.date) : null),
    "Customer ID": (row) => row.customer.id,
    Customer: (row) => (row.customer.recorded ? row.customer.name : `${NOT_RECORDED}: ${row.customer.name}`),
    "Customer Group ID": (row) => row.customer.groupId,
    "Customer Group": (row) => (row.customer.recorded ? row.customer.groupName : NOT_RECORDED),
    "Shops In Group": recorded((row) => row.customer.shopsInGroup),
    "Grouped By": (row) => row.customer.groupBasis,
    "SAP Customer Code": (row) => row.cardCode,
    "SAP Customer Name": (row) => directory.accountName(row.cardCode),
    "SAP Account Type": (row) => accountType(row.cardCode, directory.accountName(row.cardCode)),
    "SFA System": (row) => { const source = row.outletId?.slice(0, row.outletId.indexOf("-")); return source ? OUTLET_SOURCE_LABELS[source as OutletSource] ?? source : ""; },
    "SFA Customer Code": (row) => row.outletId?.slice(row.outletId.indexOf("-") + 1) ?? "",
    "SFA Customer Name": (row) => row.sfaName,
    "Matched By": (row) => row.matchedBy,
    "Name Check": (row) => row.nameCheck,
    Channel: kind((record) => record.channel),
    "Customer Type": kind((record) => record.customerType),
    "SFA Channel": detail((record) => record.sfaChannel),
    "SFA Customer Type": detail((record) => record.sfaType),
    Region: kind((record) => record.region),
    Territory: kind((record) => record.territory),
    Location: detail((record) => record.location),
    Route: detail((record) => record.route),
    "Visit Days": detail((record) => record.visitDays),
    Latitude: (row) => directory.outlet(row.outletId)?.latitude ?? row.customer.latitude,
    Longitude: (row) => directory.outlet(row.outletId)?.longitude ?? row.customer.longitude,
    "Map Link": (row) => (row.customer.latitude === null ? "" : `https://www.google.com/maps?q=${row.customer.latitude},${row.customer.longitude}`),
    "Contact Name": recorded((row) => row.customer.contactName),
    "Contact Phone": recorded((row) => row.customer.contactPhone),
    "Sales Rep (SAP)": (row) => listed(row.salesReps),
    "Sales Role": (row) => [...new Set([...row.salesReps.keys()].map((rep) => context.salesRole(rep)))].sort().join(", "),
    "SFA Rep": (row) => listed(row.sfaReps),
    // The roster's team leader for the SAP rep, else the one over the outlet's own rep.
    "Team Leader": (row) => {
      const principals = [...row.principals.keys()];
      const roster = [...row.salesReps.keys()].flatMap((rep) => principals.map((principal) => context.teamLeader(rep, principal))).filter(Boolean);
      const leaders = roster.length > 0 ? roster : principals.map((principal) => directory.outlet(row.outletId)?.teamLeaders.get(principal) ?? "").filter(Boolean);
      return [...new Set(leaders)].sort().join(", ");
    },
    Principal: (row) => listed(row.principals),
    "Item Code": (row) => row.itemCode,
    "Item Name": (row) => row.itemName,
    "Product Class": (row) => row.productClass,
    "Quantity (Pieces)": (row) => round(row.quantity),
    Cases: (row) => round(row.cases, 4),
    "Invoiced Value": (row) => round(row.invoiced),
    "Credit Notes": (row) => round(row.credited),
    "Sales Value": (row) => round(row.invoiced + row.credited),
    Invoices: (row) => row.invoices.size,
    "Invoice Term": (row) => listed(row.terms),
    "Cash or Credit": (row) => [...new Set([...row.terms.keys()].map((term) => termClass(term === "Not recorded" ? null : term)))].sort().join(", "),
    "Account Terms": (row) => { const credit = own(row); return credit ? termName(credit.terms) : ""; },
    "Credit Limit": limit,
    "Account Balance": balance((credit) => credit.balance),
    "Overdue Balance": balance((credit) => credit.overdue),
    "Credit Available": (row) => { const allowed = limit(row); return allowed === null || !context.showBalances ? null : round(allowed - own(row)!.balance); },
    "Customer Sales In Range": standing((value) => round(value.sales)),
    "Customer Rank": standing((value) => value.rank),
    "Sales Class": standing((value) => value.salesClass),
    "Invoices In Range": standing((value) => value.invoices),
    "Buying Days In Range": standing((value) => value.buyingDays),
    "First Purchase": recorded((row) => purchases(row)?.first ?? null),
    "Last Purchase": recorded((row) => purchases(row)?.last ?? null),
    "Days Since Last Purchase": sinceLast((value) => value.days),
    "Customer Status": sinceLast((value) => value.status),
  };
}

/** Rows as CSV lines. Names are typed by many hands, so text a workbook would run as a formula is made plain; phone numbers stay as they are. */
export function customerCsv(rows: CustomerRow[], columns: string[], builders: Record<string, (row: CustomerRow) => Cell>): string {
  let text = "";
  for (const row of rows) text += columns.map((column) => rawCsvCell(builders[column](row) ?? "")).join(",") + "\r\n";
  return text;
}
