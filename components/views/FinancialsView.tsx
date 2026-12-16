"use client";

import { useState } from "react";
import { useDashboardStore } from "@/lib/store";
import type { ReceivablesDashboard } from "@/lib/receivables";
import type { DebtAttribution } from "@/lib/financeDebtAttribution";
import type { PrincipalGpTarget } from "@/lib/financeGpTarget";
import type { AgeingTrendForMonth } from "@/lib/receivablesAgeing";
import { PLStatementView } from "./PLStatementView";
import { ProfitabilityView } from "./ProfitabilityView";
import {
  CustomerCreditExposure,
  LargestOpenItems,
  ReceivablesSummary,
} from "./ReceivablesView";
import { SectionCard } from "@/components/ui/KpiGrid";
import { useCurrentUser } from "@/components/dashboard/UserContext";
import { InlineReportExport } from "@/components/reports/InlineReportExport";
import { SalesPerformanceTab } from "@/components/financials/SalesPerformanceTab";
import { TotalOutstandingTab } from "@/components/financials/TotalOutstandingTab";
import { AgeingTrendTab } from "@/components/financials/AgeingTrendTab";
import { GlobalAgeingTab } from "@/components/financials/GlobalAgeingTab";
import { SalesCollectionTab } from "@/components/financials/SalesCollectionTab";
import { UncollectedTab } from "@/components/financials/UncollectedTab";
import { TradingTermsTab } from "@/components/financials/TradingTermsTab";
import { FinancePresentationView, type FinancePresentationProps } from "./FinancePresentationView";

export type FinancialsTab =
  | "receivables-summary"
  | "credit-exposure"
  | "open-items"
  | "profitability"
  | "sales-performance"
  | "total-outstanding"
  | "ageing-trend"
  | "global-ageing"
  | "sales-collection"
  | "uncollected"
  | "trading-terms"
  | "finance-presentation";

type Props = {
  canViewReceivables: boolean;
  canViewProfitability: boolean;
  /** Its own grant, which only takes effect alongside Profitability (lib/pageAccess.ts's REPORT_REQUIRES). */
  canViewFinancePresentation: boolean;
  initialTab?: FinancialsTab;
  /** Seeds Customer Credit Exposure's search box to "Over limit" and expands
   *  its list — the deep-link target for Executive Summary's "N customer(s)
   *  over credit limit" exception/link (see FinancialsPanel.tsx). */
  initialCreditStatus?: "over-limit";
  receivables: ReceivablesDashboard | null;
  gpTargets: PrincipalGpTarget[];
  overallMarginTargetPct: number;
  debtAttribution: DebtAttribution;
  ageingTrend: AgeingTrendForMonth;
  ageingYear: number;
  ageingMonth: string;
  /** Totals-only data for the Finance Presentation slides (no customer or vendor lists). */
  presentation: Omit<FinancePresentationProps, "debtAttribution">;
};

const TABS: { id: FinancialsTab; label: string; receivables?: boolean; profitability?: boolean; presentation?: boolean }[] = [
  { id: "receivables-summary", label: "Receivables & Ageing", receivables: true },
  { id: "credit-exposure", label: "Customer Credit Exposure", receivables: true },
  { id: "open-items", label: "Largest Open Items", receivables: true },
  { id: "profitability", label: "Profitability", profitability: true },
  { id: "sales-performance", label: "Sales Performance", profitability: true },
  { id: "total-outstanding", label: "Debtors & Total Outstanding", receivables: true },
  { id: "ageing-trend", label: "Ageing Trend", receivables: true },
  { id: "global-ageing", label: "Global Ageing", receivables: true },
  { id: "sales-collection", label: "Sales Collection", receivables: true },
  { id: "uncollected", label: "Uncollected", receivables: true },
  { id: "trading-terms", label: "Trading Terms", receivables: true },
  { id: "finance-presentation", label: "Finance Presentation", presentation: true },
];

