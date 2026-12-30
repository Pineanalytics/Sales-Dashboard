"use client";

import { type ReactNode, useState, useTransition } from "react";
import { createFeedKeyAction, revokeFeedKeyAction } from "@/app/(protected)/admin/report-queries/actions";
import { AdminBadge, AdminCard, adminTable } from "@/components/admin/AdminPage";
import { ConfirmSubmitButton } from "@/components/ui/ConfirmSubmitButton";
import { type DataFeedDefinition, dataFeedById, historyTableName, powerQueryScript } from "@/lib/dataFeedScript";
import { availableColumns, REPORT_GROUPS, reportName } from "@/lib/reportQueries";

/** Stands in for the key in a script made for a key that already exists (keys are stored hashed, so the dashboard cannot show it again). */
const EXISTING_KEY_PLACEHOLDER = "PASTE-YOUR-EXISTING-KEY-HERE";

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

/** What was chosen for one report. Kept per report while the page is open, so looking at another report loses nothing: least of all a new
 *  key, which is shown only once. */
interface Draft {
  period: string;
  principals: string[];
  keyMode: "new" | "existing";
  keyName: string;
  pastedKey: string;
  created: { key: string; principals: string[] } | null;
  /** The table shown, for a report of several tables. */
  table: string;
  /** By table id. */
  settings: Record<string, Record<string, string>>;
  columns: Record<string, string[]>;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" }) : "Never");
const fullName = (id: string) => {
  const group = REPORT_GROUPS.find((item) => item.reports.some((report) => report.id === id));
  const name = reportName(id);
  if (!group || !name) return dataFeedById(id)?.label ?? id;
  return ["SAP vs SFA", "Principal performance"].includes(group.title) ? `${group.title}: ${name}` : name;
};
const tablesOf = (feed: DataFeedDefinition): DataFeedDefinition[] => (feed.bundle ?? [feed.id]).map(dataFeedById).filter((part): part is DataFeedDefinition => part !== null);

const input = "rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-foreground outline-none focus:border-secondary-blue";
const primaryButton = "rounded-full bg-primary-blue px-4 py-2 text-xs font-semibold text-white hover:bg-secondary-blue disabled:opacity-50";
const quietButton = "rounded-full border border-secondary-blue/30 px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft";
const linkButton = "text-xs font-semibold text-primary-blue hover:underline disabled:opacity-50";

function Chip({ on, onClick, disabled, children }: { on: boolean; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        on ? "border-primary-blue bg-primary-blue text-white" : "border-border bg-surface text-muted-strong hover:border-secondary-blue/50 hover:text-primary-blue"
      }`}
    >
      {children}
    </button>
  );
}

function Field({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="border-t border-border/60 pt-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
        {aside ? <div className="flex items-center gap-3 text-xs text-muted">{aside}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** Admin > Report Queries: pick a report, choose what it brings in, and copy its Power Query script. The choices are written into the script
 *  itself, which carries no comments; what a report's figures mean is under "About this report" here. */
export function ReportQueries({
  keys,
  principalOptions,
  baseUrl,
  extraColumns,
  initialReport,
}: {
  keys: FeedKeyRow[];
  principalOptions: { key: string; label: string }[];
  baseUrl: string;
  /** Optional columns the page knows and the client-safe definition does not, by report. */
  extraColumns: Record<string, string[]>;
  initialReport: string;
}) {
  const [view, setView] = useState<"build" | "keys">("build");
  const [reportId, setReportId] = useState(initialReport);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [search, setSearch] = useState("");
  const [keySearch, setKeySearch] = useState("");
  const [showRevoked, setShowRevoked] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const feed = dataFeedById(reportId)!;
  const tables = tablesOf(feed);
  const blankDraft = (item: DataFeedDefinition): Draft => ({
    period: item.defaultPeriod,
    principals: [],
    keyMode: "new",
    keyName: `SharePoint ${fullName(item.id)}`,
    pastedKey: "",
    created: null,
    table: tablesOf(item)[0].id,
    settings: {},
    columns: {},
  });
  const draft = drafts[reportId] ?? blankDraft(feed);
  const patchOf = (id: string, change: Partial<Draft>) => setDrafts((all) => ({ ...all, [id]: { ...(all[id] ?? blankDraft(dataFeedById(id)!)), ...change } }));
  const patch = (change: Partial<Draft>) => patchOf(reportId, change);

  const open = (id: string) => {
    setReportId(id);
    setView("build");
    setError(null);
    window.history.replaceState(null, "", `?report=${id}`);
  };

  const labelOf = (key: string) => principalOptions.find((option) => option.key === key)?.label ?? key;
  const byPrincipal = feed.principalFilter !== false;
  const table = tables.find((item) => item.id === draft.table) ?? tables[0];
  const available = availableColumns(table, extraColumns[table.id]);
  const chosenColumns = draft.columns[table.id] ?? table.defaultColumns;
  const settings = draft.settings[table.id] ?? {};

  const newKey = draft.keyMode === "new" ? draft.created : null;
  // A new key holds its own principals for good, so its script asks for exactly those.
  const principals = newKey ? newKey.principals : draft.principals;
  const ready = draft.keyMode === "existing" || newKey !== null;
  const script = powerQueryScript({
    baseUrl,
    feed: table,
    key: newKey?.key ?? (draft.pastedKey.trim() || EXISTING_KEY_PLACEHOLDER),
    period: table.periods.some((item) => item.value === draft.period) ? draft.period : table.defaultPeriod,
    principals: principals.map(labelOf),
    columns: chosenColumns,
    settings,
  });

  const setSetting = (name: string, value: string) => patch({ settings: { ...draft.settings, [table.id]: { ...settings, [name]: value } } });
  const setColumns = (next: string[]) => patch({ columns: { ...draft.columns, [table.id]: next } });
  const toggleColumn = (column: string) => {
    if (!chosenColumns.includes(column)) setColumns(available.filter((item) => item === column || chosenColumns.includes(item)));
    else if (chosenColumns.length > 1) setColumns(chosenColumns.filter((item) => item !== column));
  };
  const togglePrincipal = (key: string) => patch({ principals: draft.principals.includes(key) ? draft.principals.filter((item) => item !== key) : [...draft.principals, key] });

  const createKey = () =>
    startTransition(async () => {
      setError(null);
      const id = reportId;
      try {
        const result = await createFeedKeyAction({ name: draft.keyName, feed: id, principals: byPrincipal ? draft.principals : [] });
        if (result.ok) patchOf(id, { created: { key: result.key, principals: result.principals } });
        else setError(result.error);
      } catch {
        setError("The key could not be created. Reload the page and try again.");
      }
    });

  const copy = () => {
    setError(null);
    navigator.clipboard.writeText(script).then(
      () => setCopied(script),
      () => setError("The browser did not allow copying. Click in the script, press Ctrl+A, then Ctrl+C."),
    );
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([script], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${table.id}.pq`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const term = search.trim().toLowerCase();
  const groups = REPORT_GROUPS.map((group) => ({
    ...group,
    reports: group.reports.filter((report) => !term || `${group.title} ${report.name} ${dataFeedById(report.id)?.label ?? ""}`.toLowerCase().includes(term)),
  })).filter((group) => group.reports.length > 0);

  const active = keys.filter((key) => !key.revokedAt);
  const keyTerm = keySearch.trim().toLowerCase();
  const listedKeys = (showRevoked ? keys : active).filter((key) => !keyTerm || `${key.name} ${fullName(key.feed)} ${key.keyPrefix} ${key.createdBy} ${key.principals.map(labelOf).join(" ")}`.toLowerCase().includes(keyTerm));

  return (
    <>
      <div className="flex gap-2" role="group" aria-label="View">
        {([["build", "Reports"], ["keys", `Keys (${active.length})`]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => setView(value)}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${view === value ? "bg-primary-blue text-white" : "bg-surface text-muted-strong hover:text-primary-blue"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "keys" ? (
        <AdminCard
          flush
          title="Keys"
          description="Revoking a key stops every workbook that uses it."
          actions={
            <>
              <input value={keySearch} onChange={(event) => setKeySearch(event.target.value)} placeholder="Find a key" aria-label="Find a key" className={input} />
              <Chip on={showRevoked} onClick={() => setShowRevoked(!showRevoked)}>Show revoked</Chip>
            </>
          }
        >
          <div className="overflow-x-auto">
            <table className={adminTable.table}>
              <thead className={adminTable.head}>
                <tr>{["Key", "Report", "Principals", "Last used", ""].map((head) => <th key={head} className={adminTable.th}>{head}</th>)}</tr>
              </thead>
              <tbody>
                {listedKeys.map((key) => (
                  <tr key={key.id} className={key.revokedAt ? "opacity-50" : undefined}>
                    <td className={adminTable.td}>
                      <span className="block font-semibold text-foreground">{key.name}</span>
                      <span className="block text-[11px] text-muted">{key.keyPrefix}… · {fmt(key.createdAt)} · {key.createdBy}</span>
                    </td>
                    <td className={adminTable.td}>{fullName(key.feed)}</td>
                    <td className={adminTable.td}>{key.principals.length > 0 ? key.principals.map(labelOf).join(", ") : "All"}</td>
                    <td className={adminTable.td}>{key.revokedAt ? `Revoked ${fmt(key.revokedAt)}` : fmt(key.lastUsedAt)}</td>
                    <td className={adminTable.tdRight}>
                      {key.revokedAt ? null : (
                        <div className="flex items-center justify-end gap-3">
                          {reportName(key.feed) ? (
                            <button type="button" className={linkButton} onClick={() => { patchOf(key.feed, { keyMode: "existing", principals: key.principals, pastedKey: "" }); open(key.feed); }}>
                              Get script
                            </button>
                          ) : null}
                          <form action={revokeFeedKeyAction}>
                            <input type="hidden" name="id" value={key.id} />
                            <ConfirmSubmitButton confirmMessage={`Revoke “${key.name}”? Every workbook using this key stops refreshing at once.`} className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                              Revoke
                            </ConfirmSubmitButton>
                          </form>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {listedKeys.length === 0 ? <tr><td colSpan={5} className={adminTable.empty}>{keys.length === 0 ? "No keys yet." : "No key matches."}</td></tr> : null}
              </tbody>
            </table>
          </div>
        </AdminCard>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[230px_minmax(0,1fr)] xl:grid-cols-[230px_minmax(0,1fr)_minmax(0,1fr)]">
          <nav aria-label="Reports" className="rounded-2xl bg-surface p-3 shadow-[0_1px_3px_rgba(0,0,0,0.08)] lg:row-span-2 xl:row-span-1">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a report" aria-label="Find a report" className={`${input} w-full`} />
            <div className="mt-2 max-h-64 overflow-y-auto lg:max-h-none">
              {groups.map((group) => (
                <div key={group.title} className="mt-3 first:mt-1">
                  <h2 className="px-2 pb-1 text-xs font-semibold text-muted">{group.title}</h2>
                  {group.reports.map((report) => {
                    const count = dataFeedById(report.id)?.bundle?.length;
                    return (
                      <button
                        key={report.id}
                        type="button"
                        aria-current={report.id === reportId ? "true" : undefined}
                        onClick={() => open(report.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${
                          report.id === reportId ? "bg-accent-blue-soft font-semibold text-primary-blue" : "text-foreground hover:bg-background-elevated"
                        }`}
                      >
                        {report.name}
                        {count ? <span className="shrink-0 text-[11px] font-normal text-muted">{count} tables</span> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
              {groups.length === 0 ? <p className="px-2 py-4 text-sm text-muted">No report matches.</p> : null}
            </div>
          </nav>

          <AdminCard title={fullName(reportId)}>
            <div className="flex flex-col gap-4">
              <Field title="Period">
                {feed.periods.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {feed.periods.map((option) => <Chip key={option.value} on={draft.period === option.value} onClick={() => patch({ period: option.value })}>{option.label}</Chip>)}
                  </div>
                ) : (
                  <p className="text-xs text-muted">{feed.noPeriodNote ?? "Always the whole list."}</p>
                )}
              </Field>

              {byPrincipal ? (
                <Field
                  title="Principals"
                  aside={
                    newKey ? (
                      <span>Fixed by the new key</span>
                    ) : (
                      <button type="button" className={linkButton} disabled={draft.principals.length === 0} onClick={() => patch({ principals: [] })}>
                        {draft.principals.length === 0 ? "All principals" : "Clear, use all"}
                      </button>
                    )
                  }
                >
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {principalOptions.map((option) => <Chip key={option.key} on={principals.includes(option.key)} disabled={newKey !== null} onClick={() => togglePrincipal(option.key)}>{option.label}</Chip>)}
                  </div>
                </Field>
              ) : null}

              {tables.length > 1 ? (
                <Field title="Table" aside={<span>One script each, all on one key</span>}>
                  <div className="flex flex-wrap gap-1.5">
                    {tables.map((item) => <Chip key={item.id} on={item.id === table.id} onClick={() => patch({ table: item.id })}>{reportName(item.id) ?? item.label}</Chip>)}
                  </div>
                </Field>
              ) : null}

              {table.settings?.length ? (
                <Field title="Options">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {table.settings.map((setting) => {
                      const value = settings[setting.name] ?? setting.value ?? "";
                      const change = (next: string) => setSetting(setting.name, next);
                      return (
                        <label key={setting.name} className="flex flex-col gap-1 text-xs font-semibold text-muted-strong">
                          {setting.label}
                          {setting.options ? (
                            <select value={value} onChange={(event) => change(event.target.value)} className={input}>
                              {setting.options.map((option) => <option key={option} value={option}>{option}</option>)}
                            </select>
                          ) : (
                            <input type={setting.type === "date" ? "date" : "text"} inputMode={setting.type === "date" ? undefined : "numeric"} value={value} onChange={(event) => change(event.target.value)} className={input} />
                          )}
                          <span className="font-normal text-muted">{setting.note}</span>
                        </label>
                      );
                    })}
                  </div>
                </Field>
              ) : null}

              <details className="border-t border-border/60 pt-3">
                <summary className="cursor-pointer text-[13px] font-semibold text-foreground">
                  Columns <span className="font-normal text-muted">{chosenColumns.length} of {available.length}</span>
                </summary>
                <div className="mt-2 flex gap-3">
                  <button type="button" className={linkButton} onClick={() => setColumns(table.defaultColumns)}>Usual columns</button>
                  <button type="button" className={linkButton} onClick={() => setColumns(available)}>All columns</button>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {available.map((column) => <Chip key={column} on={chosenColumns.includes(column)} onClick={() => toggleColumn(column)}>{table.defaultRenames[column] ?? column}</Chip>)}
                </div>
              </details>

              <details className="border-t border-border/60 pt-3">
                <summary className="cursor-pointer text-[13px] font-semibold text-foreground">About this report</summary>
                <p className="mt-2 text-[13px] text-muted-strong">{table.description}</p>
                {table.notes?.length || table.incremental ? (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] text-muted-strong">
                    {table.notes?.map((note) => <li key={note}>{note}</li>)}
                    {table.incremental ? (
                      <li>
                        After the first load, a refresh fetches only the last {table.incremental.repullDays} days and keeps 12 months. For that, name the table on the sheet <strong>{historyTableName(table)}</strong>, and
                        once per workbook set Data &gt; Get Data &gt; Query Options &gt; Current Workbook &gt; Privacy to &quot;Ignore the Privacy Levels&quot;.
                      </li>
                    ) : null}
                  </ul>
                ) : null}
              </details>
            </div>
          </AdminCard>

          <AdminCard title="Script" actions={tables.length > 1 ? <AdminBadge>{reportName(table.id) ?? table.label}</AdminBadge> : null} className="lg:col-start-2 xl:col-start-auto">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Key">
                <Chip on={draft.keyMode === "new"} onClick={() => patch({ keyMode: "new" })}>New key</Chip>
                <Chip on={draft.keyMode === "existing"} onClick={() => patch({ keyMode: "existing" })}>Key I already have</Chip>
              </div>
              {draft.keyMode === "existing" ? (
                <label className="flex flex-col gap-1 text-xs font-semibold text-muted-strong">
                  Your key (optional)
                  <input value={draft.pastedKey} onChange={(event) => patch({ pastedKey: event.target.value })} placeholder="pfk_…" autoComplete="off" spellCheck={false} className={`${input} font-mono`} />
                  <span className="font-normal text-muted">Copy it from the FeedKey line of the workbook&apos;s query. It stays on this page. Left empty, replace {EXISTING_KEY_PLACEHOLDER} in Excel.</span>
                </label>
              ) : newKey ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-accent-amber-soft px-3 py-2 text-xs text-foreground">
                  <span><strong>Copy the script now.</strong> Its key is shown only until you leave this page.</span>
                  <button type="button" className={linkButton} onClick={() => patch({ created: null })}>Make another key</button>
                </div>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-xs font-semibold text-muted-strong">
                    Key name
                    <input value={draft.keyName} onChange={(event) => patch({ keyName: event.target.value })} maxLength={80} className={input} />
                  </label>
                  <button type="button" onClick={createKey} disabled={pending} className={primaryButton}>{pending ? "Creating…" : "Create key and script"}</button>
                </div>
              )}
              {error ? <p role="alert" className="text-sm text-accent-red">{error}</p> : null}
              {ready ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={copy} className={primaryButton}>{copied === script ? "Copied" : "Copy script"}</button>
                    <button type="button" onClick={download} className={quietButton}>Download</button>
                  </div>
                  <textarea readOnly value={script} aria-label="Power Query script" className="h-[26rem] w-full rounded-xl border border-border bg-background-elevated p-3 font-mono text-[11px] leading-relaxed text-foreground" />
                </>
              ) : (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted">Create a key to get the script, or choose the key your workbook already has.</p>
              )}
              <details className="text-[13px] text-muted-strong">
                <summary className="cursor-pointer font-semibold text-primary-blue">Put it in Excel</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-4">
                  <li>Data &gt; Get Data &gt; From Other Sources &gt; Blank Query, then Advanced Editor. For a query you already have, open its Advanced Editor.</li>
                  <li>Replace everything with the script and press Done. If asked how to connect, choose Anonymous.</li>
                  <li>Close &amp; Load. To refresh by itself: right-click the query, Properties, Refresh data when opening the file.</li>
                </ol>
              </details>
            </div>
          </AdminCard>
        </div>
      )}
    </>
  );
}
