"use client";

import { useState } from "react";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useDashboardStore } from "@/lib/store";
import { daysInRange, MAX_RANGE_DAYS, nairobiToday, type SalesDateRange } from "@/lib/salesRange";
import { resolvePeriodMonths, type PeriodSelection } from "@/lib/timeIntelligence";
import { SALES_SECTIONS, type SalesSection } from "@/components/dashboard/SalesSectionNav";

const iso = (year: number, monthIndex: number, dayOfMonth: number) => new Date(Date.UTC(year, monthIndex, dayOfMonth)).toISOString().slice(0, 10);

/** The dates a reporting period covers, up to today, grouped by month: what the extract uses when no date range is chosen. */
export function periodAsRange(period: PeriodSelection, today: string): SalesDateRange | null {
  const months = resolvePeriodMonths(period);
  if (months.length === 0) return null;
  const first = months[0];
  const last = months[months.length - 1];
  const from = iso(Number(first.year), first.monthIndex, 1);
  const end = iso(Number(last.year), last.monthIndex + 1, 0);
  const to = end < today ? end : today;
  if (to < from) return null;
  return { from, to, groupBy: months.length === 1 ? "day" : "month" };
}

/** Downloads the Sales Performance extract (app/api/sales/range/export) for the section on screen: the chosen date range, or the
 *  reporting period's dates, with the principals selected. */
export function SalesExportButton({ section }: { section: SalesSection }) {
  const salesRange = useDashboardStore((s) => s.salesRange);
  const period = useDashboardStore((s) => s.selectedPeriod);
  const principals = useDashboardStore((s) => s.selectedPrincipalKeys);
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const range = salesRange ?? periodAsRange(period, nairobiToday());
  const label = SALES_SECTIONS.find((s) => s.id === section)?.label ?? "Sales";
  const tooLong = range ? daysInRange(range.from, range.to) > MAX_RANGE_DAYS : false;
  const disabled = !range || tooLong || state.busy;

  const download = async () => {
    if (!range) return;
    setState({ busy: true, error: null });
    try {
      const params = new URLSearchParams({ section, from: range.from, to: range.to, groupBy: range.groupBy });
      if (principals.length > 0) params.set("principals", principals.join(","));
      const response = await fetch(`/api/sales/range/export?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Couldn't build the Excel extract.");
      }
      const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "Sales_Performance.xlsx";
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
      setState({ busy: false, error: null });
    } catch (error) {
      setState({ busy: false, error: (error as Error).message });
    }
  };

  const title = !range
    ? "Choose a reporting period or date range to export"
    : tooLong
      ? `Exports cover at most ${MAX_RANGE_DAYS} days`
      : `${label}: ${range.from} to ${range.to}, by ${range.groupBy}, from SAP daily sales, with the raw daily lines`;

  return (
    <div className="ml-auto flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={download}
        disabled={disabled}
        title={title}
        className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-primary-blue/40 bg-accent-blue-soft px-3 py-1.5 text-xs font-semibold text-primary-blue transition-colors hover:bg-primary-blue hover:text-white disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-accent-blue-soft disabled:hover:text-primary-blue"
      >
        <ArrowDownload20Regular className="h-4 w-4" />
        {state.busy ? "Preparing Excel…" : `Export ${label}`}
      </button>
      {state.error ? <span role="alert" className="text-[11px] text-red-600">{state.error}</span> : null}
    </div>
  );
}
