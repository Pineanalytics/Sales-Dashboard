/** The day in Nairobi, "2026-12-31". */
export const nairobiDay = (at: Date): string => new Date(at.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

/** The month of `day` and the ones before it, oldest first: ("2026-01-05", 2) gives 2025-12 and 2026-01. */
export function monthsBack(day: string, count: number): string[] {
  const at = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, i) => at - count + 1 + i).map((n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`);
}
