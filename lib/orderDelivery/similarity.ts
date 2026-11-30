// Similarity measures for Order vs Delivery: customer names (an SFA outlet name against the SFA name SAP carries), items ordered, and
// amounts with or without VAT. Pure.

/** Words that say what kind of business it is, not which one. */
const NAME_STOPWORDS = new Set([
  "LTD", "LIMITED", "CO", "COMPANY", "THE", "AND", "OF", "SHOP", "SHOPS", "STORE", "STORES", "SUPERMARKET", "SUPERMARKETS", "MINIMART",
  "MINI", "MART", "MARKET", "ENTERPRISE", "ENTERPRISES", "GENERAL", "WHOLESALE", "WHOLESALERS", "WHOLESALER", "RETAIL", "RETAILERS",
  "DISTRIBUTORS", "DISTRIBUTOR", "AGENCIES", "AGENCY", "TRADERS", "TRADING", "KIOSK", "BUTCHERY", "HARDWARE",
]);

export function nameTokens(name: string | null | undefined): string[] {
  const words = (name ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().split(" ").filter((w) => w.length >= 2);
  const meaningful = words.filter((w) => !NAME_STOPWORDS.has(w));
  return [...new Set(meaningful.length > 0 ? meaningful : words)];
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Two words name the same thing: equal, one a prefix of the other (4+ letters, "MAMA" / "MAMAS"), or one typo apart (5+ letters). */
function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  return Math.min(a.length, b.length) >= 5 && editDistanceAtMostOne(a, b);
}

/** 0-1: how alike two customer names are (Dice coefficient over meaningful words, allowing prefixes and one-letter typos). */
export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  return tokenSimilarity(nameTokens(a), nameTokens(b));
}

/** nameSimilarity with each name's words worked out once, for comparing many names (the analysis compares thousands). */
export function createNameMatcher(): (a: string | null | undefined, b: string | null | undefined) => number {
  const cache = new Map<string, string[]>();
  const tokens = (name: string | null | undefined) => {
    const key = name ?? "";
    let hit = cache.get(key);
    if (!hit) {
      hit = nameTokens(key);
      cache.set(key, hit);
    }
    return hit;
  };
  return (a, b) => tokenSimilarity(tokens(a), tokens(b));
}

function tokenSimilarity(ta: string[], tb: string[]): number {
  if (ta.length === 0 || tb.length === 0) return 0;
  const used = new Set<number>();
  let matches = 0;
  for (const x of ta) {
    const j = tb.findIndex((y, k) => !used.has(k) && tokensMatch(x, y));
    if (j >= 0) {
      used.add(j);
      matches++;
    }
  }
  return (2 * matches) / (ta.length + tb.length);
}

/** 0-1: how alike two orders' items are, by quantity (weighted Jaccard: shared quantity over combined quantity, per item code). */
export function itemSimilarity(a: { code: string; qty: number }[], b: { code: string; qty: number }[]): number {
  const qa = new Map<string, number>();
  const qb = new Map<string, number>();
  for (const i of a) qa.set(i.code, (qa.get(i.code) ?? 0) + Math.max(0, i.qty));
  for (const i of b) qb.set(i.code, (qb.get(i.code) ?? 0) + Math.max(0, i.qty));
  let shared = 0;
  let total = 0;
  for (const code of new Set([...qa.keys(), ...qb.keys()])) {
    const x = qa.get(code) ?? 0;
    const y = qb.get(code) ?? 0;
    shared += Math.min(x, y);
    total += Math.max(x, y);
  }
  return total > 0 ? shared / total : 0;
}

/** 0-1: how close two amounts are (1 = equal). */
export function amountSimilarity(a: number, b: number): number {
  const max = Math.max(Math.abs(a), Math.abs(b));
  return max > 0 ? 1 - Math.abs(a - b) / max : 1;
}

export const VAT_RATE = 0.16;

/** 0-1: how close an SFA amount is to a SAP net amount, allowing for one of them including 16% VAT and the other not. */
export function amountMatchesWithVat(sfaAmount: number, sapNet: number): number {
  return Math.max(amountSimilarity(sfaAmount, sapNet), amountSimilarity(sfaAmount, sapNet * (1 + VAT_RATE)), amountSimilarity(sfaAmount * (1 + VAT_RATE), sapNet));
}
