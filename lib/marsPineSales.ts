// Mars sales from Pine by month, customer and item, for the "Mars Sales (Pine)" data feed. The rules are those of the Mars raw data extract
// (05_mars_raw_data_periodic.sql): products whose SKU code contains MAR; van sales and orders, less their returns; value is price x
// quantity, excluding VAT; reps in the DSR, MBSR, TDR and KAMs groups. Unlike that extract, a shop since deactivated keeps its sales
// (Outlet Status says which). Pure: shared by the sync job (scripts/db-bridge/mars-pine-sales) and the feed.
import outletTypes from "./marsOutletTypes.json";

export const MARS_TEAMS: readonly string[] = ["DSR", "MBSR", "TDR", "KAMs"];
/** Pine accounts the Mars extract leaves out. */
export const MARS_EXCLUDED_USERS: ReadonlySet<number> = new Set([325, 385, 324, 326, 1, 362, 371, 556]);
/** Pine's user category for field reps. */
const REP_CATEGORY = "12";

// Mars years run from a Sunday (13 four-week periods; 2026 has 53 weeks). Add the next start before each new year.
const MARS_YEAR_STARTS: [string, number][] = [
  ["2028-01-02", 2028],
  ["2027-01-03", 2027],
  ["2025-12-28", 2026],
  ["2024-12-29", 2025],
];
export const MARS_CALENDAR_START = "2024-12-29";

export function marsYear(day: string): number | null {
  return MARS_YEAR_STARTS.find(([start]) => day >= start)?.[1] ?? null;
}

const DAY_MS = 86_400_000;

/** The Mars period, 1 to 13: four weeks each from the start of the Mars year. In a 53-week year (2026) the last one takes the extra week. */
export function marsPeriod(day: string): number | null {
  const start = MARS_YEAR_STARTS.find(([from]) => day >= from)?.[0];
  return start ? Math.min(13, Math.floor((Date.parse(day) - Date.parse(start)) / DAY_MS / 28) + 1) : null;
}

/** Direct: Pinefrost's own selling teams (DSR, KAMs). Indirect: the MBSR and TDR teams, as the Mars extract labels them. */
export function salesLevel(salesTeam: string): string {
  return salesTeam === "DSR" || salesTeam === "KAMs" ? "Direct" : "Indirect";
}

/** Wholesale, LMT (modern trade), small retailers or other outlets, from Pine's customer type. */
export function channelGroup(customerType: string): string {
  const type = customerType.trim().toLowerCase();
  if (!type) return "Unknown";
  if (/wholesal|stockist|distributor/.test(type)) return "Wholesale";
  if (/supermarket|hypermart|mini ?mart|petromart/.test(type)) return "LMT";
  if (/retail|kiosk|table ?top|^shop$/.test(type)) return "Small retailers";
  return "Other outlets";
}

const LISTED = new Map<number, string>(Object.entries(outletTypes as Record<string, number[]>).flatMap(([type, ids]) => ids.map((id) => [id, type] as [number, string])));

/** The Mars trade channel: the reference list's entry for the customer (Stock Points, Maua, Independent), else by the selling team. */
export function tradeChannel(customerId: number, salesTeam: string): string {
  return LISTED.get(customerId) ?? (salesLevel(salesTeam) === "Direct" ? "Independent" : "Retail");
}

/** Grams in one unit sold. Pine's weight field holds that for every Mars line except Orbit, where it holds one tablet or one pack and the
 *  name ends with how many of them a unit holds ("1.7gx50x20": 50 tablets; "14gx30x20": 30 packs). */
export function gramsPerUnit(name: string, scale: number): number {
  const inner = /g\s*x\s*(\d+)\s*x\s*\d+\s*$/i.exec(name.trim());
  return inner ? scale * Number(inner[1]) : scale;
}

/** The main region (Nairobi, Central, Eastern): the selling rep's region in Pine, with Isiolo counted under Central, as in the Mars extract. */
export function mainRegion(userRegion: string): string {
  const region = userRegion.trim();
  if (!region) return "Unknown";
  return region.toLowerCase() === "isiolo" ? "Central" : region;
}

