// Database reads for the Customer Performance feed. The customers (who is who) are worked out once and kept until the next SAP load; the sales
// are read a piece at a time and never held whole, because a year at product level is over a million lines. Server only.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { principalAllowed } from "@/lib/feedPrincipals";
import { oneAtATime } from "@/lib/outletUniverse/exportQueue";
import { reading, SAP_REF } from "@/lib/repReport/facts";
import { buildRoster, nameKey, rosterRep, type Roster } from "@/lib/repReport/names";
import type { FieldSystem } from "@/lib/repReport/types";
import { chunks, customerBuilders, customerRows, customerStandings, placedPrincipal, salespersonRole, type AccountCredit, type ActivityFact, type Chunk, type CustomerRequest, type CustomerRow, type SalesFact } from "./build";
import type { RoleFilter } from "./definition";
import { buildCustomerDirectory, phoneNumber, type Customer, type CustomerDirectory, type LineCombo, type OutletRecord } from "./identity";

const OUTLET = Prisma.sql`LEFT JOIN "InvoiceOutlet" o ON o.ref = UPPER(BTRIM(l."numAtCard"))`;
const day = (value: string) => new Date(`${value}T00:00:00Z`);
const between = (from: string, to: string) => Prisma.sql`l."docDate" >= ${day(from)} AND l."docDate" <= ${day(to)}`;
let turn: Promise<unknown> = Promise.resolve();
/** One read at a time across every request: Excel sends several requests for one refresh, and each read is large. */
function read<T>(work: Parameters<typeof reading<T>>[0]): Promise<T> {
  const next = () => reading(work, { parallel: false });
  const run = turn.then(next, next);
  turn = run.catch(() => undefined);
  return run;
}

/** The principals a key allows and the reps a script asks for; null = all of them. */
interface Scope {
  principals: string[] | null;
  /** SAP salespeople who are Secondary reps, and whether they are the ones wanted or the ones left out. */
  reps: { secondary: string[]; wanted: boolean } | null;
}
const only = ({ principals, reps }: Scope) => Prisma.sql`${principals ? Prisma.sql`AND l.principal = ANY(${principals})` : Prisma.empty}
  ${reps ? (reps.wanted ? Prisma.sql`AND BTRIM(l."salesEmployee") = ANY(${reps.secondary})` : Prisma.sql`AND BTRIM(l."salesEmployee") <> ALL(${reps.secondary})`) : Prisma.empty}`;

function loadCombos(scope: Scope): Promise<LineCombo[]> {
  return read((db) => db.$queryRaw<LineCombo[]>(Prisma.sql`
    SELECT l."cardCode", (ARRAY_AGG(l."customerName" ORDER BY l."docDate" DESC))[1] AS "cardName", l."sfaName", o.source, o."outletKey", MAX(l.phone) AS phone,
      SUM(l."salesAmount")::float8 AS sales, COUNT(*)::int AS invoices, to_char(MIN(l."docDate"), 'YYYY-MM-DD') AS first, to_char(MAX(l."docDate"), 'YYYY-MM-DD') AS last
    FROM "SalesLine" l ${OUTLET} WHERE TRUE ${only(scope)} GROUP BY l."cardCode", l."sfaName", o.source, o."outletKey"`));
}

type UniverseRow = Omit<OutletRecord, "reps" | "teamLeaders" | "contactPhone"> & { contactPhone: string | null; principal: string; repName: string | null; teamLeader: string | null; secondary: boolean };

