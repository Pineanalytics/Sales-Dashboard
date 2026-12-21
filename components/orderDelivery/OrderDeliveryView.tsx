"use client";

import { useEffect, useMemo, useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ClipboardTaskListLtr20Regular } from "@fluentui/react-icons";
import { KpiCard } from "@/components/ui/KpiCard";
import { KpiGrid, SectionCard } from "@/components/ui/KpiGrid";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { EmptyState } from "@/components/ui/EmptyState";
import { FullPageSpinner } from "@/components/ui/Spinner";
import { CHART_AXIS_COLOR, CHART_COLORS, CHART_GRID_COLOR, tooltipContentStyle, tooltipLabelStyle } from "@/components/charts/theme";
import { formatCompact, formatNumber } from "@/lib/format";
import type { DuplicateGroup, FunnelRow, OrderRow, OrderStatus, ReconciliationRow, SapOnlyRow } from "@/lib/orderDelivery/analysis";
import type { OrderDeliverySummary } from "@/lib/orderDelivery/load";
import { SFA_SOURCE_LABELS, SFA_SOURCES, type SfaSource } from "@/lib/orderDelivery/sources";

interface Response {
  meta: { from: string; to: string; lastSync: string | null; pageSize: number };
  summary: OrderDeliverySummary;
  orders: { rows: OrderRow[]; total: number; page: number };
  duplicates: DuplicateGroup[];
  sapOnly: { rows: SapOnlyRow[]; total: number; page: number };
}

type View = "delivery" | "reconciliation";
type Tab = "orders" | "duplicates" | "multi-invoiced" | "name-mismatch" | "matched-by-name" | "sap-only";
const STATUSES: OrderStatus[] = ["Delivered", "Invoiced, not delivered", "Delivered, not invoiced", "Not invoiced"];
const STATUS_STYLE: Record<OrderStatus, string> = {
  Delivered: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  "Invoiced, not delivered": "bg-amber-50 text-amber-800 ring-amber-200",
  "Delivered, not invoiced": "bg-red-50 text-red-700 ring-red-200",
  "Not invoiced": "bg-slate-100 text-slate-700 ring-slate-200",
};

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function nairobiToday(): string {
  return isoDay(new Date(Date.now() + 3 * 3_600_000));
}
const minusDays = (day: string, n: number) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS));
const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—");
const ksh = (v: number) => `KSh ${formatCompact(v)}`;
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-KE", { day: "numeric", month: "short", timeZone: "UTC" });

