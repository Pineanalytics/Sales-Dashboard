"use client";

import { useMemo } from "react";
import { MultiSelectFilter } from "@/components/ui/MultiSelectFilter";
import { applyMainPrincipalChange, groupByMainPrincipal, selectedMainPrincipals } from "@/lib/mainPrincipal";

/** The brand filter that sits beside a principal filter: picking "EABL" selects every EABL principal at once (EABL-Nyeri and EABL-Nyahururu),
 *  and unticking it takes them all off again. A brand shows as ticked while every one of its principals is selected. */
export function MainPrincipalFilter({
  principals,
  selected,
  onChange,
  className = "",
}: {
  /** Every principal on offer. */
  principals: string[];
  /** The principals now selected. */
  selected: string[];
  /** Called with the principals the chosen brands stand for. */
  onChange: (principals: string[]) => void;
  className?: string;
}) {
  const groups = useMemo(() => groupByMainPrincipal(principals), [principals]);
  const value = useMemo(() => selectedMainPrincipals(groups, selected), [groups, selected]);
  const options = useMemo(
    () => groups.map((group) => ({ value: group.main, label: group.principals.length > 1 ? `${group.main} (${group.principals.length} locations)` : group.main })),
    [groups]
  );
  // A selection that is not a whole number of brands (one location of EABL) leaves the brand filter blank rather than claiming a brand.
  return (
    <MultiSelectFilter
      label="Main principal"
      options={options}
      value={value}
      onChange={(mains) => onChange(applyMainPrincipalChange(groups, selected, value, mains))}
      allLabel="All brands"
      className={className}
    />
  );
}
