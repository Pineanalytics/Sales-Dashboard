"use client";

import { useEffect, useState } from "react";
import { ClipboardTaskListLtr20Regular } from "@fluentui/react-icons";
import { KpiCard } from "@/components/ui/KpiCard";
import { KpiGrid, SectionCard } from "@/components/ui/KpiGrid";
import { TableWrap, Thead, Th, Td, TotalRow } from "@/components/ui/Table";
import { EmptyState } from "@/components/ui/EmptyState";
import { FullPageSpinner } from "@/components/ui/Spinner";
import { formatCompact } from "@/lib/format";
import type { DashboardCheck, InvoicedVsActual, InvoicedVsActualRow } from "@/lib/invoicedVsActual";

type Response = InvoicedVsActual & { meta: { from: string; to: string }; dashboard: DashboardCheck };

const ksh = (v: number | null) => (v === null ? "—" : `KSh ${formatCompact(v)}`);
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const monthOf = (offset: number) => {
  const n = new Date(Date.now() + 3 * 3_600_000);
  const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + offset, 1));
  return d.toISOString().slice(0, 7);
};

function SummaryTable({ rows, totals, firstColumn }: { rows: InvoicedVsActualRow[]; totals?: InvoicedVsActualRow; firstColumn: string }) {
  return (
    <TableWrap>
      <Thead>
        <Th>{firstColumn}</Th>
        <Th align="right">Order value</Th>
        <Th align="right">From orders</Th>
        <Th align="right">Without order</Th>
        <Th align="right">Orders not converted</Th>
        <Th align="right">Invoiced incl. VAT</Th>
        <Th align="right">VAT</Th>
        <Th align="right">Invoiced net</Th>
        <Th align="right">Credit notes</Th>
        <Th align="right">Other adjustments</Th>
        <Th align="right">Actual sales</Th>
        <Th align="right">% of invoiced incl. VAT</Th>
        <Th align="right">% of invoiced net</Th>
        <Th align="right">Credit notes % of net</Th>
      </Thead>
      <tbody>
        {[...rows, ...(totals ? [totals] : [])].map((r) => {
          const cells = (
            <>
              <Td className="font-semibold">{r.label}{r.complete ? "" : " *"}</Td>
              <Td align="right">{ksh(r.orderValue)}</Td>
              <Td align="right">{ksh(r.invoicedFromOrders)}</Td>
              <Td align="right">{ksh(r.invoicedWithoutOrder)}</Td>
              <Td align="right">{r.openOrderCount > 0 ? `${ksh(r.openOrders)} (${r.openOrderCount.toLocaleString()})` : "—"}</Td>
              <Td align="right">{ksh(r.invoicedGross)}</Td>
              <Td align="right">{ksh(r.vat)}</Td>
              <Td align="right">{ksh(r.invoicedNet)}</Td>
              <Td align="right">{ksh(r.creditNotes)}</Td>
              <Td align="right">{ksh(r.adjustments)}</Td>
              <Td align="right" className="font-semibold">{ksh(r.actualSales)}</Td>
              <Td align="right">{pct(r.actualPctOfGross)}</Td>
              <Td align="right">{pct(r.actualPctOfNet)}</Td>
              <Td align="right">{pct(r.creditPctOfNet)}</Td>
            </>
          );
          return r.key === "all" ? <TotalRow key={r.key}>{cells}</TotalRow> : <tr key={r.key} className="hover:bg-background-elevated/60">{cells}</tr>;
        })}
      </tbody>
    </TableWrap>
  );
}

const nairobiTime = (iso: string) => new Date(iso).toLocaleString("en-KE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Nairobi" });

