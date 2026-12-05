"use client";

import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { ViewProps } from "./types";
import { KpiCard } from "@/components/ui/KpiCard";
import { KpiGrid, SectionCard } from "@/components/ui/KpiGrid";
import { AnimatedValue } from "@/components/ui/AnimatedValue";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { formatCompact, formatPercent } from "@/lib/format";
import { useDashboardStore } from "@/lib/store";
import { CANONICAL_MONTHS, summarizePLByAccount, summarizePLForPeriod, summarizePLPrincipalTable, summarizePLWithAllocation } from "@/lib/timeIntelligence";
import { buildPLStatement } from "@/lib/plStatement";
import { CHART_GRID_COLOR, CHART_AXIS_COLOR, tooltipContentStyle, tooltipLabelStyle } from "@/components/charts/theme";

export function PLStatementView({ dataset, selectedPrincipalKey, period }: ViewProps) {
  // The shown dataset is already narrowed to the selected principals; the full one gives the share of the company's revenue
  // and costs that a selection carries.
  const sourceDataset = useDashboardStore((state) => state.sourceDataset);
  const full = sourceDataset ?? dataset;

  const summary = summarizePLWithAllocation(full, period, selectedPrincipalKey);
  const statement = buildPLStatement(summarizePLByAccount(dataset, period, selectedPrincipalKey));

  const shownKeys = new Set(dataset.monthlyPL.map((r) => r.principalKey));
  const fullTable = summarizePLPrincipalTable(full, period);
  const principalTable = fullTable.filter((row) => shownKeys.has(row.principalKey));

  const monthsThisYear = CANONICAL_MONTHS.filter((m) => dataset.monthlyPL.some((r) => r.year === period.year && r.month === m));
  const chartData = monthsThisYear.map((month) => {
    const s = summarizePLForPeriod(dataset, { kind: "MONTH", year: period.year, month }, selectedPrincipalKey);
    return { name: month.slice(0, 3), "Total Income": s.totalIncome, Expenses: s.expenses, "Net Profit": s.netProfit };
  });

  if (dataset.monthlyPL.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <SectionCard title="P&L Statement">
          <p className="text-sm text-muted py-8 text-center">
            {full.monthlyPL.length === 0
              ? <>No P&amp;L data yet — run <code>npm run pl:sync</code> to pull the latest figures from SAP.</>
              : "SAP has no profit or loss postings for this principal yet."}
          </p>
        </SectionCard>
      </div>
    );
  }

  const scoped = selectedPrincipalKey !== null || principalTable.length < fullTable.length;
  const sharedCosts = summary.allocatedExpenses;

  return (
    <div className="flex flex-col gap-6">
      <KpiGrid>
        <KpiCard accent="revenue" label={`${period.kind} Revenue`} value={<AnimatedValue value={summary.revenue} format={formatCompact} />} />
        <KpiCard accent="revenue" label="COGS" value={<AnimatedValue value={summary.cogs} format={formatCompact} />} />
        <KpiCard accent="quarter" label="Gross Profit" value={<AnimatedValue value={summary.grossProfit} format={formatCompact} />} />
        <KpiCard accent="quarter" size="md" label="Other Income" value={<AnimatedValue value={summary.otherIncome} format={formatCompact} />} />
        <KpiCard accent="mission" label="Direct Expenses" value={<AnimatedValue value={summary.directExpenses} format={formatCompact} />} />
        <KpiCard accent="mission" size="md" label="Shared Costs (allocated)" value={<AnimatedValue value={sharedCosts} format={formatCompact} />} />
        <KpiCard accent="growth" label="Net Profit" value={<AnimatedValue value={summary.netProfit} format={formatCompact} />} />
        <KpiCard
          accent="growth"
          size="md"
          label="Net Margin % (of total income)"
          value={summary.netMarginPct !== null ? <AnimatedValue value={summary.netMarginPct} format={formatPercent} /> : "N/A"}
        />
      </KpiGrid>

      <p className="-mt-3 text-[11px] text-muted">
        SAP books the ledger by principal (profit centre). Costs SAP books to no principal (head-office salaries, rent, depreciation, bank charges and the like) are shared out each month in proportion to each principal&apos;s share of that month&apos;s revenue, so every principal has a full P&amp;L.
        {scoped && summary.revenueSharePct !== null ? ` This selection carries ${formatPercent(summary.revenueSharePct)} of the period's revenue, and so ${formatCompact(sharedCosts)} of the shared costs.` : ""}
        {" "}Allocated lines are marked in the statement below; the principals add up to the SAP ledger.
      </p>

      {principalTable.length > 1 ? (
        <SectionCard title="P&L by principal">
          <TableWrap>
            <Thead>
              <Th>Principal</Th>
              <Th align="right">Revenue</Th>
              <Th align="right">Gross Profit</Th>
              <Th align="right">GP %</Th>
              <Th align="right">Direct Expenses</Th>
              <Th align="right">Shared Costs</Th>
              <Th align="right">Net Profit</Th>
              <Th align="right">Net Margin %</Th>
              <Th align="right">Revenue Share</Th>
            </Thead>
            <tbody>
              {principalTable.map((row) => (
                <tr key={row.principalKey}>
                  <Td><span className="font-medium">{row.principal}</span></Td>
                  <Td align="right">{formatCompact(row.revenue)}</Td>
                  <Td align="right">{formatCompact(row.grossProfit)}</Td>
                  <Td align="right">{row.revenue > 0 ? formatPercent((row.grossProfit / row.revenue) * 100) : "—"}</Td>
                  <Td align="right">{formatCompact(row.directExpenses)}</Td>
                  <Td align="right">{formatCompact(row.allocatedExpenses)}</Td>
                  <Td align="right" className={row.netProfit < 0 ? "text-accent-red" : ""}>{formatCompact(row.netProfit)}</Td>
                  <Td align="right">{row.netMarginPct !== null ? formatPercent(row.netMarginPct) : "N/A"}</Td>
                  <Td align="right">{row.revenueSharePct !== null ? formatPercent(row.revenueSharePct) : "—"}</Td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <TotalRow>
                <Td>{scoped ? "Selection" : "All principals"}</Td>
                <Td align="right">{formatCompact(principalTable.reduce((t, r) => t + r.revenue, 0))}</Td>
                <Td align="right">{formatCompact(principalTable.reduce((t, r) => t + r.grossProfit, 0))}</Td>
                <Td align="right">{summary.revenue > 0 ? formatPercent((summary.grossProfit / summary.revenue) * 100) : "—"}</Td>
                <Td align="right">{formatCompact(principalTable.reduce((t, r) => t + r.directExpenses, 0))}</Td>
                <Td align="right">{formatCompact(principalTable.reduce((t, r) => t + r.allocatedExpenses, 0))}</Td>
                <Td align="right">{formatCompact(principalTable.reduce((t, r) => t + r.netProfit, 0))}</Td>
                <Td align="right">{summary.netMarginPct !== null ? formatPercent(summary.netMarginPct) : "N/A"}</Td>
                <Td align="right">{summary.revenueSharePct !== null ? formatPercent(summary.revenueSharePct) : "—"}</Td>
              </TotalRow>
            </tfoot>
          </TableWrap>
        </SectionCard>
      ) : null}

      <SectionCard title={`Monthly P&L Trend — ${period.year}`}>
        <ResponsiveContainer width="100%" height={340}>
          <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
            <XAxis dataKey="name" stroke={CHART_AXIS_COLOR} fontSize={11} />
            <YAxis stroke={CHART_AXIS_COLOR} fontSize={11} tickFormatter={(v) => formatCompact(v)} />
            <Tooltip contentStyle={tooltipContentStyle} labelStyle={tooltipLabelStyle} formatter={(v) => formatCompact(Number(v))} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="Total Income" fill="var(--primary-blue)" radius={[6, 6, 0, 0]} />
            <Bar dataKey="Expenses" fill="var(--accent-red)" radius={[6, 6, 0, 0]} />
            <Line type="monotone" dataKey="Net Profit" stroke="var(--accent-green)" strokeWidth={2} dot={{ r: 3 }} />
          </ComposedChart>
        </ResponsiveContainer>
      </SectionCard>

      <SectionCard title="Profit & Loss statement">
        <TableWrap>
          <Thead>
            <Th>Account</Th>
            <Th>Basis</Th>
            <Th align="right">Amount</Th>
            <Th align="right">% of Revenue</Th>
          </Thead>
          <tbody>
            {statement.map((line, index) => {
              if (line.kind === "heading") {
                return (
                  <tr key={index}>
                    <td colSpan={4} className="bg-background px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted">{line.label}</td>
                  </tr>
                );
              }
              if (line.kind === "total") {
                return (
                  <TotalRow key={index}>
                    <Td>{line.label}</Td>
                    <Td>—</Td>
                    <Td align="right">{formatCompact(line.amount)}</Td>
                    <Td align="right">{line.pctOfRevenue !== null ? formatPercent(line.pctOfRevenue) : "—"}</Td>
                  </TotalRow>
                );
              }
              const strong = line.kind === "subtotal";
              return (
                <tr key={index} className={strong ? "font-semibold" : ""}>
                  <Td className={strong ? "" : "pl-6"}>{line.label}</Td>
                  <Td>{line.basis === "Allocated" ? <span className="text-xs text-muted">Allocated</span> : strong ? "" : <span className="text-xs text-muted">Direct</span>}</Td>
                  <Td align="right">{formatCompact(line.amount)}</Td>
                  <Td align="right">{line.pctOfRevenue !== null ? formatPercent(line.pctOfRevenue) : "—"}</Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      </SectionCard>
    </div>
  );
}
