"use client";

import { Fragment, useEffect, useState } from "react";
import { KpiCard } from "@/components/ui/KpiCard";
import { KpiGrid, SectionCard } from "@/components/ui/KpiGrid";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { Badge } from "@/components/ui/Badge";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatNumber, formatPercent, productivityTier, tierTextClass, type Tier } from "@/lib/format";
import { CalendarCheckmark20Regular, ChevronDown12Regular, ChevronRight12Regular } from "@fluentui/react-icons";

export interface RoutePlanRepRow {
  employeeCode: string;
  employeeName: string;
  teamLeader: string;
  principal: string;
  salesRole: string;
  routeSource: "Uploaded plan" | "Previous month" | "No route";
  plannedOutlets: number;
  coveredOutlets: number;
  missedOutlets: number;
  adherencePct: number;
  productiveOutlets: number;
  strikeRatePct: number;
  outsidePlanOutlets: number;
  visitedOutlets: number;
  status: string;
}

export interface RoutePlanData {
  kpis: {
    plannedOutlets: number;
    coveredOutlets: number;
    missedOutlets: number;
    adherencePct: number;
    productiveOutlets: number;
    strikeRatePct: number;
    outsidePlanOutlets: number;
    repsOnUploadedPlan: number;
    repsOnPreviousMonth: number;
    repsWithoutRoute: number;
  };
  repRows: RoutePlanRepRow[];
  measuredThrough: string;
  previousMonthStart: string;
  planUploaded: boolean;
}

interface DetailRow {
  customerId: string;
  customerName: string;
  status: "Productive" | "Visited" | "Missed" | "Outside route";
  routeSource: string | null;
  dueDate: string | null;
  lastVisit: string | null;
}

const STATUS_TIER: Record<string, Tier> = { Excellent: "good", Good: "warn", "Below Target": "bad", "No route": "neutral" };
const OUTLET_TIER: Record<DetailRow["status"], Tier> = { Productive: "good", Visited: "warn", Missed: "bad", "Outside route": "neutral" };
const SOURCE_TIER: Record<string, Tier> = { "Uploaded plan": "good", "Previous month": "warn", "No route": "neutral" };

