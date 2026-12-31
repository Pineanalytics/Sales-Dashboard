// Keeps Product Master in step with SAP's item list. Pure.
//
// Added on its own: a SAP item missing from Product Master whose principal is certain, and which the dashboard has a principal row for. Certain is
// a name rule (Afripop is Bidco's), a code series that already belongs to one principal, or, for a series not held yet, a code rule.
// Updated on its own: the name, always. The pack size and cost price only when SAP changed them and the stored value was SAP's own: some are
// set by hand on purpose (SAP has 1 for Bennet's packs of 24) and cases are worked out from them.
// The principal of an existing item is never changed. Everything unclear is listed for a person to decide.
import { allocatePrincipal, findProductPrincipalConflicts } from "@/lib/principalRules";
import type { ProductAdded, ProductReview, ProductUpdated } from "./types";

export interface MasterProduct {
  itemNo: string;
  itemDescription: string | null;
  packSize: number | null;
  costPrice: number | null;
  principal: string;
}

export interface SapProduct {
  itemCode: string;
  itemName: string | null;
  unitsPerPurchaseUnit: number | null;
  /** SAP's Purchase Price list, including VAT. */
  purchasePrice: number | null;
  purchaseUom: string | null;
  onHand: number | null;
  /** Switched off in SAP. */
  frozen: boolean | null;
}

/** What SAP said the last time, to tell a change in SAP from a value set by hand. */
export interface SeenProduct {
  itemNo: string;
  packSize: number | null;
  purchasePrice: number | null;
}

export interface PrincipalStatus {
  principal: string; // "Bidco-Nyeri"
  location: string;
  status: string;
}

export interface NewProduct {
  itemNo: string;
  itemDescription: string;
  size: string | null;
  packSize: number | null;
  costPrice: number | null;
  principal: string;
}

export interface ProductPlan {
  create: NewProduct[];
  update: { itemNo: string; itemDescription?: string; packSize?: number; costPrice?: number }[];
  seen: SeenProduct[];
  added: ProductAdded[];
  updated: ProductUpdated[];
  review: ProductReview[];
}

const VAT = 1.16;
/** Below this share of a code series, its main principal is not certain enough to use without asking. */
const SERIES_SHARE = 0.95;

