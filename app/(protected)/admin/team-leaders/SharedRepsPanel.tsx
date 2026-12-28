"use client";

import { useState } from "react";
import { TeamLeaderOptions } from "@/components/admin/TeamLeaderOptions";

export interface SharedRepCandidate {
  employeeCode: string;
  name: string;
  /** The Team Leader named on their roster row. */
  homeTeamLeader: string;
  /** Every Team Leader they are on: the roster one, plus any holding an active assignment of theirs. */
  teamLeaderIds: string[];
  principals: string[];
}

export interface SharedRepLink {
  employeeCode: string;
  firstTeamLeaderId: string;
  secondTeamLeaderId: string;
}

interface Props {
  teamLeaders: { id: string; name: string; kind: string }[];
  reps: SharedRepCandidate[];
  links: SharedRepLink[];
  saveAction: (formData: FormData) => Promise<void>;
  inputClass: string;
  labelClass: string;
}

const textButton = "rounded-full px-3 py-1.5 text-xs font-medium text-primary-blue transition-colors duration-300 hover:bg-background-elevated";

/** Pick two Team Leaders, then tick the reps both of them should see. */
export function SharedRepsPanel({ teamLeaders, reps, links, saveAction, inputClass, labelClass }: Props) {
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");

  const nameOf = (id: string) => teamLeaders.find((tl) => tl.id === id)?.name ?? "—";
  const isPair = (link: SharedRepLink, a: string, b: string) =>
    (link.firstTeamLeaderId === a && link.secondTeamLeaderId === b) || (link.firstTeamLeaderId === b && link.secondTeamLeaderId === a);
  const linkedCodes = (a: string, b: string) => new Set(links.filter((link) => isPair(link, a, b)).map((link) => link.employeeCode));

  function choose(a: string, b: string) {
    setFirst(a);
    setSecond(b);
    setTicked(linkedCodes(a, b));
    setSearch("");
  }

  const ready = Boolean(first && second && first !== second);
  const saved = ready ? linkedCodes(first, second) : new Set<string>();
  const onBoth = (rep: SharedRepCandidate) => rep.teamLeaderIds.includes(first) && rep.teamLeaderIds.includes(second);
  const candidates = ready
    ? reps
        .filter((rep) => rep.teamLeaderIds.includes(first) || rep.teamLeaderIds.includes(second) || saved.has(rep.employeeCode))
        .sort((a, b) => Number(saved.has(b.employeeCode)) - Number(saved.has(a.employeeCode)) || Number(onBoth(b)) - Number(onBoth(a)) || a.name.localeCompare(b.name))
    : [];
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = candidates.filter((rep) => {
    const text = `${rep.name} ${rep.employeeCode} ${rep.homeTeamLeader} ${rep.principals.join(" ")}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });

  const pairs = Array.from(new Set(links.map((link) => `${link.firstTeamLeaderId}|${link.secondTeamLeaderId}`))).map((key) => {
    const [a, b] = key.split("|");
    const names = links.filter((link) => isPair(link, a, b)).map((link) => reps.find((rep) => rep.employeeCode === link.employeeCode)?.name ?? link.employeeCode);
    return { key, a, b, names: names.sort((x, y) => x.localeCompare(y)) };
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <label className={labelClass}>Team Leader</label>
          <select value={first} onChange={(event) => choose(event.target.value, second)} className={inputClass}>
            <option value="">Select</option>
            <TeamLeaderOptions teamLeaders={teamLeaders} />
          </select>
        </div>
        <div className="flex flex-col gap-2">
          <label className={labelClass}>Shares reps with</label>
          <select value={second} onChange={(event) => choose(first, event.target.value)} className={inputClass}>
            <option value="">Select</option>
            <TeamLeaderOptions teamLeaders={teamLeaders.filter((tl) => tl.id !== first)} />
          </select>
        </div>
      </div>

      {ready ? (
        <form action={saveAction} className="flex flex-col gap-3">
          <input type="hidden" name="firstTeamLeaderId" value={first} />
          <input type="hidden" name="secondTeamLeaderId" value={second} />
          {Array.from(ticked, (code) => (
            <input key={code} type="hidden" name="employeeCode" value={code} />
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, code, team or principal" className={`${inputClass} min-w-[240px] flex-1`} />
            <button type="button" className={textButton} onClick={() => setTicked(new Set([...ticked, ...candidates.filter(onBoth).map((rep) => rep.employeeCode)]))}>
              Tick the reps already on both
            </button>
            <button type="button" className={textButton} onClick={() => setTicked(new Set())}>
              Clear
            </button>
          </div>
          <ul className="max-h-80 overflow-y-auto rounded-xl bg-background-elevated px-2 py-1">
            {shown.map((rep) => (
              <li key={rep.employeeCode}>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2 hover:bg-surface">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={ticked.has(rep.employeeCode)}
                    onChange={() => {
                      const next = new Set(ticked);
                      if (!next.delete(rep.employeeCode)) next.add(rep.employeeCode);
                      setTicked(next);
                    }}
                  />
                  <span className="text-sm text-foreground">
                    {rep.name} <span className="text-muted">({rep.employeeCode})</span>
                    <span className="block text-[13px] text-muted">
                      {rep.homeTeamLeader ? `${rep.homeTeamLeader}'s team` : "No team leader"}
                      {onBoth(rep) ? " · already on both" : ""}
                      {rep.principals.length > 0 ? ` · ${rep.principals.join(", ")}` : ""}
                    </span>
                  </span>
                </label>
              </li>
            ))}
            {shown.length === 0 ? <li className="px-2 py-3 text-sm text-muted">No reps to show.</li> : null}
          </ul>
          <div>
            <button type="submit" className="rounded-full bg-gradient-to-r from-primary-blue to-secondary-blue px-5 py-2.5 text-sm font-semibold text-white transition-all duration-300 hover:shadow-cyan-glow">
              Save shared reps ({ticked.size})
            </button>
          </div>
        </form>
      ) : null}

      <div className="flex flex-col gap-2">
        {pairs.map((pair) => (
          <div key={pair.key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-background-elevated px-4 py-2.5">
            <span className="text-sm font-medium text-foreground">
              {nameOf(pair.a)} and {nameOf(pair.b)}
              <span className="block text-[13px] font-normal text-muted">{pair.names.join(", ")}</span>
            </span>
            <button type="button" className={textButton} onClick={() => choose(pair.a, pair.b)}>
              Change
            </button>
          </div>
        ))}
        {pairs.length === 0 ? <p className="text-sm text-muted">No shared reps yet. Every rep is with their own Team Leader only.</p> : null}
      </div>
    </div>
  );
}
