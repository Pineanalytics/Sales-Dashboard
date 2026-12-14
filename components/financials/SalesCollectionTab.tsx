"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { KpiCard } from "@/components/ui/KpiCard";
import { SectionCard } from "@/components/ui/KpiGrid";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { formatNumber } from "@/lib/format";
import { pctOfSales, type CollectionFigures } from "@/lib/salesCollections";
import type { SalesCollectionSummary } from "@/lib/salesCollectionsReport";
import type { CollectionReportRow } from "@/lib/salesCollections";

type PeriodMode = "month" | "range";

function kes(value: number): string {
  return `KES ${formatNumber(value)}`;
}

function pctText(value: number, sales: number): string {
  const pct = pctOfSales(value, sales);
  return pct === null ? "—" : `${pct.toFixed(1)}%`;
}

/** "2026-10-31" -> "31 Oct 2026" */
function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function thisMonth(): string {
  return new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 7);
}

const controlClass = "rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-foreground outline-none focus:border-secondary-blue";

/** An amount with its share of sales underneath. */
function Cell({ value, sales, emphasis }: { value: number; sales: number; emphasis?: boolean }) {
  return (
    <div className="leading-tight">
      <div className={emphasis ? "font-semibold" : undefined}>{formatNumber(value)}</div>
      <div className="text-[10px] opacity-70">{pctText(value, sales)}</div>
    </div>
  );
}

const PCT_CELL = "!pl-1 !pr-2 text-xs text-muted";

/** An amount and its share of sales, side by side as on Finance's printed report. Plain text, no spans: the total row styles spans as pills. */
function AmountPct({ value, sales, bold }: { value: number; sales: number; bold?: boolean }) {
  return (
    <>
      <Td align="right" className={`!px-2 ${bold ? "font-semibold" : ""}`}>{formatNumber(value)}</Td>
      <Td align="right" className={PCT_CELL}>{pctText(value, sales)}</Td>
    </>
  );
}

/** One line of the Sales Collection Report. */
function ReportRow({ r, total }: { r: CollectionReportRow; total?: boolean }) {
  return (
    <>
      <Td className={total ? "font-semibold" : "font-medium"}>{r.principal}</Td>
      <Td align="right" className="!px-2 font-semibold">{formatNumber(r.totalDebts)}</Td>
      <Td align="right" className="!px-2 font-semibold">{formatNumber(r.sales)}</Td>
      <Td align="right" className={PCT_CELL} title="Total debts as a % of the period's sales">{pctText(r.totalDebts, r.sales)}</Td>
      <AmountPct value={r.paidOnDelivery} sales={r.sales} />
      <AmountPct value={r.pdcDue30} sales={r.sales} />
      <AmountPct value={r.uncollected} sales={r.sales} />
      <AmountPct value={r.unallocatedPayments} sales={r.sales} />
    </>
  );
}

function Row({ label, f, total }: { label: string; f: CollectionFigures; total?: boolean }) {
  return (
    <>
      <Td><span className={total ? "font-semibold" : "font-medium"}>{label}</span></Td>
      <Td align="right"><div className="font-semibold">{formatNumber(f.sales)}</div><div className="text-[10px] opacity-70">{formatNumber(f.invoices)} inv.</div></Td>
      <Td align="right"><Cell value={f.paidOnDelivery} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.pdcWithin30} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.pdcOver30} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.collectedLater} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.creditNotes} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.journalEntries} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.otherAdjustments} sales={f.sales} /></Td>
      <Td align="right"><div className="font-semibold">{formatNumber(f.uncollected)}</div><div className="text-[10px] opacity-70">{pctText(f.uncollected, f.sales)} · {formatNumber(f.uncollectedInvoices)} inv.</div></Td>
      <Td align="right"><Cell value={f.totalDebts} sales={f.sales} emphasis /></Td>
      <Td align="right"><Cell value={f.unallocatedPayments} sales={f.sales} /></Td>
      <Td align="right"><Cell value={f.netDebts} sales={f.sales} /></Td>
      <Td align="right"><span className="font-semibold">{pctText(f.collected, f.sales)}</span></Td>
    </>
  );
}