export interface MarsUser {
  /** The rep's name in Pine (first and last name). */
  name?: string;
  region: string;
  salesTeam: string;
  category: string;
  stockpoint: string;
}
export interface MarsOutlet {
  name: string;
  type: string;
  channel: string;
  region: string;
  territory: string;
  location: string;
  active: boolean;
}
export interface MarsProduct {
  code: string;
  name: string;
  /** Big G, 4P, 2P, 10P or Orbit. */
  category: string;
  brand: string;
  /** Mars's standard sales units (SSU) in one unit sold, as the Mars KPI report converts them; 0 when the product has no factor. */
  ssuPerUnit: number;
  scale: number;
  unitsPerCase: number;
}
export interface MarsLookups {
  users: Map<number, MarsUser>;
  outlets: Map<number, MarsOutlet>;
  products: Map<number, MarsProduct>;
}

export type MarsSaleType = "Van sale" | "Order";

/** One Pine sale, order or return line. A return has a negative quantity. */
export interface MarsLine {
  day: string;
  saleType: MarsSaleType;
  customerId: number;
  userId: number;
  productId: number;
  qty: number;
  price: number;
}

export interface MarsSaleRow {
  year: number;
  month: number;
  marsYear: number;
  marsPeriod: number;
  saleType: string;
  /** The selling rep's Pine user id, which is also their roster / user code. */
  repCode: string;
  repName: string;
  salesTeam: string;
  stockpoint: string;
  customerId: string;
  customerName: string;
  customerType: string;
  channel: string;
  tradeChannel: string;
  pineChannel: string;
  mainRegion: string;
  region: string;
  territory: string;
  location: string;
  outletStatus: string;
  itemCode: string;
  itemName: string;
  category: string;
  brand: string;
  units: number;
  cases: number;
  ssu: number;
  volumeKg: number;
  revenue: number;
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

/** Sums lines to one row per calendar month, Mars year and period, sale type, rep (and so team, stockpoint and main region), customer and item. Lines outside the Mars calendar, of
 *  another principal's product, or by a user the extract leaves out, are dropped. */
export function summarizeMarsLines(lines: Iterable<MarsLine>, lookups: MarsLookups): MarsSaleRow[] {
  const rows = new Map<string, MarsSaleRow>();
  for (const line of lines) {
    const product = lookups.products.get(line.productId);
    const user = lookups.users.get(line.userId);
    const fiscal = marsYear(line.day);
    const period = marsPeriod(line.day);
    if (!product || !user || !fiscal || !period || !line.qty) continue;
    if (MARS_EXCLUDED_USERS.has(line.userId) || user.category !== REP_CATEGORY || !MARS_TEAMS.includes(user.salesTeam)) continue;
    const year = Number(line.day.slice(0, 4));
    const month = Number(line.day.slice(5, 7));
    const key = [year, month, fiscal, period, line.saleType, line.userId, user.salesTeam, user.stockpoint, mainRegion(user.region), line.customerId, product.code].join("|");
    let row = rows.get(key);
    if (!row) {
      const outlet = lookups.outlets.get(line.customerId);
      row = {
        year,
        month,
        marsYear: fiscal,
        marsPeriod: period,
        saleType: line.saleType,
        repCode: String(line.userId),
        repName: user.name?.trim() || `User ${line.userId}`,
        salesTeam: user.salesTeam,
        stockpoint: user.stockpoint,
        customerId: String(line.customerId),
        customerName: outlet?.name ?? "",
        customerType: outlet?.type || "Unknown",
        channel: channelGroup(outlet?.type ?? ""),
        tradeChannel: tradeChannel(line.customerId, user.salesTeam),
        pineChannel: outlet?.channel ?? "",
        mainRegion: mainRegion(user.region),
        region: outlet?.region ?? "",
        territory: outlet?.territory ?? "",
        location: outlet?.location ?? "",
        outletStatus: !outlet ? "Not in Pine" : outlet.active ? "Active" : "Inactive",
        itemCode: product.code,
        itemName: product.name,
        category: product.category,
        brand: product.brand,
        units: 0,
        cases: 0,
        ssu: 0,
        volumeKg: 0,
        revenue: 0,
      };
      rows.set(key, row);
    }
    row.units += line.qty;
    row.cases += product.unitsPerCase > 0 ? line.qty / product.unitsPerCase : 0;
    row.ssu += line.qty * product.ssuPerUnit;
    row.volumeKg += (line.qty * gramsPerUnit(product.name, product.scale)) / 1000;
    row.revenue += line.qty * line.price;
  }
  return [...rows.values()].map((row) => ({ ...row, units: round(row.units, 3), cases: round(row.cases, 4), ssu: round(row.ssu, 4), volumeKg: round(row.volumeKg, 4), revenue: round(row.revenue, 2) }));
}

/** The shares of a level's sales that make its Gold and Silver customers, in percent; Bronze is the rest. */
export interface MarsTierShares {
  gold: number;
  silver: number;
}

/** One customer's net sales in one year at one sales level. */
export interface MarsCustomerSales {
  year: number;
  level: string;
  customerId: string;
  revenue: number;
}

export interface MarsCustomerTier {
  tier: "Gold" | "Silver" | "Bronze";
  rank: number;
}

export const marsTierKey = (year: number, level: string, customerId: string) => `${year}|${level}|${customerId}`;

/** Ranks customers by sales within each year and level: Gold are the biggest ones that together make the first `gold` percent, Silver those who
 *  make the next `silver` percent, Bronze the rest. The customer who crosses a line belongs to the tier above it. */
export function marsCustomerTiers(sales: MarsCustomerSales[], shares: MarsTierShares): Map<string, MarsCustomerTier> {
  const groups = new Map<string, MarsCustomerSales[]>();
  for (const row of sales) {
    const key = `${row.year}|${row.level}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const tiers = new Map<string, MarsCustomerTier>();
  for (const group of groups.values()) {
    group.sort((a, b) => b.revenue - a.revenue || a.customerId.localeCompare(b.customerId));
    const total = group.reduce((sum, row) => sum + Math.max(0, row.revenue), 0);
    let before = 0;
    group.forEach((row, index) => {
      const share = total > 0 ? (before / total) * 100 : 100;
      const tier = row.revenue <= 0 ? "Bronze" : share < shares.gold ? "Gold" : share < shares.gold + shares.silver ? "Silver" : "Bronze";
      tiers.set(marsTierKey(row.year, row.level, row.customerId), { tier, rank: index + 1 });
      before += Math.max(0, row.revenue);
    });
  }
  return tiers;
}

/** A row as the feed sends it: with the customer's tier when the script asks for it. */
export interface MarsFeedRow extends MarsSaleRow {
  customerTier?: string;
  customerRank?: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The feed's columns, by name (lib/dataFeedScript.ts MARS_SALES_COLUMNS lists them in order). */
export const MARS_SALES_BUILDERS: Record<string, (row: MarsFeedRow) => string | number> = {
  Year: (r) => r.year,
  Month: (r) => MONTHS[r.month - 1],
  "Month Start": (r) => `${r.year}-${String(r.month).padStart(2, "0")}-01`,
  "Mars Year": (r) => r.marsYear,
  "Mars Period": (r) => (r.marsPeriod ? `P${String(r.marsPeriod).padStart(2, "0")}` : ""),
  "Sales Type": (r) => r.saleType,
  "Sales Level": (r) => salesLevel(r.salesTeam),
  "Sales Team": (r) => r.salesTeam,
  "Sales Rep": (r) => r.repName,
  "User Code": (r) => r.repCode,
  Stockpoint: (r) => r.stockpoint,
  "Customer ID": (r) => r.customerId,
  "Customer Name": (r) => r.customerName,
  "Customer Type": (r) => r.customerType,
  "Customer Tier": (r) => r.customerTier ?? "",
  "Customer Rank": (r) => r.customerRank ?? "",
  Channel: (r) => r.channel,
  "Trade Channel": (r) => r.tradeChannel,
  "Pine Channel": (r) => r.pineChannel,
  "Main Region": (r) => r.mainRegion,
  Region: (r) => r.region,
  Territory: (r) => r.territory,
  Location: (r) => r.location,
  "Outlet Status": (r) => r.outletStatus,
  Category: (r) => r.category,
  Brand: (r) => r.brand,
  "Item Code": (r) => r.itemCode,
  Item: (r) => r.itemName,
  Units: (r) => r.units,
  Cases: (r) => r.cases,
  SSU: (r) => r.ssu,
  "Volume (kg)": (r) => r.volumeKg,
  "Revenue (KES)": (r) => r.revenue,
};
