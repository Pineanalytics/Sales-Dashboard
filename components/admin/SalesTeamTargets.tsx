"use client";

import { useRouter } from "next/navigation";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AdminBadge, AdminCard, AdminDisclosure, adminTable, searchText } from "@/components/admin/AdminPage";
import { Button } from "@/components/ui/Button";
import {
  DAILY_LINE,
  dayFigures,
  formatFigure,
  lineLabel,
  parseFigure,
  TARGET_FIELDS,
  WHOLE_LINE,
  type TargetField,
  type TargetFigures,
  type TargetTableRow,
} from "@/lib/repReport/targetTable";

const ROUTE = "/api/admin/sales-team-targets";
const inputClass = "rounded-full border border-border bg-surface px-4 py-2 text-sm text-foreground outline-none focus:border-secondary-blue";
const labelClass = "flex flex-col gap-1 text-[13px] font-medium text-muted-strong";
const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
// Tighter than the shared admin cells: thirteen columns, with the rep kept in view while the rest scrolls sideways.
const cell = "border-b border-border/60 px-3 py-1.5 whitespace-nowrap";
const head = "px-3 py-2.5 text-left font-medium";
const headRight = "px-3 py-2.5 text-right font-medium";
const figureCell = "border-b border-border/60 px-1 py-1.5 text-right";
const pinned = "sticky left-0 z-[1]";
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** Which of the two rows of a target the table shows. */
type Show = "both" | "month" | "day";
type Drafts = Partial<Record<TargetField, string>>;
type Message = { ok: boolean; text: string; details?: string[] };

async function send(init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(ROUTE, init);
  return { status: response.status, body: ((await response.json().catch(() => null)) as Record<string, unknown> | null) ?? { error: `The server answered ${response.status}.` } };
}

/** What a row's typed figures come to: the ones that differ from what is stored, and whether any cannot be read. */
function readDrafts(row: TargetTableRow, drafts: Drafts | undefined): { figures: Partial<TargetFigures>; invalid: boolean } {
  const figures: Partial<TargetFigures> = {};
  let invalid = false;
  for (const [field, draft] of Object.entries(drafts ?? {}) as [TargetField, string][]) {
    if (draft === formatFigure(row[field])) continue; // shown rounded: retyping the same is no change
    const value = parseFigure(draft);
    if (value === undefined) invalid = true;
    else if (value !== row[field]) figures[field] = value;
  }
  return { figures, invalid };
}

