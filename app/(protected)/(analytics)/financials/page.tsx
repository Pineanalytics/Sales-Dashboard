import { auth } from "@/auth";
import { EmptyState } from "@/components/ui/EmptyState";
import { FinancialsView, type FinancialsTab } from "@/components/views/FinancialsView";
import { canAccessFinancials, canSeeReport } from "@/lib/pageAccess";
import { getReceivablesDashboard } from "@/lib/receivables";
import { getGpTargetsForPeriod } from "@/lib/financeGpTarget";
import { getGpMarginTargets, withGpMarginTargets } from "@/lib/gpMarginTargets";
import { getDebtByPrincipal } from "@/lib/financeDebtAttribution";
import { getReceivablesSummary } from "@/lib/receivables";
import { getPayablesFinanceData } from "@/lib/payables";
import { getAgeingSnapshotForMonth } from "@/lib/receivablesAgeing";
import { CANONICAL_MONTHS } from "@/lib/timeIntelligence";

export const dynamic = "force-dynamic";

const TABS: FinancialsTab[] = [
  "receivables-summary",
  "credit-exposure",
  "open-items",
  "profitability",
  "sales-performance",
  "total-outstanding",
  "ageing-trend",
  "global-ageing",
  "sales-collection",
  "uncollected",
  "trading-terms",
  "finance-presentation",
];

export default async function FinancialsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; status?: string | string[]; year?: string | string[]; month?: string | string[] }>;
}) {
  const session = await auth();
  const allowedPages = session?.user.allowedPages ?? [];
  const role = session?.user.role;
  const canViewReceivables = canSeeReport(role, allowedPages, "receivables");
  const canViewProfitability = canSeeReport(role, allowedPages, "profitability");
  const canViewFinancePresentation = canSeeReport(role, allowedPages, "finance-presentation");
  if (!canAccessFinancials(role, allowedPages)) return null;

  const query = await searchParams;
  const requestedTab = typeof query.tab === "string" && TABS.includes(query.tab as FinancialsTab) ? query.tab as FinancialsTab : undefined;
  const requestedCreditStatus = query.status === "over-limit" ? "over-limit" : undefined;
  const data = canViewReceivables ? await getReceivablesDashboard() : null;

  if (canViewReceivables && !data && !canViewProfitability) {
    return <EmptyState title="Receivables have not synced yet" description="The Financials module will display the first read-only SAP receivables snapshot after the scheduled sync runs." />;
  }

  const now = new Date();
  const ageingYear = typeof query.year === "string" && Number.isInteger(Number(query.year)) ? Number(query.year) : now.getUTCFullYear();
  const ageingMonthRaw = typeof query.month === "string" ? query.month : undefined;
  const ageingMonth = ageingMonthRaw && CANONICAL_MONTHS.includes(ageingMonthRaw) ? ageingMonthRaw : CANONICAL_MONTHS[now.getUTCMonth()];
  const ageingMonthIndex = CANONICAL_MONTHS.indexOf(ageingMonth);

  const currentYear = String(now.getUTCFullYear());
  const currentMonth = CANONICAL_MONTHS[now.getUTCMonth()];

  // The monthly Target table holds a flat 10% GP margin for every principal; the margin targets an admin
  // maintains on /admin/gp-targets are the ones in force, so both Finance views agree.
  const [gpTargetRows, gpMarginTargets, debtAttribution, ageingTrend, presentationReceivables, presentationPayables] = await Promise.all([
    canViewProfitability ? getGpTargetsForPeriod(currentYear, currentMonth) : Promise.resolve([]),
    getGpMarginTargets(),
    canViewProfitability || canViewReceivables ? getDebtByPrincipal() : Promise.resolve({ windowLabel: "Trailing 12 months", totalDebt: 0, unattributedDebt: 0, byPrincipal: [], customers: [] }),
    canViewReceivables ? getAgeingSnapshotForMonth(ageingYear, ageingMonthIndex) : Promise.resolve({ lastMonth: { label: "Last Month Ageing", asOfDate: now.toISOString(), snapshotDate: null, buckets: null, isApproximate: false }, weeks: [] }),
    // Finance Presentation slides: totals only, and only for those who can see profitability.
    canViewProfitability && canViewReceivables ? getReceivablesSummary() : Promise.resolve(null),
    canViewProfitability && canViewReceivables ? getPayablesFinanceData() : Promise.resolve({ dashboard: null, byPrincipal: [] }),
  ]);

  const gpTargets = withGpMarginTargets(gpTargetRows, gpMarginTargets);

  return (
    <FinancialsView
      initialTab={requestedTab}
      initialCreditStatus={requestedCreditStatus}
      receivables={data}
      canViewReceivables={canViewReceivables && data !== null}
      canViewProfitability={canViewProfitability}
      canViewFinancePresentation={canViewFinancePresentation}
      gpTargets={gpTargets}
      overallMarginTargetPct={gpMarginTargets.overallPct}
      debtAttribution={debtAttribution}
      ageingTrend={ageingTrend}
      ageingYear={ageingYear}
      ageingMonth={ageingMonth}
      presentation={{
        receivables: presentationReceivables,
        payables: presentationPayables.dashboard,
        payablesByPrincipal: presentationPayables.byPrincipal,
        gpMarginTargets,
      }}
    />
  );
}