/** The outlets SAP invoices point to, from the outlet universe, with the DataEdge outlet list's contacts. */
async function loadOutlets(roster: Roster): Promise<OutletRecord[]> {
  const rows = await read((db) => db.$queryRaw<UniverseRow[]>(Prisma.sql`
    SELECT u.source, u."outletKey", u."outletName" AS name, u.channel, u.segment AS "customerType", COALESCE(u."rawChannel", '') AS "sfaChannel", COALESCE(u."rawSegment", '') AS "sfaType",
      u.region, COALESCE(NULLIF(u."territoryClean", ''), u.territory) AS territory, COALESCE(NULLIF(d.location, ''), u.location) AS location, COALESCE(u.route, '') AS route, COALESCE(u."visitDays", '') AS "visitDays",
      u.latitude, u.longitude, u."shopId", COALESCE(NULLIF(u."contactName", ''), d."contactName", '') AS "contactName", COALESCE(NULLIF(u."contactPhone", ''), d.phone) AS "contactPhone",
      to_char(u."firstPurchaseDate", 'YYYY-MM-DD') AS "firstPurchase", u.principal, u."repName", u."teamLeader", u."salesRole" ILIKE '%secondary%' AS secondary
    FROM "OutletUniverse" u
    LEFT JOIN "UpfieldOutletMaster" d ON u.source = 'UPFIELD' AND d."outletCode" = u."outletKey"
    WHERE EXISTS (SELECT 1 FROM "InvoiceOutlet" i WHERE i.source = u.source AND i."outletKey" = u."outletKey")
    ORDER BY u.source, u."outletKey", u."lastPurchaseDate" DESC NULLS LAST`));
  const outlets = new Map<string, OutletRecord>();
  const mixed = new Set<string>();
  for (const { principal, repName, teamLeader, secondary, contactPhone, ...row } of rows) {
    const id = `${row.source}|${row.outletKey}`;
    let outlet = outlets.get(id);
    if (!outlet) outlets.set(id, (outlet = { ...row, contactPhone: phoneNumber(contactPhone), reps: new Map(), teamLeaders: new Map() }));
    if (secondary) {
      outlet.firstPurchase = null;
      mixed.add(id);
      continue;
    }
    if (mixed.has(id)) outlet.firstPurchase = null;
    if (teamLeader?.trim()) outlet.teamLeaders.set(principal, teamLeader.trim());
    if (repName) outlet.reps.set(principal, repOf(roster, row.source, repName));
  }
  return [...outlets.values()];
}

/** A field rep by the name the roster gives them; systems write codes ("PFL031-ISAAC NJOROGE", a van's unit number). */
function repOf(roster: Roster, source: string, name: string): string {
  return rosterRep(roster, (source.startsWith("PINE") ? "PINE" : source) as FieldSystem, name)?.pineName.trim() || name.trim();
}

async function loadCredit(): Promise<Map<string, AccountCredit>> {
  const rows = await prisma.$queryRaw<(AccountCredit & { code: string })[]>(Prisma.sql`
    SELECT p."customerCode" AS code, COALESCE(t.name, '') AS terms, p."creditLimit" AS limit, COALESCE(r.balance, 0)::float8 AS balance, COALESCE(r.overdue, 0)::float8 AS overdue
    FROM "CustomerCreditProfile" p
    LEFT JOIN "CreditTerm" t ON t."groupNum" = p."termGroupNum"
    LEFT JOIN (
      SELECT "customerCode", SUM("openBalance") AS balance, SUM("openBalance") FILTER (WHERE "dueDate" < (NOW() AT TIME ZONE 'Africa/Nairobi')::date) AS overdue
      FROM "ReceivableOpenItem" GROUP BY 1
    ) r ON r."customerCode" = p."customerCode"`);
  return new Map(rows.map(({ code, ...credit }) => [code, credit]));
}

interface Base {
  directory: CustomerDirectory;
  roster: Roster;
  principals: string[];
  secondary: string[];
  /** Purchase dates already worked out, by role and principals. */
  purchases: Map<string, Promise<Map<Customer, { first: string; last: string }>>>;
}

const KEEP_MS = 30 * 60_000;
let base: { key: string; at: number; data: Promise<Base> } | null = null;

