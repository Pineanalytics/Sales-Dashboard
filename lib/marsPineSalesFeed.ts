// Reads MarsPineSale for the "Mars Sales (Pine)" data feed a part of a month at a time: about two million rows for two years, too many to
// hold at once. Server-only.
import { Prisma } from "@prisma/client";
import { MARS_SALES_DETAIL } from "@/lib/dataFeedScript";
import { prisma } from "@/lib/db";
import type { MarsSaleRow } from "@/lib/marsPineSales";
import { reading } from "@/lib/repReport/facts";

export type MarsSalesDetail = (typeof MARS_SALES_DETAIL)[number];

/** The rows a period asks for: calendar years ("2025-2026" or one year), or Mars years with the "mars-" prefix. */
export function marsSalesPeriod(period: string): { where: { year: { in: number[] } } | { marsYear: { in: number[] } }; mars: boolean; years: number[]; name: string } {
  const mars = period.startsWith("mars-");
  const years = period.replace("mars-", "").split("-").map(Number);
  return { where: mars ? { marsYear: { in: years } } : { year: { in: years } }, mars, years, name: `${mars ? "Mars" : "Calendar"} ${years.join("-")}` };
}

/** The Detail a script asks for, or null when it is not one of the three. A script made before the setting existed sends none and has no item
 *  columns, so it keeps its one line per customer. */
export function marsSalesDetail(value: string | null): MarsSalesDetail | null {
  const asked = value?.trim().toLowerCase();
  return asked ? MARS_SALES_DETAIL.find((detail) => detail.toLowerCase() === asked) ?? null : "Customer";
}

const MEASURES = ["units", "cases", "ssu", "volumeKg", "revenue"] as const;
const LINE_FIELDS = [
  "year", "month", "marsYear", "marsPeriod", "saleType", "salesTeam", "stockpoint", "customerId", "customerName", "customerType", "channel", "tradeChannel", "pineChannel",
  "mainRegion", "region", "territory", "location", "outletStatus",
] as const satisfies readonly (keyof MarsSaleRow)[];
const ITEM_FIELDS = ["category", "brand", "itemCode", "itemName"] as const satisfies readonly (keyof MarsSaleRow)[];
const KEPT: Record<MarsSalesDetail, readonly string[]> = { Product: ITEM_FIELDS, Category: ["category"], Customer: [] };
/** Each month is read in this many parts, split by customer: a month replaced half way through a download then never repeats or loses a customer. */
const PARTS = 4;

const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");

function selectList(detail: MarsSalesDetail): { fields: Prisma.Sql; groupBy: Prisma.Sql } {
  const kept = [...LINE_FIELDS, ...KEPT[detail]];
  const blank = ITEM_FIELDS.filter((name) => !KEPT[detail].includes(name)).map((name) => `'' AS "${name}"`);
  return {
    fields: Prisma.raw([quoted(kept), ...blank, ...MEASURES.map((name) => `SUM("${name}")::float8 AS "${name}"`)].join(", ")),
    groupBy: Prisma.raw(quoted(kept)),
  };
}

export async function openMarsPineSales(period: string, detail: MarsSalesDetail): Promise<{ label: string; syncedAt: Date | null; batches: () => AsyncGenerator<MarsSaleRow[]> }> {
  const { where, mars, years, name: periodName } = marsSalesPeriod(period);
  const [stored, latest] = await Promise.all([
    prisma.marsPineSale.groupBy({ by: ["year", "month"], where, orderBy: [{ year: "asc" }, { month: "asc" }] }),
    prisma.marsPineSale.aggregate({ where, _max: { syncedAt: true } }),
  ]);
  const { fields, groupBy } = selectList(detail);
  async function* batches() {
    for (const { year, month } of stored) {
      for (let part = 0; part < PARTS; part += 1) {
        yield await reading(
          (db) => db.$queryRaw<MarsSaleRow[]>(Prisma.sql`
            SELECT ${fields} FROM "MarsPineSale"
            WHERE year = ${year} AND month = ${month} ${mars ? Prisma.sql`AND "marsYear" = ANY(${years})` : Prisma.empty} AND (hashtext("customerId") & ${PARTS - 1}) = ${part}
            GROUP BY ${groupBy}`),
          { parallel: false }
        );
      }
    }
  }
  const name = ({ year, month }: { year: number; month: number }) => `${year}-${String(month).padStart(2, "0")}`;
  return {
    label: stored.length ? `${periodName}: ${name(stored[0])} to ${name(stored[stored.length - 1])}, by ${detail.toLowerCase()}` : "",
    syncedAt: latest._max.syncedAt,
    batches,
  };
}
