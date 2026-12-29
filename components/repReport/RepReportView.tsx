"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { count, Note, Panel, pct as pctText, Segmented } from "@/components/performanceAnalysis/shared";
import { Button } from "@/components/ui/Button";
import { KpiCard } from "@/components/ui/KpiCard";
import { Spinner } from "@/components/ui/Spinner";
import { periodLabelFor, triggerDownload } from "@/lib/reports/download";
import { compareMetrics, sumCompare, sumTargets } from "@/lib/repReport/metrics";
import type { RepReportResponse } from "@/lib/repReport/types";
import { useDashboardStore } from "@/lib/store";
import { resolvePeriodMonths } from "@/lib/timeIntelligence";
import { ClassTable, CompareTable, CoverageTable, DailyTable, FocusTable, kes, monthName, SalesTable, total, type GroupBy } from "./tables";

const TABS = [
  { value: "sales", label: "Sales vs target" },
  { value: "coverage", label: "Coverage & productivity" },
  { value: "compare", label: "SAP vs SFA" },
  { value: "daily", label: "Daily sales" },
] as const;
type Tab = (typeof TABS)[number]["value"];

interface LoadState {
  key: string;
  response?: RepReportResponse;
  error?: string;
}

const messageOf = async (res: Response, fallback: string) => ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? fallback;