/** Who is who, kept for half an hour or until SAP's lines are loaded again. */
function loadBase(key: string): Promise<Base> {
  if (base && base.key === key && Date.now() - base.at < KEEP_MS) return base.data;
  const data = oneAtATime(async () => {
    const roster = buildRoster(await prisma.employeeMaster.findMany({ select: { employeeCode: true, pineName: true, sapName: true, absolutePrincipal: true, salesRole: true, workGroup: true, region: true, teamLeader: true, active: true } }));
    const combos = await loadCombos({ principals: null, reps: null });
    const outlets = await loadOutlets(roster);
    const principals = await prisma.$queryRaw<{ principal: string }[]>`SELECT DISTINCT principal FROM "SalesLine" ORDER BY 1`;
    const salespeople = await prisma.$queryRaw<{ rep: string }[]>`SELECT DISTINCT BTRIM("salesEmployee") AS rep FROM "SalesLine"`;
    return {
      directory: buildCustomerDirectory(combos, outlets), roster, principals: principals.map((row) => row.principal), purchases: new Map(),
      secondary: salespeople.map((row) => row.rep).filter((rep) => salespersonRole(roster, rep) === "Secondary Sales"),
    };
  });
  const entry = { key, at: Date.now(), data };
  base = entry;
  data.catch(() => { if (base === entry) base = null; });
  return data;
}

/** Each customer's first and last purchase within the scope. What the field systems recorded before SAP's lines begin counts when every principal is asked for. */
function loadPurchases(data: Base, scope: Scope, role: RoleFilter): Promise<Map<Customer, { first: string; last: string }>> {
  const key = `${role}|${scope.principals?.join("|") ?? ""}`;
  let found = data.purchases.get(key);
  if (!found) {
    found = loadCombos(scope).then((combos) => {
      const dates = new Map<Customer, { first: string; last: string }>();
      for (const { cardCode, sfaName, source, outletKey, first, last } of combos) {
        const { customer } = data.directory.resolve(cardCode, sfaName, source, outletKey);
        const earliest = scope.principals === null && role !== "Secondary" && customer.firstOnRecord && customer.firstOnRecord < first ? customer.firstOnRecord : first;
        const known = dates.get(customer);
        dates.set(customer, { first: known && known.first < earliest ? known.first : earliest, last: known && known.last > last ? known.last : last });
      }
      return dates;
    });
    data.purchases.set(key, found);
    found.catch(() => data.purchases.delete(key));
  }
  return found;
}

function loadSales(chunk: Chunk, detail: CustomerRequest["detail"], scope: Scope): Promise<SalesFact[]> {
  // A product SAP holds without a principal keeps its code at every level: the item rules place it.
  const item = detail === "Product" ? Prisma.sql`l."itemCode"` : Prisma.sql`CASE WHEN l.principal ILIKE 'Unallocated%' THEN l."itemCode" END`;
  const date = chunk.date === null ? Prisma.sql`to_char(l."docDate", 'YYYY-MM-DD')` : Prisma.sql`NULL::text`;
  return read((db) => db.$queryRaw<SalesFact[]>(Prisma.sql`
    SELECT ${date} AS date, l."cardCode", l."sfaName", o.source, o."outletKey", BTRIM(l."salesEmployee") AS "salesRep", s.rep AS "sfaRep", l.principal,
      ${item} AS "itemCode", CASE WHEN ${item} IS NOT NULL THEN MAX(l."itemName") END AS "itemName", CASE WHEN ${item} IS NOT NULL THEN MAX(p.classification) END AS "productClass", l."paymentTerm" AS term,
      SUM(l."inventoryQty")::float8 AS quantity, COALESCE(SUM(l."inventoryQty" / NULLIF(COALESCE(p."packSize", l."packSize"), 0)), 0)::float8 AS cases,
      COALESCE(SUM(l."salesAmount") FILTER (WHERE l."docType" = 'INVOICE'), 0)::float8 AS invoiced, COALESCE(SUM(l."salesAmount") FILTER (WHERE l."docType" <> 'INVOICE'), 0)::float8 AS credited,
      COALESCE(ARRAY_AGG(DISTINCT l."docEntry") FILTER (WHERE l."docType" = 'INVOICE'), '{}') AS invoices
    FROM (SELECT *, ${SAP_REF} AS "fieldRef" FROM "SalesLine" l WHERE ${between(chunk.from, chunk.to)} ${only(scope)}) l
    ${OUTLET}
    LEFT JOIN "Product" p ON p."itemNo" = l."itemCode"
    LEFT JOIN LATERAL (SELECT MAX(f."repName") AS rep FROM "SfaOrder" f WHERE f.ref = l."fieldRef") s ON TRUE
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, l."paymentTerm"`));
}

