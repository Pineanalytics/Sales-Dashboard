// Builds the per-principal P&L from the SAP ledger rows that scripts/pl-bridge stores (PLEntry).
//
// What SAP gives us. Every P&L journal line carries a Profit Centre (JDT1.ProfitCode), and the profit centres are the
// brands: Mars, EABL, UPFIEL, Santury (Suntory), UNILEVER, Weetabix, PROM (Promasidor)... Two things were wrong with using
// them as they come:
//   1. Their names are not always the dashboard's brand names (UPFIEL vs Upfield, Santury vs Suntory, PROM vs Promasidor,
//      UKL INT vs Ukl), so the principal filter missed those brands, and the P&L view compared "Mars" with the filter's
//      "mars", so it missed every brand, which is why a filtered P&L came out blank.
//   2. A large part of the cost is booked to no brand at all: on 2026 year to date, KES 145M of expenses sit on the profit
//      centre "N/APP" (salaries 127M, other admin, depreciation, rent) and KES -34M of supplier-discount refunds on no profit
//      centre. A brand's own P&L was therefore overstated, and the all-principal total did not belong to anyone.
//
// What this does. It maps each profit centre to its dashboard brand, keeps what SAP booked to the brand as DIRECT, and
// spreads the costs booked to no brand over the brands as ALLOCATED, month by month, in proportion to each brand's share of
// that month's revenue. Revenue is the base because it is the one figure every brand has and it moves with the volume a
// brand puts through the shared warehouse, vehicles and head office. The allocation only moves amounts between brands: the
// rows add up to exactly the ledger, line for line.
import { normalizePrincipalKey } from "./normalize";
import type { MonthlyPLRow, PLLineType } from "./types";

/** A stored PLEntry row: `principal` here is the SAP profit centre. */
export interface PLEntryRow {
  year: string;
  month: string;
  monthIndex: number;
  principal: string;
  accountCode: string;
  accountName: string;
  lineType: PLLineType;
  amount: number;
}

export interface PLBrand {
  key: string;
  name: string;
}

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Profit centres whose names differ from the dashboard's brand name, by squashed profit-centre code. The key is what
 *  normalizePrincipalKey gives the sales principals ("Suntory-Nairobi" -> "suntory", "Ukl-Intl-Nairobi" -> "ukl"). */
const BRAND_ALIASES: Record<string, PLBrand> = {
  santury: { key: "suntory", name: "Suntory" },
  upfiel: { key: "upfield", name: "Upfield" },
  prom: { key: "promasidor", name: "Promasidor" },
  uklint: { key: "ukl", name: "Ukl Intl" },
  bic: { key: "bic", name: "Bic" },
  efl: { key: "efl", name: "EFL" },
  eabl: { key: "eabl", name: "EABL" },
  unilever: { key: "unilever", name: "Unilever" },
};

/** Profit centres that are not a brand: SAP's "not applicable" centres, the General Centres and no centre at all. */
function isSharedCentre(code: string): boolean {
  const s = squash(code);
  return s === "" || s === "napp" || s === "nap" || s === "none" || s === "unassigned" || s.startsWith("centrz");
}

/** The dashboard brand a profit centre belongs to, or null when it is a shared (no-brand) centre. A profit centre with no
 *  alias is its own brand under its own name. */
export function brandForProfitCentre(code: string): PLBrand | null {
  if (isSharedCentre(code)) return null;
  const alias = BRAND_ALIASES[squash(code)];
  if (alias) return alias;
  const name = code.trim();
  return { key: normalizePrincipalKey(name), name };
}

export const UNALLOCATED: PLBrand = { key: "unallocated", name: "Unallocated" };

/** Turns the stored profit-centre rows into the dashboard's per-brand P&L rows (DIRECT plus ALLOCATED). */
export function allocatePL(entries: PLEntryRow[]): MonthlyPLRow[] {
  const out = new Map<string, MonthlyPLRow>();
  const add = (entry: PLEntryRow, brand: PLBrand, basis: "DIRECT" | "ALLOCATED", amount: number) => {
    const key = `${entry.year}|${entry.monthIndex}|${brand.key}|${entry.accountCode}|${entry.lineType}|${basis}`;
    const existing = out.get(key);
    if (existing) existing.amount += amount;
    else {
      out.set(key, {
        year: entry.year,
        month: entry.month,
        monthIndex: entry.monthIndex,
        principal: brand.name,
        principalKey: brand.key,
        basis,
        accountCode: entry.accountCode,
        accountName: entry.accountName,
        lineType: entry.lineType,
        amount,
      });
    }
  };

  const shared: PLEntryRow[] = [];
  const revenueByMonth = new Map<string, Map<string, { brand: PLBrand; revenue: number }>>();
  for (const entry of entries) {
    const brand = brandForProfitCentre(entry.principal);
    if (!brand) {
      shared.push(entry);
      continue;
    }
    add(entry, brand, "DIRECT", entry.amount);
    if (entry.lineType === "REVENUE") {
      const month = `${entry.year}|${entry.monthIndex}`;
      const brands = revenueByMonth.get(month) ?? new Map<string, { brand: PLBrand; revenue: number }>();
      const slot = brands.get(brand.key) ?? { brand, revenue: 0 };
      slot.revenue += entry.amount;
      brands.set(brand.key, slot);
      revenueByMonth.set(month, brands);
    }
  }

  for (const entry of shared) {
    const brands = Array.from(revenueByMonth.get(`${entry.year}|${entry.monthIndex}`)?.values() ?? []).filter((b) => b.revenue > 0);
    const total = brands.reduce((sum, b) => sum + b.revenue, 0);
    if (total <= 0) {
      // A month with no brand revenue has nobody to carry the cost: keep it visible, not dropped.
      add(entry, UNALLOCATED, "ALLOCATED", entry.amount);
      continue;
    }
    for (const b of brands) add(entry, b.brand, "ALLOCATED", (entry.amount * b.revenue) / total);
  }

  return Array.from(out.values());
}