function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${STATUS_STYLE[status]}`}>{status}</span>;
}

function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="mt-3 flex items-center justify-end gap-2 text-xs text-muted">
      <span>
        {formatNumber((page - 1) * pageSize + 1)}–{formatNumber(Math.min(page * pageSize, total))} of {formatNumber(total)}
      </span>
      <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="rounded-full border border-border px-3 py-1 disabled:opacity-40">Previous</button>
      <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="rounded-full border border-border px-3 py-1 disabled:opacity-40">Next</button>
    </div>
  );
}

function FunnelTable({ rows, totals }: { rows: FunnelRow[]; totals: FunnelRow }) {
  return (
    <TableWrap>
      <Thead>
        <Th>System</Th>
        <Th align="right">Orders placed</Th>
        <Th align="right">Value</Th>
        <Th align="right">Invoiced</Th>
        <Th align="right">% invoiced</Th>
        <Th align="right">Delivered</Th>
        <Th align="right">% delivered</Th>
        <Th align="right">Via Order 360</Th>
        <Th align="right">Not invoiced</Th>
        <Th align="right">Delivered, not invoiced</Th>
        <Th align="right">Median days to invoice</Th>
      </Thead>
      <tbody>
        {[...rows, totals].map((r) => {
          const cells = (
            <>
              <Td className="font-semibold">{r.label}</Td>
              <Td align="right">{formatNumber(r.placed)}</Td>
              <Td align="right">{ksh(r.placedValue)}</Td>
              <Td align="right">{formatNumber(r.invoiced)}</Td>
              <Td align="right">{pct(r.invoiced, r.placed)}</Td>
              <Td align="right">{formatNumber(r.delivered)}</Td>
              <Td align="right">{pct(r.delivered, r.placed)}</Td>
              <Td align="right">{r.viaOrder360 ? formatNumber(r.viaOrder360) : "—"}</Td>
              <Td align="right">{formatNumber(r.notInvoiced)} · {ksh(r.notInvoicedValue)}</Td>
              <Td align="right" className={r.deliveredNotInvoiced ? "font-semibold text-red-700" : ""}>{r.deliveredNotInvoiced ? `${formatNumber(r.deliveredNotInvoiced)} · ${ksh(r.deliveredNotInvoicedValue)}` : "—"}</Td>
              <Td align="right">{r.medianDaysToInvoice ?? "—"}</Td>
            </>
          );
          return r.key === "all" ? <TotalRow key={r.key}>{cells}</TotalRow> : <tr key={r.key} className="hover:bg-background-elevated/60">{cells}</tr>;
        })}
      </tbody>
    </TableWrap>
  );
}

const pctValue = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);

/** Invoices vs Reconciled Sales: what each system (or rep) raised against what reached SAP as an invoice. */
function ReconciliationTable({ rows, totals, firstColumn }: { rows: ReconciliationRow[]; totals?: ReconciliationRow; firstColumn: string }) {
  return (
    <TableWrap>
      <Thead>
        <Th>{firstColumn}</Th>
        <Th align="right">Order value</Th>
        <Th align="right">Invoices done</Th>
        <Th align="right">Invoice value</Th>
        <Th align="right">Reconciled</Th>
        <Th align="right">Reconciled value</Th>
        <Th align="right">% by count</Th>
        <Th align="right">% by value</Th>
        <Th align="right">Not reconciled</Th>
        <Th align="right">Not reconciled value</Th>
        <Th align="right">SAP net sales</Th>
      </Thead>
      <tbody>
        {[...rows, ...(totals ? [totals] : [])].map((r) => {
          const low = r.valuePct !== null && r.valuePct < 80;
          const cells = (
            <>
              <Td className="font-semibold">{r.label}</Td>
              <Td align="right">{r.orderValue === null ? "—" : ksh(r.orderValue)}</Td>
              <Td align="right">{formatNumber(r.documents)}</Td>
              <Td align="right">{ksh(r.documentValue)}</Td>
              <Td align="right">{formatNumber(r.reconciled)}</Td>
              <Td align="right">{ksh(r.reconciledValue)}</Td>
              <Td align="right">{pctValue(r.countPct)}</Td>
              <Td align="right" className={low ? "font-semibold text-red-700" : ""}>{pctValue(r.valuePct)}</Td>
              <Td align="right">{formatNumber(r.unreconciled)}</Td>
              <Td align="right">{ksh(r.unreconciledValue)}</Td>
              <Td align="right">{ksh(r.sapValue)}</Td>
            </>
          );
          return r.key === "all" ? <TotalRow key={r.key}>{cells}</TotalRow> : <tr key={r.key} className="hover:bg-background-elevated/60">{cells}</tr>;
        })}
      </tbody>
    </TableWrap>
  );
}

function OrdersTable({ rows }: { rows: OrderRow[] }) {
  if (rows.length === 0) return <p className="py-8 text-center text-sm text-muted">No orders match these filters.</p>;
  return (
    <TableWrap>
      <Thead>
        <Th>Order date</Th>
        <Th>System · ref</Th>
        <Th>Customer</Th>
        <Th>Rep</Th>
        <Th align="right">Amount</Th>
        <Th>Status</Th>
        <Th>SAP invoice</Th>
        <Th>Delivered</Th>
        <Th>Order 360</Th>
        <Th>Flags</Th>
      </Thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="align-top hover:bg-background-elevated/60">
            <Td>{dayLabel(r.orderDate)}</Td>
            <Td>
              <span className="block text-[12px] font-semibold text-brand-navy">{r.sourceLabel}</span>
              <span className="block text-[11px] text-muted">{r.ref ?? "no reference"} · {r.lineCount} line{r.lineCount === 1 ? "" : "s"}</span>
            </Td>
            <Td className="max-w-[240px] whitespace-normal">
              <span className="block font-medium">{r.customerName || "—"}</span>
              {r.customerCode ? <span className="block text-[11px] text-muted">{r.customerCode}</span> : null}
            </Td>
            <Td className="max-w-[160px] whitespace-normal">{r.repName || "—"}</Td>
            <Td align="right">{formatNumber(r.amount)}</Td>
            <Td><StatusBadge status={r.status} /></Td>
            <Td className="max-w-[240px] whitespace-normal">
              {r.invoice ? (
                <>
                  <span className="block font-medium">#{r.invoice.docNum} · {dayLabel(r.invoice.docDate)}{r.daysToInvoice !== null ? ` (+${r.daysToInvoice}d)` : ""}</span>
                  <span className="block text-[11px] text-muted">
                    {r.invoice.matchedBy === "Reference" ? "By reference" : "By customer & amount"} · KSh {formatNumber(r.invoice.netSales)} net · {r.invoice.sfaCustomer}
                  </span>
                </>
              ) : (
                <span className="text-muted">Not invoiced</span>
              )}
            </Td>
            <Td>
              {r.delivered ? (
                <>
                  <span className="block">{r.deliveryDate ? dayLabel(r.deliveryDate) : "—"}</span>
                  <span className="block text-[11px] text-muted">{r.deliveredVia}</span>
                </>
              ) : (
                <span className="text-muted">Not confirmed</span>
              )}
            </Td>
            <Td>
              {r.order360 ? (
                <>
                  <span className="block font-medium">{r.order360.stage}</span>
                  {r.order360.deliveredBy ? <span className="block text-[11px] text-muted">{r.order360.deliveredBy}</span> : null}
                </>
              ) : (
                <span className="text-muted">—</span>
              )}
            </Td>
            <Td className="whitespace-normal">
              <div className="flex flex-wrap gap-1">
                {r.duplicateGroup ? <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 ring-1 ring-violet-200" title={`Duplicate group ${r.duplicateGroup}, score ${Math.round((r.duplicateScore ?? 0) * 100)}%`}>Possible duplicate</span> : null}
                {r.invoiceCount > 1 ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700 ring-1 ring-red-200">Invoiced ×{r.invoiceCount}</span> : null}
                {r.invoice && r.invoice.matchedBy === "Reference" && r.invoice.nameScore < 0.5 ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200" title={`SAP customer: ${r.invoice.sfaCustomer} / ${r.invoice.accountName}`}>Name differs</span> : null}
              </div>
            </Td>
          </tr>
        ))}
      </tbody>
    </TableWrap>
  );
}

function DuplicatesTable({ groups }: { groups: DuplicateGroup[] }) {
  if (groups.length === 0) return <p className="py-8 text-center text-sm text-muted">No possible duplicates in this selection.</p>;
  return (
    <TableWrap>
      <Thead>
        <Th>Group</Th>
        <Th>System</Th>
        <Th>Customer</Th>
        <Th>Orders (date · ref · rep · amount · SAP)</Th>
        <Th align="right">Similarity</Th>
        <Th align="right">Extra value</Th>
        <Th>Invoiced</Th>
      </Thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.id} className="align-top hover:bg-background-elevated/60">
            <Td className="font-semibold">{g.id}</Td>
            <Td>{SFA_SOURCE_LABELS[g.source]}</Td>
            <Td className="max-w-[220px] whitespace-normal">{g.customerName}</Td>
            <Td className="whitespace-normal">
              {g.orders.map((o) => (
                <span key={o.id} className="block text-[12px]">
                  {dayLabel(o.orderDate)} · {o.ref ?? "no ref"} · {o.repName} · KSh {formatNumber(o.amount)} · {o.docNum ? `#${o.docNum}` : "not invoiced"}
                </span>
              ))}
            </Td>
            <Td align="right">{Math.round(g.score * 100)}%</Td>
            <Td align="right">KSh {formatNumber(g.extraValue)}</Td>
            <Td className={g.invoicedCount > 1 ? "font-semibold text-red-700" : ""}>{g.invoicedCount > 1 ? `${g.invoicedCount} invoiced` : `${g.invoicedCount} of ${g.orders.length}`}</Td>
          </tr>
        ))}
      </tbody>
    </TableWrap>
  );
}

