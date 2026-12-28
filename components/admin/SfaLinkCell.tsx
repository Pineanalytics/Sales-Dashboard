"use client";

import { useState } from "react";
import { RepLinkCell, type RepLinkCellInfo } from "./RepLinkCell";

const SYSTEMS = [
  { source: "PINE", label: "Pine" },
  { source: "DATAEDGE", label: "DataEdge" },
  { source: "LEVERAGE", label: "Leverage" },
  { source: "EABL_DMS", label: "EABL DMS" },
] as const;

type Source = (typeof SYSTEMS)[number]["source"];

/** The roster's SFA rep column. A rep can sell through any of the sales force systems, so it lists every system the rep is linked in (or
 *  has an exact name match in), and offers the others to search. Only admins link the systems other than Pine. */
export function SfaLinkCell({ employeeCode, cells, isAdmin }: { employeeCode: string; cells: Record<Source, RepLinkCellInfo>; isAdmin: boolean }) {
  const [added, setAdded] = useState<Source[]>([]);
  const found = SYSTEMS.filter(({ source }) => cells[source].state !== "not-linked" || added.includes(source));
  // A rep found nowhere still needs one row to show the name and search Pine from.
  const shown = found.length > 0 ? found : SYSTEMS.slice(0, 1);
  const others = SYSTEMS.filter((system) => !shown.includes(system) && (isAdmin || system.source === "PINE"));
  return (
    <div className="flex flex-col gap-2">
      {shown.map(({ source, label }) => (
        <div key={source}>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</p>
          <RepLinkCell employeeCode={employeeCode} source={source} initial={cells[source]} canEdit={isAdmin || source === "PINE"} />
        </div>
      ))}
      {others.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted">
          <span>Add</span>
          {others.map(({ source, label }) => (
            <button key={source} type="button" onClick={() => setAdded((current) => [...current, source])} className="rounded-full border border-border px-2 py-0.5 font-semibold text-secondary-blue hover:bg-accent-blue-soft">
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
