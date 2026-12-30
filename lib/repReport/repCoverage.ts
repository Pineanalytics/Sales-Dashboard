// One line per rep and month for the coverage table, all their principals together. A rep's calls belong to no one principal, so the table by
// principal repeats them on every line and cannot be added up; this one can. Pure.
import { nameKey } from "./names";
import type { CoverageIds, RepCoverageRow, RepReport } from "./types";

export function coverageByRep(report: Pick<RepReport, "coverage" | "coverageIds">, keep: (principal: string) => boolean = () => true): RepCoverageRow[] {
  const out = new Map<string, { row: RepCoverageRow; ids: CoverageIds }>();
  for (const r of report.coverage) {
    if (!keep(r.principal)) continue;
    const key = `${r.month}|${r.system}|${nameKey(r.rep)}`;
    let at = out.get(key);
    if (!at) {
      const { principal: _p, targetCoverage: _c, targetProductive: _t, targetLppc: _l, targetDropSize: _d, ...own } = r;
      at = { row: { ...own, principals: [], bought: 0, buyingCalls: 0, lines: 0, cases: null, value: 0 }, ids: { outlets: new Set(), calls: new Set() } };
      out.set(key, at);
    }
    at.row.principals.push(r.principal);
    at.row.lines += r.lines;
    at.row.value += r.value;
    if (r.cases !== null) at.row.cases = (at.row.cases ?? 0) + r.cases;
    const ids = report.coverageIds.get(r);
    for (const id of ids?.outlets ?? []) at.ids.outlets.add(id);
    for (const id of ids?.calls ?? []) at.ids.calls.add(id);
  }
  return [...out.values()]
    .map(({ row, ids }) => ({ ...row, principals: row.principals.sort((a, b) => a.localeCompare(b)), bought: ids.outlets.size, buyingCalls: ids.calls.size }))
    .sort((a, b) => a.month.localeCompare(b.month) || a.rep.localeCompare(b.rep) || a.system.localeCompare(b.system));
}
