// Reads one month's figures for the SAP vs SFA report, summed in the database: SAP invoice lines (SalesLine), field sales (SfaOrder) and
// field calls (RepCall, EablCall). Server only.
//   - A field document's principal comes from its products (Product Master); EABL DMS, Leverage and DataEdge each hold one brand.
//   - Cases are pieces divided by the pack size, from Product Master or, for a product it does not hold, from SAP's own lines. Only Pine's items carry SAP codes, so the other systems have values and no cases.
//   - EABL DMS prices include VAT and SAP's figures here do not, so VAT comes off them (every line, as in lib/eablSalesExport.ts).
//   - A call is one rep at one outlet on one day. An outlet that bought was called on, so a sale the call log missed still counts as a call.
//     Leverage records no calls without a sale, so it has no calls at all.
//   - A document reaches SAP when its reference is on an invoice (NumAtCard). Van sales do not: SAP books the stock issued to the van.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { allocatePrincipal, UNALLOCATED_PRINCIPAL } from "@/lib/principalRules";
import { VAT_RATE } from "@/lib/orderDelivery/similarity";
import { monthStart, nextMonth } from "./calendar";
import type { FieldSystem } from "./types";

export interface SapFact {
  date: string;
  salesperson: string;
  principal: string;
  itemCode: string | null; // set only for products without a principal, which the item rules then place
  itemName: string | null;
  classification: string | null;
  credit: boolean;
  cases: number;
  value: number;
}

export type FieldLevel = "day" | "month" | "line" | "class" | "rep";

/** Field sales of one rep and brand at one level of detail. `brand` is "?code|name" for a product Product Master does not hold. */
export interface FieldFact {
  level: FieldLevel;
  system: FieldSystem;
  rep: string;
  brand: string | null;
  date: string | null;
  classification: string | null;
  channel: string | null;
  segment: string | null;
  region: string | null;
  territory: string | null;
  outlets: number;
  buyingCalls: number;
  lines: number;
  cases: number | null;
  value: number;
  vanValue: number;
  notInSapOrders: number;
  notInSapValue: number;
  /** Month rows: the outlets and buying calls behind the counts, as numbers, so a rep's principals can be counted together without
   *  counting an outlet twice. */
  outletIds?: number[] | null;
  callIds?: number[] | null;
}

/** A product Product Master does not hold, placed by its item code. */
export interface PlacedProduct {
  code: string;
  name: string;
  value: number;
}

export interface VisitFact {
  system: FieldSystem;
  rep: string;
  date: string | null; // null = the month
  outlets: number;
  visits: number;
}

/** Which SAP salesperson and principal a field rep's documents were invoiced under. */
export interface MatchFact {
  system: FieldSystem;
  rep: string;
  salesperson: string;
  principal: string;
  documents: number;
}

export interface MonthFacts {
  month: string;
  sap: SapFact[];
  field: FieldFact[];
  visits: VisitFact[];
  /** Days with sales on which a system's call log holds nothing: its calls without a sale are missing. */
  logGaps: Partial<Record<FieldSystem, number>>;
  /** Their sales are in `field` under the principal their code gives. */
  placed: PlacedProduct[];
  matches: MatchFact[];
  /** Outlets called on without a sale, from the monthly coverage figures: used where the call log is no longer kept. */
  noSaleOutlets: { rep: string; outlets: number }[];
}

/** An EABL rep's code ("PFL031-ISAAC NJOROGE" -> "PFL31"), the same whatever name follows it. */
const EABL_CODE = Prisma.sql`'PFL' || (REGEXP_MATCH(BTRIM(o."repName"), '^PFL0*(\\d+)', 'i'))[1]`;
const OUTLET = Prisma.sql`COALESCE(NULLIF(BTRIM(o."customerCode"), ''), o."customerName")`;
const NAIROBI_MS = 3 * 3_600_000;
const SYSTEM = Prisma.sql`CASE WHEN o.source LIKE 'PINE%' THEN 'PINE' ELSE o.source END`;
// SAP's reference as the field document is stored under: DataEdge adds a line suffix in SAP, EABL sometimes a place name.
export const SAP_REF = Prisma.sql`CASE
  WHEN UPPER(BTRIM("numAtCard")) ~ '^OI-\\d+-\\d+-\\d+$' THEN REGEXP_REPLACE(UPPER(BTRIM("numAtCard")), '-\\d+$', '')
  WHEN UPPER(BTRIM("numAtCard")) ~ '^C[A-Z]PFL\\d+' THEN SUBSTRING(UPPER(BTRIM("numAtCard")) FROM '^(C[A-Z]PFL\\d+)')
  ELSE UPPER(BTRIM("numAtCard")) END`;
