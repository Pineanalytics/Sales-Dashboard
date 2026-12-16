"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { KpiCard } from "@/components/ui/KpiCard";
import { SectionCard } from "@/components/ui/KpiGrid";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { formatNumber } from "@/lib/format";
import { pctOfSales } from "@/lib/salesCollections";
import { TOP_UNCOLLECTED_PRINCIPALS, type UncollectedGroup, type UncollectedSummary } from "@/lib/uncollected";

type PeriodMode = "month" | "range";

const kes = (value: number) => `KES ${formatNumber(value)}`;

function pctText(value: number, of: number): string {
  const pct = pctOfSales(value, of);
  return pct === null ? "—" : `${pct.toFixed(1)}%`;
}

/** "2026-10-31" -> "31 Oct 2026" */
function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function nairobiToday(): string {
  return new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
}

/** The default period: invoices from the first day of the month two months back, to today (three invoice months). */
function defaultFrom(): string {
  const today = nairobiToday();
  const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 3, 1));
  return d.toISOString().slice(0, 10);
}

const controlClass = "rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-foreground outline-none focus:border-secondary-blue";
const PCT_CELL = "!pl-1 !pr-2 text-xs text-muted";

/** One grouped line: who, how much, how old. Plain text, no spans: the total row styles spans as pills. */
function GroupCells({ g, all, total }: { g: UncollectedGroup; all: number; total?: boolean }) {
  return (
    <>
      <Td align="right" className="!px-2">{formatNumber(g.invoices)}</Td>
      <Td align="right" className={`!px-2 ${total ? "" : "font-semibold"}`}>{formatNumber(g.uncollected)}</Td>
      <Td align="right" className={PCT_CELL}>{pctText(g.uncollected, all)}</Td>
      {g.buckets.map((amount, i) => (
        <Td key={i} align="right" className={`!px-2 ${!total && i === 3 && amount > 0 ? "text-accent-red" : ""}`}>{formatNumber(amount)}</Td>
      ))}
      <Td align="right" className="!px-2">{formatNumber(g.overdue)}</Td>
      <Td align="right" className="!px-2">{formatNumber(g.oldestDays)}</Td>
    </>
  );
}

function GroupTable({
  title,
  firstColumn,
  rows,
  summary,
  note,
  extra,
  others,
  rest = [],
}: {
  title: string;
  firstColumn: string;
  rows: UncollectedGroup[];
  summary: UncollectedSummary;
  note?: string;
  extra?: ReactNode;
  /** The groups beyond `rows`, summed into one row that opens to list them. */
  others?: UncollectedGroup | null;
  rest?: UncollectedGroup[];
}) {
  const all = summary.total.uncollected;
  const [showOthers, setShowOthers] = useState(false);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {extra}
          {note ? <span className="text-xs text-muted">{note}</span> : null}
        </div>
      </div>
      <TableWrap>
        <Thead>
          <Th>{firstColumn}</Th>
          <Th align="right" className="!px-2">Invoices</Th>
          <Th align="right" className="!px-2">Uncollected</Th>
          <Th align="right" className="!pl-1 !pr-2">%</Th>
          {summary.buckets.map((label) => (
            <Th key={label} align="right" className="!px-2">{label}</Th>
          ))}
          <Th align="right" className="!px-2">Overdue</Th>
          <Th align="right" className="!px-2">Oldest (days)</Th>
        </Thead>
        <tbody>
          {rows.map((g) => (
            <tr key={`${g.code ?? ""}|${g.name}`}>
              <Td className="font-medium" title={g.code ?? undefined}>
                {g.name}
                {g.code ? <span className="ml-1.5 text-[11px] text-muted">{g.code}</span> : null}
              </Td>
              <GroupCells g={g} all={all} />
            </tr>
          ))}
          {others ? (
            <tr className="cursor-pointer hover:bg-accent-blue-soft/50" onClick={() => setShowOthers((v) => !v)} title={showOthers ? "Hide the rows in Others" : "Show the rows in Others"}>
              <Td className="font-medium">{`${showOthers ? "▾" : "▸"} Others (${rest.length})`}</Td>
              <GroupCells g={others} all={all} />
            </tr>
          ) : null}
          {others && showOthers
            ? rest.map((g) => (
                <tr key={`other-${g.code ?? ""}|${g.name}`} className="bg-background-elevated/40">
                  <Td className="pl-8 text-muted">{g.name}</Td>
                  <GroupCells g={g} all={all} />
                </tr>
              ))
            : null}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={10} className="px-3 py-6 text-center text-muted">Nothing uncollected for this selection.</td>
            </tr>
          ) : null}
        </tbody>
        {rows.length > 0 ? (
          <tfoot>
            <TotalRow>
              <Td>Total</Td>
              <GroupCells g={summary.total} all={all} total />
            </TotalRow>
          </tfoot>
        ) : null}
      </TableWrap>
    </div>
  );
}

/** Financials > Uncollected: the period's invoices SAP still shows as unpaid, aged and grouped by principal, sales rep and customer,
 *  with every invoice in the Excel extract. Same figures and filters as Sales Collection's Uncollected column. */
