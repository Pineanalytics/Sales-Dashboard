// What the daily product and sales check finds (scripts/db-bridge/data-check/run.ts), stored whole in DataCheckRun and shown on Admin > Data checks.

export interface ProductAdded {
  itemNo: string;
  name: string;
  principal: string;
  packSize: number | null;
  why: string;
}

export interface ProductUpdated {
  itemNo: string;
  name: string;
  field: "Name" | "Pack size" | "Cost price";
  from: string;
  to: string;
}

export type ProductReviewKind = "NO_PRINCIPAL" | "PACK_DIFFERS" | "OTHER_PRINCIPAL" | "NOT_IN_SAP";

export interface ProductReview {
  itemNo: string;
  name: string;
  kind: ProductReviewKind;
  detail: string;
  /** SAP sales of the item over the months checked. */
  sales: number;
  onHand: number;
}

export interface ProductCheck {
  sapItems: number;
  products: number;
  sapReadAt: string | null;
  /** Set when nothing was changed, with the reason. */
  skipped: string | null;
  added: ProductAdded[];
  updated: ProductUpdated[];
  review: ProductReview[];
}

/** Why SAP sales are not on the dashboard. The amounts of a month add up to SAP less the dashboard. */
export type MissReason = "PRODUCT" | "BRANCH" | "OFF" | "ADDED" | "RECON";

export interface SalesFinding {
  /** WAREHOUSE and GROUPING sales are counted, but may be under the wrong branch or principal. */
  reason: MissReason | "WAREHOUSE" | "GROUPING";
  month: string; // YYYY-MM
  /** The item, principal or warehouse. */
  key: string;
  name: string;
  /** The principal the sales belong to, where it is known. */
  principal: string | null;
  branches: string[];
  amount: number;
}

export interface SalesMonthCheck {
  month: string;
  /** The last day compared, for the month still running. */
  to: string | null;
  sap: number;
  dashboard: number;
  missing: Record<MissReason, number>;
}

export interface RepFinding {
  month: string;
  sapName: string;
  principals: string[];
  amount: number;
}

export interface SalesCheck {
  linesReadAt: string | null;
  months: SalesMonthCheck[];
  findings: SalesFinding[];
  /** Counted under the principal, but under no rep on the roster. */
  reps: RepFinding[];
}
