import { describe, expect, it } from "vitest";
import { addDays, bucketStart, chunks, customerBuilders, customerCsv, customerRows, customerStandings, parseCustomerRequest, salespersonRole, type CustomerRequest, type SalesFact } from "@/lib/customerPerformance/build";
import { CUSTOMER_COLUMNS, CUSTOMER_PERFORMANCE_FEED } from "@/lib/customerPerformance/definition";
import { accountType, buildCustomerDirectory, phoneNumber, type LineCombo, type OutletRecord } from "@/lib/customerPerformance/identity";
import { DATA_FEEDS, powerQueryScript } from "@/lib/dataFeedScript";
import { buildRoster, type RosterEntry } from "@/lib/repReport/names";

const outlet = (source: string, outletKey: string, name: string, over: Partial<OutletRecord> = {}): OutletRecord => ({
  source, outletKey, name, channel: "Retail", customerType: "Shop", sfaChannel: "", sfaType: "", region: "Nairobi", territory: "Umoja", location: "Nairobi", route: "", visitDays: "",
  latitude: null, longitude: null, shopId: null, contactName: "", contactPhone: "", firstPurchase: null, reps: new Map(), teamLeaders: new Map(), ...over,
});
const combo = (cardCode: string, cardName: string, sfaName: string | null, ref: string | null, over: Partial<LineCombo> = {}): LineCombo => ({
  cardCode, cardName, sfaName, source: ref?.split("|")[0] ?? null, outletKey: ref?.split("|")[1] ?? null, phone: null, sales: 100, invoices: 5, first: "2026-10-01", last: "2026-12-01", ...over,
});
const at = (latitude: number, longitude: number) => ({ latitude, longitude });
/** Filler names, so that word rarity means something. */
const crowd = Array.from({ length: 300 }, (_, i) => outlet("PINE", `9${i}`, `Kiosk${i.toString(36)}zed`));
const directoryOf = (combos: LineCombo[], outlets: OutletRecord[]) => buildCustomerDirectory(combos, [...outlets, ...crowd]);

