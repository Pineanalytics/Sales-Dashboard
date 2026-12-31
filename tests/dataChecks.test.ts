import { describe, expect, it } from "vitest";
import { planProducts, type MasterProduct, type SapProduct } from "@/lib/dataChecks/products";
import { checkSales, type SalesGroup } from "@/lib/dataChecks/sales";
import { monthsBack, nairobiDay } from "@/lib/dataChecks/window";

const product = (itemNo: string, principal: string, more: Partial<MasterProduct> = {}): MasterProduct => ({ itemNo, itemDescription: `${itemNo} name`, packSize: 12, costPrice: 100, principal, ...more });
const sap = (itemCode: string, more: Partial<SapProduct> = {}): SapProduct => ({ itemCode, itemName: `${itemCode} name`, unitsPerPurchaseUnit: 12, purchasePrice: 116, purchaseUom: "CTN", onHand: 0, frozen: false, ...more });
const principals = [
  { principal: "Unilever-Nyeri", location: "Nyeri", status: "Active" },
  { principal: "Bidco-Nyeri", location: "Nyeri", status: "Active" },
  { principal: "Suntory-Nairobi", location: "Nairobi", status: "Active" },
  { principal: "Jumra-Nairobi", location: "Nairobi", status: "Past" },
];
const plan = (more: Partial<Parameters<typeof planProducts>[0]>) => planProducts({ products: [], sapItems: [], seen: [], principals, sales: new Map(), ...more });

describe("planProducts: new SAP items", () => {
  const series = [product("UKL0001", "Unilever"), product("UKL0002", "Unilever")];

  it("adds an item whose code series belongs to one principal, at the price without VAT", () => {
    const r = plan({ products: series, sapItems: [sap("UKL0001"), sap("UKL0002"), sap("UKL0003", { unitsPerPurchaseUnit: 20 })] });
    expect(r.create).toEqual([{ itemNo: "UKL0003", itemDescription: "UKL0003 name", size: "CTN", packSize: 20, costPrice: 100, principal: "Unilever" }]);
    expect(r.added[0].why).toBe("UKL items belong to Unilever");
  });

  it("puts Afripop under Bidco although its code is Suntory's, and does not let it blur the series", () => {
    const sun = [product("SUN00001", "Suntory"), product("SUN00002", "Bidco", { itemDescription: "Afripop Cola 1L" })];
    const r = plan({ products: sun, sapItems: [sap("SUN00001"), sap("SUN00002", { itemName: "Afripop Cola 1L" }), sap("SUN00003", { itemName: "Afripop Orange 1L" }), sap("SUN00004", { itemName: "Ribena 1L" })] });
    expect(r.create.map((c) => [c.itemNo, c.principal])).toEqual([["SUN00003", "Bidco"], ["SUN00004", "Suntory"]]);
  });

  it("puts Vaseline and VIC under Unilever by name, and still asks about the rest of their series", () => {
    const trade = { principals: [...principals, { principal: "Unilever-Nairobi", location: "Nairobi", status: "Active" }] };
    const r = plan({ ...trade, sapItems: [sap("TR0075", { itemName: "VASELINE LIP CARE - ROSY 20G" }), sap("TR0095", { itemName: "VIC COCOA RADIANT BODY OIL 200ML" }), sap("TR0098", { itemName: "REXONA ROLL ON 45ML" })] });
    expect(r.added.map((a) => [a.itemNo, a.principal, a.why])).toEqual([["TR0075", "Unilever", "Name starts with VASELINE"], ["TR0095", "Unilever", "Name starts with VIC"]]);
    expect(r.review.map((x) => x.itemNo)).toEqual(["TR0098"]);
    // With both already held, the series still does not decide for Rexona.
    const later = plan({ ...trade, products: [product("TR0075", "Unilever", { itemDescription: "VASELINE LIP CARE" })], sapItems: [sap("TR0075", { itemName: "VASELINE LIP CARE" }), sap("TR0098", { itemName: "REXONA ROLL ON 45ML" })] });
    expect(later.create).toEqual([]);
  });

  it("asks when the series is new, is split, or its principal is not set up", () => {
    const r = plan({
      products: [product("AB1", "Unilever"), product("AB2", "Suntory"), product("ZED1", "Zed")],
      sapItems: [sap("AB1"), sap("AB2"), sap("ZED1"), sap("AB3"), sap("TR0075"), sap("ZED2")],
      sales: new Map([["TR0075", 500]]),
    });
    expect(r.create).toEqual([]);
    expect(r.review.map((x) => [x.itemNo, x.kind])).toEqual([["TR0075", "NO_PRINCIPAL"], ["AB3", "NO_PRINCIPAL"], ["ZED2", "NO_PRINCIPAL"]]);
    expect(r.review[0]).toMatchObject({ detail: "Neither its code nor its name says whose it is", sales: 500 });
  });

  it("leaves out unnamed and switched-off codes nobody sells or stocks", () => {
    const items = [sap("UKL0001"), sap("UKL0002"), sap("UKL0008", { itemName: null }), sap("UKL0009", { frozen: true })];
    expect(plan({ products: series, sapItems: items })).toMatchObject({ create: [], review: [] });
    expect(plan({ products: series, sapItems: items, sales: new Map([["UKL0009", 10]]) }).create.map((c) => c.itemNo)).toEqual(["UKL0009"]);
  });
});

