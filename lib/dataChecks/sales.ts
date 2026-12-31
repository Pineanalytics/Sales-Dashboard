// Compares SAP's sales with the dashboard's, month by month, and says why any are missing. Pure.
//
// SAP's side is the stored invoice and credit-note lines (SalesLine); the dashboard's is SalesRecord, or the daily figures up to the last full
// day for the month still running. Each line is placed the way the sales sync places it, so what is left over after the known reasons is a
// real difference: SAP was changed after the month closed, or an item was mapped after it.
import { allocatePrincipal } from "@/lib/principalRules";
import { normalizePrincipalKey } from "@/lib/normalize";
import { applyFixups } from "@/scripts/db-bridge/transform/buildRepSales";
import type { PrincipalStatus } from "./products";
import type { MissReason, RepFinding, SalesCheck, SalesFinding, SalesMonthCheck } from "./types";

export interface SalesGroup {
  month: string; // YYYY-MM
  itemCode: string;
  itemName: string;
  whsCode: string | null;
  amount: number;
}

export interface DashboardSales {
  month: string;
  principal: string; // "Bidco-Nyeri"
  revenue: number;
}

export interface RepSales {
  month: string;
  sapName: string;
  principal: string;
  revenue: number;
}

/** Rounding, on a closed month. */
const CLOSED_TOLERANCE = 100;
/** The running month moves between the two reads, so a small difference there is timing. */
const running = (amount: number) => Math.max(10_000, Math.abs(amount) * 0.005);

const NAIROBI = "Nairobi";

