"use client";

import { useState, useTransition } from "react";
import { createFeedKeyAction, revokeFeedKeyAction } from "@/app/(protected)/admin/dataset/actions";
import { DATA_FEEDS, dataFeedById, powerQueryScript } from "@/lib/dataFeedScript";

/** Stands in for the key in a script made for a key that already exists (keys are stored hashed, so the dashboard cannot show it again). */
export const EXISTING_KEY_PLACEHOLDER = "PASTE-YOUR-EXISTING-KEY-HERE";
import { AdminBadge, AdminCard } from "@/components/admin/AdminPage";
import { ConfirmSubmitButton } from "@/components/ui/ConfirmSubmitButton";

export interface FeedKeyRow {
  id: string;
  name: string;
  feed: string;
  keyPrefix: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  /** Principal brand keys the key is limited to; empty = every principal. */
  principals: string[];
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" }) : "—");

/** Live data feeds: keys that let an Excel workbook (Power Query, e.g. on SharePoint) pull a feed straight from the dashboard, and the ready-made
 *  script for each. A key is shown once, when it is made. */
export function DataFeedsPanel({ keys, principalOptions, baseUrl }: { keys: FeedKeyRow[]; principalOptions: { key: string; label: string }[]; baseUrl: string }) {
  const [name, setName] = useState(`SharePoint ${DATA_FEEDS[0].label}`);
  const [feedId, setFeedId] = useState(DATA_FEEDS[0].id);
  const feed = DATA_FEEDS.find((item) => item.id === feedId) ?? DATA_FEEDS[0];
  const [period, setPeriod] = useState(feed.defaultPeriod);
  const [principals, setPrincipals] = useState<string[]>([]);
  const byPrincipal = feed.principalFilter !== false;
  const labelOf = (key: string) => principalOptions.find((option) => option.key === key)?.label ?? key;
  const [created, setCreated] = useState<{ key: string; script: string; feedLabel: string; scripts: { label: string; script: string }[]; existingKey?: boolean } | null>(null);
  const [copiedPart, setCopiedPart] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, startTransition] = useTransition();

  const create = () =>
    startTransition(async () => {
      setError(null);
      setCopied(false);
      const result = await createFeedKeyAction({ name, feed: feedId, period, principals: byPrincipal ? principals : [] });
      if (result.ok) setCreated({ key: result.key, script: result.script, feedLabel: result.feedLabel, scripts: result.scripts });
      else setError(result.error);
    });

  // The latest script for a key already in use, without making a new key: the workbook's own key goes back on its FeedKey line.
  const scriptForExistingKey = () => {
    setError(null);
    setCopied(false);
    setCopiedPart(null);
    const labels = byPrincipal ? principals.map(labelOf) : [];
    const parts = (feed.bundle ?? [feed.id])
      .map((id) => dataFeedById(id))
      .filter((part): part is NonNullable<typeof part> => part !== null)
      .map((part) => ({
        label: part.label,
        script: powerQueryScript({ baseUrl, feed: part, key: EXISTING_KEY_PLACEHOLDER, period: part.periods.some((p) => p.value === period) ? period : part.defaultPeriod, principals: labels }),
      }));
    const script = parts.length === 1 ? parts[0].script : parts.map((part) => `// ===== Query: ${part.label} =====\n${part.script}`).join("\n\n");
    setCreated({ key: "", script, feedLabel: feed.label, scripts: parts, existingKey: true });
  };

