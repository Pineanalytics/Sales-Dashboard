"use client";

import Link from "next/link";
import {
  createTeamLeaderAction,
  createSupervisorAction,
  createManagerAction,
  renameSupervisorAction,
  deleteSupervisorAction,
  updateSupervisorManagerAction,
  updateSupervisorDirectHodAction,
  updateSupervisorVisiblePagesAction,
  updateSupervisorCanEditTargetsAction,
  updateSupervisorEmailAction,
  retireAndReplaceSupervisorAction,
  updateManagerHodAction,
  createHodAction,
  renameHodAction,
  deleteHodAction,
  updateHodDirectorAction,
  createDirectorAction,
  renameDirectorAction,
  deleteDirectorAction,
} from "./actions";
import {
  EntryKindSelect,
  ProfileFields,
  ReportsToSelect,
  TeamLeaderEntryContext,
  TeamLeaderRosterPanel,
  type SupervisorOption,
  type TeamLeaderEntryOptions,
  type TeamLeaderRow,
} from "./TeamLeaderRosterPanel";
import {
  buildRosterHierarchy,
  computeAmbiguousNames,
  labelForName,
  type HierarchyDirector,
  type HierarchyHod,
  type HierarchyManager,
  type HierarchySupervisor,
  type HierarchyTeamLeader,
  type SupervisorNode,
  type ManagerNode,
  type HodNode,
  type DirectorNode,
} from "@/lib/rosterHierarchy";
import { ALL_PAGE_KEYS, PAGE_LABELS } from "@/lib/pageAccess";

// This tree's Sales Supervisor rows carry an extra visiblePages field beyond
// the base HierarchySupervisor shape (the admin-settable page-access
// override) — these aliases thread that concrete shape through every
// generic *Node type below instead of falling back to the bare defaults,
// which would type it away by the time it reaches SupervisorNodeView.
type TreeSupervisor = HierarchySupervisor & { email: string | null; visiblePages: string[]; canEditTargets: boolean };
type TreeSupervisorNode = SupervisorNode<HierarchyTeamLeader, TreeSupervisor>;
type TreeManagerNode = ManagerNode<HierarchyTeamLeader, TreeSupervisor>;
type TreeHodNode = HodNode<HierarchyTeamLeader, TreeSupervisor>;
type TreeDirectorNode = DirectorNode<HierarchyTeamLeader, TreeSupervisor>;

/** Replaces the page's former six disconnected flat sections (Team Leader
 *  roster / Sales Supervisor roster / Supervisor->Manager / Manager->Hod /
 *  Hod->Director / Director roster) with one consolidated org tree —
 *  Director -> Head of Sales -> Manager -> Sales Supervisor -> Team Leader,
 *  nested by lib/rosterHierarchy.ts's buildRosterHierarchy. Every mutation
 *  below is the exact same server action this page already used; only the
 *  layout changed. Each <summary> stays plain text/badges only (matching
 *  this file's own pre-existing TeamLeaderRosterPanel convention) — actions
 *  live in the expanded body, since <details><summary> may only contain
 *  phrasing content and nesting a <form> inside it risks an SSR/hydration
 *  mismatch if the browser's HTML parser reparents it. A Team Leader row's
 *  "View roster" link is the bridge into the Assignments cascade filter
 *  below (a real navigation to ?filterTeamLeader=<id>, which
 *  RosterAssignmentsCascade already seeds its initial selection from) — this
 *  is what makes the tree and the Assignments table feel like one page
 *  instead of two unrelated widgets. */