const DAY_MS = 86_400_000;

type Db = Prisma.TransactionClient;

/** Runs a group of reads on one connection with settings that suit them: compiling these queries (JIT) takes longer than running them, and
 *  their sorts fit in 32 MB. The settings end with the transaction. `parallel: false` keeps a read to one database process: parallel ones
 *  share 64 MB between everything the database is doing, and several big reads at once run it out. */
export function reading<T>(work: (db: Db) => Promise<T>, { parallel = true } = {}): Promise<T> {
  return prisma.$transaction(
    async (db) => {
      await db.$executeRaw`SET LOCAL jit = off`;
      await db.$executeRaw`SET LOCAL work_mem = '32MB'`;
      if (!parallel) await db.$executeRaw`SET LOCAL max_parallel_workers_per_gather = 0`;
      return work(db);
    },
    { maxWait: 30_000, timeout: 60_000 },
  );
}

async function sapFacts(db: Db, start: Date, end: Date): Promise<SapFact[]> {
  return db.$queryRaw<SapFact[]>(Prisma.sql`
    SELECT to_char(l."docDate", 'YYYY-MM-DD') AS date, BTRIM(l."salesEmployee") AS salesperson, l.principal,
      CASE WHEN l.principal ILIKE 'Unallocated%' THEN l."itemCode" END AS "itemCode",
      CASE WHEN l.principal ILIKE 'Unallocated%' THEN MAX(l."itemName") END AS "itemName",
      p.classification, l."docType" = 'CREDIT_NOTE' AS credit,
      COALESCE(SUM(l."inventoryQty" / NULLIF(COALESCE(p."packSize", l."packSize"), 0)), 0)::float8 AS cases,
      SUM(l."salesAmount")::float8 AS value
    FROM "SalesLine" l
    LEFT JOIN "Product" p ON p."itemNo" = l."itemCode"
    WHERE l."docDate" >= ${start} AND l."docDate" < ${end}
    GROUP BY l."docDate", BTRIM(l."salesEmployee"), l.principal, CASE WHEN l.principal ILIKE 'Unallocated%' THEN l."itemCode" END, p.classification, l."docType"
  `);
}

/** The products sold without a Product Master principal that the item rules can place. */
async function placedProducts(db: Db, start: Date, end: Date): Promise<(PlacedProduct & { principal: string })[]> {
  const rows = await db.$queryRaw<PlacedProduct[]>(Prisma.sql`
    SELECT x->>'code' AS code, COALESCE(MAX(x->>'name'), '') AS name, COALESCE(SUM((x->>'amount')::float8), 0)::float8 AS value
    FROM "SfaOrder" o CROSS JOIN LATERAL jsonb_array_elements(o.items) x
    WHERE o.source LIKE 'PINE%' AND o."orderDate" >= ${start} AND o."orderDate" < ${end}
      AND NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."itemNo" = x->>'code' AND p.principal IS NOT NULL)
    GROUP BY 1
  `);
  return rows.map((r) => ({ ...r, principal: allocatePrincipal(r.code ?? "", r.name).principal })).filter((r) => r.code && r.principal !== UNALLOCATED_PRINCIPAL);
}

/** Sales by rep and brand. A product placed by its code is summed with its brand's others here: added up afterwards, an outlet that bought
 *  both would count twice (Afripop and Bidco are one principal). */
