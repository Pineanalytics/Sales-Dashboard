"use client";

import type { TargetFigures, TargetMonth, TargetSummary } from "@/lib/performanceAnalysis/targets";
import { Panel, SortableTable, kes, monthShort, pct, type Column } from "./shared";

/** Achievement coloured as Sales Performance does: green at or above target, amber from 90%, red below. */
function Achievement({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted">–</span>;
  const tone = value >= 100 ? "text-emerald-700" : value >= 90 ? "text-amber-700" : "text-accent-red";
  return <span className={`font-semibold ${tone}`}>{pct(value)}</span>;
}

function Gap({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted">–</span>;
  return <span className={value < 0 ? "text-accent-red" : "text-emerald-700"}>{value < 0 ? "−" : "+"}{kes(Math.abs(value))}</span>;
}

const figureColumns = <T extends TargetFigures>(): Column<T>[] => [
  { id: "target", header: "Target", render: (r) => kes(r.target), sortValue: (r) => r.target },
  { id: "todate", header: "Target to date", render: (r) => kes(r.targetToDate), sortValue: (r) => r.targetToDate },
  { id: "sales", header: "Net sales", render: (r) => kes(r.sales), sortValue: (r) => r.sales },
  { id: "ach", header: "Achievement", render: (r) => <Achievement value={r.achievement} />, sortValue: (r) => r.achievement },
  { id: "gap", header: "Gap", render: (r) => <Gap value={r.gap} />, sortValue: (r) => r.gap },
];

const footerCells = (t: TargetFigures) => ({
  target: kes(t.target),
  todate: kes(t.targetToDate),
  sales: kes(t.sales),
  ach: <Achievement value={t.achievement} />,
  gap: <Gap value={t.gap} />,
});

/** Sales vs the monthly value targets, by month and by principal. The month-by-month split per principal is in the Excel export. */
export function TargetsPanel({ t }: { t: TargetSummary }) {
  if (!t.hasTargets) {
    return (
      <Panel title="Sales vs target">
        <p className="text-sm text-muted">No value targets are set for these months and principals (Admin &gt; Targets), so there is nothing to compare against yet.</p>
      </Panel>
    );
  }
  const monthColumns: Column<TargetMonth>[] = [
    { id: "month", header: "Month", align: "left", render: (r) => `${monthShort(r.month)} ${r.month.slice(0, 4)}${r.inProgress ? " (to date)" : ""}`, sortValue: (r) => r.month },
    ...figureColumns<TargetMonth>(),
  ];
  const principalColumns: Column<TargetSummary["principals"][number]>[] = [
    { id: "principal", header: "Principal", align: "left", render: (r) => r.principal, sortValue: (r) => r.principal },
    ...figureColumns<TargetSummary["principals"][number]>(),
  ];
  const progress = t.progress;
  // A year-to-date period starts in January even when the SAP lines start later: months with neither sales nor a target are left out.
  const months = t.months.filter((m) => m.target !== null || Math.abs(m.sales) >= 1);
  return (
    <div className="grid gap-4">
      <Panel
        title="Sales vs target by month"
        hint={progress ? `${monthShort(progress.month)} is in progress: its target is pro-rated to ${progress.elapsed} of ${progress.total} working days.` : "Every month is complete: full monthly targets."}
      >
        <SortableTable columns={monthColumns} rows={months} rowKey={(r) => r.month} footer={[{ label: "Period", cells: footerCells(t.total) }]} />
      </Panel>
      <Panel title="Sales vs target by principal" hint="Over the whole period. The Excel export splits it per month.">
        <SortableTable columns={principalColumns} rows={t.principals} rowKey={(r) => r.principal} maxHeight={420} footer={[{ label: "Total", cells: footerCells(t.total) }]} />
      </Panel>
    </div>
  );
}
