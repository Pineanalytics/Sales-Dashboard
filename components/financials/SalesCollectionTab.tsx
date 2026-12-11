"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { KpiCard } from "@/components/ui/KpiCard";
import { SectionCard } from "@/components/ui/KpiGrid";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { formatNumber } from "@/lib/format";
import { pctOfSales, type CollectionFigures } from "@/lib/salesCollections";
import type { SalesCollectionSummary } from "@/lib/salesCollectionsReport";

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
          <KpiCard size="md" accent="revenue" label="Sales invoiced" value={kes(t.sales)} sublabel={`${formatNumber(t.invoices)} invoice(s), ${formatNumber(t.customers)} customer(s)`} />
          <KpiCard size="md" accent="growth" label="Paid on delivery" value={kes(t.paidOnDelivery)} sublabel={`${pctText(t.paidOnDelivery, t.sales)} of sales`} />
          <KpiCard size="md" accent="quarter" label="PDC within 30 days" value={kes(t.pdcWithin30)} sublabel={`${pctText(t.pdcWithin30, t.sales)} of sales · over 30 days ${kes(t.pdcOver30)}`} />
          <KpiCard size="md" accent="mission" label="Uncollected" value={kes(t.uncollected)} sublabel={`${pctText(t.uncollected, t.sales)} of sales · ${formatNumber(t.uncollectedInvoices)} invoice(s)`} />
          <KpiCard size="md" accent="mission" label="Total debts" value={kes(t.totalDebts)} sublabel={`Uncollected + PDC not yet due (${kes(t.pdcNotYetDue)})`} />
          <KpiCard size="md" accent="coverage" label="Unallocated payments" value={kes(t.unallocatedPayments)} sublabel={`${pctText(t.unallocatedPayments, t.sales)} of sales · net debts ${kes(t.netDebts)}`} />
        </div>

        <div>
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
      </div>
    </SectionCard>
  );
}