export function checkSales(input: {
  groups: SalesGroup[];
  dashboard: DashboardSales[];
  products: { itemNo: string; principal: string }[];
  /** Items added in this run: the sales sync has not seen them yet. */
  justAdded: Set<string>;
  warehouses: { warehouseCode: string; location: string }[];
  principals: PrincipalStatus[];
  repSales: RepSales[];
  roster: { employeeCode: string; sapName: string }[];
  /** The month still running and the last day compared in it. */
  current: { month: string; to: string } | null;
  linesReadAt: string | null;
}): SalesCheck {
  const brandOf = new Map(input.products.map((p) => [p.itemNo, p.principal.trim()]));
  const locationOf = new Map(input.warehouses.map((w) => [w.warehouseCode, w.location]));
  const statusOf = new Map(input.principals.map((p) => [p.principal, p.status]));

  const findings = new Map<string, SalesFinding>();
  const find = (reason: SalesFinding["reason"], month: string, key: string, name: string, principal: string | null, branch: string | null, amount: number) => {
    const id = `${reason}|${month}|${key}|${reason === "PRODUCT" ? "" : principal}`;
    const at = findings.get(id) ?? { reason, month, key, name, principal, branches: [], amount: 0 };
    at.amount += amount;
    if (branch && !at.branches.includes(branch)) at.branches.push(branch);
    findings.set(id, at);
  };

  const months = new Map<string, SalesMonthCheck>();
  const monthOf = (month: string) => {
    let at = months.get(month);
    if (!at) {
      at = { month, to: input.current?.month === month ? input.current.to : null, sap: 0, dashboard: 0, missing: { PRODUCT: 0, BRANCH: 0, OFF: 0, ADDED: 0, RECON: 0 } };
      months.set(month, at);
    }
    return at;
  };

  // SAP's sales that the sales sync would count, per month and principal.
  const expected = new Map<string, number>();
  for (const g of input.groups) {
    const month = monthOf(g.month);
    month.sap += g.amount;
    const location = g.whsCode ? locationOf.get(g.whsCode) : undefined;
    if (g.whsCode && location === undefined) find("WAREHOUSE", g.month, g.whsCode, "Not under Warehouses, so counted as Nairobi", null, NAIROBI, g.amount);
    const branch = location ?? NAIROBI;
    const brand = brandOf.get(g.itemCode);
    if (!brand) {
      month.missing.PRODUCT += g.amount;
      const rule = allocatePrincipal(g.itemCode, g.itemName);
      find("PRODUCT", g.month, g.itemCode, g.itemName, rule.rule ? rule.principal : null, branch, g.amount);
      continue;
    }
    const rule = allocatePrincipal(g.itemCode, g.itemName);
    if (rule.rule && normalizePrincipalKey(rule.principal) !== normalizePrincipalKey(brand)) find("GROUPING", g.month, g.itemCode, g.itemName, brand, branch, g.amount);
    const principal = applyFixups(`${brand}-${branch}`);
    if (!statusOf.has(principal)) {
      month.missing.BRANCH += g.amount;
      find("BRANCH", g.month, principal, "No such principal and branch under Principals", principal, branch, g.amount);
      continue;
    }
    if (input.justAdded.has(g.itemCode) && input.current?.month === g.month) {
      month.missing.ADDED += g.amount;
      find("ADDED", g.month, g.itemCode, g.itemName, principal, branch, g.amount);
      continue;
    }
    const key = `${g.month}|${principal}`;
    expected.set(key, (expected.get(key) ?? 0) + g.amount);
  }

  const stored = new Map<string, number>();
  for (const d of input.dashboard) {
    if (!months.has(d.month)) continue; // no invoice lines held for it, so nothing to compare with
    months.get(d.month)!.dashboard += d.revenue;
    const key = `${d.month}|${d.principal}`;
    stored.set(key, (stored.get(key) ?? 0) + d.revenue);
  }
  for (const key of new Set([...expected.keys(), ...stored.keys()])) {
    const [month, principal] = key.split("|");
    const sap = expected.get(key) ?? 0;
    const gap = sap - (stored.get(key) ?? 0);
    // A principal that is switched off keeps what was loaded while it was on.
    const reason: MissReason = statusOf.get(principal) === "Active" || !statusOf.has(principal) ? "RECON" : "OFF";
    months.get(month)!.missing[reason] += gap;
    const tolerance = input.current?.month === month ? running(sap) : CLOSED_TOLERANCE;
    if (Math.abs(gap) > tolerance) find(reason, month, principal, reason === "OFF" ? "Switched off under Principals" : gap > 0 ? "SAP is higher than the dashboard" : "The dashboard is higher than SAP", principal, null, gap);
  }

  // A rep is on the roster by the SAP name, or by the code the SAP name starts with ("PFL009-KEY ACCOUNTS").
  const squash = (value: string) => value.replace(/\s+/g, " ").trim().toUpperCase();
  const names = new Set(input.roster.map((r) => squash(r.sapName)).filter(Boolean));
  const codes = new Set(input.roster.map((r) => squash(r.employeeCode)).filter(Boolean));
  const reps = new Map<string, RepFinding>();
  for (const r of input.repSales) {
    const name = squash(r.sapName);
    if (names.has(name) || codes.has(name) || codes.has(name.split(/[-\s]/)[0])) continue;
    const key = `${r.month}|${name}`;
    const at = reps.get(key) ?? { month: r.month, sapName: r.sapName.replace(/\s+/g, " ").trim(), principals: [], amount: 0 };
    at.amount += r.revenue;
    if (!at.principals.includes(r.principal)) at.principals.push(r.principal);
    reps.set(key, at);
  }

  const order = (a: { month: string; amount: number }, b: { month: string; amount: number }) => b.month.localeCompare(a.month) || Math.abs(b.amount) - Math.abs(a.amount);
  return {
    linesReadAt: input.linesReadAt,
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    findings: [...findings.values()].filter((f) => Math.abs(f.amount) >= 1).map((f) => ({ ...f, branches: f.branches.sort() })).sort(order),
    reps: [...reps.values()].filter((r) => Math.abs(r.amount) >= 1).map((r) => ({ ...r, principals: r.principals.sort() })).sort(order),
  };
}