async function fieldFacts(db: Db, start: Date, end: Date, placed: { code: string; principal: string }[]): Promise<FieldFact[]> {
  // An order can be invoiced weeks after it was placed.
  const lastInvoice = new Date(end.getTime() + 60 * DAY_MS);
  const rows = await db.$queryRaw<(Omit<FieldFact, "level"> & { bits: number })[]>(Prisma.sql`
    WITH refs AS MATERIALIZED (
      SELECT DISTINCT (${SAP_REF}) COLLATE "C" AS ref
      FROM (
        SELECT DISTINCT "numAtCard" COLLATE "C" AS "numAtCard" FROM "SalesLine"
        WHERE "docType" = 'INVOICE' AND "numAtCard" IS NOT NULL AND "docDate" >= ${new Date(start.getTime() - 7 * DAY_MS)} AND "docDate" < ${lastInvoice}
      ) l
    ),
    outlet AS MATERIALIZED (
      SELECT DISTINCT ON (source COLLATE "C", "outletKey" COLLATE "C") source COLLATE "C" AS source, "outletKey" COLLATE "C" AS key,
        channel, segment, region, COALESCE(NULLIF("territoryClean", ''), territory) AS territory
      FROM "OutletUniverse" ORDER BY source COLLATE "C", "outletKey" COLLATE "C", "lastPurchaseDate" DESC NULLS LAST
    ),
    pack AS MATERIALIZED (
      SELECT "itemCode" COLLATE "C" AS code, MAX("packSize") AS size FROM "SalesLine" l
      WHERE "docDate" >= ${start} AND "docDate" < ${lastInvoice} AND NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."itemNo" = l."itemCode")
      GROUP BY 1
    ),
    placed AS MATERIALIZED (
      SELECT (r->>'code') COLLATE "C" AS code, r->>'principal' AS principal FROM jsonb_array_elements(${JSON.stringify(placed)}::jsonb) r
    ),
    eabl_name AS MATERIALIZED (
      SELECT ${EABL_CODE} AS code, MODE() WITHIN GROUP (ORDER BY BTRIM(o."repName")) AS name
      FROM "SfaOrder" o WHERE o.source = 'EABL' AND o."orderDate" >= ${start} AND o."orderDate" < ${end} GROUP BY 1
    ),
    item AS MATERIALIZED (
      SELECT (${SYSTEM}) COLLATE "C" AS system, COALESCE(en.name, BTRIM(o."repName")) COLLATE "C" AS rep, o."orderDate" AS day, o."customerCode" COLLATE "C" AS code,
        hashtextextended(o.source || o."sourceKey", 0) AS doc, hashtextextended(COALESCE(NULLIF(BTRIM(o."customerCode"), ''), o."customerName"), 0) AS cust,
        hashtextextended(COALESCE(NULLIF(BTRIM(o."customerCode"), ''), o."customerName"), o."orderDate"::date - DATE '2020-01-01') AS call,
        (CASE o.source WHEN 'EABL' THEN 'EABL' WHEN 'LEVERAGE' THEN 'Unilever' WHEN 'UPFIELD' THEN 'Upfield'
          ELSE COALESCE(p.principal, placed.principal, '?' || (x->>'code') || '|' || COALESCE(x->>'name', '')) END) COLLATE "C" AS brand,
        NULLIF(p.classification, 'General') COLLATE "C" AS classification,
        (x->>'qty')::float8 / NULLIF(COALESCE(p."packSize", pack.size), 0) AS cases, (x->>'amount')::float8 / CASE WHEN o.source = 'EABL' THEN ${1 + VAT_RATE}::float8 ELSE 1 END AS amount,
        o.source = 'PINE_SALE' AS van, o.source <> 'PINE_SALE' AND refs.ref IS NULL AS missing
      FROM "SfaOrder" o
      CROSS JOIN LATERAL jsonb_array_elements(o.items) x
      LEFT JOIN "Product" p ON o.source LIKE 'PINE%' AND p."itemNo" = x->>'code'
      LEFT JOIN pack ON p.id IS NULL AND o.source LIKE 'PINE%' AND pack.code = (x->>'code') COLLATE "C"
      LEFT JOIN placed ON p.principal IS NULL AND o.source LIKE 'PINE%' AND placed.code = (x->>'code') COLLATE "C"
      LEFT JOIN eabl_name en ON o.source = 'EABL' AND en.code = ${EABL_CODE}
      LEFT JOIN refs ON refs.ref = o.ref COLLATE "C"
      WHERE o."orderDate" >= ${start} AND o."orderDate" < ${end}
    ),
    buyer AS (
      SELECT system, rep, brand, code, cust, COUNT(DISTINCT call) AS calls, COUNT(*) AS lines, SUM(cases) AS cases, SUM(amount) AS amount
      FROM item GROUP BY system, rep, brand, code, cust
    )
    SELECT GROUPING(brand, day, classification)::int AS bits, system, rep, brand, to_char(day, 'YYYY-MM-DD') AS date, classification,
      NULL AS channel, NULL AS segment, NULL AS region, NULL AS territory,
      COUNT(DISTINCT cust)::int AS outlets, COUNT(DISTINCT call)::int AS "buyingCalls", COUNT(*)::int AS lines,
      SUM(cases)::float8 AS cases, COALESCE(SUM(amount), 0)::float8 AS value,
      COALESCE(SUM(amount) FILTER (WHERE van), 0)::float8 AS "vanValue",
      COUNT(DISTINCT doc) FILTER (WHERE missing)::int AS "notInSapOrders",
      COALESCE(SUM(amount) FILTER (WHERE missing), 0)::float8 AS "notInSapValue", NULL::int[] AS "outletIds", NULL::int[] AS "callIds"
    FROM item
    GROUP BY GROUPING SETS ((system, rep), (system, rep, brand), (system, rep, brand, day), (system, rep, brand, classification))
    UNION ALL
    SELECT -1, b.system, b.rep, b.brand, NULL, NULL,
      COALESCE(u.channel, 'Unclassified'), COALESCE(u.segment, 'Unclassified'), COALESCE(u.region, 'Unclassified'), COALESCE(u.territory, 'Unclassified'),
      COUNT(*)::int, SUM(b.calls)::int, SUM(b.lines)::int, SUM(b.cases)::float8, COALESCE(SUM(b.amount), 0)::float8, 0, 0, 0, NULL, NULL
    FROM buyer b LEFT JOIN outlet u ON u.key = b.code AND u.source = b.system
    GROUP BY 2, 3, 4, 7, 8, 9, 10
    UNION ALL
    SELECT -2, system, rep, brand, NULL, NULL, NULL, NULL, NULL, NULL, 0, 0, 0, NULL, 0, 0, 0, 0,
      ARRAY_AGG(DISTINCT HASHINT8(cust)), ARRAY_AGG(DISTINCT HASHINT8(call))
    FROM item GROUP BY system, rep, brand
  `);
  // GROUPING gives a 1 bit for each of brand, day and classification that the row is summed over; -1 marks the customer classes, -2 the
  // outlets and calls behind a month row.
  const brandKey = (row: { system: string; rep: string; brand: string | null }) => `${row.system}|${row.rep}|${row.brand}`;
  const ids = new Map(rows.filter((row) => row.bits === -2).map((row) => [brandKey(row), row]));
  const LEVELS: Record<number, FieldLevel> = { 0b111: "rep", 0b011: "month", 0b001: "day", 0b010: "line", [-1]: "class" };
  return rows
    .filter((row) => row.bits !== -2)
    .map(({ bits, outletIds: _o, callIds: _c, ...row }) => {
      const level = LEVELS[bits];
      const own = level === "month" ? ids.get(brandKey(row)) : undefined;
      return own ? { ...row, level, outletIds: own.outletIds, callIds: own.callIds } : { ...row, level };
    })
    .filter((row) => row.level !== "line" || row.classification !== null);
}