  const download = () => {
    if (!created) return;
    const url = URL.createObjectURL(new Blob([created.script], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${feed.id}-power-query.pq`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const input = "rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus:border-secondary-blue";
  const active = keys.filter((key) => !key.revokedAt);

  return (
    <AdminCard
      title={<>Live data feeds <AdminBadge>{active.length} active key{active.length === 1 ? "" : "s"}</AdminBadge></>}
      description="Let an Excel workbook (for example the Outlet Master, the Product Master or the Unilever product list on SharePoint) pull data straight from the dashboard and refresh itself. Each key works for one feed; revoke it and every workbook using it stops refreshing."
    >
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-muted sm:col-span-3">
              Key name (who or what uses it)
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} className={input} />
            </label>
            <label className="flex flex-col gap-1 text-[12px] font-semibold text-muted sm:col-span-2">
              Feed
              <select
                value={feedId}
                onChange={(event) => {
                  const next = DATA_FEEDS.find((item) => item.id === event.target.value) ?? DATA_FEEDS[0];
                  if (name === `SharePoint ${feed.label}`) setName(`SharePoint ${next.label}`);
                  setFeedId(next.id);
                  setPeriod(next.defaultPeriod);
                }}
                className={input}
              >
                {DATA_FEEDS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {feed.periods.length > 0 ? (
              <label className="flex flex-col gap-1 text-[12px] font-semibold text-muted">
                Default period
                <select value={period} onChange={(event) => setPeriod(event.target.value)} className={input}>
                  {feed.periods.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            ) : (
              <p className="self-end pb-2 text-[12px] text-muted">{feed.noPeriodNote ?? "No period: always the whole list."}</p>
            )}
          </div>
          {byPrincipal ? (
            <fieldset className="rounded-xl border border-border/70 px-3 py-2">
              <legend className="px-1 text-[12px] font-semibold text-muted">
                Limit this key to principals <span className="font-normal">(none ticked = every principal)</span>
              </legend>
              <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-y-auto py-1">
                {principalOptions.map((option) => (
                  <label key={option.key} className="flex items-center gap-1.5 text-[13px] text-foreground">
                    <input
                      type="checkbox"
                      checked={principals.includes(option.key)}
                      onChange={(event) => setPrincipals((current) => (event.target.checked ? [...current, option.key] : current.filter((k) => k !== option.key)))}
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-muted">
                Enforced by the dashboard: the key can never return other principals, whatever its script asks for. The script&apos;s <code>Principals</code> line can narrow it further.
              </p>
            </fieldset>
          ) : null}
          <p className="text-xs text-muted">{feed.description} Columns: {feed.defaultColumns.map((column) => feed.defaultRenames[column] ?? column).join(", ")}.</p>
          {feed.incremental ? (
            <p className="text-xs text-muted">
              Incremental refresh: after the first load, the script keeps the rows already on the sheet and fetches only the last {feed.incremental.repullDays} days again,
              keeping 12 months. Once per workbook, set Data &gt; Get Data &gt; Query Options &gt; Current Workbook &gt; Privacy to &quot;Ignore the Privacy Levels&quot;, and check
              that HistoryTable in the script is the name of the table the query loads to. Set Incremental = false in the script for a full refresh.
            </p>
          ) : null}
          <div>
            <button type="button" onClick={create} disabled={pending} className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow disabled:opacity-60">
              {pending ? "Creating…" : "Create key and script"}
            </button>
            <button type="button" onClick={scriptForExistingKey} className="ml-2 rounded-full border border-secondary-blue/30 px-5 py-2.5 text-sm font-semibold text-primary-blue hover:bg-accent-blue-soft">
              Script for a key I already have
            </button>
            <p className="mt-1 text-[11px] text-muted">For a workbook that already has a key for this feed (or for its pack): the latest script, no new key.</p>
          </div>
          {error ? <p className="text-sm text-accent-red">{error}</p> : null}

          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-background-elevated text-[11px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Key</th>
                  <th className="px-3 py-2 text-left font-medium">Last used</th>
                  <th className="px-3 py-2 text-right font-medium" />
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <tr key={key.id} className={key.revokedAt ? "opacity-50" : undefined}>
                    <td className="border-b border-border/60 px-3 py-2">
                      <span className="block font-semibold text-brand-navy">{key.name}</span>
                      <span className="block text-[11px] text-muted">
                        {DATA_FEEDS.find((item) => item.id === key.feed)?.label ?? key.feed} · {key.keyPrefix}… · created {fmt(key.createdAt)} by {key.createdBy}
                      </span>
                      <span className="block text-[11px] font-medium text-primary-blue">
                        {key.principals.length > 0 ? `Limited to ${key.principals.map(labelOf).join(", ")}` : "All principals"}
                      </span>
                    </td>
                    <td className="border-b border-border/60 px-3 py-2 text-xs text-muted-strong">{key.revokedAt ? `Revoked ${fmt(key.revokedAt)}` : fmt(key.lastUsedAt)}</td>
                    <td className="border-b border-border/60 px-3 py-2 text-right">
                      {key.revokedAt ? null : (
                        <form action={revokeFeedKeyAction}>
                          <input type="hidden" name="id" value={key.id} />
                          <ConfirmSubmitButton confirmMessage={`Revoke “${key.name}”? Every workbook using this key stops refreshing at once.`} className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                            Revoke
                          </ConfirmSubmitButton>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
                {keys.length === 0 ? (
                  <tr><td colSpan={3} className="px-3 py-6 text-center text-xs text-muted">No feed keys yet.</td></tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {created ? (
            <>
              {created.existingKey ? (
                <p className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
                  <strong>No new key: keep the one your workbook already uses.</strong> In Excel, open the query&apos;s <strong>Advanced Editor</strong> and copy the text between the quotes on its
                  <code> FeedKey = &quot;…&quot;</code> line. Then select everything, paste this script, and replace <code>{EXISTING_KEY_PLACEHOLDER}</code> with that key. A key made for the
                  Principal Performance pack works for every one of its scripts.
                </p>
              ) : (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <strong>Copy this now: the key is shown only once.</strong> It is inside the script below. Anyone holding a workbook with this script can read the feed, so share the workbook, not the script, and revoke the key if it leaks.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(created.script).then(() => setCopied(true)); }}
                  className="rounded-full bg-primary-blue px-4 py-2 text-xs font-semibold text-white hover:bg-secondary-blue"
                >
                  {copied ? "Copied" : created.scripts.length > 1 ? "Copy all scripts" : "Copy script"}
                </button>
                <button type="button" onClick={download} className="rounded-full border border-secondary-blue/30 px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
                  Download script (.pq)
                </button>
              </div>
              {created.scripts.length > 1 ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-muted-strong">
                    {created.existingKey ? `${created.scripts.length} tables, all on your existing pack key: paste each script into its own query, named as shown.` : `One key, ${created.scripts.length} tables: paste each script into its own Blank Query, named as shown, and load each to its own sheet.`}
                  </p>
                  {created.scripts.map((part, index) => (
                    <div key={part.label} className="flex items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2">
                      <span className="text-sm font-semibold text-brand-navy">
                        {index + 1}. {part.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => { void navigator.clipboard.writeText(part.script).then(() => setCopiedPart(part.label)); }}
                        className="rounded-full bg-primary-blue px-3 py-1.5 text-xs font-semibold text-white hover:bg-secondary-blue"
                      >
                        {copiedPart === part.label ? "Copied" : "Copy script"}
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <textarea readOnly value={created.script} aria-label="Power Query script" className="h-72 w-full rounded-xl border border-border bg-background-elevated p-3 font-mono text-[11px] leading-relaxed text-foreground" />
            </>
          ) : (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted">Create a key to get its ready-made Power Query script here, or get the latest script for a key you already have.</div>
          )}
          <details className="rounded-xl border border-border/70 bg-background-elevated/40 px-4 py-3 text-xs text-muted-strong">
            <summary className="cursor-pointer font-semibold text-primary-blue">Set up the workbook (about 2 minutes, once)</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-4">
              <li>In Excel (desktop): <strong>Data → Get Data → From Other Sources → Blank Query</strong>.</li>
              <li>In the Power Query editor: <strong>Advanced Editor</strong>, select everything, paste the script, <strong>Done</strong>. If asked how to connect, choose <strong>Anonymous</strong> and <strong>Connect</strong> (the key travels in the script&apos;s header).</li>
              <li>Name the query (e.g. <em>{feed.label}</em>), then <strong>Close &amp; Load</strong>: the rows land in a table on a new sheet.</li>
              <li><strong>Data → Queries &amp; Connections</strong>, right-click the query, <strong>Properties</strong>: tick <strong>Refresh data when opening the file</strong> and <strong>Refresh every 60 minutes</strong>.</li>
              <li>Save the workbook to the SharePoint folder and share it as before. Opened in desktop Excel, it pulls the latest data on open and every hour.</li>
              <li>
                To change what comes in: <strong>Advanced Editor</strong>, edit {feed.periods.length > 0 ? <><code>Period</code>, </> : null}{feed.settings?.map((setting) => <span key={setting.name}><code>{setting.name}</code>, </span>)}{byPrincipal ? <><code>Principals</code> (e.g. <code>{"{\"Mars\", \"EABL\"}"}</code>), </> : null}<code>Columns</code> or <code>Renames</code> at the top
                {feed.prefixSuppliers ? <>, and <code>SupplierCodes</code> for the supplier code of items SAP has no supplier for</> : null}.
              </li>
            </ol>
          </details>
        </div>
      </div>
    </AdminCard>
  );
}
