// SAP vs SFA report: actual sales in SAP against each rep's targets, what the field systems recorded (coverage, productivity, customer
// classes), and the two sales figures side by side. Figures are per month, with a daily view. Types shared by the server and the page.

/** The field systems, one per SFA database. Pine holds both orders (delivered and invoiced later) and van sales. */
export type FieldSystem = "PINE" | "EABL" | "LEVERAGE" | "UPFIELD";

export const FIELD_SYSTEM_LABELS: Record<FieldSystem, string> = {
  PINE: "Pine SalesEdge",
  EABL: "EABL DMS",
  LEVERAGE: "Leverage (Centegy)",
  UPFIELD: "Upfield DataEdge",
};

export const REPORT_MAX_MONTHS = 12;

/** One month's working days: Monday to Saturday, public holidays out. `worked` counts up to the last day SAP holds. */
export interface MonthCalendar {
  month: string; // YYYY-MM
  workingDays: number;
  worked: number;
  toGo: number;
  inProgress: boolean;
}

/** What a target is measured on. SFA: reps selling a distributor's stock, which SAP invoiced to the distributor under another rep. Their
 *  targets stay out of every total set against SAP, or that stock would count twice. */
export type TargetBasis = "SAP" | "SFA";

interface SalesRepFields {
  month: string;
  principal: string;
  /** The salesperson as SAP names them; a van's two reps share one. */
  salesRep: string;
  /** The SFA reps selling under that name, and their user ids (the UserID of the targets workbook). */
  reps: string[];
  userIds: string[];
  group: string;
  mainLocation: string;
  teamLeader: string;
}

/** Report 1: SAP actual sales against target. */
export interface SalesRow extends SalesRepFields {
  targetCases: number | null;
  targetValue: number | null;
  /** The target of one working day: the month's target divided by its working days. */
  dailyTargetCases: number | null;
  dailyTargetValue: number | null;
  /** SAP invoices less credit notes, excluding VAT. */
  actualCases: number;
  actualValue: number;
  targetBasis: TargetBasis;
  /** The sales, SAP's or the SFA's by `targetBasis`, that have a target to answer to, null where there is none. Achievement uses these, so a total never sets every rep's
   *  sales against the targets of a few. */
  targetedCases: number | null;
  targetedValue: number | null;
}

/** Report 2: what the rep did in the field, one row per SFA rep. */
export interface CoverageRow {
  month: string;
  principal: string;
  rep: string;
  userId: string | null;
  salesRep: string;
  group: string;
  role: string;
  mainLocation: string;
  teamLeader: string;
  system: FieldSystem;
  /** Different outlets the rep called on in the month, whatever they sell there. Null where the system records only sales. */
  visited: number | null;
  /** True where the month's call log is no longer kept, so `visited` is worked out from the monthly coverage figures. */
  visitedEstimated: boolean;
  /** Calls made, for everything the rep sells: an outlet called on twice counts twice. Null without a call log. */
  visits: number | null;
  /** Days with sales on which the call log holds nothing, so calls without a sale are missing. */
  logGapDays: number;
  /** Different outlets that bought this principal, and the buying calls (an outlet on two days counts twice). */
  bought: number;
  buyingCalls: number;
  lines: number;
  cases: number | null;
  value: number;
  targetCoverage: number | null;
  targetProductive: number | null;
  targetLppc: number | null;
  targetDropSize: number | null;
}

/** A rep's month over the principals asked for, whose calls add up across reps: CoverageRow repeats them on each principal's row. */
export interface RepCoverageRow extends Omit<CoverageRow, "principal" | "targetCoverage" | "targetProductive" | "targetLppc" | "targetDropSize"> {
  principals: string[];
}

/** The outlets and buying calls behind a CoverageRow. */
export interface CoverageIds {
  outlets: Set<number>;
  calls: Set<number>;
}