describe("who the customer is", () => {
  it("tells a customer's own account from one shared by many", () => {
    expect([accountType("C-42264", "Cash Customer-Florence Ouma"), accountType("Van-54", "EABL NYERI KIGANJO VAN"), accountType("C-60011", "EABL SUBUKIA COUNTER")]).toEqual(Array(3).fill("Shared cash or van account"));
    expect([accountType("C-52255", "Magson Two Investment"), accountType("C-1", "Advance Traders")]).toEqual(["Own account", "Own account"]);
  });
  it("reads a phone number however it was typed", () => {
    expect(["+254702350280", "0702350280", "0110562038", "0100 514987", "254 702 350 280"].map(phoneNumber)).toEqual(["+254702350280", "+254702350280", "+254110562038", "+254100514987", "+254702350280"]);
    expect(["", null, "OTC", "12345", "+254000000000"].map(phoneNumber)).toEqual(["", "", "", "", ""]);
  });
  it("finds the customer by reference, then name, then account, and says when SAP records none", () => {
    const d = directoryOf([combo("C-1", "Cash Customer-Jane", "Lafrija (+254702350280)", "PINE|1"), combo("C-1", "Cash Customer-Jane", "Lafrija (+254702350280)", null), combo("C-9", "Zuriel Traders", null, null), combo("Van-54", "EABL NYERI KIGANJO VAN", null, null)], [outlet("PINE", "1", "Lafrija")]);
    const by = (card: string, name: string | null, source: string | null, key: string | null) => { const r = d.resolve(card, name, source, key); return [r.customer.name, r.basis, r.nameCheck, r.customer.recorded]; };
    expect(by("C-1", "Lafrija (+254702350280)", "PINE", "1")).toEqual(["Lafrija", "Invoice reference", "Shared account", true]);
    expect(by("C-1", "Lafrija (+254702350280)", null, null)).toEqual(["Lafrija", "SFA customer name", "Shared account", true]);
    expect(by("C-9", null, null, null)).toEqual(["Zuriel Traders", "SAP account", "No SFA customer", true]);
    expect(by("Van-54", null, null, null)).toEqual(["EABL NYERI KIGANJO VAN", "Customer not recorded", "No SFA customer", false]);
    expect(d.resolve("C-1", "Lafrija (+254702350280)", null, null).customer.contactPhone).toBe("+254702350280");
  });
  it("makes one customer of a shop held in two systems and in SAP", () => {
    const d = directoryOf(
      [combo("C-5", "MAGSONTWO INVESTMENT LTD", "Magsontwo Investment", "PINE|1"), combo("C-1", "Cash Customer-Jane", "Magsontwo W/S", "UPFIELD|2"), combo("C-5", "MAGSONTWO INVESTMENT LTD", null, null)],
      [outlet("PINE", "1", "Magsontwo Investment", { shopId: "PINE-1" }), outlet("UPFIELD", "2", "Magsontwo W/S", { shopId: "PINE-1", contactName: "Ann" })],
    );
    expect(d.customers).toHaveLength(1);
    expect(d.customers[0]).toMatchObject({ id: "PINE-1", mainAccount: "C-5", contactName: "Ann", groupId: "C-5", shopsInGroup: 1 });
  });
  it("keeps branches apart and groups them under their owner", () => {
    const d = directoryOf(
      [combo("C-7", "OTOMATT", "Otomatt Mlolongo", "PINE|1"), combo("C-7", "OTOMATT", "Otomatt Githunguri", "PINE|2"), combo("C-1", "Cash Customer-Jane", "Otomatt Mlolongo", "UPFIELD|3")],
      [outlet("PINE", "1", "Otomatt Mlolongo", { contactPhone: "+254700000001", ...at(-1.39, 36.94) }), outlet("PINE", "2", "Otomatt Githunguri", { contactPhone: "+254700000001", ...at(-1.05, 36.77) }), outlet("UPFIELD", "3", "Otomatt Mlolongo", { contactPhone: "+254700000001", ...at(-1.3901, 36.9401) })],
    );
    expect(d.customers.map((c) => c.id).sort()).toEqual(["PINE-1", "PINE-2"]);
    expect(d.customers.map((c) => [c.groupName, c.shopsInGroup])).toEqual([["OTOMATT", 2], ["OTOMATT", 2]]);
  });
  it("does not chain two places together through an outlet with no GPS point", () => {
    const same = { contactPhone: "+254700000002" };
    const d = directoryOf([1, 2, 3].map((n) => combo("C-1", "Cash Customer-Jane", "Zawadimart", `PINE|${n}`)), [outlet("PINE", "1", "Zawadimart", { ...same, ...at(-1.2, 36.8) }), outlet("PINE", "2", "Zawadimart", { ...same, ...at(-1.3, 36.9) }), outlet("PINE", "3", "Zawadimart", same)]);
    expect(d.customers).toHaveLength(3);
    expect(new Set(d.customers.map((c) => c.groupId)).size).toBe(1);
  });
  it("does not take shops with one common name on one account for one owner", () => {
    const shops = [1, 2, 3, 4].map((n) => outlet("PINE", String(n), "Neema Shop", at(-1.2 - n / 10, 36.8)));
    const d = directoryOf(shops.map((shop) => combo("C-50229", "Neema Shop", "Neema Shop", `PINE|${shop.outletKey}`)), shops);
    expect(new Set(d.customers.map((c) => c.groupId)).size).toBe(4);
  });
  it("trusts the SAP account over an outlet the field uses for many customers, unless the names agree", () => {
    const names = ["Kimarotrade", "Bandarhouse", "Tikoswhole", "Hamzadepotx"];
    const d = directoryOf([...names.map((name, i) => combo(`C-${i + 10}`, name, "Sambatwoxx", "LEVERAGE|7")), combo("C-20", "SAMBATWOXX LIMITED", "Sambatwoxx", "LEVERAGE|7")], [outlet("LEVERAGE", "7", "Sambatwoxx")]);
    const other = d.resolve("C-10", "Sambatwoxx", "LEVERAGE", "7");
    expect([other.customer.name, other.basis, other.sfaName, other.nameCheck]).toEqual(["Kimarotrade", "SAP account", "Sambatwoxx", "Different name"]);
    expect(d.resolve("C-20", "Sambatwoxx", "LEVERAGE", "7")).toMatchObject({ basis: "Invoice reference", nameCheck: "Same name" });
  });
});