/** Whether actual sales is the Executive dashboard's figure, and what makes up a difference. */
export function DashboardNote({ check }: { check: DashboardCheck }) {
  const agrees = Math.abs(check.difference) < 1000;
  return (
    <p className={`rounded-xl px-3 py-2 text-xs ${agrees ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
      {agrees
        ? `Actual sales of the months chosen agree with the Executive dashboard: ${ksh(check.sales)}.`
        : `The Executive dashboard shows ${ksh(check.sales)} for the months chosen, ${ksh(Math.abs(check.difference))} ${check.difference > 0 ? "more" : "less"} than here. Both refresh every 30 minutes, a few minutes apart.`}
      {check.readAt ? ` Invoices checked with SAP ${nairobiTime(check.readAt)}.` : ""}
      {check.leftOut.length > 0 ? ` Left out, as on the dashboard, because the principal is not active: ${check.leftOut.map((row) => `${row.principal} ${ksh(row.sales)}`).join(", ")}.` : ""}
    </p>
  );
}

/** Invoiced vs actual sales: what SAP invoiced on product lines against the sales counted after credit notes, by month and principal. */
export function InvoicedVsActualView() {
  const [from, setFrom] = useState(monthOf(-3));
  const [to, setTo] = useState(monthOf(0));
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const key = `from=${from}&to=${to}`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/order-vs-delivery/invoiced-vs-actual?${key}`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Failed to load Invoiced vs actual sales.");
        setData(body as Response);
        setError(null);
        setLoadedKey(key);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load Invoiced vs actual sales.");
        setLoadedKey(key);
      });
    return () => controller.abort();
  }, [key]);
  const loading = loadedKey !== key;

  const input = "rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus:border-secondary-blue";
  const header = (
    <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4 shadow-[0_1px_3px_rgba(11,61,53,0.06)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-brand-navy">Invoiced vs actual sales</h1>
          <p className="text-xs text-muted">
            What SAP invoiced on product lines against the sales actually counted: VAT comes off, credit notes come off, and a line is capped at its stock value where SAP&apos;s sales rule says so. Claims, rebates and other lines with no item are not sales and are left out.
          </p>
        </div>
        {loading && data ? <span className="text-xs text-muted">Updating…</span> : null}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
          From
          <input type="month" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-muted">
          To
          <input type="month" value={to} min={from} max={monthOf(0)} onChange={(e) => e.target.value && setTo(e.target.value)} className={input} />
        </label>
        <a href={`/api/order-vs-delivery/invoiced-vs-actual?${key}&format=csv`} className="rounded-full border border-secondary-blue/30 px-4 py-1.5 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">Download CSV</a>
      </div>
    </div>
  );

  if (!data && !error) return <div className="flex flex-col gap-4">{header}<FullPageSpinner /></div>;
  if (!data) return <div className="flex flex-col gap-4">{header}<EmptyState icon={<ClipboardTaskListLtr20Regular className="h-10 w-10" />} title="Couldn't load Invoiced vs actual sales" description={error ?? undefined} /></div>;

  const t = data.totals;
  return (
    <div className="flex flex-col gap-4">
      {header}
      {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      <DashboardNote check={data.dashboard} />
      {data.pendingMonths.length ? (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          * {data.pendingMonths.join(", ")} {data.pendingMonths.length === 1 ? "has" : "have"} not been read from SAP with invoiced amounts yet, so only actual sales is shown for {data.pendingMonths.length === 1 ? "it" : "them"} and {data.pendingMonths.length === 1 ? "it is" : "they are"} left out of the totals and the principal table.
        </p>
      ) : null}

      <KpiGrid>
        <KpiCard size="md" accent="revenue" label="Invoiced incl. VAT" value={ksh(t.invoicedGross)} sublabel={`Net of VAT ${ksh(t.invoicedNet)}`} />
        <KpiCard size="md" accent="quarter" label="Credit notes" value={ksh(t.creditNotes)} sublabel={`${pct(t.creditPctOfNet)} of invoiced net`} />
        <KpiCard size="md" accent="growth" label="Actual sales" value={ksh(t.actualSales)} sublabel={`${pct(t.actualPctOfNet)} of invoiced net`} />
        <KpiCard size="md" accent="coverage" label="Actual vs invoiced incl. VAT" value={pct(t.actualPctOfGross)} sublabel="What is left after VAT and credit notes" />
        <KpiCard size="md" accent="mission" label="Order value" value={ksh(t.orderValue)} sublabel="Sales orders behind the invoices" />
        <KpiCard size="md" accent="quarter" label="Orders not converted" value={ksh(t.openOrders)} sublabel={`${t.openOrderCount.toLocaleString()} orders still open in SAP`} />
      </KpiGrid>

      <SectionCard title="By month">
        <SummaryTable rows={data.months} totals={t} firstColumn="Month" />
        <p className="mt-2 text-[11px] text-muted">
          Invoiced incl. VAT is the invoice lines with their VAT; invoiced net leaves the VAT out. Credit notes are the sales credited back. Other adjustments are the small stock-value cap SAP&apos;s sales rule applies to some invoice lines. Actual sales = invoiced net + other adjustments + credit notes. Order value is the value of the sales order for the quantity invoiced, and is blank where no invoice line came from an order. From orders and without order split invoiced net: van, counter and other direct sales have no order. Orders not converted is what is still open on SAP orders placed in that month (number of orders in brackets), excluding VAT; it is not part of sales.
        </p>
      </SectionCard>

      <SectionCard title="By principal">
        <SummaryTable rows={data.principals} firstColumn="Principal" />
      </SectionCard>

      {data.biggestOrders.length > 0 ? (
        <SectionCard title="Orders not yet converted">
          <TableWrap>
            <Thead>
              <Th>Order date</Th><Th>Order</Th><Th>Customer</Th><Th>Rep</Th><Th>Principal</Th><Th align="right">Still to invoice</Th>
            </Thead>
            <tbody>
              {data.biggestOrders.map((o) => (
                <tr key={o.docEntry} className="hover:bg-background-elevated/60">
                  <Td>{o.date}</Td><Td>{o.docNum}</Td><Td className="font-semibold">{o.customer}</Td><Td>{o.rep}</Td><Td>{o.principal}</Td><Td align="right">{ksh(o.value)}</Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <p className="mt-2 text-[11px] text-muted">
            {t.openOrderCount > data.biggestOrders.length ? `The ${data.biggestOrders.length} biggest of ${t.openOrderCount.toLocaleString()}. ` : ""}Cancelled orders are left out, and so are orders invoiced under their reference without being closed. An old order still here was most likely never closed in SAP.
          </p>
        </SectionCard>
      ) : null}
    </div>
  );
}
