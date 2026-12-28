"use client";

import { useEffect, useState, type ComponentType } from "react";
import { useSearchParams } from "next/navigation";
import { BuildingShop20Regular, CalendarCheckmark20Regular, ClipboardDataBar20Regular, DataBarVertical20Regular, DataTrending20Regular, PeopleTeam20Regular, Timer20Regular } from "@fluentui/react-icons";
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, Legend } from "recharts";
import type { ViewProps } from "./types";
import { ActiveOutletsView } from "./ActiveOutletsView";
import { UniverseAnalysisView } from "./UniverseAnalysisView";
import { JPAdherenceView } from "./JPAdherenceView";
import { TimestampsModuleView } from "./TimestampsModuleView";
import { CallAnalysisView } from "./CallAnalysisView";
import { KpiCard } from "@/components/ui/KpiCard";
import { KpiGrid, SectionCard, ChartGrid } from "@/components/ui/KpiGrid";
import { Badge } from "@/components/ui/Badge";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { useDashboardStore } from "@/lib/store";
import { useCurrentUser } from "@/components/dashboard/UserContext";
import { canSeeReport, type PageKey } from "@/lib/pageAccess";
import { formatNumber, formatPercent, strikeRateTier, tierBarColor } from "@/lib/format";
import {
  CANONICAL_MONTHS,
  getAvailableMonths,
  resolvePeriodMonths,
  summarizeCoverageForPeriod,
  summarizeCoverageTargetsForPeriod,
  summarizeCoverageByRep,
  type RoleCategory,
} from "@/lib/timeIntelligence";
import { CHART_GRID_COLOR, CHART_AXIS_COLOR, tooltipContentStyle, tooltipLabelStyle } from "@/components/charts/theme";
import { normalizePrincipalKey } from "@/lib/normalize";
import { principalMatcher } from "@/lib/principalSelection";

const TOP_N_REPS = 12;

const ROLE_LABEL: Record<RoleCategory, string> = { primary: "Primary", secondary: "Secondary", other: "Other" };

type CoveragePanel = "overview" | "reps" | "active-outlets" | "universe-analysis" | "jp-adherence" | "time-in-trade" | "call-analysis";

// Each tab shows only when its report is granted (lib/pageAccess.ts's Coverage module): the overview and rep tabs are
// "coverage", the universe analysis is built on the active outlets, and time in trade on the timestamps. The call analysis
// shows both rep times and coverage, so it needs both. The description is the tab's hover/screen-reader text: the bar itself
// stays one line so the report below keeps the screen.
const PANEL_TABS: { key: CoveragePanel; label: string; description: string; pageKey: PageKey; alsoNeeds?: PageKey; icon: ComponentType<{ className?: string }> }[] = [
  { key: "overview", label: "Overview", description: "Targets, coverage and strike rate", pageKey: "coverage", icon: DataBarVertical20Regular },
  { key: "reps", label: "Rep performance", description: "Rep-level coverage and productivity", pageKey: "coverage", icon: PeopleTeam20Regular },
  { key: "active-outlets", label: "Active Outlets", description: "Distinct buying outlets by principal", pageKey: "active-outlets", icon: BuildingShop20Regular },
  { key: "universe-analysis", label: "Universe analysis", description: "Strike rate, reach, scorecards and opportunities on the active universe", pageKey: "active-outlets", icon: DataTrending20Regular },
  { key: "jp-adherence", label: "JP Adherence", description: "Route plan adherence, missed outlets and visit productivity", pageKey: "jp-adherence", icon: CalendarCheckmark20Regular },
  { key: "time-in-trade", label: "Time in Trade", description: "Timestamps, rep performance and start/close time by system", pageKey: "timestamps", icon: Timer20Regular },
  { key: "call-analysis", label: "Call analysis", description: "Times, coverage, productivity, LPPC and drop size by day, month, rep and principal", pageKey: "coverage", alsoNeeds: "timestamps", icon: ClipboardDataBar20Regular },
];

