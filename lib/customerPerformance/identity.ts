// Who the customer behind each SAP invoice line is. SAP bills an account (CardCode); the field systems sell to outlets, and SAP carries the
// outlet's name (the SFA customer name) and the field document's reference. This joins the two and groups what is the same. Pure, no I/O.
//
// A line belongs to, in order:
//   1. the outlet its invoice reference points to, unless field staff use that outlet for many other customers (see STAND_IN_ACCOUNTS);
//   2. the outlet that carries the same SFA customer name;
//   3. its SAP account, when that account is a customer's own;
//   4. the SFA name alone, on an account many customers share (cash customer, van, counter);
//   5. nobody: a shared account with no name. SAP does not record who bought, so the line stays under the account and is marked.
//
// A Customer is one shop. Outlets are the same shop when the outlet universe already matched them (name and GPS), when they share a phone
// number and a name and do not lie apart, or when one account bills the same name in two systems. An SAP account joins the only
// shop it bills. A Customer Group is one owner: the shops billed mainly to one SAP account, SAP accounts held twice under one name, and shops
// sharing a phone number and a name.
import { comparePrepared, distanceMetres, jaroWinkler, normalizeName, prepare, type Prepared } from "@/lib/outletUniverse/matching";
import { lineCustomerKey, splitSfaCustomer } from "@/lib/salesLines";

/** One SAP account, SFA name and outlet as they occur together on the invoice lines. */
export interface LineCombo {
  cardCode: string;
  cardName: string;
  sfaName: string | null;
  source: string | null;
  outletKey: string | null;
  phone: string | null;
  sales: number;
  invoices: number;
  first: string;
  last: string;
}

export interface OutletRecord {
  source: string;
  outletKey: string;
  name: string;
  channel: string;
  customerType: string;
  /** As the field system itself writes them. */
  sfaChannel: string;
  sfaType: string;
  region: string;
  territory: string;
  location: string;
  route: string;
  visitDays: string;
  latitude: number | null;
  longitude: number | null;
  shopId: string | null;
  contactName: string;
  contactPhone: string;
  /** The first purchase the field system has on record; null where a Secondary rep also sells there, whose sales it may be. */
  firstPurchase: string | null;
  /** The Primary rep who sells each principal at the outlet, by principal name. */
  reps: Map<string, string>;
  /** That rep's team leader, by principal name. */
  teamLeaders: Map<string, string>;
}

export type MatchBasis = "Invoice reference" | "SFA customer name" | "SAP account" | "SFA name only" | "Customer not recorded";
/** Whether the outlet and the SAP account it was billed on carry the same name. */
export type NameCheck = "Same name" | "Similar name" | "Different name" | "Shared account" | "No SFA customer";
export type AccountType = "Own account" | "Shared cash or van account";

export interface Customer {
  id: string;
  name: string;
  /** False for a shared account's lines that carry no customer. */
  recorded: boolean;
  groupId: string;
  groupName: string;
  groupBasis: string;
  shopsInGroup: number;
  /** The SAP account and the outlet that carry most of the customer's sales. */
  mainAccount: string;
  mainOutlet: string | null;
  contactName: string;
  contactPhone: string;
  latitude: number | null;
  longitude: number | null;
  /** The first purchase the field systems have on record, which can be before SAP's lines begin. */
  firstOnRecord: string | null;
}

export interface CustomerDirectory {
  resolve(cardCode: string, sfaName: string | null, source: string | null, outletKey: string | null): { customer: Customer; outletId: string | null; sfaName: string; basis: MatchBasis; nameCheck: NameCheck };
  outlet(outletId: string | null): OutletRecord | undefined;
  accountName(cardCode: string): string;
  customers: Customer[];
}

const SHARED_CODE = /^van-/i;
const SHARED_NAME = /cash\s*customer|\bvan\b|\bcounter\b|\bsales rep\b/i;

/** An account many customers are billed on: its limit and balance are the rep's or the van's, not a customer's. */
export function accountType(cardCode: string, cardName: string): AccountType {
  return SHARED_CODE.test(cardCode) || SHARED_NAME.test(cardName) ? "Shared cash or van account" : "Own account";
}