function SapOnlyTable({ rows }: { rows: SapOnlyRow[] }) {
  if (rows.length === 0) return <p className="py-8 text-center text-sm text-muted">Every SAP invoice in this selection has its field order.</p>;
  return (
    <TableWrap>
      <Thead>
        <Th>Invoice date</Th>
        <Th>SAP invoice</Th>
        <Th>Reference</Th>
        <Th>Customer (SFA name · account)</Th>
        <Th>Rep</Th>
        <Th>Principal</Th>
        <Th align="right">Net sales</Th>
      </Thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.docNum} className="hover:bg-background-elevated/60">
            <Td>{dayLabel(r.docDate)}</Td>
            <Td className="font-medium">#{r.docNum}</Td>
            <Td>
              <span className="block">{r.numAtCard || "—"}</span>
              <span className="block text-[11px] text-muted">{r.source ? `${SFA_SOURCE_LABELS[r.source]}: order not found` : "No field reference (raised in SAP)"}</span>
            </Td>
            <Td className="max-w-[260px] whitespace-normal">{r.sfaCustomer}{r.accountName && r.accountName !== r.sfaCustomer ? ` · ${r.accountName}` : ""}</Td>
            <Td>{r.repName}</Td>
            <Td>{r.principal}</Td>
            <Td align="right">{formatNumber(r.netSales)}</Td>
          </tr>
        ))}
      </tbody>
    </TableWrap>
  );
}