/** Calls and outlets called on, per rep's month and day. The EABL call log names a rep without their code ("ISAAC NJOROGE-NDARAGWA"), so it
 *  is matched to the name on their sales. DataEdge logs a transaction for every outlet called on, sale or not. */
async function visitFacts(db: Db, start: Date, end: Date): Promise<Pick<MonthFacts, "visits" | "logGaps">> {
  const rows = await db.$queryRaw<(VisitFact & { gap: boolean })[]>(Prisma.sql`
    WITH eabl_rep AS MATERIALIZED (
      SELECT DISTINCT ON (name) name, code FROM (
        SELECT LOWER(REGEXP_REPLACE(REGEXP_REPLACE(BTRIM(o."repName"), '^PFL0*\\d+\\s*-\\s*', '', 'i'), '\\s+', ' ', 'g')) AS name, ${EABL_CODE} AS code, MAX(o."orderDate") AS last
        FROM "SfaOrder" o WHERE o.source = 'EABL' GROUP BY 1, 2
      ) n WHERE code IS NOT NULL ORDER BY name, last DESC
    ),
    logged AS MATERIALIZED (
      SELECT DISTINCT 'PINE' AS system, REGEXP_REPLACE(BTRIM("salesRep"), '\\s+', ' ', 'g') AS rep, date::date AS day, "outletId" AS outlet
      FROM "RepCall" WHERE date >= ${start} AND date < ${end}
      UNION
      SELECT 'EABL', COALESCE(n.code, BTRIM(c.salesman)), c."callDate"::date, COALESCE(NULLIF(BTRIM(c."customerCode"), ''), c."customerName")
      FROM "EablCall" c LEFT JOIN eabl_rep n ON n.name = LOWER(REGEXP_REPLACE(BTRIM(c.salesman), '\\s+', ' ', 'g'))
      WHERE c."callDate" >= ${start} AND c."callDate" < ${end}
      UNION
      SELECT 'UPFIELD', REGEXP_REPLACE(BTRIM(fsr), '\\s+', ' ', 'g'), ("txnDate" + INTERVAL '3 hours')::date, COALESCE(NULLIF(BTRIM("custCode"), ''), NULLIF(BTRIM("custName"), ''), 'unknown')
      FROM "UpfieldTransaction"
      WHERE "txnDate" >= ${new Date(start.getTime() - NAIROBI_MS)} AND "txnDate" < ${new Date(end.getTime() - NAIROBI_MS)} AND NULLIF(BTRIM(fsr), '') IS NOT NULL
    ),
    sold AS MATERIALIZED (
      SELECT DISTINCT ${SYSTEM} AS system, COALESCE(${EABL_CODE}, REGEXP_REPLACE(BTRIM(o."repName"), '\\s+', ' ', 'g')) AS rep, o."orderDate"::date AS day, ${OUTLET} AS outlet
      FROM "SfaOrder" o WHERE o."orderDate" >= ${start} AND o."orderDate" < ${end} AND o.source <> 'LEVERAGE'
    ),
    called AS (
      SELECT * FROM logged
      UNION
      SELECT * FROM sold WHERE system IN (SELECT system FROM logged)
    )
    SELECT system, MIN(rep) AS rep, to_char(day, 'YYYY-MM-DD') AS date, COUNT(DISTINCT outlet)::int AS outlets, COUNT(*)::int AS visits, false AS gap
    FROM called GROUP BY GROUPING SETS ((system, LOWER(rep)), (system, LOWER(rep), day))
    UNION ALL
    SELECT system, '', NULL, 0, COUNT(DISTINCT day)::int, true
    FROM sold s WHERE system IN (SELECT system FROM logged) AND NOT EXISTS (SELECT 1 FROM logged l WHERE l.system = s.system AND l.day = s.day)
    GROUP BY system
  `);
  return {
    visits: rows.filter((r) => !r.gap).map(({ gap: _gap, ...row }) => row),
    logGaps: Object.fromEntries(rows.filter((r) => r.gap).map((r) => [r.system, r.visits])),
  };
}

