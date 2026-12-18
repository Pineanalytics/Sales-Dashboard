"use client";

import { useEffect, useState } from "react";
import { formatNumber } from "@/lib/format";
import { sfaNameList, type OpenItemsGroup, type OpenItemsSummary } from "@/lib/openItems";

const TH = "sticky top-0 bg-background-elevated px-2 py-1.5 text-left font-semibold text-muted-strong";
const TD = "border-t border-border/40 px-2 py-1.5 align-top";

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border border-border/60 bg-background-elevated/40 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</div>
      <div className="text-base font-semibold text-foreground">{value}</div>
      <div className="text-[11px] text-muted">{note}</div>
    </div>
  );
}

function GroupRow({ g, first }: { g: OpenItemsGroup; first: React.ReactNode }) {
  return (
    <tr>
      <td className={TD}>{first}</td>
      <td className={`${TD} text-right`}>{formatNumber(g.openInvoices)}</td>
      <td className={`${TD} text-right text-muted`}>{formatNumber(g.openInvoiceCount)}</td>
      <td className={`${TD} text-right`}>{formatNumber(g.unallocated)}</td>
      <td className={`${TD} text-right text-muted`}>{formatNumber(g.unallocatedCount)}</td>
      <td className={`${TD} text-right font-semibold ${g.allocatable > 0 ? "text-accent-green" : ""}`}>{formatNumber(g.allocatable)}</td>
      <td className={`${TD} text-right`}>{formatNumber(g.net)}</td>
      <td className={`${TD} text-right text-muted`}>{g.unallocatedCount > 0 ? formatNumber(g.oldestPaymentDays) : "—"}</td>
    </tr>
  );
}

function Head({ first }: { first: string }) {
  return (
    <thead>
      <tr>
        <th className={TH}>{first}</th>
        <th className={`${TH} text-right`}>Open invoices</th>
        <th className={`${TH} text-right`}>No.</th>
        <th className={`${TH} text-right`}>Unallocated payments</th>
        <th className={`${TH} text-right`}>No.</th>
        <th className={`${TH} text-right`}>Can be allocated now</th>
        <th className={`${TH} text-right`}>Net</th>
        <th className={`${TH} text-right`}>Oldest payment (days)</th>
      </tr>
    </thead>
  );
}

/** Side panel behind the Unallocated Payments box on Sales Collection: every open invoice and unallocated payment to date, matched by
 *  customer, with the full Excel report. Not limited by the tab's filters. */
