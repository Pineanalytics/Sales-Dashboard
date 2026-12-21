// A principal is a brand in a place ("EABL-Nyeri", "EABL-Nyahururu"); its main principal is the brand alone ("EABL"). Principal filters offer both:
// pick the brand to select every one of its locations at once. Pure, so the filters and the tests share it.

/** The locations a principal name can end in. A name ending in anything else is its own main principal. */
const LOCATIONS = ["Nairobi", "Nyeri", "Nyahururu", "Machakos", "General"];
const LOCATION_SUFFIX = new RegExp(`\\s*-\\s*(?:${LOCATIONS.join("|")})\\s*$`, "i");

/** "EABL-Nyeri" -> "EABL"; "Ukl-Intl-Nairobi" -> "Ukl-Intl"; "Mars" -> "Mars". */
export function mainPrincipalOf(principal: string): string {
  const main = principal.replace(LOCATION_SUFFIX, "").trim();
  return main || principal.trim();
}

export interface MainPrincipalGroup {
  /** The brand as the first of its principals spells it. */
  main: string;
  principals: string[];
}

/** The brands behind a list of principals, each with its principals, brands in alphabetical order. Spelling and case differences ("Eabl-Nyeri"
 *  and "EABL-Nyeri") fall into one brand. */
export function groupByMainPrincipal(principals: string[]): MainPrincipalGroup[] {
  const groups = new Map<string, MainPrincipalGroup>();
  for (const principal of principals) {
    const main = mainPrincipalOf(principal);
    const key = main.toLowerCase();
    const group = groups.get(key) ?? { main, principals: [] };
    if (!group.principals.includes(principal)) group.principals.push(principal);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.main.localeCompare(b.main));
}

/** The brands whose every principal is in the selection: what the brand filter shows as ticked. */
export function selectedMainPrincipals(groups: MainPrincipalGroup[], selected: string[]): string[] {
  const chosen = new Set(selected.map((value) => value.toLowerCase()));
  return groups.filter((group) => group.principals.every((principal) => chosen.has(principal.toLowerCase()))).map((group) => group.main);
}

/** The principals of the chosen brands, in the order of the groups. */
export function principalsOfMainPrincipals(groups: MainPrincipalGroup[], mains: string[]): string[] {
  const wanted = new Set(mains.map((value) => value.toLowerCase()));
  return groups.filter((group) => wanted.has(group.main.toLowerCase())).flatMap((group) => group.principals);
}

/** The principal selection after the brand filter changes from `previous` to `next` brands: the principals of brands ticked are added, those of brands
 *  unticked are removed, and principals picked one by one in the principal filter are left alone. */
export function applyMainPrincipalChange(groups: MainPrincipalGroup[], selected: string[], previous: string[], next: string[]): string[] {
  const prev = new Set(previous.map((value) => value.toLowerCase()));
  const now = new Set(next.map((value) => value.toLowerCase()));
  const removed = new Set(principalsOfMainPrincipals(groups, previous.filter((main) => !now.has(main.toLowerCase()))).map((value) => value.toLowerCase()));
  const added = principalsOfMainPrincipals(groups, next.filter((main) => !prev.has(main.toLowerCase())));
  const result = selected.filter((principal) => !removed.has(principal.toLowerCase()));
  for (const principal of added) if (!result.some((value) => value.toLowerCase() === principal.toLowerCase())) result.push(principal);
  return result;
}