async function matchFacts(db: Db, start: Date, end: Date): Promise<MatchFact[]> {
  return db.$queryRaw<MatchFact[]>(Prisma.sql`
    WITH sap AS MATERIALIZED (
      SELECT (${SAP_REF}) COLLATE "C" AS ref, MIN(BTRIM("salesEmployee")) AS salesperson, principal
      FROM (
        SELECT "numAtCard" COLLATE "C" AS "numAtCard", principal, MIN("salesEmployee") AS "salesEmployee" FROM "SalesLine"
        WHERE "docType" = 'INVOICE' AND "numAtCard" IS NOT NULL AND principal NOT ILIKE 'Unallocated%'
          AND "docDate" >= ${new Date(start.getTime() - 7 * DAY_MS)} AND "docDate" < ${new Date(end.getTime() + 60 * DAY_MS)}
        GROUP BY 1, 2
      ) l
      GROUP BY 1, principal
    )
    SELECT ${SYSTEM} AS system, BTRIM(o."repName") AS rep, sap.salesperson, sap.principal, COUNT(*)::int AS documents
    FROM "SfaOrder" o JOIN sap ON sap.ref = o.ref COLLATE "C"
    WHERE o."orderDate" >= ${start} AND o."orderDate" < ${end}
    GROUP BY 1, 2, 3, 4
  `);
}

