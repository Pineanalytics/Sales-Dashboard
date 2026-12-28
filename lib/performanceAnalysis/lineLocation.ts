// The stored SAP lines name the brand ("Bidco") and the warehouse the goods left from; the warehouse gives the location, so the branch
// principal ("Bidco-Nyeri") is put back together here for the principal filter and session scope.
import { prisma } from "@/lib/db";

// The same combinations scripts/db-bridge/transform/buildMonthlySales.ts files under another location.
const FIXUPS = new Map([
  ["eabl-nairobi", "EABL-Nyahururu"],
  ["premier-machakos", "Premier-Nairobi"],
  ["suntory-machakos", "Suntory-Nairobi"],
  ["suntory-nyahururu", "Suntory-Nairobi"],
]);

export function branchPrincipal(brand: string, location: string): string {
  const name = `${brand}-${location}`;
  return FIXUPS.get(name.toLowerCase()) ?? name;
}

/** Returns "the branch principal of this line". A warehouse not in the list counts as Nairobi, as when the lines were built. */
export async function loadLineLocator(): Promise<(line: { principal: string; warehouse: string }) => string> {
  const rows = await prisma.warehouse.findMany({ select: { warehouseCode: true, warehouseName: true, location: true } });
  const locations = new Map<string, string>();
  for (const row of rows) {
    locations.set(row.warehouseCode, row.location);
    locations.set(row.warehouseName, row.location);
  }
  return (line) => branchPrincipal(line.principal, locations.get(line.warehouse) ?? "Nairobi");
}
