// What a principal filter keeps. A principal is a brand in a place ("Bidco-Nyeri"), and the reps who sell it belong to that place, so picking
// "Bidco-Nyeri" must never bring in Bidco-Nairobi. Every filter and every session restriction reads the choice through here. Pure.

import { mainPrincipalOf } from "./mainPrincipal";
import { normalizePrincipalKey } from "./normalize";

const fullKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const hasLocation = (name: string) => mainPrincipalOf(name) !== name.trim();

/**
 * Returns the test for one selection. A selected name with a location ("Bidco-Nyeri") keeps that location only. A selected name without one
 * ("Bidco", or a brand key such as "bidco") keeps every location of the brand. A row that has no location of its own (profit and loss is
 * booked by brand) is kept when any location of its brand is selected, since it cannot be split.
 */
export function principalMatcher(selected: Iterable<string>): (principal: string | null | undefined) => boolean {
  const exact = new Set<string>();
  const locatedBrands = new Set<string>();
  const wholeBrands = new Set<string>();
  for (const value of selected) {
    if (!value.trim()) continue;
    if (hasLocation(value)) {
      exact.add(fullKey(value));
      locatedBrands.add(normalizePrincipalKey(value));
    } else {
      wholeBrands.add(normalizePrincipalKey(value));
    }
  }
  return (principal) => {
    if (!principal?.trim()) return false;
    const brand = normalizePrincipalKey(principal);
    if (wholeBrands.has(brand)) return true;
    return hasLocation(principal) ? exact.has(fullKey(principal)) : locatedBrands.has(brand);
  };
}
