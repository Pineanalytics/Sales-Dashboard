// Reads the Target Management workbook (its TargetsRaw sheet, or any sheet with the same headers) into rep targets. Pure: no I/O.
import * as XLSX from "xlsx";
import { daysOfMonth, isSellingDay } from "./calendar";
import { canonicalPrincipal } from "./names";
import type { TargetLine } from "./types";

/** The line that stands for the whole principal, and its figure for one working day. */
export const WHOLE_LINE = "MTD";
export const DAILY_LINE = "DAILY";

export class RepTargetsParseError extends Error {}

export interface ParsedRepTargets {
  rows: TargetLine[];
  warnings: string[];
}

const HEADERS = {
  userId: ["userid"],
  repName: ["name", "fsrname"],
  principal: ["principal"],
  lineItem: ["lineitem", "metric"],
  volume: ["mtdvol", "vol", "volume"],
  value: ["mtdvalue", "value"],
  lppc: ["lppc"],
  dropSize: ["dropsize", "drop"],
  coverage: ["coverage", "vists", "visits"],
  productivity: ["productivity", "product"],
  inferred: ["inferred"],
  month: ["targetmonth", "month"],
} as const;
type Field = keyof typeof HEADERS;
const REQUIRED: Field[] = ["userId", "principal", "lineItem", "volume", "value", "month"];

const clean = (value: unknown) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function findColumns(row: unknown[]): Partial<Record<Field, number>> {
  const cells = row.map(clean);
  const found: Partial<Record<Field, number>> = {};
  for (const field of Object.keys(HEADERS) as Field[]) {
    const index = cells.findIndex((cell) => (HEADERS[field] as readonly string[]).includes(cell));
    if (index >= 0) found[field] = index;
  }
  return found;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : null;
}

/** A month cell: an Excel date serial, a date, or text such as "2026-12-01" or "Dec 2026". */
export function parseMonth(value: unknown): string | null {
  if (typeof value === "number" && value > 20_000 && value < 80_000) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86_400_000).toISOString().slice(0, 7);
  }
  const text = String(value ?? "").trim();
  const iso = /^(20\d{2})-(0[1-9]|1[0-2])/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}`;
  const named = /^([a-z]{3})[a-z]*[\s-]+(20\d{2})$/i.exec(text);
  const index = named ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(named[1].toLowerCase()) : -1;
  return index >= 0 ? `${named![2]}-${String(index + 1).padStart(2, "0")}` : null;
}

const sellingDays = (month: string) => daysOfMonth(month).filter(isSellingDay).length;

export function parseRepTargetRows(sheets: { name: string; rows: unknown[][] }[]): ParsedRepTargets {
  // TargetsRaw first; other sheets of the workbook repeat some of its headers.
  const ordered = [...sheets].sort((a, b) => Number(clean(b.name) === "targetsraw") - Number(clean(a.name) === "targetsraw"));
  for (const sheet of ordered) {
    for (let h = 0; h < Math.min(sheet.rows.length, 15); h++) {
      const columns = findColumns(sheet.rows[h] ?? []);
      if (REQUIRED.every((field) => columns[field] !== undefined)) return readRows(sheet.rows.slice(h + 1), columns);
    }
  }
  throw new RepTargetsParseError("No targets sheet found. The file needs a sheet with the columns UserID, Principal, LineItem, MTD_Vol, MTD_Value and TargetMonth (TargetsRaw in the Target Management workbook).");
}

function readRows(raw: unknown[][], columns: Partial<Record<Field, number>>): ParsedRepTargets {
  const warnings: string[] = [];
  const at = (row: unknown[], field: Field) => (columns[field] === undefined ? null : row[columns[field]!]);
  const groups = new Map<string, TargetLine[]>();
  let skipped = 0;
  for (const row of raw) {
    const userId = String(at(row, "userId") ?? "").trim();
    const principal = String(at(row, "principal") ?? "").trim();
    if (!userId && !principal) continue;
    const month = parseMonth(at(row, "month"));
    const lineItem = String(at(row, "lineItem") ?? "").trim();
    if (!userId || !principal || !month || !lineItem) {
      skipped += 1;
      continue;
    }
    const upper = lineItem.toUpperCase();
    const coverage = num(at(row, "coverage"));
    const line: TargetLine = {
      month,
      userId,
      repName: String(at(row, "repName") ?? "").trim().replace(/\s+/g, " "),
      principal: canonicalPrincipal(principal),
      lineItem: upper === WHOLE_LINE || upper === DAILY_LINE ? upper : lineItem,
      volume: num(at(row, "volume")),
      value: num(at(row, "value")),
      lppc: num(at(row, "lppc")),
      dropSize: num(at(row, "dropSize")),
      coverage,
      // The workbook's own rule: three outlets in four should buy.
      productivity: num(at(row, "productivity")) ?? (coverage === null ? null : coverage * 0.75),
      inferred: String(at(row, "inferred") ?? "").toLowerCase() === "true",
    };
    const key = [line.month, line.userId, line.principal, line.lineItem.toLowerCase()].join("|");
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  if (skipped > 0) warnings.push(`${skipped} row${skipped === 1 ? "" : "s"} left out: no user, principal, line item or month.`);

  const rows: TargetLine[] = [];
  const label = (line: TargetLine) => `${line.repName || line.userId}, ${line.principal}, ${line.month}`;
  const wholeKey = (line: TargetLine) => [line.month, line.userId, line.principal, WHOLE_LINE.toLowerCase()].join("|");
  for (const list of groups.values()) {
    const bySize = [...list].sort((a, b) => (b.value ?? b.volume ?? 0) - (a.value ?? a.volume ?? 0));
    const first = list[0];
    if (first.lineItem === DAILY_LINE && !groups.has(wholeKey(first))) {
      // A daily figure with no month: either the month was typed under DAILY as well (two rows, the larger is the month), or there is
      // only the daily one and the month is that many working days.
      const daily = bySize[bySize.length - 1];
      rows.push(daily);
      if (list.length > 1) {
        rows.push({ ...bySize[0], lineItem: WHOLE_LINE, inferred: true });
        warnings.push(`${label(first)}: two DAILY rows and no MTD row. The larger was taken as the month's target.`);
      } else {
        const days = sellingDays(daily.month);
        const times = (value: number | null) => (value === null ? null : Math.round(value * days * 100) / 100);
        rows.push({ ...daily, lineItem: WHOLE_LINE, volume: times(daily.volume), value: times(daily.value), coverage: times(daily.coverage), productivity: times(daily.productivity), inferred: true });
        warnings.push(`${label(first)}: only a DAILY row. The month's target was worked out as ${days} working days of it.`);
      }
      continue;
    }
    if (list.length > 1) warnings.push(`${label(first)}: ${list.length} ${first.lineItem} rows. The last one was used.`);
    rows.push(list[list.length - 1]);
  }
  if (rows.length === 0) throw new RepTargetsParseError("The targets sheet has no rows to import.");
  return { rows, warnings };
}

export function parseRepTargetsWorkbook(buffer: Buffer | ArrayBuffer): ParsedRepTargets {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: buffer instanceof ArrayBuffer ? "array" : "buffer", cellFormula: false, cellHTML: false });
  } catch {
    throw new RepTargetsParseError("The file could not be read as an Excel workbook.");
  }
  return parseRepTargetRows(workbook.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, raw: true, defval: null }) })));
}