export function OpenItemsPanel({ data, onClose }: { data: OpenItemsSummary; onClose: () => void }) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const t = data.totals;
  const q = query.trim().toLowerCase();
  const customers = q
    ? data.topCustomers.filter((c) => [c.name, c.code ?? "", ...(c.sfaNames ?? [])].some((v) => v.toLowerCase().includes(q)))
    : data.topCustomers.slice(0, 100);
  const allPayments = data.topPayments ?? [];
  const payments = q
    ? allPayments.filter((l) =>
        [l.customerName, l.customerCode, l.sfaCustomerName ?? "", l.documentRef, l.paymentReference, l.chequeNumbers, l.paymentRemarks].some((v) => v.toLowerCase().includes(q))
      )
    : allPayments.slice(0, 100);
  const asOf = data.asOf ? new Date(data.asOf).toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "not synced yet";

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Unallocated payments and open invoices">
      <button type="button" aria-label="Close" className="absolute inset-0 cursor-default bg-black/40" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-5xl flex-col bg-surface shadow-[-8px_0_32px_rgba(0,0,0,0.25)]">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-6 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-primary-blue">Unallocated payments &amp; open invoices</h2>
            <p className="mt-0.5 text-[13px] text-muted">All dates to today, every principal (not the tab&apos;s filters) · receivables synced {asOf}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href="/api/receivables/open-items?format=xlsx"
              className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow"
            >
              Export to Excel
            </a>
            <button type="button" onClick={onClose} className="rounded-full border border-border px-3 py-1.5 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
              Close
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Unallocated payments" value={`KES ${formatNumber(t.unallocated)}`} note={`${formatNumber(t.unallocatedCount)} payment(s) not applied to an invoice`} />
            <Stat label="Open invoices" value={`KES ${formatNumber(t.openInvoices)}`} note={`${formatNumber(t.openInvoiceCount)} invoice(s) still owed`} />
            <Stat label="Can be allocated now" value={`KES ${formatNumber(t.allocatable)}`} note={`${formatNumber(t.customersWithBoth)} customer(s) with both`} />
            <Stat label="Net owed" value={`KES ${formatNumber(t.net)}`} note="Open invoices less unallocated payments" />
          </div>

          <h3 className="mb-2 mt-5 text-sm font-semibold text-foreground">By principal</h3>
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full text-xs">
              <Head first="Principal" />
              <tbody>
                {data.byPrincipal.map((g) => (
                  <GroupRow key={g.name} g={g} first={g.name} />
                ))}
              </tbody>
            </table>
          </div>

          <div className="mb-2 mt-5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Customers · most to allocate first</h3>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted">
                {q ? `${formatNumber(customers.length)} match(es) among the largest ${formatNumber(data.topCustomers.length)}` : `Largest 100 of ${formatNumber(data.customerCount)} · all in the Excel export`}
              </span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search SAP / SFA name, BP code or reference…"
                aria-label="Search customers"
                className="w-56 rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-foreground outline-none focus:border-secondary-blue"
              />
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full text-xs">
              <Head first="Customer (SAP · SFA)" />
              <tbody>
                {customers.map((g) => (
                  <GroupRow
                    key={g.code ?? g.name}
                    g={g}
                    first={
                      <>
                        {g.name}
                        <div className="text-[11px] text-muted">
                          {g.code} · {g.principal}
                        </div>
                        {g.sfaNames?.length ? <div className="text-[11px] text-secondary-blue">SFA outlets on account: {sfaNameList(g.sfaNames, 3)}</div> : null}
                      </>
                    }
                  />
                ))}
                {customers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-muted">No customers match.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="mb-2 mt-5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Unallocated payments · largest first</h3>
            <span className="text-[11px] text-muted">
              {q
                ? `${formatNumber(payments.length)} match(es) among the largest ${formatNumber(allPayments.length)}`
                : `Largest ${formatNumber(payments.length)} of ${formatNumber(data.paymentCount ?? allPayments.length)} · all in the Excel export`}
            </span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className={TH}>Customer (SAP · SFA)</th>
                  <th className={TH}>Payment No.</th>
                  <th className={TH}>Reference</th>
                  <th className={TH}>Means</th>
                  <th className={TH}>Cheque No.</th>
                  <th className={TH}>Remarks</th>
                  <th className={TH}>Date</th>
                  <th className={`${TH} text-right`}>Unallocated</th>
                  <th className={`${TH} text-right`}>Days</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((l, i) => (
                  <tr key={`${l.customerCode}-${l.documentRef}-${i}`}>
                    <td className={TD}>
                      {l.customerName}
                      <div className="text-[11px] text-muted">
                        {l.customerCode} · {l.principal}
                      </div>
                      {l.sfaCustomerName ? (
                        <div className="text-[11px] text-secondary-blue">SFA (invoices it paid): {l.sfaCustomerName}</div>
                      ) : (
                        <div className="text-[11px] text-muted">SFA: not linked (paid on account)</div>
                      )}
                    </td>
                    <td className={TD}>{l.documentRef || "—"}</td>
                    <td className={`${TD} break-all`}>{l.paymentReference || "—"}</td>
                    <td className={TD}>{l.paymentMeans || "—"}</td>
                    <td className={TD}>{l.chequeNumbers || "—"}</td>
                    <td className={`${TD} max-w-[16rem] text-muted`}>{l.paymentRemarks || "—"}</td>
                    <td className={`${TD} whitespace-nowrap`}>{l.postingDate}</td>
                    <td className={`${TD} text-right font-semibold`}>{formatNumber(l.amount)}</td>
                    <td className={`${TD} text-right text-muted`}>{formatNumber(l.daysOpen)}</td>
                  </tr>
                ))}
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-3 py-6 text-center text-muted">{q ? "No payments match." : "No unallocated payments."}</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