function isCoveragePanel(value: string | null): value is CoveragePanel {
  return value !== null && PANEL_TABS.some((tab) => tab.key === value);
}

/** The Timestamps tab is now part of Time in Trade; old ?tab=timestamps links land there. */
function panelFromParam(value: string | null): CoveragePanel | null {
  if (value === "timestamps") return "time-in-trade";
  return isCoveragePanel(value) ? value : null;
}

interface LeverageMonthlyCoverageRow {
  year: string;
  monthIndex: number;
  distributor: string;
  distributorLabel: string;
  employeeCode: string;
  employeeName: string;
  coverage: number;
}

export function CoverageView({ dataset, selectedPrincipalKey, period }: ViewProps) {
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab");
  const user = useCurrentUser();
  const visibleTabs = PANEL_TABS.filter((tab) => [tab.pageKey, tab.alsoNeeds].every((key) => !key || canSeeReport(user?.role, user?.allowedPages ?? [], key)));
  const setCoverageActiveTab = useDashboardStore((s) => s.setCoverageActiveTab);
  const [selectedRole, setSelectedRole] = useState<RoleCategory>("primary");
  const [requestedPanel, setActivePanel] = useState<CoveragePanel>(panelFromParam(initialTab) ?? "overview");
  const activePanel: CoveragePanel = visibleTabs.some((tab) => tab.key === requestedPanel) ? requestedPanel : visibleTabs[0]?.key ?? "overview";

  // GlobalFilterBar (a sibling under AnalyticsShell, not a descendant of this
  // component) needs to know the active tab too, to pick the right export
  // reportKey / suppress its own button — see lib/store.ts's coverageActiveTab.
  useEffect(() => {
    setCoverageActiveTab(activePanel);
  }, [activePanel, setCoverageActiveTab]);
  const [showAllPrincipals, setShowAllPrincipals] = useState(false);
  const [showAllReps, setShowAllReps] = useState(false);
  const [leverageRows, setLeverageRows] = useState<LeverageMonthlyCoverageRow[] | null>(null);
  const roleLabel = ROLE_LABEL[selectedRole];

  // Unilever/Leverage coverage is fetched independently rather than through
  // the shared dataset prop — see getLeverageMonthlyCoverageRollup's doc
  // comment (lib/jpAdherence.ts) for why it's kept out of
  // dataset.monthlyCoverage entirely: no strike rate is derivable from its
  // source, unlike Pine/EABL/Upfield, which all flow through that shared
  // pipeline normally. All months are fetched once; period filtering happens
  // client-side below, same as dataset.monthlyCoverage already does.
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/coverage/leverage", { cache: "no-store", signal: controller.signal })
      .then(async (response) => { if (!response.ok) throw new Error(); return response.json() as Promise<{ rows: LeverageMonthlyCoverageRow[] }>; })
      .then((body) => { if (!controller.signal.aborted) setLeverageRows(body.rows); })
      .catch((error) => { if (!controller.signal.aborted && (error as Error).name !== "AbortError") setLeverageRows([]); });
    return () => controller.abort();
  }, []);

  const currentSummary = summarizeCoverageForPeriod(dataset, period, selectedPrincipalKey, selectedRole);
  const targetSummary = summarizeCoverageTargetsForPeriod(dataset, period, selectedPrincipalKey);
  const targetsApply = selectedRole === "primary";
  const coverageAchievementPct = targetsApply && targetSummary.coverageTarget ? Math.round((currentSummary.coverage / targetSummary.coverageTarget) * 1000) / 10 : null;
  const productivityAchievementPct = targetsApply && targetSummary.productivityTarget
    ? Math.round((currentSummary.productiveCalls / targetSummary.productivityTarget) * 1000) / 10
    : null;
  const reps = summarizeCoverageByRep(dataset, period, selectedPrincipalKey, selectedRole).sort((a, b) => b.coverage - a.coverage);

  const monthsThisYear = getAvailableMonths(dataset, period.year);
  const monthlyTrend = CANONICAL_MONTHS.filter((m) => monthsThisYear.includes(m)).map((month) => {
    const s = summarizeCoverageForPeriod(dataset, { kind: "MONTH", year: period.year, month }, selectedPrincipalKey, selectedRole);
    const targets = summarizeCoverageTargetsForPeriod(dataset, { kind: "MONTH", year: period.year, month }, selectedPrincipalKey);
    return {
      month,
      coverage: s.coverage,
      productive: s.productiveCalls,
      strikeRatePct: s.productivityPct,
      coverageTarget: targetsApply ? targets.coverageTarget : null,
      productivityTarget: targetsApply ? targets.productivityTarget : null,
    };
  });

  const isSelected = principalMatcher(selectedPrincipalKey ? [selectedPrincipalKey] : []);
  const months = resolvePeriodMonths(period);
  const monthKeys = new Set(months.map((m) => `${m.year}|${m.monthIndex}`));
  const rowsInPeriod = dataset.monthlyCoverage.filter(
    (r) =>
      monthKeys.has(`${r.year}|${r.monthIndex}`) &&
      (!selectedPrincipalKey || isSelected(r.principal)) &&
      r.salesRole.toLowerCase().includes(selectedRole)
  );
  // Group by principal, then by month within each principal (summing across reps in the
  // same month is fine — different reps' outlets are additive), then average across
  // months: coverage counts unique outlets, so a multi-month period must not sum them.
  const byPrincipal = new Map<string, { name: string; principalKey: string; byMonth: Map<string, { coverage: number; productiveCalls: number }> }>();
  for (const r of rowsInPeriod) {
    let p = byPrincipal.get(r.principalKey);
    if (!p) {
      p = { name: r.principal.split("-")[0], principalKey: r.principalKey, byMonth: new Map() };
      byPrincipal.set(r.principalKey, p);
    }
    const mKey = `${r.year}|${r.monthIndex}`;
    const existing = p.byMonth.get(mKey);
    if (existing) {
      existing.coverage += r.coverage;
      existing.productiveCalls += r.productiveCalls;
    } else {
      p.byMonth.set(mKey, { coverage: r.coverage, productiveCalls: r.productiveCalls });
    }
  }
  // A target without a matching coverage row is still operationally important:
  // it represents a Primary Sales principal with zero recorded activity.
  if (targetsApply) {
    for (const target of dataset.monthlyCoverageTargets ?? []) {
      if (
        !monthKeys.has(`${target.year}|${target.monthIndex}`) ||
        (selectedPrincipalKey && !isSelected(target.principal)) ||
        (target.coverageTarget === null && target.productivityTarget === null) ||
        byPrincipal.has(target.principalKey)
      ) continue;
      byPrincipal.set(target.principalKey, {
        name: target.principal.split("-")[0],
        principalKey: target.principalKey,
        byMonth: new Map(),
      });
    }
  }
  const principalBars = Array.from(byPrincipal.values())
    .map((p) => {
      const targets = summarizeCoverageTargetsForPeriod(dataset, period, p.principalKey);
      // The same selector as the headline figure, so a principal's bar counts its customers once (not once per rep) like the total does.
      const { coverage, productiveCalls, productivityPct: strikeRatePct } = p.byMonth.size > 0
        ? summarizeCoverageForPeriod(dataset, period, p.principalKey, selectedRole)
        : { coverage: 0, productiveCalls: 0, productivityPct: 0 };
      const coverageAchievementPct = targets.coverageTarget ? Math.round((coverage / targets.coverageTarget) * 1000) / 10 : null;
      const productivityAchievementPct = targets.productivityTarget ? Math.round((productiveCalls / targets.productivityTarget) * 1000) / 10 : null;
      return {
        name: p.name,
        coverage,
        productiveCalls,
        strikeRatePct,
        coverageTarget: targets.coverageTarget,
        productivityTarget: targets.productivityTarget,
        coverageAchievementPct,
        productivityAchievementPct,
      };
    })
    .sort((a, b) => b.coverage - a.coverage);

  const productivityChartData = selectedPrincipalKey
      ? reps.slice(0, TOP_N_REPS).map((r) => ({ name: r.employeeName, value: r.productivityPct, fill: tierBarColor[strikeRateTier(r.productivityPct)] }))
      : principalBars.map((p) => ({
          name: p.name,
          value: p.strikeRatePct,
          fill: tierBarColor[strikeRateTier(p.strikeRatePct)],
        }));

  const chartTitle = selectedPrincipalKey
      ? `Strike Rate by Rep (top ${Math.min(TOP_N_REPS, reps.length)})`
      : "Strike Rate by Principal";

  const principalTargetComparison = principalBars.filter((row) => row.coverageTarget !== null || row.productivityTarget !== null);
  const visiblePrincipalComparison = showAllPrincipals ? principalTargetComparison : principalTargetComparison.slice(0, 8);
  const visibleReps = showAllReps ? reps : reps.slice(0, TOP_N_REPS);

  // Only relevant when nothing else is selected, or Unilever itself is —
  // showing it alongside an unrelated principal's numbers would be confusing.
  const showLeverage = !selectedPrincipalKey || normalizePrincipalKey(selectedPrincipalKey) === "unilever";
  const leverageMonthKeys = new Set(resolvePeriodMonths(period).map((m) => `${m.year}|${m.monthIndex}`));
  const leverageRowsInPeriod = (leverageRows ?? []).filter(
    (r) => leverageMonthKeys.has(`${r.year}|${r.monthIndex}`) && (!selectedPrincipalKey || isSelected(`Unilever-${r.distributorLabel}`))
  );
  // Per rep: average across the months present in the period (never sum —
  // the same outlet showing up in two months must not be double-counted).
  const leverageByRep = new Map<string, { name: string; distributor: string; byMonth: Map<string, number> }>();
  for (const r of leverageRowsInPeriod) {
    const repKey = `${r.distributor}|${r.employeeCode}`;
    const entry = leverageByRep.get(repKey) ?? { name: r.employeeName, distributor: r.distributorLabel, byMonth: new Map<string, number>() };
    entry.byMonth.set(`${r.year}|${r.monthIndex}`, r.coverage);
    leverageByRep.set(repKey, entry);
  }
  const leverageReps = Array.from(leverageByRep.values())
    .map((entry) => {
      const values = Array.from(entry.byMonth.values());
      return { name: entry.name, distributor: entry.distributor, coverage: values.length ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : 0 };
    })
    .sort((a, b) => b.coverage - a.coverage);
  // Total: sum across reps within each month (additive — different reps'
  // outlets), then average across months, same convention as principalBars.
  const leverageMonthTotals = new Map<string, number>();
  for (const r of leverageRowsInPeriod) leverageMonthTotals.set(`${r.year}|${r.monthIndex}`, (leverageMonthTotals.get(`${r.year}|${r.monthIndex}`) ?? 0) + r.coverage);
  const leverageMonthTotalValues = Array.from(leverageMonthTotals.values());
  const leverageTotalCoverage = leverageMonthTotalValues.length ? Math.round(leverageMonthTotalValues.reduce((sum, v) => sum + v, 0) / leverageMonthTotalValues.length) : 0;

  function handleSelectRole(role: RoleCategory) {
    setSelectedRole(role);
    setShowAllReps(false);
  }

  return (
    <div className="flex flex-col gap-6">
      {/* One slim bar: the module name, then the views as icon tabs (a scrolling row on narrow screens, never wrapping onto a
          second line). It replaces a title card plus six description cards that took ~250px before any report started. */}
      <div className="flex items-center gap-3 rounded-xl border border-border bg-surface p-1.5 shadow-[0_2px_8px_rgba(11,61,53,0.08)]">
        <div className="hidden shrink-0 border-r border-border px-3 xl:block">
          <h2 className="text-sm font-bold leading-tight text-brand-navy">Coverage &amp; Productivity</h2>
          <p className="text-[11px] leading-tight text-muted">Timestamp call data · Primary targets only</p>
        </div>
        <nav aria-label="Coverage dashboard views" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {visibleTabs.map(({ key: panel, label, description, icon: Icon }) => (
            <button
              key={panel}
              type="button"
              onClick={() => setActivePanel(panel)}
              aria-pressed={activePanel === panel}
              title={description}
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors xl:flex-1 xl:justify-center ${activePanel === panel ? "bg-primary-blue text-white shadow-cyan-glow" : "text-brand-navy hover:bg-accent-blue-soft"}`}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              {label}
            </button>
          ))}
        </nav>
      </div>

      {activePanel === "active-outlets" ? <ActiveOutletsView /> : null}
      {activePanel === "universe-analysis" ? <UniverseAnalysisView /> : null}
      {activePanel === "jp-adherence" ? <JPAdherenceView /> : null}
      {activePanel === "time-in-trade" ? <TimestampsModuleView /> : null}
      {activePanel === "call-analysis" ? <CallAnalysisView /> : null}

      {activePanel === "overview" || activePanel === "reps" ? (
      <>
      <SectionCard title="Sales Role" action={<span className="text-xs text-muted">Applies to Overview &amp; Rep performance only</span>}>
        <div className="inline-flex rounded-full bg-background-elevated p-0.5" aria-label="Sales role">
          {(["primary", "secondary"] as const).map((role) => (
            <button
              key={role}
              onClick={() => handleSelectRole(role)}
              className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-all duration-300 ${
                selectedRole === role
                  ? "bg-gradient-to-r from-primary-blue to-secondary-blue text-white shadow-cyan-glow"
                  : "text-muted-strong hover:text-primary-blue"
              }`}
            >
              {ROLE_LABEL[role]} Sales
            </button>
          ))}
        </div>
      </SectionCard>

      <KpiGrid>
        <KpiCard accent="coverage" label="Unique calls visited" value={<AnimatedValue value={currentSummary.coverage} format={formatNumber} />} sublabel={`${period.kind} · ${roleLabel} Sales${currentSummary.basis === "rep-sum" ? " · rep counts added up" : " · each customer once"}`} />
        <KpiCard accent="coverage" label="Unique productive calls" value={<AnimatedValue value={currentSummary.productiveCalls} format={formatNumber} />} sublabel="Sale or order calls" />
        <KpiCard
          accent="coverage"
          label="Strike rate"
          value={<AnimatedValue value={currentSummary.productivityPct} format={formatPercent} />}
          sublabel="Productive ÷ visited"
        />
        {targetsApply ? <KpiCard accent="mission" label="Coverage vs target" value={coverageAchievementPct === null ? "—" : <AnimatedValue value={coverageAchievementPct} format={formatPercent} />} size={coverageAchievementPct === null ? "md" : "lg"} sublabel={targetSummary.coverageTarget === null ? "Target not set" : `Target: ${formatNumber(targetSummary.coverageTarget)}`} delta={coverageAchievementPct === null ? undefined : { value: coverageAchievementPct - 100, caption: "vs target" }} /> : null}
        {targetsApply ? <KpiCard accent="mission" label="Productivity vs target" value={productivityAchievementPct === null ? "—" : <AnimatedValue value={productivityAchievementPct} format={formatPercent} />} size={productivityAchievementPct === null ? "md" : "lg"} sublabel={targetSummary.productivityTarget === null ? "Target not set" : `Target: ${formatNumber(targetSummary.productivityTarget)}`} delta={productivityAchievementPct === null ? undefined : { value: productivityAchievementPct - 100, caption: "vs target" }} /> : null}
      </KpiGrid>

      {activePanel === "overview" ? (
      <ChartGrid>
        <SectionCard title={`${period.year} Coverage vs Productive Outlets (${roleLabel})`}>
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={monthlyTrend} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
              <XAxis dataKey="month" tickFormatter={(m: string) => m.slice(0, 3)} stroke={CHART_AXIS_COLOR} fontSize={11} />
              <YAxis stroke={CHART_AXIS_COLOR} fontSize={11} />
              <Tooltip contentStyle={tooltipContentStyle} labelStyle={tooltipLabelStyle} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="coverage" name="Coverage" stroke="var(--primary-blue)" strokeWidth={2.5} dot={{ r: 3 }} />
              <Line type="monotone" dataKey="productive" name="Productive" stroke="var(--accent-blue)" strokeWidth={2.5} dot={{ r: 3 }} />
              {targetsApply ? <Line type="monotone" dataKey="coverageTarget" name="Coverage Target" stroke="var(--accent-green)" strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls /> : null}
            </LineChart>
          </ResponsiveContainer>
        </SectionCard>

        <SectionCard title={chartTitle}>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={productivityChartData} margin={{ top: 8, right: 8, left: 0, bottom: 32 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
              <XAxis dataKey="name" stroke={CHART_AXIS_COLOR} fontSize={11} interval={0} angle={-35} textAnchor="end" height={60} />
              <YAxis stroke={CHART_AXIS_COLOR} fontSize={11} />
              <Tooltip contentStyle={tooltipContentStyle} labelStyle={tooltipLabelStyle} formatter={(v) => `${Number(v).toFixed(1)}%`} />
              <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                {productivityChartData.map((d, i) => (
                  <Cell key={i} fill={d.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </SectionCard>
      </ChartGrid>
      ) : null}

      {activePanel === "overview" && targetsApply ? (
        <SectionCard title="Principal Target Comparison" action={<span className="text-xs text-muted">Primary Sales only · zero targets are excluded</span>}>
          <TableWrap>
            <Thead>
              <Th>Principal</Th><Th align="right">Coverage</Th><Th align="right">Target</Th><Th align="center">Coverage %</Th><Th align="right">Unique Productive</Th><Th align="right">Target</Th><Th align="center">Productivity %</Th><Th align="center">Strike Rate</Th>
            </Thead>
            <tbody>
              {visiblePrincipalComparison.map((row) => {
                return <tr key={row.name}><Td>{row.name}</Td><Td align="right">{formatNumber(row.coverage)}</Td><Td align="right">{row.coverageTarget === null ? "—" : formatNumber(row.coverageTarget)}</Td><Td align="center"><Badge tier={row.coverageAchievementPct === null ? "neutral" : row.coverageAchievementPct >= 100 ? "good" : row.coverageAchievementPct >= 80 ? "warn" : "bad"}>{row.coverageAchievementPct === null ? "—" : `${row.coverageAchievementPct.toFixed(1)}%`}</Badge></Td><Td align="right">{formatNumber(row.productiveCalls)}</Td><Td align="right">{row.productivityTarget === null ? "—" : formatNumber(row.productivityTarget)}</Td><Td align="center"><Badge tier={row.productivityAchievementPct === null ? "neutral" : row.productivityAchievementPct >= 100 ? "good" : row.productivityAchievementPct >= 80 ? "warn" : "bad"}>{row.productivityAchievementPct === null ? "—" : `${row.productivityAchievementPct.toFixed(1)}%`}</Badge></Td><Td align="center"><Badge tier={strikeRateTier(row.strikeRatePct)}>{row.strikeRatePct.toFixed(1)}%</Badge></Td></tr>;
              })}
            </tbody>
          </TableWrap>
          {principalTargetComparison.length > visiblePrincipalComparison.length ? <button onClick={() => setShowAllPrincipals(true)} className="mt-3 text-xs font-semibold text-primary-blue hover:underline">Show all {principalTargetComparison.length} principals</button> : null}
          {showAllPrincipals && principalTargetComparison.length > TOP_N_REPS ? <button onClick={() => setShowAllPrincipals(false)} className="ml-4 mt-3 text-xs font-semibold text-primary-blue hover:underline">Show fewer</button> : null}
        </SectionCard>
      ) : null}

      {activePanel === "reps" ? <SectionCard
        title={`Rep Performance (${roleLabel})`}
        action={<span className="text-xs text-muted">Unique calls visited, productive calls and strike rate</span>}
      >
        <TableWrap>
          <Thead>
            <Th>Employee</Th>
            <Th>Role</Th>
            <Th align="right">Outlets Covered</Th>
            <Th align="right">Unique Productive</Th>
            <Th align="center">Strike Rate</Th>
          </Thead>
          <tbody>
            {visibleReps.map((r) => (
              <tr key={r.employeeName}>
                <Td>{r.employeeName}</Td>
                <Td>{r.salesRole}</Td>
                <Td align="right">{formatNumber(r.coverage)}</Td>
                <Td align="right">{formatNumber(r.productiveCalls)}</Td>
                <Td align="center">
                  <Badge tier={strikeRateTier(r.productivityPct)}>{r.productivityPct.toFixed(1)}%</Badge>
                </Td>
              </tr>
            ))}
            <TotalRow>
              <Td>Total</Td>
              <Td>—</Td>
              <Td align="right">{formatNumber(currentSummary.coverage)}</Td>
              <Td align="right">{formatNumber(currentSummary.productiveCalls)}</Td>
              <Td align="center">
                <Badge tier={strikeRateTier(currentSummary.productivityPct)}>{currentSummary.productivityPct.toFixed(1)}%</Badge>
              </Td>
            </TotalRow>
          </tbody>
        </TableWrap>
        {reps.length > visibleReps.length ? <button onClick={() => setShowAllReps(true)} className="mt-3 text-xs font-semibold text-primary-blue hover:underline">Show all {reps.length} reps</button> : null}
        {showAllReps && reps.length > TOP_N_REPS ? <button onClick={() => setShowAllReps(false)} className="ml-4 mt-3 text-xs font-semibold text-primary-blue hover:underline">Show fewer</button> : null}
      </SectionCard> : null}

      {showLeverage && leverageRows !== null && leverageReps.length > 0 ? (
        <SectionCard
          accent="navy"
          title="Unilever · Leverage — Outlet Coverage"
          action={<span className="text-xs text-muted">Sales &amp; Returns bridge (Nairobi &amp; Nyeri) · {period.kind}</span>}
        >
          <p className="mb-3 text-xs text-muted">
            Distinct outlets invoiced per rep. No strike rate here — Leverage&apos;s source (invoice-line detail) has no
            &quot;visited but didn&apos;t buy&quot; signal the way Pine, EABL, and Upfield do, so every outlet counted is
            already productive by definition; showing a percentage would only ever read 100%.
          </p>
          <KpiGrid>
            <KpiCard accent="coverage" label="Outlets covered" value={<AnimatedValue value={leverageTotalCoverage} format={formatNumber} />} sublabel={`${period.kind} · averaged across months in period`} />
          </KpiGrid>
          <div className="mt-4">
            <TableWrap>
              <Thead>
                <Th>Sales rep</Th>
                <Th>Branch</Th>
                <Th align="right">Outlets Covered</Th>
              </Thead>
              <tbody>
                {leverageReps.slice(0, TOP_N_REPS).map((r) => (
                  <tr key={`${r.distributor}-${r.name}`}>
                    <Td>{r.name}</Td>
                    <Td>{r.distributor}</Td>
                    <Td align="right">{formatNumber(r.coverage)}</Td>
                  </tr>
                ))}
                <TotalRow>
                  <Td>Total</Td>
                  <Td>—</Td>
                  <Td align="right">{formatNumber(leverageTotalCoverage)}</Td>
                </TotalRow>
              </tbody>
            </TableWrap>
          </div>
        </SectionCard>
      ) : null}
      </>
      ) : null}
    </div>
  );
}