/** A Kenyan number as +254 and nine digits, however it was typed; "" when the text holds none. */
export function phoneNumber(text: string | null | undefined): string {
  const digits = (text ?? "").replace(/\D/g, "").replace(/^(?:254)?0*/, "");
  return /^[17]\d{8}$/.test(digits) || /^20\d{7}$/.test(digits) ? `+254${digits}` : "";
}

const SAME_PLACE_METRES = 300;
/** An outlet billed to this many customers' own accounts is a stand-in the field staff pick for all of them: on an account with another name, the
 *  SAP account says who bought. */
const STAND_IN_ACCOUNTS = 4;
/** One account billing at least this many shops that all carry just its name ("Neema Shop") is an account shared by a common name, not an owner. */
const COMMON_NAME_SHOPS = 4;
/** A phone number on more outlets than this is a rep's or a placeholder. */
const PHONE_MAX_OUTLETS = 25;
/** A word this rare can tell customers apart (see matching.ts). */
const RARE = 4.5;
const SOURCE_ORDER = ["PINE", "UPFIELD", "LEVERAGE", "EABL"];

interface Node {
  id: string;
  kind: "outlet" | "account" | "name" | "open";
  name: string;
  outlet?: OutletRecord;
  sales: number;
  invoices: number;
  phones: Set<string>;
  accounts: Map<string, number>;
}