export function RepReportView({ canEditTargets }: { canEditTargets: boolean }) {
  const selectedPeriod = useDashboardStore((s) => s.selectedPeriod);
  const selectedPrincipalKeys = useDashboardStore((s) => s.selectedPrincipalKeys);
  const [tab, setTab] = useState<Tab>("sales");
  const [by, setBy] = useState<GroupBy>("rep");
  const [rep, setRep] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState<LoadState>({ key: "" });

  const query = useMemo(() => {
    const months = selectedPeriod.year ? resolvePeriodMonths(selectedPeriod).map((m) => `${m.year}-${String(m.monthIndex + 1).padStart(2, "0")}`) : [];
    if (months.length === 0) return "";
    const params = new URLSearchParams({ months: months.join(",") });
    const principals = Array.from(new Set(selectedPrincipalKeys));
    if (principals.length > 0) params.set("principals", principals.join(","));
    return params.toString();
  }, [selectedPeriod, selectedPrincipalKeys]);
  const request = query ? `${query}${rep ? `&rep=${encodeURIComponent(rep)}` : ""}` : "";

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    fetch(`/api/sap-vs-sfa?${request}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(await messageOf(res, `HTTP ${res.status}`));
        return (await res.json()) as RepReportResponse;
      })
      .then((response) => setState({ key: request, response }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setState({ key: request, error: error instanceof Error ? error.message : "The report could not be loaded." });
      });
    return () => controller.abort();
  }, [request]);

  const loading = request !== "" && state.key !== request;
  const data = state.response;
  const needle = search.trim().toLowerCase();
  const matches = (row: { salesRep: string; reps?: string[]; rep?: string }) => !needle || [row.salesRep, row.rep ?? "", ...(row.reps ?? [])].some((name) => name.toLowerCase().includes(needle));
  const hasData = Boolean(data && (data.sales.length > 0 || data.compare.length > 0));
  const months = data?.months ?? [];
  const current = months.find((m) => m.inProgress);
  const targets = sumTargets(data?.sales ?? []);
  const leftOut = (data?.unmapped ?? []).filter((p) => p.principal === null);
  const sfa = total(data?.compare ?? [], (r) => r.sfaValue);

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-semibold leading-tight text-foreground">SAP vs SFA report</h1>
          {data ? <p className="mt-1 text-xs text-muted">SAP sales to {data.meta.sapAsOf ?? "–"}, SFA sales to {data.meta.sfaAsOf ?? "–"}{current ? `. ${monthName(current.month)}: ${current.worked} of ${current.workingDays} working days gone, ${current.toGo} to go` : ""}.</p> : null}
        </div>
        <div className="no-print flex flex-wrap items-start gap-2">
          {canEditTargets ? <Link href="/admin/sales-team-targets" className="inline-flex items-center rounded-full border border-primary-blue/30 bg-surface px-3 py-1.5 text-xs font-semibold text-primary-blue transition-colors hover:border-primary-blue hover:bg-accent-blue-soft">Sales team targets</Link> : null}
          <Export query={query} periodLabel={periodLabelFor(selectedPeriod)} principalLabel={selectedPrincipalKeys.length > 0 ? selectedPrincipalKeys.join(", ") : "All principals"} disabled={!hasData || loading} />
        </div>
      </header>

      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Report" value={tab} options={[...TABS]} onChange={setTab} />
        <div className="flex flex-wrap items-center gap-2">
          {tab === "sales" || tab === "compare" ? <Segmented label="Show by" value={by} options={[{ value: "rep", label: "Sales rep" }, { value: "group", label: "Sales group" }, { value: "principal", label: "Principal" }]} onChange={setBy} /> : null}
          {tab !== "daily" ? <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a rep" aria-label="Find a rep" className="w-44 rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs text-foreground" /> : null}
        </div>
      </div>

      {state.error && !loading ? <Panel><p className="py-6 text-center text-sm text-red-600">{state.error}</p></Panel> : null}
      {loading && !data ? <Panel><p className="py-10 text-center text-sm text-muted">Loading the report…</p></Panel> : null}
      {data && !hasData && !loading ? <Panel><p className="py-10 text-center text-sm text-muted">No sales were recorded for this period and principal selection.</p></Panel> : null}

      {data && hasData ? (
        <div className={`flex flex-col gap-5 transition-opacity ${loading ? "opacity-50" : ""}`} aria-busy={loading}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiCard size="fit" label="SAP actual sales" value={kes(total(data.sales, (r) => r.actualValue))} />
            <KpiCard size="fit" accent="mission" label="Achieved against target" value={pctText(targets.valuePct)} sublabel={targets.targetValue ? `Target ${kes(targets.targetValue)}, for the reps who have one` : "No targets loaded for this selection"} />
            <KpiCard size="fit" accent="coverage" label="SFA sales" value={kes(sfa)} sublabel="Orders and van sales" />
            <KpiCard size="fit" accent="growth" label="SAP as a share of SFA" value={pctText(compareMetrics(sumCompare(data.compare)).valuePct)} sublabel={`${count(total(data.compare, (r) => r.notInSapOrders))} orders not in SAP yet`} />
          </div>

          {tab === "sales" ? (
            <>
              <SalesTable rows={data.sales.filter(matches)} months={months} by={by} />
              <FocusTable rows={data.focus.filter(matches)} months={months.length} />
            </>
          ) : null}
          {tab === "coverage" ? (
            <>
              <CoverageTable rows={data.coverage.filter(matches)} months={months.length} />
              <div className="grid gap-5 xl:grid-cols-2">
                <ClassTable rows={data.classes} kind="class" months={months.length} />
                <ClassTable rows={data.classes} kind="location" months={months.length} />
              </div>
            </>
          ) : null}
          {tab === "compare" ? <CompareTable rows={data.compare.filter(matches)} months={months.length} by={by} /> : null}
          {tab === "daily" ? (
            <Panel
              title="Daily sales"
              action={
                <select value={rep} onChange={(e) => setRep(e.target.value)} aria-label="Sales rep" className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-foreground">
                  <option value="">All sales reps</option>
                  {data.salesReps.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              }
            >
              <DailyTable rows={data.daily} />
              <Note>Value % counts only the sales of reps who have a target. A rep selling a distributor&apos;s stock is measured on SFA sales, and only when chosen here. Calls made are the reps&apos; whole day, whatever the principal.</Note>
            </Panel>
          ) : null}
          {data.unmapped.length > 0 ? (
            <Note>
              {data.unmapped.length} products sold have no principal in Product Master, so they were placed by their item code. The Excel lists them.
              {leftOut.length > 0 ? ` ${leftOut.length} fit no principal and are left out (${kes(total(leftOut, (p) => p.sapValue))} in SAP): ${leftOut.slice(0, 5).map((p) => p.name || p.code).join(", ")}${leftOut.length > 5 ? " and others" : ""}.` : ""}
            </Note>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Export({ query, periodLabel, principalLabel, disabled }: { query: string; periodLabel: string; principalLabel: string; disabled: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setPending(true);
    setError(null);
    try {
      const params = new URLSearchParams(query);
      params.set("label", periodLabel);
      params.set("principalLabel", principalLabel);
      const response = await fetch(`/api/sap-vs-sfa/export?${params.toString()}`, { cache: "no-store" });
      if (!response.ok) throw new Error(await messageOf(response, "Failed to build the export."));
      triggerDownload(await response.blob(), /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "sap-vs-sfa.xlsx");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to build the export.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="secondary" className="px-3 py-1.5" icon={pending ? <Spinner className="h-3 w-3" /> : <ArrowDownload20Regular className="h-3.5 w-3.5" />} disabled={pending || disabled} onClick={download} title="Download every part of the report for the current period and principals">
        {pending ? "Building…" : "Export report (Excel)"}
      </Button>
      {error ? <span className="max-w-[260px] text-right text-[11px] text-accent-red">{error}</span> : null}
    </div>
  );
}