function loadActivity(from: string, to: string, scope: Scope): Promise<ActivityFact[]> {
  return read((db) => db.$queryRaw<ActivityFact[]>(Prisma.sql`
    SELECT to_char(l."docDate", 'YYYY-MM-DD') AS date, l."cardCode", l."sfaName", o.source, o."outletKey", SUM(l."salesAmount")::float8 AS value,
      (COUNT(DISTINCT l."docEntry") FILTER (WHERE l."docType" = 'INVOICE'))::int AS invoices
    FROM "SalesLine" l ${OUTLET} WHERE ${between(from, to)} ${only(scope)}
    GROUP BY l."docDate", l."cardCode", l."sfaName", o.source, o."outletKey"`));
}

export interface CustomerPerformance {
  syncedAt: Date;
  builders: ReturnType<typeof customerBuilders>;
  batches: () => AsyncGenerator<CustomerRow[]>;
}

/** The rows a script asked for, limited to the principals its key allows; null when SAP's lines have not been loaded. */
export async function openCustomerPerformance(request: CustomerRequest, allowed: Set<string> | null): Promise<CustomerPerformance | null> {
  const latest = await prisma.salesLineMonth.aggregate({ _max: { syncedAt: true } });
  const syncedAt = latest._max.syncedAt;
  if (!syncedAt) return null;
  const data = await loadBase(syncedAt.toISOString());
  const { directory, roster, principals } = data;
  const reps = request.role === "All" ? null : { secondary: data.secondary, wanted: request.role === "Secondary" };
  // Lines without a principal are read for every key and kept or dropped once the item rules have placed them.
  const mine = allowed ? principals.filter((principal) => principalAllowed(allowed, principal)) : null;
  const wanted = mine ? [...mine, ...principals.filter((principal) => principal.toLowerCase().startsWith("unallocated"))] : null;

  const [credit, activity, purchases] = await Promise.all([loadCredit(), loadActivity(request.from, request.to, { principals: mine, reps }), loadPurchases(data, { principals: mine, reps }, request.role)]);
  const teamLeader = (salesRep: string, principal: string): string => {
    const entries = roster.bySapName.get(nameKey(salesRep)) ?? [];
    const own = entries.find((entry) => nameKey(entry.absolutePrincipal) === nameKey(principal) && entry.teamLeader);
    const all = new Set(entries.map((entry) => entry.teamLeader?.trim()).filter(Boolean));
    return own?.teamLeader?.trim() ?? (all.size === 1 ? [...all][0]! : "");
  };
  const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  const builders = customerBuilders({ directory, standings: customerStandings(activity, directory), credit, purchases, showBalances: allowed === null, salesRole: (rep) => salespersonRole(roster, rep), teamLeader, today }, request);

  async function* batches() {
    for (const chunk of chunks(request)) {
      for (const part of chunk.byPrincipal ? (wanted ?? principals).map((principal) => [principal]) : [wanted]) {
        const facts = await loadSales(chunk, request.detail, { principals: part, reps });
        const kept = allowed ? facts.filter((fact) => principalAllowed(allowed, placedPrincipal(fact))) : facts;
        for (const fact of kept) if (fact.sfaRep) fact.sfaRep = repOf(roster, fact.source ?? "PINE", fact.sfaRep);
        yield customerRows(kept, chunk, request.detail, directory);
      }
    }
  }
  return { syncedAt, builders, batches };
}