class Links {
  private readonly parent = new Map<string, string>();
  find(id: string): string {
    let root = id;
    for (let next = this.parent.get(root); next !== undefined; next = this.parent.get(root)) root = next;
    while (id !== root) {
      const next = this.parent.get(id)!;
      this.parent.set(id, root);
      id = next;
    }
    return root;
  }
  join(a: string, b: string) {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

const outletId = (source: string, key: string) => `${source}-${key}`;
const accountId = (cardCode: string) => `SAP-${cardCode}`;
const nameKey = (sfaName: string | null) => ((sfaName ?? "").trim() ? lineCustomerKey(sfaName!) : "");
const biggest = <T,>(items: T[], size: (item: T) => number): T | undefined => items.reduce<T | undefined>((best, item) => (best === undefined || size(item) > size(best) ? item : best), undefined);
const addTo = (map: Map<string, number>, key: string, value: number) => map.set(key, (map.get(key) ?? 0) + value);
function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function buildCustomerDirectory(combos: LineCombo[], outlets: OutletRecord[]): CustomerDirectory {
  const records = new Map(outlets.map((outlet) => [outletId(outlet.source, outlet.outletKey), outlet]));
  const accountNames = new Map<string, string>();
  for (const combo of [...combos].sort((a, b) => a.last.localeCompare(b.last))) accountNames.set(combo.cardCode, combo.cardName);
  const isShared = (cardCode: string) => accountType(cardCode, accountNames.get(cardCode) ?? "") !== "Own account";

  const ownAccounts = new Map<string, Set<string>>();
  for (const { source, outletKey, cardCode } of combos) {
    if (!source || !outletKey || isShared(cardCode)) continue;
    const id = outletId(source, outletKey);
    ownAccounts.set(id, (ownAccounts.get(id) ?? new Set()).add(cardCode));
  }

  // Names are compared on the words that tell customers apart. Outlets and accounts first; the names SAP spells differently are added below.
  const words = new Map<string, Prepared>();
  const naming = prepare([
    ...outlets.map((o) => ({ id: outletId(o.source, o.outletKey), source: o.source, name: o.name, location: o.location, region: o.region, territory: o.territory, route: null, latitude: null, longitude: null })),
    ...[...accountNames].map(([code, name]) => ({ id: accountId(code), source: "SAP", name, location: "", region: "", territory: "", route: null, latitude: null, longitude: null })),
  ]);
  for (const item of naming.prepared) words.set(item.input.id, item);
  const { weight } = naming;
  const joined = (id: string) => words.get(id)?.normalized.replace(/ /g, "") ?? "";
  const sameName = (a: string, b: string) => joined(a) !== "" && joined(a) === joined(b);
  const alike = (a: string, b: string) => {
    const [x, y] = [words.get(a), words.get(b)];
    if (!x || !y) return false;
    const [short, long] = [joined(a), joined(b)].sort((p, q) => p.length - q.length);
    if (short.length >= 6 && long.startsWith(short)) return true;
    const pair = comparePrepared(x, y, weight);
    return pair.sameName || pair.sameDistinctive || pair.contained || (pair.sharesRareWord && pair.shared >= 0.5);
  };
  /** One telling word in common, or nearly ("Namelock" / "NAMELOK"): enough to say two names may be one customer, not to join them. */
  const start = (id: string) => normalizeName(words.get(id)?.input.name).replace(/ /g, "").slice(0, 5);
  const similar = (a: string, b: string) =>
    (start(a).length === 5 && start(a) === start(b)) ||
    (words.get(a)?.normalized.split(" ") ?? []).some((x) => x.length >= 4 && weight(x) >= 3 && (words.get(b)?.normalized.split(" ") ?? []).some((y) => y.length >= 4 && jaroWinkler(x, y) >= 0.9));
  const standIn = (id: string, cardCode: string) => !isShared(cardCode) && (ownAccounts.get(id)?.size ?? 0) >= STAND_IN_ACCOUNTS && !alike(id, accountId(cardCode));

  // The outlet each SFA name stands for: on the same account first, then anywhere if the name means one outlet.
  const namedOn = new Map<string, Map<string, number>>();
  const named = new Map<string, Map<string, number>>();
  for (const combo of combos) {
    const key = nameKey(combo.sfaName);
    if (!key || !combo.source || !combo.outletKey) continue;
    const id = outletId(combo.source, combo.outletKey);
    for (const [map, at] of [[namedOn, `${combo.cardCode}|${key}`], [named, key]] as const) {
      if (!map.has(at)) map.set(at, new Map());
      addTo(map.get(at)!, id, combo.invoices);
    }
  }
  const usual = new Map<string, string | null>();
  const outletNamed = (cardCode: string, key: string): string | null => {
    const at = `${cardCode}|${key}`;
    let id = usual.get(at);
    if (id === undefined) {
      const anywhere = named.get(key);
      id = biggest([...(namedOn.get(at) ?? [])], ([, n]) => n)?.[0] ?? (anywhere?.size === 1 ? [...anywhere.keys()][0] : null);
      usual.set(at, id);
    }
    return id;
  };

  const place = (cardCode: string, sfaName: string | null, source: string | null, outletKey: string | null): { id: string; kind: Node["kind"]; basis: MatchBasis } => {
    if (source && outletKey && standIn(outletId(source, outletKey), cardCode)) return { id: accountId(cardCode), kind: "account", basis: "SAP account" };
    if (source && outletKey) return { id: outletId(source, outletKey), kind: "outlet", basis: "Invoice reference" };
    const key = nameKey(sfaName);
    const byName = key ? outletNamed(cardCode, key) : null;
    if (byName) return { id: byName, kind: "outlet", basis: "SFA customer name" };
    if (!isShared(cardCode)) return { id: accountId(cardCode), kind: "account", basis: "SAP account" };
    if (key) return { id: `NAME-${key}`, kind: "name", basis: "SFA name only" };
    return { id: accountId(cardCode), kind: "open", basis: "Customer not recorded" };
  };

  const nodes = new Map<string, Node>();
  const sfaNames = new Map<string, Map<string, number>>();
  for (const combo of combos) {
    const { id, kind } = place(combo.cardCode, combo.sfaName, combo.source, combo.outletKey);
    let node = nodes.get(id);
    if (!node) {
      const outlet = kind === "outlet" ? records.get(id) : undefined;
      node = { id, kind, name: outlet?.name ?? "", outlet, sales: 0, invoices: 0, phones: new Set(), accounts: new Map() };
      if (outlet?.contactPhone) node.phones.add(outlet.contactPhone);
      nodes.set(id, node);
    }
    node.sales += combo.sales;
    node.invoices += combo.invoices;
    addTo(node.accounts, combo.cardCode, Math.max(combo.sales, 0));
    if (kind === "account" && combo.outletKey) continue; // the name and phone are the stand-in outlet's
    const split = splitSfaCustomer(combo.sfaName, "");
    if (split.sfaCustomer) {
      if (!sfaNames.has(id)) sfaNames.set(id, new Map());
      addTo(sfaNames.get(id)!, split.sfaCustomer, combo.invoices);
    }
    if (kind !== "open") for (const phone of [phoneNumber(split.sfaContact), isShared(combo.cardCode) ? "" : phoneNumber(combo.phone)]) if (phone) node.phones.add(phone);
  }
  // SAP's spelling of the SFA name, which is the one the business reads on invoices; the outlet's own where SAP has none.
  const sfaNameOf = (id: string) => biggest([...(sfaNames.get(id) ?? [])], ([, n]) => n)?.[0] ?? records.get(id)?.name ?? "";
  for (const node of nodes.values()) {
    if (node.kind === "account" || node.kind === "open") node.name = accountNames.get(node.id.slice(4)) ?? "";
    else node.name = sfaNameOf(node.id) || node.name || accountNames.get(biggest([...node.accounts], ([, v]) => v)?.[0] ?? "") || node.id;
  }

  const known = [...nodes.values()].filter((node) => node.kind !== "open");
  const respelled = known.filter((node) => node.kind !== "account" && node.name !== node.outlet?.name);
  for (const item of prepare(respelled.map((node) => ({
    id: node.id, source: "SAP", name: node.name, location: node.outlet?.location ?? "", region: node.outlet?.region ?? "", territory: node.outlet?.territory ?? "", route: null, latitude: null, longitude: null,
  }))).prepared) words.set(item.input.id, item);
  const distinct = (id: string) => words.get(id)?.distinctive.some((word) => weight(word) >= RARE) ?? false;
  const metres = (a: Node, b: Node): number | null => {
    const [p, q] = [a.outlet, b.outlet];
    return p?.latitude == null || p.longitude == null || q?.latitude == null || q.longitude == null ? null : distanceMetres(p.latitude, p.longitude, q.latitude, q.longitude);
  };

  const shops = new Links();
  const groups = new Links();
  const basis = new Map<string, string>();
  const reason = (a: string, b: string, why: string) => { for (const id of [a, b]) if (!basis.has(id)) basis.set(id, why); };
  // The points of each shop so far, so that a chain of look-alikes never joins two places.
  const points = new Map<string, Node[]>();
  const pointsOf = (id: string) => points.get(shops.find(id)) ?? [];
  const samePlace = (a: Node, b: Node) => pointsOf(a.id).every((p) => pointsOf(b.id).every((q) => metres(p, q)! <= SAME_PLACE_METRES));
  const sameShop = (a: Node, b: Node, why: string) => {
    const merged = shops.find(a.id) === shops.find(b.id) ? pointsOf(a.id) : [...pointsOf(a.id), ...pointsOf(b.id)];
    shops.join(a.id, b.id);
    points.set(shops.find(a.id), merged); 
    groups.join(a.id, b.id);
    reason(a.id, b.id, why);
  };
  const sameOwner = (a: string, b: string, why: string) => { groups.join(a, b); reason(a, b, why); };

  const byShop = new Map<string, Node[]>();
  const byPhone = new Map<string, Node[]>();
  const byAccount = new Map<string, Node[]>();
  const mainOwn = (node: Node): string | null => {
    const top = biggest([...node.accounts], ([, v]) => v);
    const total = [...node.accounts.values()].reduce((sum, v) => sum + v, 0);
    return top && !isShared(top[0]) && total > 0 && top[1] >= total / 2 ? top[0] : null;
  };
  for (const node of known) {
    if (node.outlet?.latitude != null && node.outlet.longitude != null) points.set(node.id, [node]);
    if (node.outlet?.shopId) push(byShop, node.outlet.shopId, node);
    for (const phone of node.phones) push(byPhone, phone, node);
    if (node.kind === "outlet") {
      const account = mainOwn(node);
      if (account) push(byAccount, account, node);
    }
  }
  for (const list of byShop.values()) for (const node of list.slice(1)) sameShop(list[0], node, "Same shop (name and GPS)");
  for (const list of byPhone.values()) {
    if (list.length > PHONE_MAX_OUTLETS) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (!alike(list[i].id, list[j].id)) continue;
        if (metres(list[i], list[j]) !== null && samePlace(list[i], list[j])) sameShop(list[i], list[j], "Same phone and name");
        else sameOwner(list[i].id, list[j].id, "Same phone and name");
      }
    }
    // Without a GPS point only the very same name will do, and only when it leaves one shop to choose.
    for (const node of list.filter((item) => item.outlet?.latitude == null)) {
      const same = list.filter((other) => other !== node && sameName(node.id, other.id));
      if (new Set(same.map((other) => shops.find(other.id))).size === 1 && samePlace(node, same[0])) sameShop(same[0], node, "Same phone and name");
    }
  }
  for (const [account, list] of byAccount) {
    // One account billing the same name in two systems, where a missing GPS point hides that it is one shop. Two candidates in a system: unknown which.
    for (const node of list) {
      const twins = list.filter((other) => other !== node && other.outlet?.source !== node.outlet?.source && metres(node, other) === null && sameName(node.id, other.id));
      if (twins.length === 1 && list.filter((other) => other !== twins[0] && other.outlet?.source === node.outlet?.source && sameName(other.id, twins[0].id)).length === 1) sameShop(node, twins[0], "Same SAP account and name");
    }
    const own = nodes.get(accountId(account));
    const clusters = new Set(list.map((node) => shops.find(node.id)));
    if (own?.kind === "account" && clusters.size === 1 && (alike(own.id, biggest(list, (node) => node.sales)!.id) || list.reduce((n, node) => n + node.invoices, 0) >= 3)) sameShop(list[0], own, "Same SAP account");
    const spread = [...new Set(list.map((node) => shops.find(node.id)))].map((root) => list.find((node) => shops.find(node.id) === root)!);
    const namesakes = spread.filter((node) => sameName(node.id, accountId(account))).length;
    if (spread.length >= COMMON_NAME_SHOPS && namesakes >= spread.length * 0.6) continue;
    for (const node of list) sameOwner(accountId(account), node.id, "Same SAP account");
  }
  // One customer opened twice in SAP. A common name ("Baraka Shop") is no evidence.
  const byCardName = new Map<string, string[]>();
  for (const [cardCode] of accountNames) {
    const node = nodes.get(accountId(cardCode));
    if (node?.kind === "account" && distinct(node.id)) push(byCardName, joined(node.id), cardCode);
  }
  for (const codes of byCardName.values()) {
    for (const code of codes.slice(1)) {
      const [a, b] = [nodes.get(accountId(codes[0]))!, nodes.get(accountId(code))!];
      if (!byAccount.has(codes[0]) && !byAccount.has(code)) sameShop(a, b, "Same name in SAP");
      else sameOwner(a.id, b.id, "Same name in SAP");
    }
  }

