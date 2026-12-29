// Who is who across SAP, the field systems, the roster and the targets workbook, and which principal a row belongs to. Pure.
import { mainPrincipalOf } from "@/lib/mainPrincipal";
import { normalizePrincipalKey } from "@/lib/normalize";
import { DEFAULT_PRINCIPAL_RULES } from "@/lib/principalRules";
import type { FieldSystem } from "./types";

export const nameKey = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, " ");

/** A field rep's key within their system. EABL's names start with the rep's code ("PFL031-ISAAC NJOROGE"), which is steadier than the name. */
export function repKey(system: FieldSystem, name: string): string {
  const code = system === "EABL" ? /^pfl0*(\d+)/i.exec(name.trim()) : null;
  return `${system}|${code ? `pfl${code[1]}` : nameKey(name)}`;
}

/** The SAP salesperson that is an office account and not a person. */
export const OFFICE_ACCOUNT = /^admin\b/i;

export interface RosterEntry {
  employeeCode: string;
  pineName: string;
  sapName: string;
  absolutePrincipal: string;
  salesRole: string;
  workGroup: string | null;
  region: string | null;
  teamLeader: string | null;
  active: boolean;
}

/** A roster row with a real user id is the person's own; one whose code is a name was made from a SAP name alone. */
const isUserId = (code: string) => /^(\d+|pfl\d+)$/i.test(code.trim());
const rank = (e: RosterEntry) => (e.active ? 2 : 0) + (isUserId(e.employeeCode) ? 1 : 0);

export interface Roster {
  byCode: Map<string, RosterEntry>;
  byPineName: Map<string, RosterEntry>;
  bySapName: Map<string, RosterEntry[]>;
}

export function buildRoster(entries: RosterEntry[]): Roster {
  const best = [...entries].sort((a, b) => rank(b) - rank(a));
  const byCode = new Map<string, RosterEntry>();
  const byPineName = new Map<string, RosterEntry>();
  const bySapName = new Map<string, RosterEntry[]>();
  for (const entry of best) {
    const code = /^pfl0*(\d+)$/i.exec(entry.employeeCode.trim());
    const codeKey = code ? `pfl${code[1]}` : entry.employeeCode.trim().toLowerCase();
    if (!byCode.has(codeKey)) byCode.set(codeKey, entry);
    if (entry.pineName.trim() && !byPineName.has(nameKey(entry.pineName))) byPineName.set(nameKey(entry.pineName), entry);
    if (entry.sapName.trim()) bySapName.set(nameKey(entry.sapName), [...(bySapName.get(nameKey(entry.sapName)) ?? []), entry]);
  }
  return { byCode, byPineName, bySapName };
}

export function rosterRep(roster: Roster, system: FieldSystem, name: string): RosterEntry | null {
  const code = system === "EABL" ? /^pfl0*(\d+)/i.exec(name.trim()) : null;
  return (code ? roster.byCode.get(`pfl${code[1]}`) : undefined) ?? roster.byPineName.get(nameKey(name)) ?? roster.bySapName.get(nameKey(name))?.[0] ?? null;
}

/** The name a SAP salesperson's sales go under. A van rep's few invoices under their own name ("Tonny Juma") belong with their van
 *  ("Van Ostrich"), where the roster and the target put them. */
export function salesRepOf(roster: Roster, sapName: string): string {
  const own = sapName.trim().replace(/\s+/g, " ");
  if ((roster.bySapName.get(nameKey(own)) ?? []).some((e) => isUserId(e.employeeCode))) return own;
  const person = roster.byPineName.get(nameKey(own));
  if (!person || !isUserId(person.employeeCode) || !person.sapName.trim() || OFFICE_ACCOUNT.test(person.sapName.trim())) return own;
  return person.sapName.trim().replace(/\s+/g, " ");
}

/** Names the targets workbook uses for a brand the dashboard knows by another: Afripop is Bidco's. */
const BRAND_ALIASES: Record<string, string> = { afripop: "Bidco" };
const BRANDS = new Map(DEFAULT_PRINCIPAL_RULES.map((rule) => [normalizePrincipalKey(rule.principal), rule.principal]));

/** "Afripop-Nyeri" -> "Bidco-Nyeri", "Ukl-Intl.-Nairobi" -> "Ukl-Intl-Nairobi", "Suntory" -> "Suntory-Nairobi". */
export function canonicalPrincipal(name: string): string {
  const main = mainPrincipalOf(name);
  const location = name.trim().slice(main.length).replace(/^\s*-\s*/, "").trim() || "Nairobi";
  const key = normalizePrincipalKey(main);
  return `${BRAND_ALIASES[key] ?? BRANDS.get(key) ?? main}-${location[0].toUpperCase()}${location.slice(1)}`;
}

/** The location part of a principal, or null when it has none. */
export function locationOf(principal: string): string | null {
  const main = mainPrincipalOf(principal);
  return principal.trim().slice(main.length).replace(/^\s*-\s*/, "").trim() || null;
}