export function FinancialsView({
  canViewReceivables,
  canViewProfitability,
  canViewFinancePresentation,
  initialTab,
  initialCreditStatus,
  receivables,
  gpTargets,
  overallMarginTargetPct,
  debtAttribution,
  ageingTrend,
  ageingYear,
  ageingMonth,
  presentation,
}: Props) {
  const dataset = useDashboardStore((state) => state.dataset);
  const presentationMode = useDashboardStore((state) => state.presentationMode);
  const selectedPrincipalKey = useDashboardStore((state) => state.selectedPrincipalKey);
  const period = useDashboardStore((state) => state.selectedPeriod);
  const availableTabs = TABS.filter((tab) =>
    (tab.receivables && canViewReceivables) || (tab.profitability && canViewProfitability) || (tab.presentation && canViewFinancePresentation),
  );
  const initial = initialTab && availableTabs.some((tab) => tab.id === initialTab)
    ? initialTab
    : availableTabs[0]?.id ?? "receivables-summary";
  const [selectedTab, setSelectedTab] = useState<FinancialsTab>(initial);
  const [profitabilityView, setProfitabilityView] = useState<"grossProfit" | "plStatement">("grossProfit");
  const activeTab = availableTabs.some((tab) => tab.id === selectedTab) ? selectedTab : initial;
  const user = useCurrentUser();
  // Every tab's pageKey folds into one of the two existing reports (see
  // lib/reports/definitions.ts) — the four new Finance tabs are additive
  // views over the same profitability/receivables data, not new report
  // definitions of their own.
  const activeReportKey: "profitability" | "receivables" =
    activeTab === "profitability" || activeTab === "sales-performance" || activeTab === "finance-presentation" ? "profitability" : "receivables";
  // Presentation mode hides the app chrome; the slides then fill the screen on their own.
  const showChrome = !(activeTab === "finance-presentation" && presentationMode);

  return (
    <div className="flex flex-col gap-4">
      {showChrome && <header className="rounded-xl border border-[#d8e4d7] bg-white px-5 py-4 shadow-sm">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#28795a]">Financials</p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-[#073c35]">Financial performance & receivables</h1>
            <p className="mt-1 text-xs text-[#65766f]">
              Use the tabs to move between financial views without a long scrolling page.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-[#65766f]">
              Receivables balances refresh from the dashboard SAP sync.
            </p>
            <InlineReportExport reportKey={activeReportKey} allowedPages={user?.allowedPages ?? []} isAdmin={user?.role === "ADMIN"} />
          </div>
        </div>
      </header>}

      {showChrome && <div className="rounded-xl border border-[#d8e4d7] bg-[#eef4ee] p-1.5 shadow-sm" role="tablist" aria-label="Financials sections">
        <div className="flex flex-wrap gap-1">
          {availableTabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setSelectedTab(tab.id)}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${selected
                  ? "bg-[#075a4b] text-white shadow-sm"
                  : "text-[#31544a] hover:bg-white hover:text-[#073c35]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>}

      <div role="tabpanel">
        {activeTab === "receivables-summary" && receivables && <ReceivablesSummary data={receivables} />}
        {activeTab === "credit-exposure" && receivables && <CustomerCreditExposure data={receivables} initialStatus={initialCreditStatus} />}
        {activeTab === "open-items" && receivables && <LargestOpenItems data={receivables} />}
        {activeTab === "profitability" && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#d8e4d7] bg-white p-3 shadow-sm">
              <span className="mr-1 text-xs font-semibold text-[#31544a]">Profitability view</span>
              <button
                type="button"
                onClick={() => setProfitabilityView("grossProfit")}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${profitabilityView === "grossProfit" ? "bg-[#075a4b] text-white" : "bg-[#edf4ed] text-[#31544a]"}`}
              >
                Gross profit & margin
              </button>
              <button
                type="button"
                onClick={() => setProfitabilityView("plStatement")}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${profitabilityView === "plStatement" ? "bg-[#075a4b] text-white" : "bg-[#edf4ed] text-[#31544a]"}`}
              >
                P&amp;L statement
              </button>
            </div>
            {dataset ? (
              profitabilityView === "grossProfit" ? (
                <ProfitabilityView dataset={dataset} selectedPrincipalKey={selectedPrincipalKey} period={period} />
              ) : (
                <PLStatementView dataset={dataset} selectedPrincipalKey={selectedPrincipalKey} period={period} />
              )
            ) : (
              <SectionCard>
                <p className="text-sm font-semibold text-[#073c35]">Profitability data is loading</p>
                <p className="mt-1 text-xs text-[#65766f]">The period dataset will appear as soon as it is available.</p>
              </SectionCard>
            )}
          </div>
        )}
        {activeTab === "sales-performance" && (
          dataset && receivables ? (
            <SalesPerformanceTab
              dataset={dataset}
              selectedPrincipalKey={selectedPrincipalKey}
              gpTargets={gpTargets}
              overallMarginTargetPct={overallMarginTargetPct}
              receivablesOutstanding={receivables.ledgerBalance}
              debtAttribution={debtAttribution}
            />
          ) : (
            <SectionCard>
              <p className="text-sm font-semibold text-[#073c35]">Sales performance data is loading</p>
              <p className="mt-1 text-xs text-[#65766f]">The period dataset will appear as soon as it is available.</p>
            </SectionCard>
          )
        )}
        {activeTab === "total-outstanding" && receivables && <TotalOutstandingTab receivables={receivables} debtAttribution={debtAttribution} />}
        {activeTab === "ageing-trend" && <AgeingTrendTab ageingTrend={ageingTrend} year={ageingYear} month={ageingMonth} />}
        {activeTab === "global-ageing" && <GlobalAgeingTab />}
        {activeTab === "sales-collection" && <SalesCollectionTab />}
        {activeTab === "uncollected" && <UncollectedTab />}
        {activeTab === "trading-terms" && <TradingTermsTab />}
        {activeTab === "finance-presentation" && <FinancePresentationView {...presentation} debtAttribution={debtAttribution} />}
      </div>
    </div>
  );
}
