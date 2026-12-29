// The query both SAP vs SFA report routes take: ?months=2026-11,2026-12&principals=Suntory-Nairobi. Pure.
import { REPORT_MAX_MONTHS } from "./types";

const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const list = (params: URLSearchParams, name: string) => [...new Set((params.get(name) ?? "").split(",").map((v) => v.trim()).filter(Boolean))];

export function readRepReportQuery(params: URLSearchParams): { months: string[]; principals: string[] } | { error: string } {
  const months = list(params, "months").sort();
  if (months.length === 0 || !months.every((m) => MONTH.test(m))) return { error: "months must be comma-separated YYYY-MM values." };
  if (months.length > REPORT_MAX_MONTHS) return { error: `Choose at most ${REPORT_MAX_MONTHS} months.` };
  const principals = list(params, "principals");
  if (principals.length > 60 || principals.some((p) => p.length > 80)) return { error: "Too many principals." };
  return { months, principals };
}
