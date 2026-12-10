"use client";

import { createContext, useContext, useMemo, useState } from "react";
import Link from "next/link";
import {
  renameTeamLeaderAction,
  deleteTeamLeaderAction,
  syncTeamLeaderVisibilityAction,
  updateTeamLeaderReportingLineAction,
  updateTeamLeaderProfileAction,
  updateTeamLeaderKindAction,
  assignOwnSalesAction,
  updateTeamLeaderVisiblePagesAction,
  updateTeamLeaderCanEditTargetsAction,
  updateTeamLeaderEmailAction,
  retireAndReplaceTeamLeaderAction,
} from "./actions";
import { ALL_PAGE_KEYS, PAGE_LABELS } from "@/lib/pageAccess";
import { ENTRY_KIND_OPTIONS, reportsToValue } from "@/lib/teamLeaderEntry";
import { normalizeTeamLeaderKind } from "@/lib/teamLeaderKind";

export interface TeamLeaderRow {
  id: string;
  name: string;
  email: string | null;
  supervisorId: string | null;
  /** Reports straight to this Head of Sales (no Supervisor): the direct assignment. */
  directHodId: string | null;
  /** Their own Employee Roster profile, and the login linked to them. */
  employeeCode: string | null;
  loginUserId: string | null;
  /** TeamLeader.kind: a Team Leader, a key-accounts rep who represents themselves, a Supervisor's direct team, or former. */
  kind: string;
  assignmentCount: number;
  activeAssignmentCount: number;
  inactiveAssignmentCount: number;
  visiblePages: string[];
  canEditTargets: boolean;
}
export interface SupervisorOption {
  id: string;
  name: string;
  /** Display label — same as `name` unless it collides with a name in
   *  another tier (a self-represented Supervisor/Team Leader pair), in
   *  which case it's tagged e.g. "Emmy (Supervisor)" — see
   *  lib/rosterHierarchy.ts's labelForName/computeAmbiguousNames. Falls
   *  back to `name` here so a caller that hasn't computed one yet still
   *  renders correctly. */
  label?: string;
}

/** What a Team Leader entry links to, for the pickers: Heads of Sales (the direct assignment), Employee Roster profiles and logins.
 *  Provided once by RosterHierarchyTree so every panel in the tree can offer them. */
export interface TeamLeaderEntryOptions {
  hods: { id: string; name: string }[];
  employees: { employeeCode: string; name: string; active: boolean }[];
  logins: { id: string; label: string; teamLeaderId: string | null }[];
}

export const TeamLeaderEntryContext = createContext<TeamLeaderEntryOptions>({ hods: [], employees: [], logins: [] });