export function UncollectedTab() {
  const [summary, setSummary] = useState<UncollectedSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);

  const [principals, setPrincipals] = useState<string[]>([]);
  const [mode, setMode] = useState<PeriodMode>("range");
  const [month, setMonth] = useState(() => nairobiToday().slice(0, 7));
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(nairobiToday);
  const [asAt, setAsAt] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const principalMenu = useRef<HTMLDetailsElement>(null);

  // The filters as a query string: the screen and the Excel extract read the same one.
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
        const res = await fetch(`/api/receivables/uncollected${query ? `?${query}` : ""}`, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || "Failed to load the uncollected invoices.");
        if (!cancelled) {
          setSummary(body as UncollectedSummary);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load the uncollected invoices.");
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
    setMode("range");
    setMonth(nairobiToday().slice(0, 7));
    setFrom(defaultFrom());
    setTo(nairobiToday());
    setAsAt("");
  }

  if (loading) {
    return (
      <SectionCard title="Uncollected" accent="navy">
        <p className="text-sm text-muted">Loading the uncollected invoices…</p>
      </SectionCard>
    );
  }

  if (error && !summary) {
    return (
      <SectionCard title="Uncollected" accent="red">
        <p className="text-sm text-accent-red">{error}</p>
      </SectionCard>
    );
  }

  if (!summary || !summary.filters) return null;

  const f = summary.filters;
  const t = summary.total;
  const filtered = principals.length > 0 || mode !== "range" || from !== defaultFrom() || to !== nairobiToday() || Boolean(asAt);
  const principalLabel = principals.length === 0 ? "All principals" : principals.length === 1 ? principals[0] : `${principals.length} principals`;
  const q = customerQuery.trim().toLowerCase();
  const customers = q ? summary.topCustomers.filter((c) => c.name.toLowerCase().includes(q) || (c.code ?? "").toLowerCase().includes(q)) : summary.topCustomers.slice(0, 50);

  return (
    <SectionCard
      title="Uncollected"
      accent="navy"
      action={
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-muted">{f.asAtIsToday ? "As at today" : `As at ${dayLabel(f.asAt)}`}</span>
          <a
            href={`/api/receivables/uncollected/export${query ? `?${query}` : ""}`}
            className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
            title="Excel extract: summary, by principal, by sales rep, by customer and every uncollected invoice, for the filters below"
          >
            Export to Excel
          </a>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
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
            <option value="range">Invoice dates</option>
            <option value="month">Invoice month</option>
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
              Reset filters
            </button>
          ) : null}
          {updating ? <span className="text-xs text-muted">Updating…</span> : null}
        </div>
        <p className="-mt-2 text-[11px] text-muted">
          Invoices dated {dayLabel(f.from)} to {dayLabel(f.to)} that SAP has not settled {f.asAtIsToday ? "as at today" : `as at ${dayLabel(f.asAt)}`}: the invoice amount less every payment,
          post-dated cheque, credit note and journal matched to it — the same figure as Sales Collection&apos;s Uncollected column. Age is days since the invoice date; overdue is past the
          invoice&apos;s due date. Every invoice is listed in the Excel extract.
        </p>
        {error ? <p className="text-xs text-accent-red">{error}</p> : null}
        {summary.coverage.missingMonths.length > 0 ? (
          <p className="rounded-lg bg-accent-blue-soft px-3 py-2 text-xs text-foreground">
            Not every month of this period is loaded yet ({summary.coverage.missingMonths.join(", ")}), so its figures are incomplete.
          </p>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
          <KpiCard size="md" accent="mission" label="Uncollected" value={kes(t.uncollected)} sublabel={`${pctText(t.uncollected, summary.sales)} of the period's sales (${kes(summary.sales)})`} />
          <KpiCard size="md" accent="revenue" label="Uncollected invoices" value={formatNumber(t.invoices)} sublabel={`${formatNumber(t.customers)} customer(s)`} />
          <KpiCard size="md" accent="quarter" label="Overdue" value={kes(t.overdue)} sublabel={`${pctText(t.overdue, t.uncollected)} of uncollected · past the due date`} />
          <KpiCard size="md" accent="growth" label={`Aged ${summary.buckets[0]}`} value={kes(t.buckets[0])} sublabel={`${pctText(t.buckets[0], t.uncollected)} of uncollected`} />
          <KpiCard size="md" accent="mission" label={`Aged ${summary.buckets[3].toLowerCase()}`} value={kes(t.buckets[3])} sublabel={`${pctText(t.buckets[3], t.uncollected)} of uncollected · oldest ${formatNumber(t.oldestDays)} days`} />
        </div>

        <GroupTable
          title="By principal"
          firstColumn="Principal"
          rows={summary.principalOthers ? summary.byPrincipal.slice(0, TOP_UNCOLLECTED_PRINCIPALS) : summary.byPrincipal}
          others={summary.principalOthers}
          rest={summary.principalOthers ? summary.byPrincipal.slice(TOP_UNCOLLECTED_PRINCIPALS) : []}
          summary={summary}
          note={
            summary.principalOthers
              ? `KES · % is of all uncollected · top ${TOP_UNCOLLECTED_PRINCIPALS} by uncollected, the rest in Others (Excel lists every principal)`
              : "KES · % is of all uncollected"
          }
        />
        <GroupTable title="By sales rep" firstColumn="Sales Employee" rows={summary.bySalesRep} summary={summary} note="Sales employee on the SAP invoice" />
        <GroupTable
          title="Customers"
          firstColumn="Customer"
          rows={customers}
          summary={summary}
          note={
            q
              ? `${formatNumber(customers.length)} match(es) among the ${formatNumber(summary.topCustomers.length)} largest`
              : `Largest 50 of ${formatNumber(summary.customerCount)} customer(s) · all in the Excel extract`
          }
          extra={
            <input
              value={customerQuery}
              onChange={(e) => setCustomerQuery(e.target.value)}
              placeholder="Search customer or BP code…"
              className={`${controlClass} w-56`}
              aria-label="Search customers"
            />
          }
        />
      </div>
    </SectionCard>
  );
}
