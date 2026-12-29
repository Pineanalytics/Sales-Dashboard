// Reps the roster alone cannot place in the SAP vs SFA report, by user id. Pure.
//   - Pine leaves the van empty on a van sale, and one roster row cannot say that a rep changed over part-way through the year.
//   - A rep who sells a distributor's stock has no SAP invoices of their own: SAP invoiced the distributor, under another rep.
import type { RosterEntry } from "./names";

interface VanLink {
  van: string;
  /** The rep's first day on the van. Null: they have only ever sold from it. Before it they keep their own SAP name. */
  from: string | null;
}

/** Suntory reps selling from a van since October 2026, matched on 29 December 2026 by the areas they work and the products they sell. */
const VAN_LINKS: Record<string, VanLink> = {
  "474": { van: "Van Eagle", from: "2026-10-22" }, // Risper Ondimu: orders under their own SAP name until 21 October
  "1244": { van: "Van Falcon", from: null }, // Innocent Matara
};

/** Weetabix reps selling a distributor's stock. Their targets are measured on their own SFA sales. */
const DISTRIBUTOR_REPS: Record<string, string> = {
  "1175": "Almart", // Stella Kasyoka
  "1186": "Bei Bora", // Loise Mwangi
  "1189": "Samuu", // Calvince Ochieng
  "1190": "I & G Wholesalers", // Felista Marube
};

type Coded = Pick<RosterEntry, "employeeCode"> | null;

/** The van a rep's sales are under on a date (YYYY-MM-DD), or in a month (YYYY-MM): a month belongs to the van once the whole of it does. */
export function vanOf(entry: Coded, when: string): string | null {
  const link = entry && VAN_LINKS[entry.employeeCode];
  if (!link) return null;
  return link.from === null || (when.length === 7 ? `${when}-01` : when) >= link.from ? link.van : null;
}

/** Whether a rep moved to their van part-way through this month, so its sales must be told apart by day. */
export const changesOver = (entry: Coded, month: string): boolean => {
  const from = entry && VAN_LINKS[entry.employeeCode]?.from;
  return Boolean(from) && from!.slice(0, 7) === month && !from!.endsWith("-01");
};

/** The distributor whose stock a rep sells, or null for everyone else. */
export const distributorOf = (entry: Coded): string | null => (entry && DISTRIBUTOR_REPS[entry.employeeCode]) || null;

export const sellsForDistributor = (entry: Coded): boolean => distributorOf(entry) !== null;