const NOW = new Date("2026-12-29T09:00:00Z");
const ask = (query: string): CustomerRequest => { const { request, error } = parseCustomerRequest(new URLSearchParams(query), NOW); if (!request) throw new Error(error!); return request; };

describe("Primary and Secondary reps", () => {
  const entry = (pineName: string, sapName: string, role: string): RosterEntry => ({ employeeCode: pineName, pineName, sapName, absolutePrincipal: "Mars-Nairobi", salesRole: role, workGroup: null, region: null, teamLeader: null, active: true });
  const roster = buildRoster([entry("Admin Nairobi", "Admin Nairobi", "Primary Sales"), entry("Belinda", "Admin Nairobi", "Secondary Sales"), entry("Francis", "Savali Musau", "Primary Sales"), entry("Savali Musau", "Savali Musau", "Secondary Sales"), entry("Derrick", "Van Eagle", "Primary Sales"), entry("Amina", "Van Kite", "Secondary Sales"), entry("Isabellah Nderitu", "Isabellah Nderitu", "Secondary Sales")]);
  it("counts the named direct sellers as Primary whatever the roster says", () => {
    expect(["Isabellah Nderitu", "ISABELLAH  NDERITU", "Admin Nairobi"].map((name) => salespersonRole(roster, name))).toEqual(Array(3).fill("Primary Sales"));
  });
  it("takes the role of the SAP salesperson's own roster row, and Primary for anyone not on it", () => {
    expect(["Admin Nairobi", "savali  musau", "Van Eagle", "Van Kite", "PFL009-KEY  ACCOUNTS"].map((name) => salespersonRole(roster, name))).toEqual(["Primary Sales", "Secondary Sales", "Primary Sales", "Secondary Sales", "Primary Sales"]);
  });
});

describe("the dates and grouping a script asks for", () => {
  it("reads periods, own dates, and refuses what it cannot read", () => {
    expect(ask("")).toMatchObject({ from: "2026-12-01", to: "2026-12-29", groupBy: "Day", detail: "Product", role: "Primary" });
    expect([ask("role=all").role, ask("role=Secondary").role]).toEqual(["All", "Secondary"]);
    expect(ask("period=lastmonth")).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(ask("period=last30&groupby=week")).toMatchObject({ from: "2026-11-30", groupBy: "Week" });
    expect(ask("period=month&from=2026-10-05&to=2026-10-20")).toMatchObject({ from: "2026-10-05", to: "2026-10-20" });
    expect(ask("from=2025-06-01&to=2027-01-31")).toMatchObject({ from: "2026-01-01", to: "2026-12-29" });
    const wrong = (query: string) => parseCustomerRequest(new URLSearchParams(query), NOW).error;
    expect([wrong("groupby=Fortnight"), wrong("detail=Shelf"), wrong("role=Tertiary"), wrong("from=2026-02-30"), wrong("from=2026-12-02&to=2026-12-01"), wrong("to=2025-12-31")].every(Boolean)).toBe(true);
  });
  it.each(["Day", "Week", "Month", "Quarter", "Year", "Total"])("covers every day once by %s", (groupBy) => {
    const request = ask(`from=2026-01-14&to=2026-12-29&groupby=${groupBy}`);
    const list = chunks(request);
    expect([list[0].from, list[list.length - 1].to]).toEqual(["2026-01-14", "2026-12-29"]);
    for (let i = 1; i < list.length; i++) expect(list[i].from).toBe(addDays(list[i - 1].to, 1));
    if (groupBy !== "Day" && groupBy !== "Total") for (const c of list) expect([bucketStart(c.from, request.groupBy), bucketStart(c.to, request.groupBy)]).toEqual([c.date, c.date]);
  });
});