  const rank = (node: Node) => [node.kind === "outlet" ? SOURCE_ORDER.indexOf(node.outlet?.source ?? node.id.split("-")[0]) : node.kind === "account" ? 8 : 9, node.id] as const;
  const members = new Map<string, Node[]>();
  for (const node of nodes.values()) push(members, node.kind === "open" ? node.id : shops.find(node.id), node);
  const byGroup = new Map<string, Customer[]>();
  const customerOf = new Map<string, Customer>();
  const customers: Customer[] = [];
  for (const list of members.values()) {
    list.sort((a, b) => rank(a)[0] - rank(b)[0] || a.id.localeCompare(b.id, "en", { numeric: true }));
    const outletsOf = list.filter((node) => node.kind === "outlet").sort((a, b) => b.sales - a.sales);
    const lead = outletsOf[0] ?? biggest(list, (node) => node.sales)!;
    const accounts = new Map<string, number>();
    for (const node of list) for (const [code, value] of node.accounts) addTo(accounts, code, value);
    // A customer's own account speaks for them before a cash or van account does.
    const own = [...accounts].filter(([code]) => !isShared(code));
    const ordered = [lead, ...outletsOf, ...list];
    const contact = ordered.find((node) => node.outlet?.contactName)?.outlet?.contactName ?? "";
    const point = ordered.find((node) => node.outlet?.latitude != null && node.outlet.longitude != null)?.outlet;
    const customer: Customer = {
      id: list[0].id, name: lead.name, recorded: lead.kind !== "open", groupId: "", groupName: "", groupBasis: "", shopsInGroup: 1,
      mainAccount: biggest(own.length > 0 ? own : [...accounts], ([, v]) => v)?.[0] ?? "", mainOutlet: outletsOf[0]?.id ?? null,
      contactName: contact, contactPhone: ordered.map((node) => node.outlet?.contactPhone || [...node.phones][0]).find(Boolean) ?? "",
      latitude: point?.latitude ?? null, longitude: point?.longitude ?? null,
      firstOnRecord: list.map((node) => node.outlet?.firstPurchase).filter((first) => first != null).sort()[0] ?? null,
    };
    customers.push(customer);
    for (const node of list) customerOf.set(node.id, customer);
    push(byGroup, lead.kind === "open" ? lead.id : groups.find(lead.id), customer);
  }
  const salesOf = new Map<Customer, number>();
  for (const [id, customer] of customerOf) salesOf.set(customer, (salesOf.get(customer) ?? 0) + nodes.get(id)!.sales);
  const accountSales = new Map<string, number>();
  for (const combo of combos) addTo(accountSales, combo.cardCode, combo.sales);
  for (const [root, list] of byGroup) {
    const lead = biggest(list, (customer) => salesOf.get(customer) ?? 0)!;
    const codes = [...accountNames.keys()].length > 0 ? [...new Set(list.map((customer) => customer.mainAccount))].filter((code) => code && !isShared(code) && groups.find(accountId(code)) === root) : [];
    const account = biggest(codes, (code) => accountSales.get(code) ?? 0);
    const single = list.length === 1;
    for (const customer of list) {
      customer.groupId = account ?? lead.id;
      customer.groupName = account ? accountNames.get(account)! : lead.name;
      customer.shopsInGroup = list.length;
      const nodesOf = [customer.id, customer.mainOutlet ?? "", accountId(customer.mainAccount)];
      const why = nodesOf.map((id) => basis.get(id)).find(Boolean);
      customer.groupBasis = !customer.recorded ? "Customer not recorded" : single && !why ? "Single customer" : why ?? "Same SAP account";
    }
  }

