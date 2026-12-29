// The sales team's monthly targets as an editable table: the figures a rep can have, the daily target they come to, how a typed figure is
// read, and what a save may hold. Pure, and shared by the admin page and the route behind it.

/** The line that stands for the whole principal, and its figure for one working day, which is always worked out (dayFigures) and never kept.
 *  Any other line is a focus product ("PET"): it comes from the workbook, and only the report shows it. */
export const WHOLE_LINE = "MTD";
export const DAILY_LINE = "DAILY";

export const TARGET_FIELDS = [
  { field: "volume", label: "Volume (cases)" },
  { field: "value", label: "Value (KES)" },
  { field: "lppc", label: "LPPC" },
  { field: "dropSize", label: "Drop size" },
  { field: "coverage", label: "Coverage" },
  { field: "productivity", label: "Productive outlets" },
] as const;
export type TargetField = (typeof TARGET_FIELDS)[number]["field"];
export type TargetFigures = Record<TargetField, number | null>;

const FIELD_NAMES = TARGET_FIELDS.map((f) => f.field);

/** A month's target for one working day. LPPC and drop size are averages, so a day's is the month's. */
export function dayFigures(month: TargetFigures, workingDays: number): TargetFigures {
  const perDay = (value: number | null) => (value === null || workingDays === 0 ? null : value / workingDays);
  return { volume: perDay(month.volume), value: perDay(month.value), lppc: month.lppc, dropSize: month.dropSize, coverage: perDay(month.coverage), productivity: perDay(month.productivity) };
}

/** One rep's whole-month target for a principal, with the rep behind it, as the page shows it. */
export interface TargetTableRow extends TargetFigures {
  id: string;
  userId: string;
  /** The rep's name on the roster, which the report uses, or the workbook's where the roster does not have them. */
  sfaName: string;
  /** The workbook's name for this user id, only when the roster has someone else under it. */
  workbookName: string | null;
  onRoster: boolean;
  /** The SAP salesperson the rep's sales are under, and their SAP code. Null when SAP has no such salesperson. */
  sapName: string | null;
  sapCode: string | null;
  /** The distributor whose stock the rep sells, if any. */
  distributor: string | null;
  principal: string;
  /** Worked out by the upload and not typed in the workbook. */
  inferred: boolean;
}

export const compareTargetRows = (a: TargetTableRow, b: TargetTableRow): number =>
  a.principal.localeCompare(b.principal) || a.sfaName.localeCompare(b.sfaName) || a.userId.localeCompare(b.userId);

export const lineLabel = (lineItem: string): string => (lineItem === WHOLE_LINE ? "Whole month" : lineItem === DAILY_LINE ? "One working day" : lineItem);

export const formatFigure = (value: number | null): string => (value === null ? "" : value.toLocaleString("en-US", { maximumFractionDigits: 2 }));

/** A typed figure: empty is no target (null), and undefined means it is not a figure. Commas count only as thousands separators, so that
 *  "1,5" is refused and not read as 15. */
export function parseFigure(text: string): number | null | undefined {
  const typed = text.trim();
  if (!typed) return null;
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$|^\.\d+$/.test(typed)) return undefined;
  return Number(typed.replace(/,/g, ""));
}

export interface TargetEdits {
  updates: { id: string; figures: Partial<TargetFigures> }[];
  removes: string[];
  add: { month: string; userId: string; principal: string; figures: TargetFigures } | null;
}

export class TargetEditError extends Error {}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const isMonth = (value: string) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);

function readFigures(value: unknown): Partial<TargetFigures> {
  const figures: Partial<TargetFigures> = {};
  for (const [field, figure] of Object.entries((value ?? {}) as Record<string, unknown>)) {
    if (!FIELD_NAMES.includes(field as TargetField)) throw new TargetEditError(`"${field}" is not a target figure.`);
    if (figure !== null && !(typeof figure === "number" && Number.isFinite(figure) && figure >= 0)) throw new TargetEditError("A target must be a number of zero or more, or empty.");
    figures[field as TargetField] = figure as number | null;
  }
  return figures;
}

/** Reads the body of a save. */
export function readTargetEdits(body: unknown): TargetEdits {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const updates = (Array.isArray(input.updates) ? input.updates : []).map((u) => ({ id: text((u as Record<string, unknown>)?.id), figures: readFigures((u as Record<string, unknown>)?.figures) }));
  const removes = (Array.isArray(input.removes) ? input.removes : []).map(text);
  if (updates.some((u) => !u.id) || removes.some((id) => !id)) throw new TargetEditError("A change does not say which target it is for.");
  let add: TargetEdits["add"] = null;
  if (input.add) {
    const row = input.add as Record<string, unknown>;
    const month = text(row.month);
    if (!isMonth(month) || !text(row.userId) || !text(row.principal)) throw new TargetEditError("Choose the rep and the principal.");
    const figures = { volume: null, value: null, lppc: null, dropSize: null, coverage: null, productivity: null, ...readFigures(row.figures) };
    if (Object.values(figures).every((v) => v === null)) throw new TargetEditError("Type at least one figure.");
    add = { month, userId: text(row.userId), principal: text(row.principal), figures };
  }
  if (updates.length === 0 && removes.length === 0 && !add) throw new TargetEditError("There is nothing to save.");
  return { updates, removes, add };
}

export type FigureChanges = Partial<Record<TargetField, { old: number | null; new: number | null }>>;

/** The figures that move from one state to the other. */
export function figureChanges(before: TargetFigures | null, after: Partial<TargetFigures> | null): FigureChanges {
  const changes: FigureChanges = {};
  for (const field of FIELD_NAMES) {
    const old = before?.[field] ?? null;
    const next = after === null ? null : after[field] === undefined ? old : after[field]!;
    if (old !== next) changes[field] = { old, new: next };
  }
  return changes;
}

interface AuditEntry {
  action: string;
  month: string;
  principal: string;
  userId: string | null;
  repName: string | null;
  lineItem: string | null;
}

/** The targets changed by hand since each month and principal was last uploaded, given its history oldest first. */
export function editedSinceUpload(history: AuditEntry[]): AuditEntry[] {
  const edited = new Map<string, Map<string, AuditEntry>>();
  for (const entry of history) {
    const key = `${entry.month}|${entry.principal}`;
    if (entry.action === "UPLOAD") edited.delete(key);
    else edited.set(key, (edited.get(key) ?? new Map<string, AuditEntry>()).set(`${entry.userId}|${entry.lineItem}`, entry));
  }
  return [...edited.values()].flatMap((entries) => [...entries.values()]);
}