describe("planProducts: items already held", () => {
  const seen = (packSize: number, purchasePrice: number) => [{ itemNo: "UKL0001", packSize, purchasePrice }];

  it("changes nothing when SAP has not", () => {
    const r = plan({ products: [product("UKL0001", "Unilever")], sapItems: [sap("UKL0001")], seen: seen(12, 116) });
    expect(r).toMatchObject({ create: [], update: [], review: [] });
    expect(r.seen).toEqual(seen(12, 116));
  });

  it("follows SAP's name, and its pack size and price when they were SAP's before", () => {
    const item = sap("UKL0001", { itemName: "New  name", unitsPerPurchaseUnit: 24, purchasePrice: 232 });
    expect(plan({ products: [product("UKL0001", "Unilever")], sapItems: [item], seen: seen(12, 116) }).update).toEqual([{ itemNo: "UKL0001", itemDescription: "New name", packSize: 24, costPrice: 200 }]);
    // A row that holds the price with VAT keeps doing so.
    expect(plan({ products: [product("UKL0001", "Unilever", { costPrice: 116 })], sapItems: [item], seen: seen(12, 116) }).update[0].costPrice).toBe(232);
  });

  it("keeps a pack size and price set by hand, and lists the pack size", () => {
    const r = plan({ products: [product("UKL0001", "Unilever", { packSize: 720, costPrice: 55 })], sapItems: [sap("UKL0001", { unitsPerPurchaseUnit: 24, purchasePrice: 232 })], seen: seen(12, 116) });
    expect(r.update).toEqual([]);
    expect(r.review).toMatchObject([{ kind: "PACK_DIFFERS", detail: "Pack size is 720 here and 24 in SAP" }]);
  });

  it("takes no difference for a change on the first run, but fills blanks", () => {
    expect(plan({ products: [product("UKL0001", "Unilever", { packSize: 720 })], sapItems: [sap("UKL0001", { purchasePrice: 500 })] }).update).toEqual([]);
    expect(plan({ products: [product("UKL0001", "Unilever", { packSize: null, costPrice: null, itemDescription: null })], sapItems: [sap("UKL0001")] }).update).toEqual([{ itemNo: "UKL0001", itemDescription: "UKL0001 name", packSize: 12, costPrice: 100 }]);
  });

  it("never changes a principal: it lists the ones that look wrong, and items SAP does not have", () => {
    const r = plan({ products: [product("SUN00010", "Suntory", { itemDescription: "Afripop Mango" }), product("OLD1", "Unilever")], sapItems: [sap("SUN00010", { itemName: "Afripop Mango" })] });
    expect(r.update).toEqual([]);
    expect(r.review.map((x) => x.kind).sort()).toEqual(["NOT_IN_SAP", "OTHER_PRINCIPAL"]);
  });
});

