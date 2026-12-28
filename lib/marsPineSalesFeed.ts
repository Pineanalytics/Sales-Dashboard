// Reads MarsPineSale for the "Mars Sales (Pine)" data feed, one calendar month at a time: about 850,000 rows for two years, too many to
// hold at once. Server-only.
import { prisma } from "@/lib/db";
import type { MarsSaleRow } from "@/lib/marsPineSales";

/** The rows a period asks for: calendar years ("2025-2026" or one year), or Mars years with the "mars-" prefix. */
export function marsSalesPeriod(period: string): { where: { year: { in: number[] } } | { marsYear: { in: number[] } }; name: string } {
  const mars = period.startsWith("mars-");
  const years = period.replace("mars-", "").split("-").map(Number);
  return { where: mars ? { marsYear: { in: years } } : { year: { in: years } }, name: `${mars ? "Mars" : "Calendar"} ${years.join("-")}` };
}

export async function openMarsPineSales(period: string): Promise<{ label: string; syncedAt: Date | null; months: () => AsyncGenerator<MarsSaleRow[]> }> {
  const { where, name: periodName } = marsSalesPeriod(period);
  const [stored, latest] = await Promise.all([
    prisma.marsPineSale.groupBy({ by: ["year", "month"], where, orderBy: [{ year: "asc" }, { month: "asc" }] }),
    prisma.marsPineSale.aggregate({ where, _max: { syncedAt: true } }),
  ]);
  async function* months() {
    for (const { year, month } of stored) {
      yield await prisma.marsPineSale.findMany({ where: { ...where, year, month }, orderBy: { id: "asc" } });
    }
  }
  const name = ({ year, month }: { year: number; month: number }) => `${year}-${String(month).padStart(2, "0")}`;
  return {
    label: stored.length ? `${periodName}: ${name(stored[0])} to ${name(stored[stored.length - 1])}` : "",
    syncedAt: latest._max.syncedAt,
    months,
  };
}