function monthName(isoDay: string): string {
  return new Date(`${isoDay.slice(0, 10)}T12:00:00.000Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}

function shortDate(isoDay: string | null): string {
  if (!isoDay) return "—";
  return new Date(`${isoDay}T12:00:00.000Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function RepDetail({ month, employeeCode, date, dayNames }: { month: string; employeeCode: string; date: string | null; dayNames: string[] }) {
  const [state, setState] = useState<{ status: "loading" | "idle" | "error"; rows: DetailRow[] }>({ status: "loading", rows: [] });
  const [showAll, setShowAll] = useState(false);
  const dayKey = dayNames.join(",");

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ month, employeeCode });
    if (date) params.set("date", date);
    if (dayKey) params.set("dayNames", dayKey);
    (async () => {
      setState({ status: "loading", rows: [] });
      try {
        const res = await fetch(`/api/jp-adherence/route-plan-detail?${params.toString()}`, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Failed to load route.");
        if (!cancelled) setState({ status: "idle", rows: body.detail as DetailRow[] });
      } catch {
        if (!cancelled) setState({ status: "error", rows: [] });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [month, employeeCode, date, dayKey]);

  if (state.status === "loading") return <p className="px-3 py-3 text-xs text-muted">Loading route…</p>;
  if (state.status === "error") return <p className="px-3 py-3 text-xs text-red-600">Couldn&apos;t load this rep&apos;s route.</p>;

  const missed = state.rows.filter((r) => r.status === "Missed");
  const rows = showAll ? state.rows : missed;
  return (
    <div className="max-w-3xl px-3 py-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <button
          onClick={() => setShowAll(false)}
          className={`rounded-full px-2.5 py-1 font-semibold ${!showAll ? "bg-primary-blue text-white" : "bg-background-elevated text-muted-strong"}`}
        >
          Missed ({formatNumber(missed.length)})
        </button>
        <button
          onClick={() => setShowAll(true)}
          className={`rounded-full px-2.5 py-1 font-semibold ${showAll ? "bg-primary-blue text-white" : "bg-background-elevated text-muted-strong"}`}
        >
          All outlets ({formatNumber(state.rows.length)})
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-muted">{showAll ? "No outlets for this rep in the period." : "No missed outlets — every route outlet due so far was visited."}</p>
      ) : (
        <div className="max-h-80 overflow-y-auto rounded-lg border border-border/60">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background-elevated text-muted-strong">
              <tr>
                <th className="px-2 py-1.5 text-left">Outlet</th>
                <th className="px-2 py-1.5 text-left">Outlet ID</th>
                <th className="px-2 py-1.5 text-center">Status</th>
                <th className="px-2 py-1.5 text-right">Due</th>
                <th className="px-2 py-1.5 text-right">Last visit</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.status}|${r.customerId}`} className="border-t border-border/40">
                  <td className="px-2 py-1.5">{r.customerName}</td>
                  <td className="px-2 py-1.5 text-muted">{r.customerId}</td>
                  <td className="px-2 py-1.5 text-center">
                    <Badge tier={OUTLET_TIER[r.status]}>{r.status}</Badge>
                  </td>
                  <td className="px-2 py-1.5 text-right">{shortDate(r.dueDate)}</td>
                  <td className="px-2 py-1.5 text-right">{shortDate(r.lastVisit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function RoutePlanSection({
  data,
  month,
  monthLabel,
  date,
  dayNames,
}: {
  data: RoutePlanData;
  month: string;
  monthLabel: string;
  date: string | null;
  dayNames: string[];
}) {
  const [openRep, setOpenRep] = useState<string | null>(null);
  const { kpis } = data;
  const previousMonth = monthName(data.previousMonthStart);

  const sourceNote = data.planUploaded
    ? kpis.repsOnPreviousMonth > 0
      ? `Uploaded route plan for ${monthLabel}. ${kpis.repsOnPreviousMonth} rep(s) not on the plan are measured against their ${previousMonth} visits.`
      : `Uploaded route plan for ${monthLabel}.`
    : `No route plan uploaded for ${monthLabel} — each rep's ${previousMonth} visits are used as their route until the plan is uploaded.`;

  return (
    <SectionCard title="Route Plan Adherence" action={<span className="text-xs text-muted">Measured through {shortDate(data.measuredThrough)}</span>}>
      <div className={`mb-3 rounded-lg px-3 py-2 text-xs ${data.planUploaded ? "bg-accent-blue-soft text-primary-blue" : "bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"}`}>
        {sourceNote}
      </div>
      <p className="mb-3 text-xs text-muted">
        {`A route outlet counts as covered when the rep visits it on any day this month, not only on its planned day. Only outlets due by ${shortDate(
          data.measuredThrough
        )} count while the month is running. Visits to outlets not on the rep's route are counted separately.`}
      </p>
      {data.repRows.length === 0 ? (
        <EmptyState
          icon={<CalendarCheckmark20Regular className="h-10 w-10" />}
          title="No route to measure"
          description="There is no uploaded route plan and no visits last month for the reps in this selection."
        />
      ) : (
        <>
          <KpiGrid>
            <KpiCard accent="coverage" label="Due Outlets" value={<AnimatedValue value={kpis.plannedOutlets} format={formatNumber} />} />
            <KpiCard accent="coverage" label="Covered" value={<AnimatedValue value={kpis.coveredOutlets} format={formatNumber} />} />
            <KpiCard
              accent="growth"
              label="Route Adherence"
              value={<span className={tierTextClass[productivityTier(kpis.adherencePct)]}>{formatPercent(kpis.adherencePct)}</span>}
              sublabel="Covered ÷ due"
            />
            <KpiCard accent="revenue" label="Missed Outlets" value={<AnimatedValue value={kpis.missedOutlets} format={formatNumber} />} />
            <KpiCard
              accent="quarter"
              label="Strike Rate"
              value={<span className={tierTextClass[productivityTier(kpis.strikeRatePct)]}>{formatPercent(kpis.strikeRatePct)}</span>}
              sublabel="Sold ÷ covered route outlets"
            />
            <KpiCard accent="coverage" label="Outside Route" value={<AnimatedValue value={kpis.outsidePlanOutlets} format={formatNumber} />} sublabel="Outlets visited off the route" />
          </KpiGrid>
          <p className="mt-3 text-xs text-muted">Click a rep to see their missed outlets.</p>
          <div className="mt-2">
            <TableWrap>
              <Thead>
                <Th>Rep Name</Th>
                <Th>Team Leader</Th>
                <Th>Principal</Th>
                <Th>Sales Role</Th>
                <Th align="center">Route</Th>
                <Th align="right">Due</Th>
                <Th align="right">Covered</Th>
                <Th align="center">Adherence %</Th>
                <Th align="right">Missed</Th>
                <Th align="right">Sold</Th>
                <Th align="center">Strike %</Th>
                <Th align="right">Outside Route</Th>
                <Th align="center">Status</Th>
              </Thead>
              <tbody>
                {data.repRows.map((r) => {
                  const open = openRep === r.employeeCode;
                  return (
                    <Fragment key={r.employeeCode}>
                      <tr className="cursor-pointer hover:bg-accent-blue-soft/50" onClick={() => setOpenRep(open ? null : r.employeeCode)}>
                        <Td>
                          <span className="inline-flex items-center gap-1.5">
                            {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
                            {r.employeeName}
                          </span>
                        </Td>
                        <Td>{r.teamLeader}</Td>
                        <Td>{r.principal}</Td>
                        <Td>{r.salesRole}</Td>
                        <Td align="center">
                          <Badge tier={SOURCE_TIER[r.routeSource] ?? "neutral"}>{r.routeSource}</Badge>
                        </Td>
                        <Td align="right">{formatNumber(r.plannedOutlets)}</Td>
                        <Td align="right">{formatNumber(r.coveredOutlets)}</Td>
                        <Td align="center">
                          {r.plannedOutlets > 0 ? <Badge tier={productivityTier(r.adherencePct)}>{r.adherencePct.toFixed(1)}%</Badge> : "—"}
                        </Td>
                        <Td align="right">{formatNumber(r.missedOutlets)}</Td>
                        <Td align="right">{formatNumber(r.productiveOutlets)}</Td>
                        <Td align="center">{r.coveredOutlets > 0 ? `${r.strikeRatePct.toFixed(1)}%` : "—"}</Td>
                        <Td align="right">{formatNumber(r.outsidePlanOutlets)}</Td>
                        <Td align="center">
                          <Badge tier={STATUS_TIER[r.status] ?? "neutral"}>{r.status}</Badge>
                        </Td>
                      </tr>
                      {open ? (
                        <tr>
                          <td colSpan={13} className="border-b border-border/60 bg-background-elevated/40">
                            <RepDetail month={month} employeeCode={r.employeeCode} date={date} dayNames={dayNames} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
                <TotalRow>
                  <Td>Total</Td>
                  <Td>—</Td>
                  <Td>—</Td>
                  <Td>—</Td>
                  <Td align="center">—</Td>
                  <Td align="right">{formatNumber(kpis.plannedOutlets)}</Td>
                  <Td align="right">{formatNumber(kpis.coveredOutlets)}</Td>
                  <Td align="center">
                    <Badge tier={productivityTier(kpis.adherencePct)}>{kpis.adherencePct.toFixed(1)}%</Badge>
                  </Td>
                  <Td align="right">{formatNumber(kpis.missedOutlets)}</Td>
                  <Td align="right">{formatNumber(kpis.productiveOutlets)}</Td>
                  <Td align="center">{`${kpis.strikeRatePct.toFixed(1)}%`}</Td>
                  <Td align="right">{formatNumber(kpis.outsidePlanOutlets)}</Td>
                  <Td align="center">—</Td>
                </TotalRow>
              </tbody>
            </TableWrap>
          </div>
        </>
      )}
    </SectionCard>
  );
}