  const checks = new Map<string, NameCheck>();
  return {
    customers,
    outlet: (id) => (id ? records.get(id) : undefined),
    accountName: (cardCode) => accountNames.get(cardCode) ?? "",
    resolve(cardCode, sfaName, source, outletKey) {
      const { id, kind, basis: match } = place(cardCode, sfaName, source, outletKey);
      const customer = customerOf.get(id);
      if (!customer) throw new Error(`No customer for ${id}: the customer list is older than the invoice lines.`);
      // A stand-in outlet is still shown as the SFA customer: it is what the field system sent.
      const shown = source && outletKey ? outletId(source, outletKey) : kind === "outlet" ? id : null;
      const key = `${shown}|${cardCode}`;
      let nameCheck = checks.get(key);
      if (!nameCheck) {
        nameCheck = shown === null && kind !== "name" ? "No SFA customer" : isShared(cardCode) ? "Shared account" : alike(shown ?? id, accountId(cardCode)) ? "Same name" : similar(shown ?? id, accountId(cardCode)) ? "Similar name" : "Different name";
        checks.set(key, nameCheck);
      }
      return { customer, outletId: shown, sfaName: shown ? sfaNameOf(shown) || splitSfaCustomer(sfaName, "").sfaCustomer : kind === "name" ? sfaNameOf(id) : "", basis: match, nameCheck };
    },
  };
}