const same = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < 0.005;
const positive = (n: number | null) => (n !== null && Number.isFinite(n) && n > 0 ? n : null);
const text = (value: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
const series = (code: string) => /^[A-Za-z]+/.exec(code.trim())?.[0].toUpperCase() ?? "";
const show = (n: number) => String(Math.round(n * 100) / 100);

/** The principal of a new item, or why it is not certain. */
export function placeNewItem(code: string, name: string, bySeries: Map<string, Map<string, number>>): { principal: string; why: string } | { principal: null; why: string } {
  const rule = allocatePrincipal(code, name);
  if (rule.rule?.field === "name") return { principal: rule.principal, why: `Name starts with ${rule.rule.prefix}` };
  const prefix = series(code);
  const counts = [...(bySeries.get(prefix) ?? [])].sort((a, b) => b[1] - a[1]);
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  if (total === 0 && rule.rule) return { principal: rule.principal, why: `${rule.rule.prefix} items belong to ${rule.principal}` };
  if (total === 0) return { principal: null, why: "Neither its code nor its name says whose it is" };
  if (counts[0][1] / total < SERIES_SHARE) return { principal: null, why: `${prefix} items are split between ${counts.map(([p]) => p).join(", ")}` };
  return { principal: counts[0][0], why: `${prefix} items belong to ${counts[0][0]}` };
}

export function planProducts(input: {
  products: MasterProduct[];
  sapItems: SapProduct[];
  seen: SeenProduct[];
  principals: PrincipalStatus[];
  /** SAP sales per item over the months checked, so the items that matter come first. */
  sales: Map<string, number>;
}): ProductPlan {
  const { products, sapItems, principals, sales } = input;
  const master = new Map(products.map((p) => [p.itemNo, p]));
  const seenBefore = new Map(input.seen.map((s) => [s.itemNo, s]));
  const sapCodes = new Set(sapItems.map((s) => s.itemCode));
  const known = (brand: string) => principals.some((p) => p.principal === `${brand}-${p.location}`);

  // A name rule's items (Bidco's Afripop in Suntory's SUN series) say nothing about the rest of the series.
  const bySeries = new Map<string, Map<string, number>>();
  for (const p of products) {
    if (!p.principal.trim() || allocatePrincipal(p.itemNo, p.itemDescription).rule?.field === "name") continue;
    const counts = bySeries.get(series(p.itemNo)) ?? new Map<string, number>();
    counts.set(p.principal, (counts.get(p.principal) ?? 0) + 1);
    bySeries.set(series(p.itemNo), counts);
  }

  const plan: ProductPlan = { create: [], update: [], seen: [], added: [], updated: [], review: [] };
  const review = (itemNo: string, name: string, kind: ProductReview["kind"], detail: string, onHand: number | null) =>
    plan.review.push({ itemNo, name, kind, detail, sales: sales.get(itemNo) ?? 0, onHand: onHand ?? 0 });

  for (const item of sapItems) {
    const name = text(item.itemName);
    const pack = positive(item.unitsPerPurchaseUnit);
    const price = positive(item.purchasePrice);
    plan.seen.push({ itemNo: item.itemCode, packSize: pack, purchasePrice: price });

    const current = master.get(item.itemCode);
    if (!current) {
      // Codes that were opened and never used, or are switched off, are not worth a row.
      if ((!name || item.frozen) && !sales.get(item.itemCode) && !item.onHand) continue;
      const placed = placeNewItem(item.itemCode, name, bySeries);
      if (placed.principal === null || !known(placed.principal)) {
        review(item.itemCode, name, "NO_PRINCIPAL", placed.principal === null ? placed.why : `${placed.why}, which is not set up under Principals`, item.onHand);
        continue;
      }
      plan.create.push({ itemNo: item.itemCode, itemDescription: name, size: text(item.purchaseUom) || null, packSize: pack, costPrice: price === null ? null : price / VAT, principal: placed.principal });
      plan.added.push({ itemNo: item.itemCode, name, principal: placed.principal, packSize: pack, why: placed.why });
      continue;
    }

    const change: ProductPlan["update"][number] = { itemNo: item.itemCode };
    const note = (field: ProductUpdated["field"], from: string, to: string) => plan.updated.push({ itemNo: item.itemCode, name: name || text(current.itemDescription), field, from, to });
    if (name && name !== text(current.itemDescription)) {
      change.itemDescription = name;
      note("Name", text(current.itemDescription), name);
    }
    const before = seenBefore.get(item.itemCode);
    if (pack !== null && !same(pack, current.packSize)) {
      if (current.packSize === null || (before && same(before.packSize, current.packSize))) {
        change.packSize = pack;
        note("Pack size", current.packSize === null ? "" : show(current.packSize), show(pack));
      } else {
        review(item.itemCode, name, "PACK_DIFFERS", `Pack size is ${show(current.packSize)} here and ${show(pack)} in SAP`, item.onHand);
      }
    }
    if (price !== null) {
      // Older rows hold the price with VAT, newer ones without: a change keeps the row's own basis.
      const was = before?.purchasePrice ?? null;
      const next = current.costPrice === null ? price / VAT : was === null || same(was, price) ? null : same(current.costPrice, was) ? price : same(current.costPrice, was / VAT) ? price / VAT : null;
      if (next !== null) {
        change.costPrice = next;
        note("Cost price", current.costPrice === null ? "" : show(current.costPrice), show(next));
      }
    }
    if (Object.keys(change).length > 1) plan.update.push(change);
  }

  const onHand = new Map(sapItems.map((s) => [s.itemCode, s.onHand]));
  for (const p of products) if (!sapCodes.has(p.itemNo)) review(p.itemNo, text(p.itemDescription), "NOT_IN_SAP", `Listed under ${p.principal} but SAP has no such item`, null);
  for (const c of findProductPrincipalConflicts(products)) {
    review(c.itemNo, text(c.itemDescription), "OTHER_PRINCIPAL", `Under ${c.currentPrincipal}, but its ${c.rule.field} says ${c.suggestedPrincipal}`, onHand.get(c.itemNo) ?? null);
  }
  plan.review.sort((a, b) => Math.abs(b.sales) - Math.abs(a.sales) || b.onHand - a.onHand || a.itemNo.localeCompare(b.itemNo));
  return plan;
}