/** Financials > Sales Collection: what was invoiced in the period per principal and how it has been collected, as at a date. The
 *  invoice, payment and unallocated-payment detail is in the Excel report, filtered the same way. See lib/salesCollections.ts. */
export function SalesCollectionTab() {
  const [summary, setSummary] = useState<SalesCollectionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);

  const [principals, setPrincipals] = useState<string[]>([]);
  const [mode, setMode] = useState<PeriodMode>("month");
  const [month, setMonth] = useState(thisMonth);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [asAt, setAsAt] = useState("");
  const principalMenu = useRef<HTMLDetailsElement>(null);

  // The filters as a query string: the screen and the Excel report read the same one.
  const query = useMemo(() => {
    const params = new URLSearchParams();
    for (const name of principals) params.append("principal", name);
    if (mode === "month" && month) params.set("month", month);
    if (mode === "range") {
      if (from) params.set("from", from);
      if (to) params.set("to", to);
    }
    if (asAt) params.set("asAt", asAt);
    return params.toString();
  }, [principals, mode, month, from, to, asAt]);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setUpdating(true);
      try {
        const res = await fetch(`/api/receivables/sales-collection${query ? `?${query}` : ""}`, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || "Failed to load the Sales Collection report.");
        if (!cancelled) {
          setSummary(body as SalesCollectionSummary);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load the Sales Collection report.");
      } finally {
        if (!cancelled) {
          setLoading(false);
          setUpdating(false);
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  // Close the principal list when the user clicks elsewhere.
  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      const menu = principalMenu.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  function togglePrincipal(name: string) {
    setPrincipals((current) => (current.includes(name) ? current.filter((p) => p !== name) : [...current, name]));
  }

  function clearFilters() {
    setPrincipals([]);
    setMode("month");
    setMonth(thisMonth());
    setFrom("");
    setTo("");
    setAsAt("");
  }

  if (loading) {
    return (
      <SectionCard title="Sales Collection" accent="navy">
        <p className="text-sm text-muted">Loading the Sales Collection report…</p>
      </SectionCard>
    );
  }

  if (error && !summary) {
    return (
      <SectionCard title="Sales Collection" accent="red">
        <p className="text-sm text-accent-red">{error}</p>
      </SectionCard>
    );
  }

  if (!summary) return null;

  const t = summary.total;
  const rt = summary.report.total;
  const debtsAsOf = summary.report.debtsAsOf ? `as of ${new Date(summary.report.debtsAsOf).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" })}` : "not synced yet";
  const f = summary.filters;
  const filtered = principals.length > 0 || mode !== "month" || month !== thisMonth() || Boolean(asAt);
  const principalLabel = principals.length === 0 ? "All principals" : principals.length === 1 ? principals[0] : `${principals.length} principals`;
  const neverSynced = !summary.coverage.lastSyncedAt;

  return (
    <SectionCard
      title="Sales Collection"
      accent="navy"
      action={
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-muted">{f.asAtIsToday ? "Collections to today" : `Collections as at ${dayLabel(f.asAt)}`}</span>
          <a
            href={`/api/receivables/sales-collection/export${query ? `?${query}` : ""}`}
            className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
            title="Excel report: summary, by principal, every invoice, everything that settled them and unallocated payments, for the filters below"
          >
            Export to Excel
          </a>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Filters: they narrow the summary below and the Excel report. */}
        <div className="flex flex-wrap items-center gap-2">
          <details ref={principalMenu} className="relative">
            <summary className={`${controlClass} cursor-pointer list-none select-none`}>{principalLabel} ▾</summary>
            <div className="absolute left-0 z-20 mt-1 max-h-72 w-60 overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-lg">
              <button type="button" onClick={() => setPrincipals([])} className="mb-1 w-full rounded-lg px-2 py-1 text-left text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
                All principals
              </button>
              {summary.availablePrincipals.map((name) => (
                <label key={name} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs hover:bg-accent-blue-soft">
                  <input type="checkbox" checked={principals.includes(name)} onChange={() => togglePrincipal(name)} />
                  <span className="truncate">{name}</span>
                </label>
              ))}
            </div>
          </details>

          <select value={mode} onChange={(e) => setMode(e.target.value as PeriodMode)} className={controlClass} aria-label="Invoice period">
            <option value="month">Invoice month</option>
            <option value="range">Invoice dates</option>
          </select>
          {mode === "month" ? <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={controlClass} aria-label="Month" /> : null}
          {mode === "range" ? (
            <>
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={controlClass} aria-label="From date" />
              <span className="text-xs text-muted">to</span>
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={controlClass} aria-label="To date" />
            </>
          ) : null}
          <label className="flex items-center gap-1.5 text-xs text-muted">
            As at
            <input type="date" value={asAt} onChange={(e) => setAsAt(e.target.value)} className={controlClass} aria-label="As at date" title="Count collections up to this day. Empty means today." />
          </label>
          {filtered ? (
            <button type="button" onClick={clearFilters} className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Clear filters
            </button>
          ) : null}
          {updating ? <span className="text-xs text-muted">Updating…</span> : null}
        </div>
        <p className="-mt-2 text-[11px] text-muted">
          Invoices dated {dayLabel(f.from)} to {dayLabel(f.to)}, with what SAP matched to them {f.asAtIsToday ? "up to today" : `up to ${dayLabel(f.asAt)}`}. Paid on delivery is a
          payment received within {summary.rules.onDeliveryDays} day of the invoice; a post-dated cheque is one dated after the day it was received, counted within or over {summary.rules.pdcWindowDays} days
          of the invoice date. Every % is of sales.{!f.asAtIsToday ? " Unallocated payments are as of today." : ""}
        </p>
        {error ? <p className="text-xs text-accent-red">{error}</p> : null}
        {neverSynced ? (
          <p className="rounded-lg bg-accent-blue-soft px-3 py-2 text-xs text-foreground">The SAP invoice and payment sync has not run yet. It runs every 2 hours once deployed; the figures appear after its first run.</p>
        ) : summary.coverage.missingMonths.length > 0 ? (
          <p className="rounded-lg bg-accent-blue-soft px-3 py-2 text-xs text-foreground">
            Not every month of this period is loaded yet ({summary.coverage.missingMonths.join(", ")}), so its figures are incomplete. The regular sync covers the current and previous month; older months need a one-off history load.
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <KpiCard size="md" accent="mission" label="Total debts (Global Ageing)" value={kes(rt.totalDebts)} sublabel={`${debtsAsOf}, all invoice dates · ${pctText(rt.totalDebts, rt.sales)} of the period's sales`} />
          <KpiCard size="md" accent="revenue" label="Total sales" value={kes(rt.sales)} sublabel={`${formatNumber(t.invoices)} invoice(s) dated ${dayLabel(f.from)} to ${dayLabel(f.to)}`} />
          <KpiCard size="md" accent="growth" label="Paid on delivery" value={kes(rt.paidOnDelivery)} sublabel={`${pctText(rt.paidOnDelivery, rt.sales)} of sales`} />
          <KpiCard size="md" accent="quarter" label={`PDC due in the next ${summary.rules.pdcWindowDays} days`} value={kes(rt.pdcDue30)} sublabel={`${pctText(rt.pdcDue30, rt.sales)} of sales · cheques dated ${dayLabel(f.asAt)} + ${summary.rules.pdcWindowDays} days`} />
          <KpiCard size="md" accent="mission" label="Uncollected" value={kes(rt.uncollected)} sublabel={`${pctText(rt.uncollected, rt.sales)} of sales · ${formatNumber(t.uncollectedInvoices)} invoice(s)`} />
          <KpiCard size="md" accent="coverage" label="Unallocated payments" value={kes(rt.unallocatedPayments)} sublabel={`${pctText(rt.unallocatedPayments, rt.sales)} of sales`} />
        </div>

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-foreground">Sales Collection Report · invoices dated {dayLabel(f.from)} to {dayLabel(f.to)}</h3>
            <span className="text-xs text-muted">KES · every % is of the principal&apos;s sales · Total debts: Global Ageing {debtsAsOf}</span>
          </div>
          <TableWrap>
            <Thead>
              <Th>Principal</Th>
              <Th align="right" className="!px-2">Total Debts</Th>
              <Th align="right" className="!px-2">Total Sales</Th>
              <Th align="right" className="!pl-1 !pr-2">%</Th>
              <Th align="right" className="!px-2">POD</Th>
              <Th align="right" className="!pl-1 !pr-2">%</Th>
              <Th align="right" className="!px-2">PDC {summary.rules.pdcWindowDays} Days</Th>
              <Th align="right" className="!pl-1 !pr-2">%</Th>
              <Th align="right" className="!px-2">Uncollected</Th>
              <Th align="right" className="!pl-1 !pr-2">%</Th>
              <Th align="right" className="!px-2">Unallocated</Th>
              <Th align="right" className="!pl-1 !pr-2">%</Th>
            </Thead>
            <tbody>
              {summary.report.rows.map((r) => (
                <tr key={r.principal}>
                  <ReportRow r={r} />
                </tr>
              ))}
              {summary.report.rows.length === 0 ? (
                <tr><td colSpan={12} className="px-3 py-6 text-center text-muted">No debts or invoices for this selection.</td></tr>
              ) : null}
            </tbody>
            {summary.report.rows.length > 0 ? (
              <tfoot>
                <TotalRow>
                  <ReportRow r={summary.report.total} total />
                </TotalRow>
              </tfoot>
            ) : null}
          </TableWrap>
          <p className="mt-2 text-[11px] text-muted">
            Total Debts is Global Ageing&apos;s balance due plus post-dated cheques held, today and for all invoice dates; the % beside Total Sales is total debts as a % of the period&apos;s sales.
            POD: payments received within {summary.rules.onDeliveryDays} day of the invoice. PDC {summary.rules.pdcWindowDays} Days: post-dated cheques on the period&apos;s invoices dated between{" "}
            {`${dayLabel(f.asAt)} and ${summary.rules.pdcWindowDays} days later (the as-at day, today unless you pick one).`} Uncollected: what is still owed on the period&apos;s invoices. Unallocated: payments dated in the period not yet matched to an invoice.
          </p>
        </div>

        <details className="rounded-xl border border-border/70 px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold text-primary-blue">Full breakdown by principal and branch</summary>
        <div className="mt-3">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-foreground">By Principal (KES; % of sales underneath)</h3>
            <span className="text-xs text-muted">{summary.byPrincipal.length} principal(s) · collected {pctText(t.collected, t.sales)} · invoice detail is in the Excel report</span>
          </div>
          <TableWrap>
            <Thead>
              <Th>Principal</Th>
              <Th align="right">Sales</Th>
              <Th align="right">Paid on Delivery</Th>
              <Th align="right">PDC ≤ 30 Days</Th>
              <Th align="right">PDC &gt; 30 Days</Th>
              <Th align="right">Collected Later</Th>
              <Th align="right">Credit Notes</Th>
              <Th align="right">Journal Entries</Th>
              <Th align="right">Other Adj.</Th>
              <Th align="right">Uncollected</Th>
              <Th align="right">Total Debts</Th>
              <Th align="right">Unallocated Payments</Th>
              <Th align="right">Net Debts</Th>
              <Th align="right">Collected %</Th>
            </Thead>
            <tbody>
              {summary.byPrincipal.map((row) => (
                <tr key={row.principal}>
                  <Row label={row.principal} f={row} />
                </tr>
              ))}
              {summary.byPrincipal.length === 0 ? (
                <tr><td colSpan={14} className="px-3 py-6 text-center text-muted">No invoices for this selection.</td></tr>
              ) : null}
            </tbody>
            {summary.byPrincipal.length > 0 ? (
              <tfoot>
                <TotalRow>
                  <Row label="Total" f={t} total />
                </TotalRow>
              </tfoot>
            ) : null}
          </TableWrap>
          <p className="mt-2 text-[11px] text-muted">
            Sales = collected + credit notes + journal entries + other adjustments + total debts. Payments count by the day they were received, whether SAP applied them to the
            invoice directly or they were taken on account and matched later; journal entries are journals matched to the invoice (their memos are in the Excel report). Unallocated
            payments are payments dated in the period not yet matched to any invoice, shared across the customer&apos;s principals by what it was invoiced. Net debts = total debts − unallocated payments.
          </p>
        </div>
        </details>
      </div>
    </SectionCard>
  );
}
