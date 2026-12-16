"use client";

import { useEffect, useState } from "react";
import { formatNumber } from "@/lib/format";
import type { CollectionAdjustmentRow } from "@/lib/salesCollectionsReport";
import type { UncollectedLine } from "@/lib/uncollected";

export type CollectionDetailKind = "adjustments" | "uncollected";

interface DetailResponse {
  kind: CollectionDetailKind;
  total: number;
  count: number;
  invoices: number;
  byType?: { type: string; amount: number; count: number }[];
  rows: (CollectionAdjustmentRow | UncollectedLine)[];
}

const TITLES: Record<CollectionDetailKind, string> = {
  adjustments: "Credit Notes & Journals",
  uncollected: "Uncollected invoices",
};

/** "2026-10-31" -> "31 Oct 2026" */
function dayLabel(day: string | null): string {
  if (!day) return "—";
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

const TH = "sticky top-0 bg-background-elevated px-2 py-1.5 text-left font-semibold text-muted-strong";
const TD = "border-t border-border/40 px-2 py-1.5 align-top";

/** Side panel behind a Sales Collection box: the documents that make up Credit Notes & Journals, or the uncollected invoices, for the
 *  tab's filters, with an Excel export of all of them. */
export function CollectionDetailPanel({ kind, query, onClose }: { kind: CollectionDetailKind; query: string; onClose: () => void }) {
  const [data, setData] = useState<DetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/receivables/sales-collection/detail?kind=${kind}${query ? `&${query}` : ""}`, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error || "Failed to load the detail.");
        if (!cancelled) setData(body as DetailResponse);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load the detail.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kind, query]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const exportHref =
    kind === "adjustments"
      ? `/api/receivables/sales-collection/detail?kind=adjustments&format=xlsx${query ? `&${query}` : ""}`
      : `/api/receivables/uncollected/export${query ? `?${query}` : ""}`;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={TITLES[kind]}>
      <button type="button" aria-label="Close" className="absolute inset-0 cursor-default bg-black/40" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-5xl flex-col bg-surface shadow-[-8px_0_32px_rgba(0,0,0,0.25)]">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-6 py-4">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-primary-blue">{TITLES[kind]}</h2>
            <p className="mt-0.5 text-[13px] text-muted">
              {data
                ? `KES ${formatNumber(data.total)} · ${formatNumber(data.count)} line(s) on ${formatNumber(data.invoices)} invoice(s)${data.count > data.rows.length ? ` · largest ${formatNumber(data.rows.length)} shown, all in the Excel export` : ""}`
                : "Loading…"}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={exportHref}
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
          {error ? <p className="text-sm text-accent-red">{error}</p> : null}
          {!data && !error ? <p className="text-sm text-muted">Loading…</p> : null}
          {data && data.byType && data.byType.length > 0 ? (
            <div className="mb-3 flex flex-wrap gap-2">
              {data.byType.map((t) => (
                <span key={t.type} className="rounded-full bg-accent-blue-soft px-3 py-1 text-xs text-foreground">
                  {t.type}: <strong>KES {formatNumber(t.amount)}</strong> ({formatNumber(t.count)})
                </span>
              ))}
            </div>
          ) : null}
          {data && data.rows.length === 0 ? <p className="text-sm text-muted">Nothing for this selection.</p> : null}
          {data && data.rows.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border border-border/60">
              <table className="w-full text-xs">
                {kind === "adjustments" ? (
                  <>
                    <thead>
                      <tr>
                        <th className={TH}>Type</th>
                        <th className={TH}>Invoice</th>
                        <th className={TH}>Customer</th>
                        <th className={TH}>Principal</th>
                        <th className={TH}>Reference</th>
                        <th className={TH}>Memo</th>
                        <th className={TH}>Matched on</th>
                        <th className={`${TH} text-right`}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.rows as CollectionAdjustmentRow[]).map((r, i) => (
                        <tr key={`${r.docNum}|${r.principal}|${r.type}|${r.reference}|${i}`}>
                          <td className={TD}>{r.type}</td>
                          <td className={TD}>
                            {r.docNum}
                            <div className="text-[11px] text-muted">{dayLabel(r.docDate)}</div>
                          </td>
                          <td className={TD}>
                            {r.cardName}
                            <div className="text-[11px] text-muted">{r.cardCode}</div>
                          </td>
                          <td className={TD}>{r.reportPrincipal}</td>
                          <td className={TD}>{r.reference || "—"}</td>
                          <td className={`${TD} max-w-[16rem] whitespace-normal`}>{r.memo || "—"}</td>
                          <td className={TD}>{dayLabel(r.reconciledOn)}</td>
                          <td className={`${TD} text-right font-semibold`}>{formatNumber(r.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </>
                ) : (
                  <>
                    <thead>
                      <tr>
                        <th className={TH}>Invoice</th>
                        <th className={TH}>Customer</th>
                        <th className={TH}>Sales employee</th>
                        <th className={TH}>Principal</th>
                        <th className={TH}>Due</th>
                        <th className={`${TH} text-right`}>Invoice amount</th>
                        <th className={`${TH} text-right`}>Uncollected</th>
                        <th className={`${TH} text-right`}>Days</th>
                        <th className={`${TH} text-right`}>Overdue</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.rows as UncollectedLine[]).map((r, i) => (
                        <tr key={`${r.docNum}|${r.principal}|${i}`}>
                          <td className={TD}>
                            {r.docNum}
                            <div className="text-[11px] text-muted">{dayLabel(r.docDate)}</div>
                          </td>
                          <td className={TD}>
                            {r.cardName}
                            <div className="text-[11px] text-muted">{r.cardCode}</div>
                          </td>
                          <td className={TD}>{r.salesEmployee}</td>
                          <td className={TD}>{r.reportPrincipal}</td>
                          <td className={TD}>{dayLabel(r.dueDate)}</td>
                          <td className={`${TD} text-right`}>{formatNumber(r.invoiceAmount)}</td>
                          <td className={`${TD} text-right font-semibold`}>{formatNumber(r.uncollected)}</td>
                          <td className={`${TD} text-right`}>{formatNumber(r.daysOutstanding)}</td>
                          <td className={`${TD} text-right ${r.daysOverdue ? "text-accent-red" : ""}`}>{r.daysOverdue ? `${formatNumber(r.daysOverdue)} days` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </>
                )}
              </table>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