async function noSaleFacts(db: Db, month: string): Promise<MonthFacts["noSaleOutlets"]> {
  const [year, m] = month.split("-");
  const rows = await db.coverageActual.groupBy({
    by: ["employeeName"],
    where: { year, monthIndex: Number(m) - 1 },
    _sum: { coverage: true, productiveCalls: true },
  });
  return rows.map((r) => ({ rep: r.employeeName, outlets: Math.max(0, (r._sum.coverage ?? 0) - (r._sum.productiveCalls ?? 0)) }));
}

async function readMonth(month: string): Promise<MonthFacts> {
  const start = monthStart(month);
  const end = monthStart(nextMonth(month));
  // The field sales take as long as the rest together, so two connections finish side by side.
  const [field, rest] = await Promise.all([
    reading(async (db) => {
      const placed = await placedProducts(db, start, end);
      return { placed, field: await fieldFacts(db, start, end, placed) };
    }),
    reading(async (db) => ({
      sap: await sapFacts(db, start, end),
      ...(await visitFacts(db, start, end)),
      matches: await matchFacts(db, start, end),
      noSaleOutlets: await noSaleFacts(db, month),
    })),
  ]);
  return { month, ...field, ...rest };
}

// A closed month rarely changes, so a year's report reads it once. The two latest months are kept only briefly.
const OPEN_MS = 5 * 60_000;
const CLOSED_MS = 3 * 60 * 60_000;
const MAX_CACHED = 14;
const cache = new Map<string, { at: number; facts: Promise<MonthFacts> }>();

export function loadMonthFacts(month: string, now = new Date()): Promise<MonthFacts> {
  const recent = nextMonth(month) >= now.toISOString().slice(0, 7);
  const hit = cache.get(month);
  if (hit && now.getTime() - hit.at < (recent ? OPEN_MS : CLOSED_MS)) return hit.facts;
  const facts = readMonth(month);
  cache.delete(month);
  cache.set(month, { at: now.getTime(), facts });
  // A failed read must not be served again.
  facts.catch(() => cache.get(month)?.facts === facts && cache.delete(month));
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  return facts;
}

/** The months in order, two read at a time so a year's report does not take every database connection. */
export async function loadFacts(months: string[]): Promise<MonthFacts[]> {
  const out: MonthFacts[] = [];
  for (let i = 0; i < months.length; i += 2) out.push(...(await Promise.all(months.slice(i, i + 2).map((month) => loadMonthFacts(month)))));
  return out;
}

export async function loadLastDays(): Promise<{ sapAsOf: string | null; sfaAsOf: string | null }> {
  const [sap, sfa] = await Promise.all([prisma.salesLine.aggregate({ _max: { docDate: true } }), prisma.sfaOrder.aggregate({ _max: { orderDate: true } })]);
  const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;
  return { sapAsOf: day(sap._max.docDate), sfaAsOf: day(sfa._max.orderDate) };
}