const fact = (over: Partial<SalesFact> = {}): SalesFact => ({
  date: "2026-12-02", cardCode: "C-5", sfaName: "Magsontwo Investment", source: "PINE", outletKey: "1", salesRep: "Jane Doe", sfaRep: "Jane D", principal: "Mars-Nairobi", itemCode: "M1", itemName: "Skittles",
  productClass: "Fruity", term: "14 Days", quantity: 24, cases: 2, invoiced: 1000, credited: 0, invoices: [1], ...over,
});

describe("the rows", () => {
  const d = directoryOf(
    [combo("C-5", "MAGSONTWO INVESTMENT LTD", "Magsontwo Investment", "PINE|1"), combo("C-1", "Cash Customer-Jane", "Magsontwo Investment", "PINE|1", { sales: 10 }), combo("Van-54", "EABL NYERI KIGANJO VAN", null, null)],
    [outlet("PINE", "1", "Magsontwo Investment", { ...at(-1.2, 36.8), firstPurchase: "2025-03-04", teamLeaders: new Map([["Mars-Nairobi", "Milkah"]]) })],
  );
  const facts = [fact(), fact({ cardCode: "C-1", itemCode: "M2", itemName: "=Snickers", invoiced: 500, credited: -100, invoices: [2], principal: "Suntory-Nairobi", salesRep: "Ken" }), fact({ cardCode: "Van-54", sfaName: null, source: null, outletKey: null, sfaRep: null, invoiced: 900, invoices: [3] })];
  const activity = facts.map((f) => ({ date: f.date!, cardCode: f.cardCode, sfaName: f.sfaName, source: f.source, outletKey: f.outletKey, value: f.invoiced + f.credited, invoices: 1 }));
  const context = (over = {}) => ({
    directory: d, standings: customerStandings(activity, d), showBalances: true, salesRole: () => "Primary Sales" as const, today: "2026-12-29", teamLeader: () => "",
    purchases: new Map(d.customers.filter((c) => c.recorded).map((c) => [c, { first: "2025-03-04", last: "2026-12-02" }])),
    credit: new Map([["C-5", { terms: "14 Days", limit: 200000, balance: 50000, overdue: 20000 }], ["C-1", { terms: "- Cash Basic -", limit: 900000, balance: 7, overdue: 7 }]]), ...over,
  });
  const read = (query: string, over = {}) => { const request = ask(query); const b = customerBuilders(context(over), request); return customerRows(facts, { date: request.groupBy === "Day" ? null : request.from }, request.detail, d).map((row) => Object.fromEntries(CUSTOMER_COLUMNS.map((c) => [c, b[c](row)]))); };

  it("serves every column it names", () => {
    expect(Object.keys(customerBuilders(context(), ask(""))).sort()).toEqual([...CUSTOMER_COLUMNS].sort());
  });
  it("carries both names and codes, sales, and the account's credit", () => {
    const [own, shared, nobody] = read("");
    expect(own).toMatchObject({
      Date: "2026-12-02", Customer: "Magsontwo Investment", "SAP Customer Code": "C-5", "SAP Customer Name": "MAGSONTWO INVESTMENT LTD", "SFA System": "Pine", "SFA Customer Code": "1", "SFA Customer Name": "Magsontwo Investment", "Name Check": "Same name",
      "Item Code": "M1", "Sales Value": 1000, Cases: 2, "Cash or Credit": "Credit", "Credit Limit": 200000, "Overdue Balance": 20000, "Sales Role": "Primary Sales", "Credit Available": 150000, "Team Leader": "Milkah", "First Purchase": "2025-03-04", "Customer Status": "Active",
      "Customer Sales In Range": 1400, "Customer Rank": 1, "Invoices In Range": 2, "Buying Days In Range": 1,
    });
    expect(shared).toMatchObject({ "Customer ID": own["Customer ID"], "SAP Account Type": "Shared cash or van account", "Credit Limit": null, "Account Balance": null, "Credit Notes": -100, "Sales Value": 400 });
    expect(nobody).toMatchObject({ Customer: "Customer not recorded: EABL NYERI KIGANJO VAN", "Customer Type": "Customer not recorded", "Customer Rank": null, "Customer Status": null, "Sales Value": 900 });
  });
  it("puts a customer on one line at customer level, losing no sales", () => {
    const rows = read("groupby=Total&detail=Customer");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ "SAP Customer Code": "C-5", Principal: "Mars-Nairobi, Suntory-Nairobi", "Sales Rep (SAP)": "Jane Doe, Ken", "Item Code": "", "Sales Value": 1400, Invoices: 2, Period: "2026-12-01 to 2026-12-29" });
  });
  it("gives a key limited to some principals no balances and only its own purchase dates", () => {
    const [own] = read("", { showBalances: false, purchases: new Map([[d.customers.find((c) => c.recorded)!, { first: "2026-12-02", last: "2026-12-02" }]]) });
    expect(own).toMatchObject({ "Account Balance": null, "Credit Available": null, "Credit Limit": 200000, "First Purchase": "2026-12-02", "Last Purchase": "2026-12-02" });
  });
  it("writes names a workbook would run as a formula as plain text", () => {
    const b = customerBuilders(context(), ask(""));
    expect(customerCsv(customerRows(facts.slice(1, 2), { date: null }, "Product", d), ["Item Name", "Sales Value"], b)).toBe("'=Snickers,400\r\n");
  });
});