describe("checkSales", () => {
  const group = (itemCode: string, amount: number, more: Partial<SalesGroup> = {}): SalesGroup => ({ month: "2026-11", itemCode, itemName: `${itemCode} name`, whsCode: "NYR", amount, ...more });
  const check = (more: Partial<Parameters<typeof checkSales>[0]>) =>
    checkSales({
      groups: [], dashboard: [], justAdded: new Set(), principals, repSales: [], roster: [], current: null, linesReadAt: null,
      products: [{ itemNo: "UKL0001", principal: "Unilever" }, { itemNo: "JUM1", principal: "Jumra" }, { itemNo: "SUN1", principal: "Suntory" }],
      warehouses: [{ warehouseCode: "NYR", location: "Nyeri" }, { warehouseCode: "NRB", location: "Nairobi" }, { warehouseCode: "MCK", location: "Machakos" }],
      ...more,
    });

  it("finds nothing when the two agree", () => {
    const r = check({ groups: [group("UKL0001", 1000)], dashboard: [{ month: "2026-11", principal: "Unilever-Nyeri", revenue: 1000 }] });
    expect(r.findings).toEqual([]);
    expect(r.months).toEqual([{ month: "2026-11", to: null, sap: 1000, dashboard: 1000, missing: { PRODUCT: 0, BRANCH: 0, OFF: 0, ADDED: 0, RECON: 0 } }]);
  });

  it("gives every missing shilling a reason", () => {
    const r = check({
      groups: [group("UKL0001", 1000), group("NEW1", 200), group("NEW1", 50, { whsCode: "NRB" }), group("UKL0001", 70, { whsCode: "NRB" }), group("JUM1", 30, { whsCode: "NRB" })],
      dashboard: [{ month: "2026-11", principal: "Unilever-Nyeri", revenue: 600 }],
    });
    const [m] = r.months;
    expect(m.missing).toEqual({ PRODUCT: 250, BRANCH: 70, OFF: 30, ADDED: 0, RECON: 400 });
    expect(Object.values(m.missing).reduce((a, b) => a + b, 0)).toBe(m.sap - m.dashboard);
    expect(r.findings.map((f) => [f.reason, f.key, f.amount])).toEqual([["RECON", "Unilever-Nyeri", 400], ["PRODUCT", "NEW1", 250], ["BRANCH", "Unilever-Nairobi", 70]]);
    expect(r.findings[1].branches).toEqual(["Nairobi", "Nyeri"]);
  });

  it("places sales as the sales sync does: Suntory in Machakos counts under Nairobi", () => {
    const r = check({ groups: [group("SUN1", 500, { whsCode: "MCK" })], dashboard: [{ month: "2026-11", principal: "Suntory-Nairobi", revenue: 500 }] });
    expect(r.findings).toEqual([]);
  });

  it("points out a warehouse that is not set up, and an item under another principal than its name says", () => {
    const r = check({
      groups: [group("SUN1", 500, { whsCode: "XX9", itemName: "Afripop Mango" })],
      dashboard: [{ month: "2026-11", principal: "Suntory-Nairobi", revenue: 500 }],
    });
    expect(r.findings.map((f) => [f.reason, f.key]).sort()).toEqual([["GROUPING", "SUN1"], ["WAREHOUSE", "XX9"]]);
    expect(r.months[0].missing.RECON).toBe(0);
  });

  it("sets this month's sales of an item just added apart, and allows for timing", () => {
    const now = { month: "2026-12", to: "2026-12-29" };
    const base = { current: now, products: [{ itemNo: "UKL0001", principal: "Unilever" }, { itemNo: "UKL0002", principal: "Unilever" }], justAdded: new Set(["UKL0002"]) };
    const groups = [group("UKL0001", 1_000_000, { month: "2026-12" }), group("UKL0002", 300, { month: "2026-12" })];
    const r = check({ ...base, groups, dashboard: [{ month: "2026-12", principal: "Unilever-Nyeri", revenue: 995_000 }] });
    expect(r.months[0]).toMatchObject({ to: "2026-12-29", missing: { ADDED: 300, RECON: 5000 } });
    expect(r.findings.map((f) => f.reason)).toEqual(["ADDED"]);
  });

  it("leaves out months whose invoice lines are not held", () => {
    expect(check({ dashboard: [{ month: "2026-05", principal: "Unilever-Nyeri", revenue: 9 }] }).months).toEqual([]);
  });

  it("lists sales under a SAP name that is not on the roster by name or by code", () => {
    const rep = (sapName: string, principal = "EABL-Nyeri") => ({ month: "2026-11", sapName, principal, revenue: 100 });
    const r = check({ roster: [{ employeeCode: "PFL009", sapName: "CBD Counter" }, { employeeCode: "1016", sapName: "Van  Eagle" }], repSales: [rep("PFL009-KEY ACCOUNTS"), rep("van eagle"), rep("PFL037-Ambrose"), rep("PFL037-Ambrose", "UDV-Nyeri")] });
    expect(r.reps).toEqual([{ month: "2026-11", sapName: "PFL037-Ambrose", principals: ["EABL-Nyeri", "UDV-Nyeri"], amount: 200 }]);
  });
});

describe("window", () => {
  it("counts months back over a year end, on Nairobi's day", () => {
    expect(monthsBack("2027-01-05", 3)).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(nairobiDay(new Date("2026-12-31T21:30:00Z"))).toBe("2027-01-01");
  });
});