export function OrderDeliveryView() {
  const today = nairobiToday();
  const [from, setFrom] = useState(minusDays(today, 29));
  const [to, setTo] = useState(today);
  const [sources, setSources] = useState<SfaSource[]>([]);
  const [status, setStatus] = useState<OrderStatus | "">("");
  const [query, setQuery] = useState("");
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>("delivery");
  const [allReps, setAllReps] = useState(false);
  const [tab, setTab] = useState<Tab>("orders");
  const [page, setPage] = useState(1);
  const [sapPage, setSapPage] = useState(1);
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  // Typing settles for a moment before the search is sent.
  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 400);
    return () => clearTimeout(t);
  }, [query]);

  const params = useMemo(() => {
    const p = new URLSearchParams({ from, to });
    if (sources.length) p.set("source", sources.join(","));
    if (status && tab === "orders") p.set("status", status);
    if (q) p.set("q", q);
    if (tab === "multi-invoiced" || tab === "name-mismatch" || tab === "matched-by-name") p.set("flag", tab);
    p.set("page", String(page));
    p.set("sapPage", String(sapPage));
    return p;
  }, [from, to, sources, status, q, tab, page, sapPage]);
  const key = params.toString();

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/order-vs-delivery?${key}`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Failed to load Order vs Delivery.");
        setData(body as Response);
        setError(null);
        setLoadedKey(key);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load Order vs Delivery.");
        setLoadedKey(key);
      });
    return () => controller.abort();
  }, [key]);
  const loading = loadedKey !== key;

  const resetPaging = () => {
    setPage(1);
    setSapPage(1);
  };
  const preset = (n: number) => {
    setFrom(minusDays(today, n - 1));
    setTo(today);
    resetPaging();
  };
  const toggleSource = (s: SfaSource) => {
    setSources((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]));
    resetPaging();
  };
  const csvHref = (csvView: "orders" | "sap-only" | "reconciliation") => {
    const p = new URLSearchParams(params);
    p.delete("page");
    p.delete("sapPage");
    p.set("format", "csv");
    p.set("view", csvView);
    return `/api/order-vs-delivery?${p.toString()}`;
  };

  const input = "rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus:border-secondary-blue";
  const header = (
    <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4 shadow-[0_1px_3px_rgba(11,61,53,0.06)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-brand-navy">Order vs Delivery</h1>
          <p className="text-xs text-muted">
            Orders placed in Pine, EABL DMS, Upfield DataEdge and Leverage (Centegy), followed to their SAP invoice (by reference, else customer and amount) and delivery (Order 360, or the field system&apos;s own record).
            {data?.meta.lastSync ? ` Field orders synced ${new Date(data.meta.lastSync).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" })}.` : ""}
          </p>
        </div>
        {loading && data ? <span className="text-xs text-muted">Updating…</span> : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {([["delivery", "Orders vs delivery"], ["reconciliation", "Invoices vs reconciled sales"]] as [View, string][]).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setView(id)} className={`rounded-full px-4 py-1.5 text-xs font-semibold ${view === id ? "bg-dark-navy text-white" : "text-primary-blue ring-1 ring-border hover:bg-accent-blue-soft"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
          From
          <input type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); resetPaging(); }} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
          To
          <input type="date" value={to} min={from} max={today} onChange={(e) => { setTo(e.target.value); resetPaging(); }} className={input} />
        </label>
        <div className="flex gap-1 pb-0.5">
          {[7, 30, 90].map((n) => (
            <button key={n} type="button" onClick={() => preset(n)} className="rounded-full border border-border px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              {n} days
            </button>
          ))}
        </div>
        <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[11px] font-semibold text-muted">
          Search
          <input value={query} onChange={(e) => { setQuery(e.target.value); resetPaging(); }} placeholder="Customer, rep, order ref or SAP invoice" className={input} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold text-muted">Systems</span>
        {SFA_SOURCES.map((s) => (
          <button key={s} type="button" onClick={() => toggleSource(s)} className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${sources.includes(s) ? "bg-primary-blue text-white ring-primary-blue" : "bg-surface text-primary-blue ring-border hover:bg-accent-blue-soft"}`}>
            {SFA_SOURCE_LABELS[s]}
          </button>
        ))}
        {sources.length ? <button type="button" onClick={() => { setSources([]); resetPaging(); }} className="text-xs text-muted underline">All systems</button> : null}
      </div>
    </div>
  );

  if (!data && !error) return <div className="flex flex-col gap-4">{header}<FullPageSpinner /></div>;
  if (!data) return <div className="flex flex-col gap-4">{header}<EmptyState icon={<ClipboardTaskListLtr20Regular className="h-10 w-10" />} title="Couldn't load Order vs Delivery" description={error ?? undefined} /></div>;

  const s = data.summary;
  const t = s.totals;
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "orders", label: "Orders", count: t.placed },
    { id: "duplicates", label: "Possible duplicates", count: s.duplicates.groups },
    { id: "multi-invoiced", label: "Invoiced more than once", count: s.multiInvoiced.orders },
    { id: "name-mismatch", label: "Customer name differs", count: s.nameMismatches },
    { id: "matched-by-name", label: "Matched without reference", count: s.matchedByName },
    { id: "sap-only", label: "SAP invoices without a field order", count: s.sapOnly.count },
  ];

  if (view === "reconciliation") {
    const r = s.reconciliation;
    const rt = r.totals;
    const reps = allReps ? r.byRep : r.byRep.slice(0, 25);
    return (
      <div className="flex flex-col gap-4">
        {header}
        {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
        <KpiGrid>
          <KpiCard size="md" accent="revenue" label="Invoices done" value={formatNumber(rt.documents)} sublabel={ksh(rt.documentValue)} />
          <KpiCard size="md" accent="coverage" label="Reconciled sales" value={formatNumber(rt.reconciled)} sublabel={`${ksh(rt.reconciledValue)} · SAP ${ksh(rt.sapValue)}`} />
          <KpiCard size="md" accent="growth" label="Reconciled by count" value={pctValue(rt.countPct)} sublabel={`${formatNumber(rt.reconciled)} of ${formatNumber(rt.documents)}`} />
          <KpiCard size="md" accent="growth" label="Reconciled by value" value={pctValue(rt.valuePct)} sublabel={`${ksh(rt.reconciledValue)} of ${ksh(rt.documentValue)}`} />
          <KpiCard size="md" accent="quarter" label="Not reconciled" value={formatNumber(rt.unreconciled)} sublabel={ksh(rt.unreconciledValue)} />
          <KpiCard size="md" accent="mission" label="Order value" value={rt.orderValue === null ? "—" : ksh(rt.orderValue)} sublabel="Pine pre-orders only" />
        </KpiGrid>

        <SectionCard title="Invoices vs reconciled sales, by system">
          <div className="mb-2 flex justify-end">
            <a href={csvHref("reconciliation")} className="rounded-full border border-secondary-blue/30 px-4 py-1.5 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">Download CSV</a>
          </div>
          <ReconciliationTable rows={r.bySource} totals={rt} firstColumn="System" />
          <p className="mt-2 text-[11px] text-muted">
            Invoices done: documents the field systems raised in the period (for Pine, the order placed). Reconciled: the document found its SAP invoice (by reference, else customer, amount and date), so it has become a sale. Order value: shown only where an order is placed ahead of the sale (Pine pre-orders). SAP net sales: what the matched SAP invoices carry, which is net of VAT and discount, so it can sit below the field value.
          </p>
        </SectionCard>

        <SectionCard title="By rep: most unreconciled value first">
          <ReconciliationTable rows={reps} firstColumn="Rep" />
          {r.byRep.length > 25 ? (
            <button type="button" onClick={() => setAllReps((x) => !x)} className="mt-2 text-xs font-semibold text-primary-blue underline">
              {allReps ? "Show the top 25" : `Show all ${formatNumber(r.byRep.length)} reps`}
            </button>
          ) : null}
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {header}
      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}

      <KpiGrid>
        <KpiCard size="md" accent="revenue" label="Orders placed" value={formatNumber(t.placed)} sublabel={ksh(t.placedValue)} />
        <KpiCard size="md" accent="coverage" label="Invoiced in SAP" value={pct(t.invoiced, t.placed)} sublabel={`${formatNumber(t.invoiced)} orders · ${ksh(t.invoicedValue)}`} />
        <KpiCard size="md" accent="growth" label="Delivered" value={pct(t.delivered, t.placed)} sublabel={`${formatNumber(t.delivered)} · ${formatNumber(t.viaOrder360)} via Order 360`} />
        <KpiCard size="md" accent="quarter" label="Not invoiced" value={formatNumber(t.notInvoiced)} sublabel={`${ksh(t.notInvoicedValue)} · ${formatNumber(t.deliveredNotInvoiced)} delivered`} />
        <KpiCard size="md" accent="mission" label="Duplicates?" value={formatNumber(s.duplicates.groups)} sublabel={`${ksh(s.duplicates.extraValue)} extra value`} />
        <KpiCard size="md" accent="quarter" label="SAP-only invoices" value={formatNumber(s.sapOnly.count)} sublabel={`${ksh(s.sapOnly.value)} · ${formatNumber(s.sapOnly.noRef)} no ref`} />
      </KpiGrid>

      <SectionCard title="Placed → invoiced → delivered, by system">
        <FunnelTable rows={s.bySource} totals={t} />
        <p className="mt-2 text-[11px] text-muted">
          Delivered: Order 360 shows it delivered; otherwise van sales (Pine SI-, DataEdge, EABL DMS) count as delivered when sold and Centegy invoices on their delivery date. A Pine pre-order is delivered only when Order 360 says so.
        </p>
      </SectionCard>

      <SectionCard title="Orders by day: placed, invoiced, delivered">
        {s.trend.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">No orders in this selection.</p>
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={s.trend.map((p) => ({ ...p, label: dayLabel(p.date) }))} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID_COLOR} vertical={false} />
              <XAxis dataKey="label" stroke={CHART_AXIS_COLOR} fontSize={11} />
              <YAxis stroke={CHART_AXIS_COLOR} fontSize={11} allowDecimals={false} tickFormatter={(v) => formatCompact(Number(v))} />
              <Tooltip contentStyle={tooltipContentStyle} labelStyle={tooltipLabelStyle} formatter={(v) => formatNumber(Number(v))} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="placed" name="Placed" fill={CHART_COLORS[0]} radius={[3, 3, 0, 0]} />
              <Bar dataKey="invoiced" name="Invoiced" fill={CHART_COLORS[1]} radius={[3, 3, 0, 0]} />
              <Bar dataKey="delivered" name="Delivered" fill={CHART_COLORS[2]} radius={[3, 3, 0, 0]} />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </SectionCard>

      <div className="rounded-2xl bg-surface p-4 shadow-[0_1px_3px_rgba(11,61,53,0.06)]">
        <div className="mb-3 flex flex-wrap items-center gap-1.5 border-b border-border/70 pb-3">
          {tabs.map((x) => (
            <button key={x.id} type="button" onClick={() => { setTab(x.id); resetPaging(); }} className={`rounded-full px-3 py-1.5 text-xs font-semibold ${tab === x.id ? "bg-dark-navy text-white" : "text-primary-blue hover:bg-accent-blue-soft"}`}>
              {x.label} <span className={tab === x.id ? "text-white/70" : "text-muted"}>{formatNumber(x.count)}</span>
            </button>
          ))}
        </div>

        {tab === "orders" ? (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-muted">Status</span>
            {(["", ...STATUSES] as (OrderStatus | "")[]).map((x) => (
              <button key={x || "all"} type="button" onClick={() => { setStatus(x); resetPaging(); }} className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${status === x ? "bg-primary-blue text-white ring-primary-blue" : "bg-surface text-primary-blue ring-border hover:bg-accent-blue-soft"}`}>
                {x || "All"}
              </button>
            ))}
          </div>
        ) : null}

        {tab !== "duplicates" ? (
          <div className="mb-2 flex justify-end">
            <a href={csvHref(tab === "sap-only" ? "sap-only" : "orders")} className="rounded-full border border-secondary-blue/30 px-4 py-1.5 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">Download CSV</a>
          </div>
        ) : null}

        {tab === "duplicates" ? (
          <>
            <p className="mb-2 text-[11px] text-muted">Same customer in the same system within 2 days, with at least 80% of the same items (by quantity) and amounts within 10%; a different rep needs 95% of the same items. Extra value is what the group adds beyond its largest order.</p>
            <DuplicatesTable groups={data.duplicates} />
          </>
        ) : tab === "sap-only" ? (
          <>
            <p className="mb-2 text-[11px] text-muted">SAP invoices in the period that no field order explains: either the reference points to a field document not found (outside the synced window, or not synced), or the invoice carries no field reference at all.</p>
            <SapOnlyTable rows={data.sapOnly.rows} />
            <Pager page={data.sapOnly.page} total={data.sapOnly.total} pageSize={data.meta.pageSize} onPage={setSapPage} />
          </>
        ) : (
          <>
            {tab === "multi-invoiced" ? <p className="mb-2 text-[11px] text-muted">Orders whose reference appears on two or more SAP invoices.</p> : null}
            {tab === "name-mismatch" ? <p className="mb-2 text-[11px] text-muted">Matched by reference, but the field customer name and the SFA name in SAP share less than half their words: worth checking the reference was keyed to the right order.</p> : null}
            {tab === "matched-by-name" ? <p className="mb-2 text-[11px] text-muted">No SAP invoice carried this order&apos;s reference; matched instead to an invoice for a similarly named customer, with the same amount (with or without VAT), within 10 days.</p> : null}
            <OrdersTable rows={data.orders.rows} />
            <Pager page={data.orders.page} total={data.orders.total} pageSize={data.meta.pageSize} onPage={setPage} />
          </>
        )}
      </div>
    </div>
  );
}