export function SalesTeamTargets({ month, months, rows, people, principals, workingDays }: { month: string; months: string[]; rows: TargetTableRow[]; people: { userId: string; name: string }[]; principals: string[]; workingDays: number }) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<Record<string, Drafts>>({});
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [principal, setPrincipal] = useState("");
  const [show, setShow] = useState<Show>("both");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  const pending = useMemo(() => {
    const updates: { row: TargetTableRow; figures: Partial<TargetFigures> }[] = [];
    let invalid = 0;
    for (const row of rows) {
      if (removed.has(row.id) || !drafts[row.id]) continue;
      const read = readDrafts(row, drafts[row.id]);
      if (read.invalid) invalid += 1;
      if (Object.keys(read.figures).length > 0) updates.push({ row, figures: read.figures });
    }
    const removes = rows.filter((row) => removed.has(row.id));
    return { updates, removes, invalid, count: updates.length + removes.length };
  }, [rows, drafts, removed]);
  const unsaved = pending.count + pending.invalid > 0;

  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const shownPrincipals = useMemo(() => [...new Set([...rows.map((r) => r.principal), ...(principal ? [principal] : [])])].sort(), [rows, principal]);
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (principal && r.principal !== principal) return false;
      const haystack = searchText(r.sfaName, r.workbookName, r.userId, r.sapName, r.sapCode, r.distributor, r.principal);
      return words.every((word) => haystack.includes(word));
    });
  }, [rows, principal, search]);
  const kept = shown.filter((r) => !removed.has(r.id));
  const monthValue = kept.reduce((sum, r) => sum + ({ ...r, ...readDrafts(r, drafts[r.id]).figures }.value ?? 0), 0);

  const onDraft = useCallback((id: string, field: TargetField, value: string) => setDrafts((all) => ({ ...all, [id]: { ...all[id], [field]: value } })), []);
  const onRemove = useCallback((id: string) => setRemoved((all) => {
    const next = new Set(all);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);

  function discard() {
    setDrafts({});
    setRemoved(new Set());
  }

  async function save() {
    setSaving(true);
    setMessage(null);
    const { status, body } = await send({
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: pending.updates.map((u) => ({ id: u.row.id, figures: u.figures })), removes: pending.removes.map((r) => r.id) }),
    }).catch(() => ({ status: 0, body: { error: "The server could not be reached. Nothing was saved." } as Record<string, unknown> }));
    setSaving(false);
    if (status !== 200) return setMessage({ ok: false, text: String(body.error) });
    const products = Number(body.productLines ?? 0);
    setMessage({
      ok: true,
      text: [pending.updates.length > 0 ? `${plural(pending.updates.length, "target")} changed` : "", pending.removes.length > 0 ? `${plural(pending.removes.length, "target")} removed` : ""].filter(Boolean).join(", ") + ".",
      details: products > 0 ? [`${plural(products, "product target")} of theirs, such as PET, ${products === 1 ? "was" : "were"} removed with ${pending.removes.length === 1 ? "it" : "them"}.`] : [],
    });
    discard();
    router.refresh();
  }

  function openMonth(next: string) {
    if (unsaved && !window.confirm("Leave this month without saving your changes?")) return;
    discard();
    setMessage(null);
    router.push(`/admin/sales-team-targets?month=${next}`);
  }

  return (
    <>
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <UploadCard
          blocked={unsaved}
          onLoaded={(latest) => {
            setMessage(null);
            if (latest === month) router.refresh();
            else router.push(`/admin/sales-team-targets?month=${latest}`);
          }}
        />
        <AddTarget month={month} people={people} principals={principals} workingDays={workingDays} onAdded={() => router.refresh()} />
      </div>

      <AdminCard
        flush
        title={<>Targets for {monthName(month)} <AdminBadge>{shown.length === rows.length ? rows.length : `${shown.length} of ${rows.length}`}</AdminBadge></>}
        description={
          <>
            {kept.length > 0 ? <>KES {Math.round(monthValue).toLocaleString("en-US")} for the month, KES {Math.round(monthValue / workingDays).toLocaleString("en-US")} a day, for {plural(new Set(kept.map((r) => r.userId)).size, "rep")} shown. </> : null}
            The daily target is the month&apos;s divided by its {workingDays} working days, Monday to Saturday less public holidays.
          </>
        }
        actions={
          <>
            <select aria-label="Month" value={month} onChange={(e) => openMonth(e.target.value)} className={inputClass}>
              {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
            <select aria-label="Principal" value={principal} onChange={(e) => setPrincipal(e.target.value)} className={inputClass}>
              <option value="">All principals</option>
              {shownPrincipals.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <select aria-label="Target for" value={show} onChange={(e) => setShow(e.target.value as Show)} className={inputClass}>
              <option value="both">Month and day</option>
              <option value="month">{lineLabel(WHOLE_LINE)}</option>
              <option value="day">{lineLabel(DAILY_LINE)}</option>
            </select>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or code" aria-label="Search name or code" className={`${inputClass} w-52`} />
            <Button disabled={saving || pending.count === 0 || pending.invalid > 0} onClick={() => void save()}>{saving ? "Saving…" : pending.count > 0 ? `Save ${plural(pending.count, "change")}` : "Save changes"}</Button>
            {unsaved ? <Button variant="secondary" disabled={saving} onClick={discard}>Discard</Button> : null}
          </>
        }
      >
        {pending.invalid > 0 ? <p className="px-5 py-2 text-[13px] text-accent-red">The figures outlined in red cannot be read. Type a number such as 1,250,000 or 12.5, or leave the box empty for no target.</p> : null}
        {message ? <Result message={message} /> : null}
        <div className="max-h-[72vh] overflow-auto">
          <table className={adminTable.table}>
            <thead className={`${adminTable.head} sticky top-0 z-10`}>
              <tr>
                <th className={`${head} ${pinned} bg-background-elevated`}>SFA name</th>
                <th className={head}>SFA code</th>
                <th className={head}>SAP name</th>
                <th className={head}>SAP code</th>
                <th className={head}>Principal</th>
                <th className={head}>Target for</th>
                {TARGET_FIELDS.map((f) => <th key={f.field} className={headRight}>{f.label}</th>)}
                <th className={headRight}><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => <Rows key={row.id} row={row} show={show} workingDays={workingDays} drafts={drafts[row.id]} removed={removed.has(row.id)} onDraft={onDraft} onRemove={onRemove} />)}
              {shown.length === 0 ? (
                <tr><td colSpan={13} className={adminTable.empty}>{rows.length === 0 ? `No targets for ${monthName(month)} yet. Load the workbook or add one above.` : "No target matches this filter."}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </AdminCard>
    </>
  );
}

/** A target's two rows: the month, to edit, and the day it comes to. */
const Rows = memo(function Rows({ row, show, workingDays, drafts, removed, onDraft, onRemove }: { row: TargetTableRow; show: Show; workingDays: number; drafts: Drafts | undefined; removed: boolean; onDraft: (id: string, field: TargetField, value: string) => void; onRemove: (id: string) => void }) {
  const label = `${row.sfaName}, ${row.principal}`;
  const tone = `bg-surface ${removed ? "text-muted line-through" : ""}`;
  const day = dayFigures({ ...row, ...readDrafts(row, drafts).figures }, workingDays);
  const identity = (
    <>
      <td className={`${cell} ${pinned} bg-inherit`}>
        <span className="font-medium">{row.sfaName}</span>
        {row.workbookName ? <span className="block text-[11px] text-accent-amber">Workbook says {row.workbookName}</span> : null}
        {!row.onRoster ? <span className="block text-[11px] text-muted">Not on the roster</span> : null}
      </td>
      <td className={cell}>{row.userId}</td>
      <td className={cell}>
        {row.sapName ?? <span className="text-muted">No SAP account</span>}
        {row.distributor ? <span className="block text-[11px] text-muted">Sells {row.distributor} stock, measured on SFA</span> : null}
      </td>
      <td className={cell}>{row.sapCode ?? <span className="text-muted">–</span>}</td>
      <td className={cell}>{row.principal}</td>
    </>
  );
  return (
    <>
      {show !== "day" ? (
        <tr className={tone}>
          {identity}
          <td className={cell}>
            {lineLabel(WHOLE_LINE)}
            {row.inferred ? <span className="block text-[11px] text-muted" title="The workbook had no whole-month row, so the upload worked this out">Worked out</span> : null}
          </td>
          {TARGET_FIELDS.map(({ field, label: fieldLabel }) => {
            const stored = formatFigure(row[field]);
            const typed = drafts?.[field] ?? stored;
            const bad = typed !== stored && parseFigure(typed) === undefined;
            const box = bad ? "border-accent-red" : typed !== stored ? "border-secondary-blue bg-accent-blue-soft" : "border-border bg-surface";
            return (
              <td key={field} className={figureCell}>
                <input
                  value={typed}
                  disabled={removed}
                  inputMode="decimal"
                  aria-label={`${fieldLabel}: ${label}`}
                  aria-invalid={bad}
                  onChange={(e) => onDraft(row.id, field, e.target.value)}
                  onFocus={(e) => e.target.select()}
                  className={`${field === "value" ? "w-28" : "w-20"} rounded-lg border px-2 py-1 text-right text-sm tabular-nums text-foreground outline-none focus:border-secondary-blue disabled:opacity-50 ${box}`}
                />
              </td>
            );
          })}
          <td className={figureCell}>
            <button type="button" onClick={() => onRemove(row.id)} aria-label={`${removed ? "Keep" : "Remove"}: ${label}`} className={`rounded-full px-3 py-1 text-xs font-medium ${removed ? "text-primary-blue hover:bg-accent-blue-soft" : "text-accent-red hover:bg-accent-red-soft"}`}>
              {removed ? "Keep" : "Remove"}
            </button>
          </td>
        </tr>
      ) : null}
      {show !== "month" ? (
        <tr className={tone}>
          {identity}
          <td className={cell}>{lineLabel(DAILY_LINE)}</td>
          {TARGET_FIELDS.map(({ field }) => <td key={field} className={`${figureCell} pr-[13px] tabular-nums text-muted-strong`}>{formatFigure(day[field]) || "–"}</td>)}
          <td className={figureCell} />
        </tr>
      ) : null}
    </>
  );
});

function Result({ message }: { message: Message }) {
  return (
    <div role="status" className={`px-5 py-2 text-[13px] ${message.ok ? "text-accent-green" : "text-accent-red"}`}>
      {message.text}
      {message.details?.map((line) => <p key={line} className="text-muted-strong">{line}</p>)}
    </div>
  );
}

/** Loads the Target Management workbook as it is. The months and principals in it replace what was there. */
function UploadCard({ blocked, onLoaded }: { blocked: boolean; onLoaded: (latestMonth: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [edits, setEdits] = useState<string[]>([]);
  const [message, setMessage] = useState<Message | null>(null);

  async function upload(replaceEdits: boolean) {
    if (!file) return;
    setPending(true);
    setMessage(null);
    setEdits([]);
    const form = new FormData();
    form.set("file", file);
    if (replaceEdits) form.set("replaceEdits", "1");
    const { status, body } = await send({ method: "POST", body: form }).catch(() => ({ status: 0, body: { error: "The workbook could not be sent. Choose it again if it changed since you picked it." } as Record<string, unknown> }));
    setPending(false);
    if (status === 409) return setEdits(body.edits as string[]);
    if (status !== 200) return setMessage({ ok: false, text: String(body.error) });
    const months = body.months as string[];
    setMessage({ ok: true, text: `${plural(body.rows as number, "target")} loaded for ${plural(body.reps as number, "rep")}: ${months.map(monthName).join(", ")}.`, details: body.warnings as string[] });
    setFile(null);
    if (input.current) input.current.value = "";
    onLoaded(months[months.length - 1]);
  }

  return (
    <AdminCard title="Load the targets workbook" description="The Target Management workbook as it is: its TargetsRaw sheet is read. The months and principals in the file replace what is here for them, and everything else stays.">
      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={input}
          type="file"
          accept=".xlsx,.xlsm"
          aria-label="Targets workbook"
          onChange={(e) => { setFile(e.target.files?.[0] ?? null); setEdits([]); setMessage(null); }}
          className="text-sm text-foreground file:mr-4 file:rounded-full file:border-0 file:bg-background-elevated file:px-4 file:py-2 file:text-sm file:font-medium file:text-primary-blue hover:file:bg-accent-blue-soft"
        />
        {edits.length === 0 ? <Button disabled={!file || pending || blocked} onClick={() => void upload(false)}>{pending ? "Loading…" : "Load targets"}</Button> : null}
      </div>
      {blocked ? <p className="mt-2 text-[13px] text-muted">Save or discard your changes in the table first.</p> : null}
      {edits.length > 0 ? (
        <div role="alert" className="mt-3 rounded-xl border border-accent-amber/40 bg-accent-amber-soft px-4 py-3 text-[13px] text-foreground">
          <p className="font-semibold">This workbook would replace {plural(edits.length, "target")} changed by hand:</p>
          <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5">{edits.map((edit) => <li key={edit}>{edit}</li>)}</ul>
          <div className="mt-3 flex gap-2">
            <Button disabled={pending || blocked} onClick={() => void upload(true)}>Replace them</Button>
            <Button variant="secondary" disabled={pending} onClick={() => setEdits([])}>Cancel</Button>
          </div>
        </div>
      ) : null}
      {message ? <div className="-mx-5 mt-1"><Result message={message} /></div> : null}
    </AdminCard>
  );
}

const personLabel = (p: { userId: string; name: string }) => (p.name === p.userId ? p.name : `${p.name} (${p.userId})`);

function AddTarget({ month, people, principals, workingDays, onAdded }: { month: string; people: { userId: string; name: string }[]; principals: string[]; workingDays: number; onAdded: () => void }) {
  const [rep, setRep] = useState("");
  const [principal, setPrincipal] = useState("");
  const [figures, setFigures] = useState<Drafts>({});
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const value = parseFigure(figures.value ?? "");

  async function add(event: FormEvent) {
    event.preventDefault();
    const person = people.find((p) => personLabel(p) === rep.trim()) ?? people.find((p) => p.userId === rep.trim());
    if (!person) return setMessage({ ok: false, text: "Choose the rep from the list, by name or SFA code." });
    const parsed = Object.fromEntries(TARGET_FIELDS.map(({ field }) => [field, parseFigure(figures[field] ?? "")]));
    const unread = TARGET_FIELDS.find(({ field }) => parsed[field] === undefined);
    if (unread) return setMessage({ ok: false, text: `${unread.label} is not a number.` });
    setPending(true);
    setMessage(null);
    const { status, body } = await send({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: { month, userId: person.userId, principal, figures: parsed } }) }).catch(() => ({ status: 0, body: { error: "The server could not be reached. Nothing was saved." } as Record<string, unknown> }));
    setPending(false);
    if (status !== 200) return setMessage({ ok: false, text: String(body.error) });
    setMessage({ ok: true, text: `Added ${person.name}, ${principal}.` });
    setFigures({});
    onAdded();
  }

  return (
    <AdminDisclosure title="Add a target" description={`One rep's whole-month target for a principal in ${monthName(month)}.`}>
      <form onSubmit={(e) => void add(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className={labelClass}>Rep
          <input list="sales-team-reps" required value={rep} onChange={(e) => setRep(e.target.value)} placeholder="Name or SFA code" className={inputClass} />
          <datalist id="sales-team-reps">{people.map((p) => <option key={p.userId} value={personLabel(p)} />)}</datalist>
        </label>
        <label className={labelClass}>Principal
          <select required value={principal} onChange={(e) => setPrincipal(e.target.value)} className={inputClass}>
            <option value="" disabled>Choose a principal</option>
            {principals.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        {TARGET_FIELDS.map(({ field, label }) => (
          <label key={field} className={labelClass}>{label}
            <input inputMode="decimal" value={figures[field] ?? ""} onChange={(e) => setFigures((all) => ({ ...all, [field]: e.target.value }))} className={inputClass} />
          </label>
        ))}
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2 lg:col-span-3">
          <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add target"}</Button>
          {value ? <p className="text-[13px] text-muted">One working day: KES {formatFigure(value / workingDays)}</p> : null}
        </div>
      </form>
      {message ? <div className="-mx-5 mt-1"><Result message={message} /></div> : null}
    </AdminDisclosure>
  );
}