export function RosterHierarchyTree({
  teamLeaders,
  supervisors,
  managers,
  hods,
  directors,
  renamingTeamLeaderId,
  expandTeamLeaderId,
  renamingSupervisorId,
  renamingHodId,
  renamingDirectorId,
  entryOptions,
  openNewTeamLeader = false,
  inputClass,
  labelClass,
}: {
  /** Opens the Add a Team Leader entry (the Team Leader roster link on Admin lands here). */
  openNewTeamLeader?: boolean;
  teamLeaders: TeamLeaderRow[];
  /** Employee Roster profiles and logins the Team Leader entry can link to (the Heads of Sales come from `hods`). */
  entryOptions: Omit<TeamLeaderEntryOptions, "hods">;
  supervisors: TreeSupervisor[];
  managers: HierarchyManager[];
  hods: HierarchyHod[];
  directors: HierarchyDirector[];
  renamingTeamLeaderId?: string;
  expandTeamLeaderId?: string;
  renamingSupervisorId?: string;
  renamingHodId?: string;
  renamingDirectorId?: string;
  inputClass: string;
  labelClass: string;
}) {
  const hierarchyTeamLeaders = teamLeaders.map((tl) => ({ id: tl.id, name: tl.name, supervisorId: tl.supervisorId, directHodId: tl.directHodId }));
  const context: TeamLeaderEntryOptions = { ...entryOptions, hods: hods.map((h) => ({ id: h.id, name: h.name })) };
  const hierarchy = buildRosterHierarchy(hierarchyTeamLeaders, supervisors, managers, hods, directors);
  const teamLeadersById = new Map(teamLeaders.map((tl) => [tl.id, tl]));
  // A real person can hold two tiers at once (a self-represented Supervisor
  // who's also their own Team Leader — see lib/salesLeadershipImport.ts),
  // sharing one name across two distinct rows. Tag only the names that
  // actually collide, so "Reports to Emmy" doesn't read as circular.
  const ambiguousNames = computeAmbiguousNames(hierarchyTeamLeaders, supervisors, managers, hods, directors);
  const supervisorOptions: SupervisorOption[] = supervisors.map((s) => ({ id: s.id, name: s.name, label: labelForName(s.name, "Supervisor", ambiguousNames) }));
  // Company-wide, unlike the `teamLeaders` prop TeamLeaderRosterPanel gets at
  // each call site below (scoped to just that Supervisor's own group, or to
  // the unassigned bucket) — a retiring Team Leader's replacement is just as
  // often someone in a different group entirely (e.g. an unassigned TL being
  // folded into an existing Supervisor's TL), so the "Retiring?" dropdown
  // needs every Team Leader in the list, not only local siblings.
  const allTeamLeaderOptions: SupervisorOption[] = teamLeaders.map((tl) => ({ id: tl.id, name: tl.name, label: labelForName(tl.name, "Team Leader", ambiguousNames) }));

  function teamLeaderRowsFor(refs: { id: string }[]): TeamLeaderRow[] {
    return refs.map((ref) => teamLeadersById.get(ref.id)).filter((tl): tl is TeamLeaderRow => Boolean(tl));
  }

  const nothingYet =
    hierarchy.directors.length === 0 &&
    hierarchy.unassignedHods.length === 0 &&
    hierarchy.unassignedManagers.length === 0 &&
    hierarchy.unassignedSupervisors.length === 0 &&
    hierarchy.unassignedTeamLeaders.length === 0;

  return (
    <TeamLeaderEntryContext.Provider value={context}>
    <div className="rounded-2xl bg-surface p-6 shadow-[0_1px_3px_rgba(0,0,0,0.08)] flex flex-col gap-5">
      <div>
        <h2 className="text-lg font-semibold text-primary-blue">Organization</h2>
        <p className="mt-1 text-[13px] text-muted">
          Director → Head of Sales → Manager → Sales Supervisor → Team Leader, in one tree — this is the master data
          area, so every reporting line, Visible pages override, and Team Leader roster lives here instead of across
          separate pages.
        </p>
      </div>

      <details id="add-team-leader" className="scroll-mt-28 rounded-xl border border-primary-blue/30 bg-accent-blue-soft/30" open={openNewTeamLeader || teamLeaders.length === 0}>
        <summary className="cursor-pointer list-none px-4 py-3 text-sm font-semibold text-primary-blue">+ Add a Team Leader or key-accounts rep to the roster</summary>
        <form action={createTeamLeaderAction} className="grid grid-cols-1 gap-3 border-t border-border/60 px-4 py-4 sm:grid-cols-2 xl:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Name *</label>
            <input name="name" required placeholder="Christine" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Type</label>
            <EntryKindSelect defaultValue="TEAM_LEADER" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Email</label>
            <input name="email" type="email" placeholder="name@pinefrost.co.ke" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Reports to</label>
            <ReportsToSelect supervisors={supervisorOptions} hods={context.hods} defaultValue="" className={inputClass} />
          </div>
          <ProfileFields employeeCode={null} loginUserId={null} inputClass={inputClass} />
          <div className="flex flex-col justify-end gap-1.5 text-[13px] text-foreground">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" name="assignOwnSales" /> Put their own sales on this entry (represents themselves)
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" name="makeTeamLeaderLogin" /> Give this login the Team Leader view (sets its role to Team Leader)
            </label>
          </div>
          <div className="flex items-end">
            <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white">
              Add Team Leader
            </button>
          </div>
          <p className="text-[12px] text-muted sm:col-span-2 xl:col-span-3">
            Choose a Head of Sales under &quot;Reports to&quot; for an entry with no Sales Supervisor (a direct assignment). A key-accounts rep who
            represents themselves (e.g. Clarrine) is an entry of type &quot;Key accounts rep&quot; with their own Employee Roster profile and &quot;Put their own
            sales on this entry&quot; ticked: their Supervisor then sees their reports. The login is the dashboard account that sees the entry&apos;s own
            view. Other reps are assigned below, under Assign a rep to a Team Leader × Principal.
          </p>
        </form>
      </details>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <form action={createSupervisorAction} className="flex flex-wrap items-end gap-2 rounded-xl border border-border/60 p-3">
          <div className="flex flex-col gap-1">
            <label className={labelClass}>New Sales Supervisor</label>
            <input name="name" required placeholder="Lucy Githinji" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Email</label>
            <input name="email" type="email" placeholder="optional" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Reports to</label>
            <select name="reportsTo" defaultValue="" className={inputClass}>
              <option value="">— no one yet —</option>
              {managers.length > 0 ? (
                <optgroup label="Manager">
                  {managers.map((m) => (
                    <option key={m.id} value={`manager:${m.id}`}>
                      {m.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {hods.length > 0 ? (
                <optgroup label="Head of Sales (direct, no Manager)">
                  {hods.map((h) => (
                    <option key={h.id} value={`hod:${h.id}`}>
                      {h.name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </div>
          <button type="submit" className="rounded-full bg-background-elevated px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
            + Supervisor
          </button>
        </form>
        <form action={createManagerAction} className="flex flex-wrap items-end gap-2 rounded-xl border border-border/60 p-3">
          <div className="flex flex-col gap-1">
            <label className={labelClass}>New Manager</label>
            <input name="name" required placeholder="Angela Sitati" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Reports to (Head of Sales)</label>
            <select name="hodId" defaultValue="" className={inputClass}>
              <option value="">— no one yet —</option>
              {hods.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="rounded-full bg-background-elevated px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
            + Manager
          </button>
        </form>
        <form action={createHodAction} className="flex flex-wrap items-end gap-2 rounded-xl border border-border/60 p-3">
          <div className="flex flex-col gap-1">
            <label className={labelClass}>New Head of Sales</label>
            <input name="name" required placeholder="Head of Sales name" className={inputClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label className={labelClass}>Reports to (Director)</label>
            <select name="directorId" defaultValue="" className={inputClass}>
              <option value="">— no one yet —</option>
              {directors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="rounded-full bg-background-elevated px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
            + Head of Sales
          </button>
        </form>
        <form action={createDirectorAction} className="flex flex-wrap items-end gap-2 rounded-xl border border-border/60 p-3">
          <div className="flex flex-col gap-1">
            <label className={labelClass}>New Director</label>
            <input name="name" required placeholder="Director name" className={inputClass} />
          </div>
          <button type="submit" className="rounded-full bg-background-elevated px-4 py-2 text-xs font-semibold text-primary-blue hover:bg-accent-blue-soft">
            + Director
          </button>
        </form>
      </div>

      <div className="flex flex-col gap-3">
        {hierarchy.directors.map((director) => (
          <DirectorNodeView
            key={director.id}
            director={director}
            directors={directors}
            hods={hods}
            teamLeaderRowsFor={teamLeaderRowsFor}
            supervisorOptions={supervisorOptions}
            allTeamLeaders={allTeamLeaderOptions}
            renamingTeamLeaderId={renamingTeamLeaderId}
            expandTeamLeaderId={expandTeamLeaderId}
            renamingHodId={renamingHodId}
            renamingDirectorId={renamingDirectorId}
            renamingSupervisorId={renamingSupervisorId}
            inputClass={inputClass}
          />
        ))}

        {hierarchy.unassignedHods.length > 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4">
            <p className="text-[13px] font-medium text-muted-strong mb-2">Head of Sales not yet reporting to a Director</p>
            <div className="flex flex-col gap-3">
              {hierarchy.unassignedHods.map((hod) => (
                <HodNodeView
                  key={hod.id}
                  hod={hod}
                  directors={directors}
                  hods={hods}
                  teamLeaderRowsFor={teamLeaderRowsFor}
                  supervisorOptions={supervisorOptions}
                  allTeamLeaders={allTeamLeaderOptions}
                  renamingTeamLeaderId={renamingTeamLeaderId}
                  expandTeamLeaderId={expandTeamLeaderId}
                  renamingHodId={renamingHodId}
                  renamingSupervisorId={renamingSupervisorId}
                  inputClass={inputClass}
                />
              ))}
            </div>
          </div>
        ) : null}

        {hierarchy.unassignedManagers.length > 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4">
            <p className="text-[13px] font-medium text-muted-strong mb-2">Managers not yet reporting to a Head of Sales</p>
            <div className="flex flex-col gap-3">
              {hierarchy.unassignedManagers.map((manager) => (
                <ManagerNodeView
                  key={manager.id}
                  manager={manager}
                  hods={hods}
                  teamLeaderRowsFor={teamLeaderRowsFor}
                  supervisorOptions={supervisorOptions}
                  allTeamLeaders={allTeamLeaderOptions}
                  renamingTeamLeaderId={renamingTeamLeaderId}
                  expandTeamLeaderId={expandTeamLeaderId}
                  renamingSupervisorId={renamingSupervisorId}
                  inputClass={inputClass}
                />
              ))}
            </div>
          </div>
        ) : null}

        {hierarchy.unassignedSupervisors.length > 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4">
            <p className="text-[13px] font-medium text-muted-strong mb-2">Sales Supervisors not yet reporting to a Manager or Head of Sales</p>
            <div className="flex flex-col gap-3">
              {hierarchy.unassignedSupervisors.map((supervisor) => (
                <SupervisorNodeView
                  key={supervisor.id}
                  supervisor={supervisor}
                  managers={managers}
                  hods={hods}
                  teamLeaderRowsFor={teamLeaderRowsFor}
                  supervisorOptions={supervisorOptions}
                  allTeamLeaders={allTeamLeaderOptions}
                  renamingTeamLeaderId={renamingTeamLeaderId}
                  expandTeamLeaderId={expandTeamLeaderId}
                  renamingSupervisorId={renamingSupervisorId}
                  inputClass={inputClass}
                />
              ))}
            </div>
          </div>
        ) : null}

        {hierarchy.unassignedTeamLeaders.length > 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 p-4">
            <p className="text-[13px] font-medium text-muted-strong mb-2">Team Leaders not yet reporting to a Sales Supervisor or Head of Sales</p>
            <TeamLeaderRosterPanel
              teamLeaders={teamLeaderRowsFor(hierarchy.unassignedTeamLeaders)}
              allTeamLeaders={allTeamLeaderOptions}
              supervisors={supervisorOptions}
              renamingId={renamingTeamLeaderId}
              forceOpenId={expandTeamLeaderId}
              inputClass={inputClass}
            />
          </div>
        ) : null}

        {nothingYet ? <p className="text-sm text-muted">Nothing in the organization yet — add a Team Leader or Sales Supervisor above to get started.</p> : null}
      </div>
    </div>
    </TeamLeaderEntryContext.Provider>
  );
}

function DirectorNodeView({
  director,
  hods,
  teamLeaderRowsFor,
  supervisorOptions,
  allTeamLeaders,
  renamingTeamLeaderId,
  expandTeamLeaderId,
  renamingHodId,
  renamingDirectorId,
  renamingSupervisorId,
  inputClass,
}: {
  director: TreeDirectorNode;
  directors: HierarchyDirector[];
  hods: HierarchyHod[];
  teamLeaderRowsFor: (refs: { id: string }[]) => TeamLeaderRow[];
  supervisorOptions: SupervisorOption[];
  allTeamLeaders: SupervisorOption[];
  renamingTeamLeaderId?: string;
  expandTeamLeaderId?: string;
  renamingHodId?: string;
  renamingDirectorId?: string;
  renamingSupervisorId?: string;
  inputClass: string;
}) {
  const renaming = renamingDirectorId === director.id;
  return (
    <details open className="rounded-xl bg-background-elevated">
      <summary className="cursor-pointer list-none px-4 py-3 flex items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{director.name}</span>
        <span className="text-[13px] font-normal text-muted">Director</span>
        <span className="ml-auto text-[12px] text-muted">
          {director.hods.length} Head{director.hods.length === 1 ? "" : "s"} of Sales
        </span>
      </summary>
      <div className="px-4 pb-4 pl-8 flex flex-col gap-3 border-t border-border/60 pt-3">
        {renaming ? (
          <form action={renameDirectorAction} className="flex items-center gap-2">
            <input type="hidden" name="directorId" value={director.id} />
            <input name="name" defaultValue={director.name} className={inputClass} />
            <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white">
              Save
            </button>
            <Link href="/admin/team-leaders" className="rounded-full px-4 py-2 text-xs font-medium text-muted-strong hover:bg-background-elevated">
              Cancel
            </Link>
          </form>
        ) : (
          <div className="flex items-center gap-2">
            <Link href={`/admin/team-leaders?renameDirector=${director.id}`} className="rounded-full px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Rename
            </Link>
            <form action={deleteDirectorAction} className="inline">
              <input type="hidden" name="directorId" value={director.id} />
              <button type="submit" className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                Remove
              </button>
            </form>
          </div>
        )}
        {director.hods.map((hod) => (
          <HodNodeView
            key={hod.id}
            hod={hod}
            directors={[]}
            hods={hods}
            teamLeaderRowsFor={teamLeaderRowsFor}
            supervisorOptions={supervisorOptions}
            allTeamLeaders={allTeamLeaders}
            renamingTeamLeaderId={renamingTeamLeaderId}
            expandTeamLeaderId={expandTeamLeaderId}
            renamingHodId={renamingHodId}
            renamingSupervisorId={renamingSupervisorId}
            inputClass={inputClass}
          />
        ))}
        {director.hods.length === 0 ? <p className="text-[13px] text-muted">No Head of Sales reporting to this Director yet.</p> : null}
      </div>
    </details>
  );
}

function HodNodeView({
  hod,
  directors,
  hods,
  teamLeaderRowsFor,
  supervisorOptions,
  allTeamLeaders,
  renamingTeamLeaderId,
  expandTeamLeaderId,
  renamingHodId,
  renamingSupervisorId,
  inputClass,
}: {
  hod: TreeHodNode;
  directors: HierarchyDirector[];
  hods: HierarchyHod[];
  teamLeaderRowsFor: (refs: { id: string }[]) => TeamLeaderRow[];
  supervisorOptions: SupervisorOption[];
  allTeamLeaders: SupervisorOption[];
  renamingTeamLeaderId?: string;
  expandTeamLeaderId?: string;
  renamingHodId?: string;
  renamingSupervisorId?: string;
  inputClass: string;
}) {
  const renaming = renamingHodId === hod.id;
  return (
    <details open className="rounded-xl bg-surface">
      <summary className="cursor-pointer list-none px-4 py-3 flex items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{hod.name}</span>
        <span className="text-[13px] font-normal text-muted">Head of Sales</span>
        <span className="ml-auto text-[12px] text-muted">
          {hod.managers.length} Manager{hod.managers.length === 1 ? "" : "s"}
        </span>
      </summary>
      <div className="px-4 pb-4 pl-8 flex flex-col gap-3 border-t border-border/60 pt-3">
        {renaming ? (
          <form action={renameHodAction} className="flex items-center gap-2">
            <input type="hidden" name="hodId" value={hod.id} />
            <input name="name" defaultValue={hod.name} className={inputClass} />
            <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white">
              Save
            </button>
            <Link href="/admin/team-leaders" className="rounded-full px-4 py-2 text-xs font-medium text-muted-strong hover:bg-background-elevated">
              Cancel
            </Link>
          </form>
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            {directors.length === 0 ? (
              <span className="text-[13px] text-accent-amber">No Director yet: add one with + Director above, then choose it here.</span>
            ) : (
              <form action={updateHodDirectorAction} className="flex flex-wrap items-center gap-1.5">
                <input type="hidden" name="hodId" value={hod.id} />
                <span className="text-[13px] text-muted">Reports to Director</span>
                <select name="directorId" defaultValue={hod.directorId ?? ""} className={inputClass + " py-1 text-xs"}>
                  <option value="">— none —</option>
                  {directors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
                  Save
                </button>
              </form>
            )}
            <Link href={`/admin/team-leaders?renameHod=${hod.id}`} className="rounded-full px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Rename
            </Link>
            <form action={deleteHodAction} className="inline">
              <input type="hidden" name="hodId" value={hod.id} />
              <button type="submit" className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                Remove
              </button>
            </form>
          </div>
        )}
        {hod.managers.map((manager) => (
          <ManagerNodeView
            key={manager.id}
            manager={manager}
            hods={hods}
            teamLeaderRowsFor={teamLeaderRowsFor}
            supervisorOptions={supervisorOptions}
            allTeamLeaders={allTeamLeaders}
            renamingTeamLeaderId={renamingTeamLeaderId}
            expandTeamLeaderId={expandTeamLeaderId}
            renamingSupervisorId={renamingSupervisorId}
            inputClass={inputClass}
          />
        ))}
        {hod.managers.length === 0 && hod.directSupervisors.length === 0 && hod.directTeamLeaders.length === 0 ? (
          <p className="text-[13px] text-muted">No Manager, Sales Supervisor or Team Leader reporting to this Head of Sales yet.</p>
        ) : null}
        {hod.directTeamLeaders.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="text-[12px] font-medium text-muted-strong">Team Leaders reporting directly (no Sales Supervisor)</p>
            <TeamLeaderRosterPanel
              teamLeaders={teamLeaderRowsFor(hod.directTeamLeaders)}
              allTeamLeaders={allTeamLeaders}
              supervisors={supervisorOptions}
              renamingId={renamingTeamLeaderId}
              forceOpenId={expandTeamLeaderId}
              inputClass={inputClass}
            />
          </div>
        ) : null}
        {hod.directSupervisors.length > 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-[12px] font-medium text-muted-strong">Reporting directly (no Manager)</p>
            {hod.directSupervisors.map((supervisor) => (
              <SupervisorNodeView
                key={supervisor.id}
                supervisor={supervisor}
                managers={[]}
                hods={hods}
                teamLeaderRowsFor={teamLeaderRowsFor}
                supervisorOptions={supervisorOptions}
                allTeamLeaders={allTeamLeaders}
                renamingTeamLeaderId={renamingTeamLeaderId}
                expandTeamLeaderId={expandTeamLeaderId}
                renamingSupervisorId={renamingSupervisorId}
                inputClass={inputClass}
              />
            ))}
          </div>
        ) : null}
      </div>
    </details>
  );
}

function ManagerNodeView({
  manager,
  hods,
  teamLeaderRowsFor,
  supervisorOptions,
  allTeamLeaders,
  renamingTeamLeaderId,
  expandTeamLeaderId,
  renamingSupervisorId,
  inputClass,
}: {
  manager: TreeManagerNode;
  hods: HierarchyHod[];
  teamLeaderRowsFor: (refs: { id: string }[]) => TeamLeaderRow[];
  supervisorOptions: SupervisorOption[];
  allTeamLeaders: SupervisorOption[];
  renamingTeamLeaderId?: string;
  expandTeamLeaderId?: string;
  renamingSupervisorId?: string;
  inputClass: string;
}) {
  return (
    <details open className="rounded-xl bg-background-elevated">
      <summary className="cursor-pointer list-none px-4 py-3 flex items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{manager.name}</span>
        <span className="text-[13px] font-normal text-muted">Manager</span>
        <span className="ml-auto text-[12px] text-muted">
          {manager.supervisors.length} Supervisor{manager.supervisors.length === 1 ? "" : "s"}
        </span>
      </summary>
      <div className="px-4 pb-4 pl-8 flex flex-col gap-3 border-t border-border/60 pt-3">
        <p className="text-[12px] text-muted">Managers are sourced from the Roster CSV upload, not created here.</p>
        {hods.length > 0 ? (
          <form action={updateManagerHodAction} className="flex flex-wrap items-center gap-1.5">
            <input type="hidden" name="managerId" value={manager.id} />
            <span className="text-[13px] text-muted">Reports to</span>
            <select name="hodId" defaultValue={manager.hodId ?? ""} className={inputClass + " py-1 text-xs"}>
              <option value="">— none —</option>
              {hods.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
            <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Save
            </button>
          </form>
        ) : null}
        {manager.supervisors.map((supervisor) => (
          <SupervisorNodeView
            key={supervisor.id}
            supervisor={supervisor}
            managers={[]}
            hods={hods}
            teamLeaderRowsFor={teamLeaderRowsFor}
            supervisorOptions={supervisorOptions}
            allTeamLeaders={allTeamLeaders}
            renamingTeamLeaderId={renamingTeamLeaderId}
            expandTeamLeaderId={expandTeamLeaderId}
            renamingSupervisorId={renamingSupervisorId}
            inputClass={inputClass}
          />
        ))}
        {manager.supervisors.length === 0 ? <p className="text-[13px] text-muted">No Sales Supervisor reporting to this Manager yet.</p> : null}
      </div>
    </details>
  );
}

function SupervisorNodeView({
  supervisor,
  managers,
  hods,
  teamLeaderRowsFor,
  supervisorOptions,
  allTeamLeaders,
  renamingTeamLeaderId,
  expandTeamLeaderId,
  renamingSupervisorId,
  inputClass,
}: {
  supervisor: TreeSupervisorNode;
  managers: HierarchyManager[];
  hods: HierarchyHod[];
  teamLeaderRowsFor: (refs: { id: string }[]) => TeamLeaderRow[];
  supervisorOptions: SupervisorOption[];
  allTeamLeaders: SupervisorOption[];
  renamingTeamLeaderId?: string;
  expandTeamLeaderId?: string;
  renamingSupervisorId?: string;
  inputClass: string;
}) {
  const renaming = renamingSupervisorId === supervisor.id;
  return (
    <details open className="rounded-xl bg-surface">
      <summary className="cursor-pointer list-none px-4 py-3 flex items-center gap-2">
        <span className="text-sm font-semibold text-foreground">{supervisor.name}</span>
        <span className="text-[13px] font-normal text-muted">Sales Supervisor</span>
        <span className="ml-auto text-[12px] text-muted">
          {supervisor.teamLeaders.length} Team Leader{supervisor.teamLeaders.length === 1 ? "" : "s"}
        </span>
      </summary>
      <div className="px-4 pb-4 pl-8 flex flex-col gap-3 border-t border-border/60 pt-3">
        {renaming ? (
          <form action={renameSupervisorAction} className="flex items-center gap-2">
            <input type="hidden" name="supervisorId" value={supervisor.id} />
            <input name="name" defaultValue={supervisor.name} className={inputClass} />
            <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-4 py-2 text-xs font-semibold text-white">
              Save
            </button>
            <Link href="/admin/team-leaders" className="rounded-full px-4 py-2 text-xs font-medium text-muted-strong hover:bg-background-elevated">
              Cancel
            </Link>
          </form>
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            {managers.length > 0 ? (
              <form action={updateSupervisorManagerAction} className="flex flex-wrap items-center gap-1.5">
                <input type="hidden" name="supervisorId" value={supervisor.id} />
                <span className="text-[13px] text-muted">Reports to</span>
                <select name="managerId" defaultValue={supervisor.managerId ?? ""} className={inputClass + " py-1 text-xs"}>
                  <option value="">— none —</option>
                  {managers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
                  Save
                </button>
              </form>
            ) : null}
            {hods.length > 0 ? (
              <form action={updateSupervisorDirectHodAction} className="flex flex-wrap items-center gap-1.5">
                <input type="hidden" name="supervisorId" value={supervisor.id} />
                <span className="text-[13px] text-muted">Or reports directly to</span>
                <select name="directHodId" defaultValue={supervisor.directHodId ?? ""} className={inputClass + " py-1 text-xs"}>
                  <option value="">— none —</option>
                  {hods.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
                  Save
                </button>
              </form>
            ) : null}
            <Link href={`/admin/team-leaders?renameSupervisor=${supervisor.id}`} className="rounded-full px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Rename
            </Link>
            <form action={deleteSupervisorAction} className="inline">
              <input type="hidden" name="supervisorId" value={supervisor.id} />
              <button type="submit" className="rounded-full px-3 py-1.5 text-xs font-medium text-accent-red hover:bg-accent-red-soft">
                Remove
              </button>
            </form>
          </div>
        )}
        {supervisorOptions.filter((s) => s.id !== supervisor.id).length > 0 ? (
          <details>
            <summary className="cursor-pointer text-[12px] font-medium text-primary-blue">Retiring? Transfer everything to a replacement</summary>
            <form action={retireAndReplaceSupervisorAction} className="mt-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="fromSupervisorId" value={supervisor.id} />
              <div className="flex flex-col gap-1">
                <label className="text-[13px] font-medium text-muted-strong">Move every Team Leader and rep-level reporting line to</label>
                <select name="toSupervisorId" required defaultValue="" className={inputClass + " py-1 text-xs"}>
                  <option value="" disabled>
                    Choose replacement Supervisor
                  </option>
                  {supervisorOptions
                    .filter((s) => s.id !== supervisor.id)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label ?? s.name}
                      </option>
                    ))}
                </select>
              </div>
              <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-accent-amber hover:bg-accent-amber-soft">
                Transfer everything
              </button>
            </form>
          </details>
        ) : null}
        <details>
          <summary className="cursor-pointer text-[12px] font-medium text-primary-blue">
            Visible pages override {supervisor.visiblePages.length > 0 ? `(${supervisor.visiblePages.length} set)` : "(none — uses own account permissions)"}
          </summary>
          <form action={updateSupervisorVisiblePagesAction} className="mt-2 flex flex-col gap-2">
            <input type="hidden" name="supervisorId" value={supervisor.id} />
            <p className="text-[12px] text-muted">Leave everything unchecked to use this person&apos;s own account permissions.</p>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
              {ALL_PAGE_KEYS.map((key) => (
                <label key={key} className="flex items-center gap-1.5 text-[13px] text-foreground">
                  <input type="checkbox" name="pages" value={key} defaultChecked={supervisor.visiblePages.includes(key)} />
                  {PAGE_LABELS[key]}
                </label>
              ))}
            </div>
            <button type="submit" className="self-start rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
              Save visible pages
            </button>
          </form>
        </details>
        <form action={updateSupervisorCanEditTargetsAction} className="flex items-center gap-2">
          <input type="hidden" name="supervisorId" value={supervisor.id} />
          <label className="flex items-center gap-1.5 text-[13px] text-foreground">
            <input type="checkbox" name="canEditTargets" defaultChecked={supervisor.canEditTargets} />
            Can edit Monthly Targets
          </label>
          <button type="submit" className="rounded-full bg-background px-4 py-2 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
            Save
          </button>
        </form>
        <form action={updateSupervisorEmailAction} className="flex flex-wrap items-center gap-1.5">
          <input type="hidden" name="supervisorId" value={supervisor.id} />
          <span className="text-[13px] text-muted">Email</span>
          <input
            type="email"
            name="email"
            defaultValue={supervisor.email ?? ""}
            placeholder="— none —"
            className={inputClass + " py-1 text-xs"}
          />
          <button type="submit" className="rounded-full bg-background px-3 py-1.5 text-xs font-medium text-primary-blue hover:bg-accent-blue-soft">
            Save
          </button>
        </form>
        <p className="text-[12px] text-muted">
          Matched against registered logins on <Link href="/admin/users" className="text-primary-blue hover:underline">Manage Users</Link> to suggest and label the right link.
        </p>
        <TeamLeaderRosterPanel
          teamLeaders={teamLeaderRowsFor(supervisor.teamLeaders)}
          allTeamLeaders={allTeamLeaders}
          supervisors={supervisorOptions}
          renamingId={renamingTeamLeaderId}
          forceOpenId={expandTeamLeaderId}
          inputClass={inputClass}
        />
      </div>
    </details>
  );
}