describe("the script", () => {
  const script = powerQueryScript({ baseUrl: "https://example.test/", feed: CUSTOMER_PERFORMANCE_FEED, key: "k", period: "month" });
  it("is one script on the feeds list with dates, grouping and detail to edit", () => {
    expect(DATA_FEEDS.filter((feed) => feed.id === "customer-performance")).toHaveLength(1);
    expect(script).toMatch(/^let\n/);
    for (const line of [`    FromDate = null,`, `    ToDate = null,`, `    SalesRole = "Primary",`, `    GroupBy = "Day",`, `    Detail = "Product",`]) expect(script).toContain(line);
    expect(script).toContain(`Query = [period = Period, columns = Text.Combine(Columns, "|"), principals = Text.Combine(Principals, "|"), role = SalesRole, groupby = GroupBy, detail = Detail] & (if FromDate = null then [] else [from = Date.ToText(Date.From(FromDate), "yyyy-MM-dd", "en-US")]) & (if ToDate = null then [] else [to = Date.ToText(Date.From(ToDate), "yyyy-MM-dd", "en-US")]),`);
    expect(script).toContain(`{"Date", type date}`);
    expect(script).toContain(`{"Sales Value", type number}`);
  });
  it("takes the dates and options chosen on the page", () => {
    const chosen = powerQueryScript({ baseUrl: "https://example.test", feed: CUSTOMER_PERFORMANCE_FEED, key: "k", settings: { FromDate: "2026-10-01", ToDate: "soon", GroupBy: "Month", SalesRole: " " } });
    for (const line of [`    FromDate = #date(2026, 10, 1),`, `    ToDate = null,`, `    GroupBy = "Month",`, `    SalesRole = "Primary",`]) expect(chosen).toContain(line);
  });
  it("leaves the other feeds' scripts as they were", () => {
    for (const feed of DATA_FEEDS.filter((item) => !item.bundle && !item.settings)) expect(powerQueryScript({ baseUrl: "https://x", feed, key: "k" })).not.toContain("GroupBy");
  });
});
