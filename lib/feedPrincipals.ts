// Principal limits on the data feeds (/api/feeds): a feed key can be restricted to some principal brands (DataFeedKey.principals, set when
// an admin creates the key), and a workbook's script can narrow further with its Principals step (?principals=). Matching is by brand
// key (normalizePrincipalKey: "Mars-Nairobi", "MARS" and "Mars" are all "mars"), because the feeds spell principals differently: cost
// centres in the sales feeds, SAP's customer Property in the debt feed, "Unilever-Nairobi" for Leverage. Pure.
import { normalizePrincipalKey } from "@/lib/normalize";

export interface PrincipalBrandOption {
  key: string;
  label: string;
}

/** One option per brand, from the dashboard's principal names ("Mars-Nairobi", "Mars-Mombasa" -> Mars). */
export function principalBrandOptions(principals: string[]): PrincipalBrandOption[] {
  const byKey = new Map<string, string>();
  for (const principal of principals) {
    const label = principal.split("-")[0].trim();
    const key = normalizePrincipalKey(principal);
    if (key && !byKey.has(key)) byKey.set(key, label);
  }
  return [...byKey].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Brand keys from a request (?principals=Mars|EABL, commas also accepted) or a stored list, deduplicated. */
export function principalKeys(values: string[] | string | null | undefined): string[] {
  const list = typeof values === "string" ? values.split(/[|,]/) : (values ?? []);
  return [...new Set(list.map((v) => normalizePrincipalKey(v)).filter(Boolean))];
}

/** The brands a request may see: null = no limit. A restricted key caps what the script asks for; asking for nothing the key allows
 *  gives an empty set (no rows), never more than the key. */
export function allowedPrincipalKeys(keyPrincipals: string[], requested: string[]): Set<string> | null {
  const limit = principalKeys(keyPrincipals);
  const asked = principalKeys(requested);
  if (limit.length === 0) return asked.length > 0 ? new Set(asked) : null;
  if (asked.length === 0) return new Set(limit);
  return new Set(asked.filter((key) => limit.includes(key)));
}

/** Whether a row whose principal(s) are given may be served. A row with several principals (an outlet buying several) is served when
 *  any of them is allowed. */
export function principalAllowed(allowed: Set<string> | null, ...principals: (string | null | undefined)[]): boolean {
  if (!allowed) return true;
  return principals.some((p) => !!p && p.split(/,\s*/).some((one) => allowed.has(normalizePrincipalKey(one))));
}