/** Report 3: SFA sales against SAP. */
export interface CompareRow extends SalesRepFields {
  /** Orders and van sales the rep's own system recorded. */
  sfaCases: number | null;
  sfaValue: number;
  /** Of which van sales, which SAP books as stock issued to the van and not sale by sale. */
  vanValue: number;
  /** Sales of the indirect (secondary) teams. They sell stock already invoiced to a distributor, so they are never compared with SAP. */
  indirectValue: number;
  /** Orders whose reference is on no SAP invoice. */
  notInSapOrders: number;
  notInSapValue: number;
  invoicedCases: number;
  invoicedValue: number;
  creditCases: number;
  creditValue: number;
  sapCases: number;
  sapValue: number;
  /** The part of the SAP figures that has an SFA side to set it against: null where no SFA holds the principal that month (EABL, Leverage and
   *  DataEdge start in October 2026), or holds it without cases. Percentages and differences use these, so a total compares like with like. */
  comparedSapCases: number | null;
  comparedSapValue: number | null;
}

/** A focus line (a product classification with its own target, such as PET). */
export interface FocusRow extends SalesRepFields {
  lineItem: string;
  targetCases: number | null;
  targetValue: number | null;
  actualCases: number;
  actualValue: number;
  /** Different outlets that bought the line, from the SFA. */
  bought: number;
}

export interface ClassRow {
  month: string;
  principal: string;
  rep: string;
  salesRep: string;
  userId: string | null;
  mainLocation: string;
  channel: string;
  segment: string;
  region: string;
  territory: string;
  outlets: number;
  buyingCalls: number;
  lines: number;
  cases: number | null;
  value: number;
}

export interface DailyRow {
  date: string; // YYYY-MM-DD
  principal: string;
  salesRep: string;
  targetValue: number | null;
  targetBasis: TargetBasis;
  /** Sales of an indirect team that day, in none of the SFA figures below. */
  indirectValue: number;
  sapCases: number;
  sapValue: number;
  sfaCases: number | null;
  sfaValue: number;
  buyingCalls: number;
  lines: number;
}

/** Calls per day belong to the rep and not to a principal, so they are kept apart from DailyRow. */
export interface DailyVisitRow {
  date: string;
  salesRep: string;
  visits: number;
}

/** A target as the workbook gives it, one row per rep, principal and line. */
export interface TargetLine {
  month: string;
  userId: string;
  repName: string;
  principal: string;
  lineItem: string;
  volume: number | null;
  value: number | null;
  lppc: number | null;
  dropSize: number | null;
  coverage: number | null;
  productivity: number | null;
  inferred: boolean;
}

export interface UnmappedProduct {
  code: string;
  name: string;
  /** Placed by the item code, or null where no rule fits: those sales are in no principal and so left out of the report. */
  principal: string | null;
  sfaValue: number;
  sapValue: number;
}

export interface RepReport {
  months: MonthCalendar[];
  sales: SalesRow[];
  coverage: CoverageRow[];
  /** Server only: what lib/repReport/repCoverage.ts counts a rep's principals together with. */
  coverageIds: Map<CoverageRow, CoverageIds>;
  compare: CompareRow[];
  focus: FocusRow[];
  classes: ClassRow[];
  daily: DailyRow[];
  dailyVisits: DailyVisitRow[];
  targets: TargetLine[];
  /** Products sold that have no principal in Product Master. */
  unmapped: UnmappedProduct[];
}

export interface RepReportMeta {
  /** The last day each side holds. */
  sapAsOf: string | null;
  sfaAsOf: string | null;
}

/** What the page receives: the monthly rows whole, the customer classes and days summed up. */
export interface RepReportResponse {
  meta: RepReportMeta;
  months: MonthCalendar[];
  sales: SalesRow[];
  coverage: CoverageRow[];
  compare: CompareRow[];
  focus: FocusRow[];
  classes: ClassSummary[];
  daily: DaySummary[];
  salesReps: string[];
  unmapped: UnmappedProduct[];
}

export interface ClassSummary {
  kind: "class" | "location";
  /** Channel and outlet type, or region and territory. */
  first: string;
  second: string;
  /** Average per month: an outlet buying in two months is one outlet in each. */
  outlets: number;
  buyingCalls: number;
  lines: number;
  cases: number | null;
  value: number;
}

export interface DaySummary {
  date: string;
  targetValue: number | null;
  /** The sales of the reps behind that target. */
  targetedValue: number | null;
  sapCases: number;
  sapValue: number;
  sfaCases: number | null;
  sfaValue: number;
  visits: number | null;
  buyingCalls: number;
  lines: number;
}