/** The entry's type (TeamLeader.kind). */
export function EntryKindSelect({ defaultValue, className }: { defaultValue: string; className: string }) {
  return (
    <select name="kind" defaultValue={normalizeTeamLeaderKind(defaultValue)} className={className}>
      {ENTRY_KIND_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

const KIND_BADGES: Record<string, string> = { KEY_ACCOUNTS: "key accounts", SUPERVISOR_TEAM: "supervisor's direct team", FORMER: "former" };

/** "Reports to": Sales Supervisors, or a Head of Sales directly. */
export function ReportsToSelect({ supervisors, hods, defaultValue, className }: { supervisors: SupervisorOption[]; hods: { id: string; name: string }[]; defaultValue: string; className: string }) {
  return (
    <select name="reportsTo" defaultValue={defaultValue} className={className}>
      <option value="">— no one yet —</option>
      {supervisors.length > 0 ? (
        <optgroup label="Sales Supervisor">
          {supervisors.map((s) => (
            <option key={s.id} value={`supervisor:${s.id}`}>
              {s.label ?? s.name}
            </option>
          ))}
        </optgroup>
      ) : null}
      {hods.length > 0 ? (
        <optgroup label="Head of Sales (direct, no Supervisor)">
          {hods.map((h) => (
            <option key={h.id} value={`hod:${h.id}`}>
              {h.name}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );
}

/** Employee Roster profile (typed or picked by code) and login pickers, shared by the new-entry form and each Team Leader row. */
export function ProfileFields({ teamLeaderId, employeeCode, loginUserId, inputClass }: { teamLeaderId?: string; employeeCode: string | null; loginUserId: string | null; inputClass: string }) {
  const { employees, logins } = useContext(TeamLeaderEntryContext);
  const listId = `tl-employees-${teamLeaderId ?? "new"}`;
  const available = logins.filter((login) => !login.teamLeaderId || login.teamLeaderId === teamLeaderId || login.id === loginUserId);
  return (
    <>
      <div className="flex flex-col gap-1">
        <label className="text-[13px] font-medium text-muted-strong">Employee Roster profile</label>
        <input name="employeeCode" list={listId} defaultValue={employeeCode ?? ""} placeholder="Employee code" className={inputClass} />
        <datalist id={listId}>
          {employees.map((e) => (
            <option key={e.employeeCode} value={e.employeeCode}>
              {e.name}
              {e.active ? "" : " (inactive)"}
            </option>
          ))}
        </datalist>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-[13px] font-medium text-muted-strong">Login</label>
        <select name="userId" defaultValue={loginUserId ?? ""} className={inputClass}>
          <option value="">— no login linked —</option>
          {available.map((login) => (
            <option key={login.id} value={login.id}>
              {login.label}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

/** Searchable, collapsible list — each Team Leader collapses to a single
 *  clickable banner (name + assignment count + current Supervisor at a
 *  glance) and only expands to show the editable fields (stacked vertically,
 *  not crammed into one wide row) when clicked. Reduces the wall-of-rows
 *  scroll a full roster produced before. Save/Rename/Remove still go through
 *  the same server actions as every other action on this page (redirect back
 *  here with a success/error banner).
 *
 *  A plain client useState for `expanded` does NOT survive that redirect —
 *  verified directly: the redirect remounts this component's subtree even
 *  though it's a same-origin, same-pathname navigation with no full page
 *  reload (confirmed with a window-global probe: the JS context itself
 *  survives, only the React tree doesn't). `forceOpenId` is the fix, the
 *  same one Manage Users uses — every per-Team-Leader action's redirect in
 *  actions.ts echoes that Team Leader's id back via `?expand=<id>`, and
 *  `expanded`'s initial state is seeded from it, so a row stays open across
 *  several edits in a row instead of collapsing after each save. This
 *  mirrors `renamingId`, which already does the same thing for the
 *  "renaming" sub-flow specifically (a `?rename=<id>` param) — `forceOpenId`
 *  generalizes it to every other save too. */
export function TeamLeaderRosterPanel({
  teamLeaders,
  allTeamLeaders,
  supervisors,
  renamingId,
  forceOpenId,
  inputClass,
}: {
  teamLeaders: TeamLeaderRow[];
  /** Every Team Leader in this session's scope, company-wide — not just the
   *  ones rendered in this particular panel (which may be narrowed to one
   *  Supervisor's own group). Powers the "retire & replace" destination
   *  picker, so it offers the same full choice regardless of which node in
   *  the tree the panel happens to be rendered under. Defaults to `teamLeaders`
   *  when the caller has no wider list to hand (e.g. genuinely showing every
   *  Team Leader already). */
  allTeamLeaders?: SupervisorOption[];
  supervisors: SupervisorOption[];
  renamingId?: string;
  forceOpenId?: string;
  inputClass: string;
}) {
  const replacementOptions = allTeamLeaders ?? teamLeaders;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(forceOpenId ? [forceOpenId] : []));

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return teamLeaders;
    return teamLeaders.filter((tl) => tl.name.toLowerCase().includes(needle));
  }, [teamLeaders, query]);

  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const supervisorNameById = new Map(supervisors.map((s) => [s.id, s.label ?? s.name]));
  const entryOptions = useContext(TeamLeaderEntryContext);
  const hodNameById = new Map(entryOptions.hods.map((h) => [h.id, h.name]));
  const employeeNameByCode = new Map(entryOptions.employees.map((e) => [e.employeeCode, e.name]));
  const loginLabelById = new Map(entryOptions.logins.map((l) => [l.id, l.label]));

  return (
    <div className="mt-5 flex flex-col gap-2">
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search Team Leaders…"
        className={inputClass}
        aria-label="Search Team Leaders"
      />
      <p className="text-[12px] text-muted">
        {query ? `${filtered.length} of ${teamLeaders.length} Team Leader(s)` : `${teamLeaders.length} Team Leader(s)`}
      </p>

      <div className="mt-1 flex flex-col gap-2">
        {filtered.map((tl) => {
          const isOpen = expanded.has(tl.id) || renamingId === tl.id;
          const supervisorLabel = tl.supervisorId ? supervisorNameById.get(tl.supervisorId) : undefined;
          const directHodLabel = !supervisorLabel && tl.directHodId ? hodNameById.get(tl.directHodId) : undefined;
          return (
            <div key={tl.id} className="overflow-hidden rounded-xl bg-background-elevated">
              <button
                type="button"
                onClick={() => toggle(tl.id)}
                aria-expanded={isOpen}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-surface-active"
              >
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {tl.name}
                  {KIND_BADGES[normalizeTeamLeaderKind(tl.kind)] ? (
                    <span className="ml-2 rounded-full bg-accent-blue-soft px-2 py-0.5 text-[11px] font-semibold text-primary-blue">{KIND_BADGES[normalizeTeamLeaderKind(tl.kind)]}</span>
                  ) : null}
                  <span className="ml-2 text-[13px] text-muted">{tl.activeAssignmentCount} visible · {tl.assignmentCount} assignment(s)</span>
                  {supervisorLabel ? (
                    <span className="ml-2 text-[13px] text-muted">· reports to {supervisorLabel}</span>
                  ) : directHodLabel ? (
                    <span className="ml-2 text-[13px] text-muted">· reports directly to {directHodLabel} (Head of Sales)</span>
                  ) : (
                    <span className="ml-2 text-[13px] text-accent-amber">· no Supervisor or Head of Sales</span>
                  )}
                  {tl.employeeCode ? <span className="ml-2 text-[13px] text-muted">· profile {tl.employeeCode}</span> : null}
                  {tl.loginUserId ? <span className="ml-2 text-[13px] text-muted">· login linked</span> : <span className="ml-2 text-[13px] text-muted">· no login</span>}
                </span>
                <span className="shrink-0 text-muted-strong">{isOpen ? "−" : "+"}</span>
              </button>

              {isOpen ? (
                <div className="flex flex-col gap-3 border-t border-border/60 px-4 py-3">
                  {renamingId === tl.id ? (
                    <form action={renameTeamLeaderAction} className="flex flex-col gap-2">
                      <input type="hidden" name="teamLeaderId" value={tl.id} />
                      <label className="text-[13px] font-medium text-muted-strong">Name</label>
                      <input name="name" defaultValue={tl.name} className={inputClass} />
                      <div className="flex gap-2">
                        <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white">
                          Save name
                        </button>
                        <Link href="/admin/team-leaders" className="rounded-full px-4 py-2 text-xs font-medium text-muted-strong hover:bg-surface">
                          Cancel
                        </Link>
                      </div>
                    </form>
                  ) : (
                    <>
                      {tl.inactiveAssignmentCount > 0 ? (
                        <div className="rounded-lg border border-accent-amber/30 bg-accent-amber-soft/40 p-3 text-xs text-muted-strong">
                          <p>
                            {tl.inactiveAssignmentCount} assignment{tl.inactiveAssignmentCount === 1 ? " is" : "s are"} hidden from this Team Leader&apos;s profile. Only active assignments are included in profile visibility.
                          </p>
                          <form action={syncTeamLeaderVisibilityAction} className="mt-2">
                            <input type="hidden" name="teamLeaderId" value={tl.id} />
                            <button type="submit" className="rounded-full bg-primary-blue px-3 py-1.5 text-xs font-semibold text-white hover:bg-secondary-blue">
                              Make active roster reps visible
                            </button>
                          </form>
                        </div>
                      ) : null}
                      <form action={updateTeamLeaderReportingLineAction} className="flex flex-col gap-2">
                        <input type="hidden" name="teamLeaderId" value={tl.id} />
                        <label className="text-[13px] font-medium text-muted-strong">
                          Reports to
                          <span className="ml-1 font-normal text-muted">— a Sales Supervisor, or a Head of Sales directly when there is no Supervisor</span>
                        </label>
                        <ReportsToSelect
                          supervisors={supervisors}
                          hods={entryOptions.hods}
                          defaultValue={reportsToValue({ supervisorId: tl.supervisorId, directHodId: tl.directHodId })}
                          className={inputClass}
                        />
                        <button
                          type="submit"
                          className="self-start rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          Save
                        </button>
                      </form>
                      <form action={updateTeamLeaderProfileAction} className="flex flex-col gap-2 border-t border-border/60 pt-3">
                        <input type="hidden" name="teamLeaderId" value={tl.id} />
                        <p className="text-[13px] font-medium text-muted-strong">
                          Profiles
                          <span className="ml-1 font-normal text-muted">
                            — {tl.employeeCode ? `${tl.employeeCode} ${employeeNameByCode.get(tl.employeeCode) ?? "(not on the roster)"}` : "no roster profile"} ·{" "}
                            {tl.loginUserId ? loginLabelById.get(tl.loginUserId) ?? "login linked" : "no login"}
                          </span>
                        </p>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <ProfileFields teamLeaderId={tl.id} employeeCode={tl.employeeCode} loginUserId={tl.loginUserId} inputClass={inputClass} />
                        </div>
                        <label className="flex items-center gap-1.5 text-[13px] text-foreground">
                          <input type="checkbox" name="makeTeamLeaderLogin" /> Give this login the Team Leader view (sets its role to Team Leader)
                        </label>
                        <button
                          type="submit"
                          className="self-start rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          Save profiles
                        </button>
                      </form>
                      <div className="flex flex-wrap items-end gap-3 border-t border-border/60 pt-3">
                        <form action={updateTeamLeaderKindAction} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="teamLeaderId" value={tl.id} />
                          <div className="flex flex-col gap-1">
                            <label className="text-[13px] font-medium text-muted-strong">Type</label>
                            <EntryKindSelect defaultValue={tl.kind} className={inputClass} />
                          </div>
                          <button type="submit" className="rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
                            Save type
                          </button>
                        </form>
                        {tl.employeeCode ? (
                          <form action={assignOwnSalesAction}>
                            <input type="hidden" name="teamLeaderId" value={tl.id} />
                            <button
                              type="submit"
                              title="Assign this entry's own Employee Roster profile (all their principals), so it represents themselves and their Supervisor sees their reports"
                              className="rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                            >
                              Put {tl.employeeCode}&apos;s own sales on this entry
                            </button>
                          </form>
                        ) : null}
                      </div>
                      <form action={updateTeamLeaderVisiblePagesAction} className="flex flex-col gap-2 border-t border-border/60 pt-3">
                        <input type="hidden" name="teamLeaderId" value={tl.id} />
                        <label className="text-[13px] font-medium text-muted-strong">
                          Visible pages override
                          <span className="ml-1 font-normal text-muted">
                            — leave everything unchecked to use this person&apos;s own account permissions
                          </span>
                        </label>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                          {ALL_PAGE_KEYS.map((key) => (
                            <label key={key} className="flex items-center gap-1.5 text-[13px] text-foreground">
                              <input type="checkbox" name="pages" value={key} defaultChecked={tl.visiblePages.includes(key)} />
                              {PAGE_LABELS[key]}
                            </label>
                          ))}
                        </div>
                        <button
                          type="submit"
                          className="self-start rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          Save visible pages
                        </button>
                      </form>
                      <form action={updateTeamLeaderCanEditTargetsAction} className="flex items-center gap-2 border-t border-border/60 pt-3">
                        <input type="hidden" name="teamLeaderId" value={tl.id} />
                        <label className="flex items-center gap-1.5 text-[13px] text-foreground">
                          <input type="checkbox" name="canEditTargets" defaultChecked={tl.canEditTargets} />
                          Can edit Monthly Targets
                        </label>
                        <button
                          type="submit"
                          className="rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          Save
                        </button>
                      </form>
                      <form action={updateTeamLeaderEmailAction} className="flex flex-col gap-2 border-t border-border/60 pt-3">
                        <input type="hidden" name="teamLeaderId" value={tl.id} />
                        <label className="text-[13px] font-medium text-muted-strong">
                          Email
                          <span className="ml-1 font-normal text-muted">— matched against registered logins on Manage Users to suggest and label the right link</span>
                        </label>
                        <div className="flex items-center gap-2">
                          <input type="email" name="email" defaultValue={tl.email ?? ""} placeholder="— none —" className={inputClass} />
                          <button
                            type="submit"
                            className="shrink-0 rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                          >
                            Save
                          </button>
                        </div>
                      </form>
                      <div className="flex gap-2 border-t border-border/60 pt-3">
                        <Link
                          href={`/admin/team-leaders?filterTeamLeader=${tl.id}#assignments`}
                          className="rounded-full px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          View roster
                        </Link>
                        <Link
                          href={`/admin/team-leaders?rename=${tl.id}`}
                          className="rounded-full px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft"
                        >
                          Rename
                        </Link>
                        <form action={deleteTeamLeaderAction} className="inline">
                          <input type="hidden" name="teamLeaderId" value={tl.id} />
                          <button type="submit" className="rounded-full px-4 py-2 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                            Remove
                          </button>
                        </form>
                      </div>
                      {replacementOptions.filter((other) => other.id !== tl.id).length > 0 ? (
                        <details className="border-t border-border/60 pt-3">
                          <summary className="cursor-pointer text-[12px] font-medium text-primary-blue">Retiring? Transfer everything to a replacement</summary>
                          <form action={retireAndReplaceTeamLeaderAction} className="mt-2 flex flex-wrap items-end gap-2">
                            <input type="hidden" name="fromTeamLeaderId" value={tl.id} />
                            <div className="flex flex-col gap-1">
                              <label className="text-[13px] font-medium text-muted-strong">Move every active rep, on every Principal, to</label>
                              <select name="toTeamLeaderId" required defaultValue="" className={inputClass}>
                                <option value="" disabled>
                                  Choose replacement Team Leader
                                </option>
                                {replacementOptions
                                  .filter((other) => other.id !== tl.id)
                                  .map((other) => (
                                    <option key={other.id} value={other.id}>
                                      {other.name}
                                    </option>
                                  ))}
                              </select>
                            </div>
                            <button type="submit" className="rounded-full bg-background px-4 py-2 text-xs font-medium text-accent-amber hover:bg-accent-amber-soft">
                              Transfer everything
                            </button>
                          </form>
                        </details>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        {filtered.length === 0 ? (
          <p className="text-sm text-muted">
            {teamLeaders.length === 0 ? "No Team Leaders yet — add one above." : "No Team Leaders match your search."}
          </p>
        ) : null}
      </div>
    </div>
  );
}
