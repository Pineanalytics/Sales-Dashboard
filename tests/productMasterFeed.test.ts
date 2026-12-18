import { describe, expect, it } from "vitest";
import type { SapItem } from "@prisma/client";
import { parseFeedColumns, powerQueryScript, PRODUCT_FEED_COLUMNS, PRODUCT_MASTER_FEED, PRODUCT_SUPPLIER_COLUMNS, PRODUCT_SUPPLIER_PREFIXES } from "@/lib/dataFeedScript";
import { productMasterCsv, type ProductMasterData } from "@/lib/productMasterFeed";
import { buildSapItems, supplierProductCodeWithSource, type SapItemMasterRow } from "@/lib/sapItemMaster";

const sapRow = (over: Partial<SapItemMasterRow>): SapItemMasterRow => ({
  ItemCode: "MARS001", ItemName: "Snickers 50g", FrgnName: null, ItmsGrpCod: 101, ItmsGrpNam: "Confectionery", FirmCode: 3, FirmName: "-Select Manufacturer-",
  InvntryUom: "PCS", SalUnitMsr: "CTN", BuyUnitMsr: "CTN", NumInSale: 24, NumInBuy: 24, OnHand: 120, IsCommited: 10, OnOrder: 0, AvgPrice: 55.123456789,
  LastPurPrc: 56, CardCode: "  ", CardName: null, SuppCatNum: null, BpCatalogNum: null, BpCatalogCardCode: null, SWW: null, U_UKLItemCode: null, U_EABLItemCode: null, U_ZrepCode: null, ValidFor: "Y", FrozenFor: "N", CreateDate: new Date("2025-03-04T00:00:00Z"), UpdateDate: null,
  SellingPrice: 70, SellingCurrency: "KES", PurchasePrice: null, PurchaseCurrency: null, ...over,
});

describe("the SAP item master mirror", () => {
  it("trims text, reads Y/N flags and keeps one record per item", () => {
    const at = new Date("2026-11-17T08:00:00Z");
    const items = buildSapItems([sapRow({}), sapRow({ ItemName: "dup" }), sapRow({ ItemCode: " ", ItemName: "no code" }), sapRow({ ItemCode: "UKL9", CardCode: " S-0141 ", ValidFor: "N", FrozenFor: "Y" })], at);
    expect(items.map((i) => i.itemCode)).toEqual(["MARS001", "UKL9"]);
    expect(items[0]).toMatchObject({ itemName: "Snickers 50g", preferredSupplierCode: null, active: true, frozen: false, syncedAt: at });
    expect(items[1]).toMatchObject({ preferredSupplierCode: "S-0141", active: false, frozen: true });
  });
});

describe("the Product Master feed", () => {
  it("defaults to served columns plus the three the script makes", () => {
    for (const column of PRODUCT_MASTER_FEED.defaultColumns) {
      expect([...PRODUCT_FEED_COLUMNS, ...PRODUCT_SUPPLIER_COLUMNS]).toContain(column);
    }
    expect(parseFeedColumns("Item Code|Supplier Code|Principal", PRODUCT_FEED_COLUMNS, ["Item Code"])).toEqual(["Item Code", "Principal"]);
  });

  it("writes CSV with the dashboard principal, the last receipt, dates and Y/N", () => {
    const [mars, hcm] = buildSapItems([sapRow({}), sapRow({ ItemCode: "HCM12", ItemName: "Bleach 1L", AvgPrice: null })], new Date()) as unknown as SapItem[];
    const data: ProductMasterData = {
      items: [mars, hcm],
      principals: new Map([["MARS001", "Mars"]]),
      lastReceipts: new Map([["HCM12", { supplierCode: "S-0230", supplierName: "Highchem Ltd", docDate: new Date("2026-11-02T00:00:00Z") }]]),
      syncedAt: null,
    };
    const csv = productMasterCsv(data, ["Item Code", "Principal", "Manufacturer", "Average Cost", "Last Received Supplier Code", "Last Received Date", "Active", "Created Date", "Supplier Code"]);
    expect(csv.split("\r\n")).toEqual([
      "Item Code,Principal,Manufacturer,Average Cost,Last Received Supplier Code,Last Received Date,Active,Created Date",
      "MARS001,Mars,'-Select Manufacturer-,55.123457,,,Y,2025-03-04",
      "HCM12,Highchem,'-Select Manufacturer-,,S-0230,2026-11-02,Y,2025-03-04",
    ]);
  });

  it("takes each item's supplier product code from the field its brand uses", () => {
    const rows: Partial<SapItemMasterRow>[] = [
      { ItemCode: "UKL1", U_UKLItemCode: " 64972360 ", SWW: "111" },
      { ItemCode: "UKL2", SWW: "65445619" },
      { ItemCode: "KMFY1", FrgnName: "DOVBB0032", U_UKLItemCode: "UI000002" },
      { ItemCode: "UDV1", U_EABLItemCode: "709246" },
      { ItemCode: "WEET1", U_EABLItemCode: "t", SWW: "1262" },
      { ItemCode: "MARS1", U_ZrepCode: "397657", SWW: "MARS1" },
      { ItemCode: "UP1", SWW: "32446826", FrgnName: "999" },
      { ItemCode: "BIC1", FrgnName: "502418", SWW: "BIC1" },
      { ItemCode: "TPL1", FrgnName: "tpl2", SWW: "1259" },
      { ItemCode: "TPL2", SWW: "TPL2" },
      { ItemCode: "BIC2", FrgnName: "000000" },
      { ItemCode: "NES1", SuppCatNum: "N-77" },
      { ItemCode: "BIC3", SuppCatNum: "S-1", FrgnName: "502420" },
    ];
    const items = buildSapItems(rows.map((over) => sapRow(over)), new Date());
    expect(Object.fromEntries(items.map((i) => [i.itemCode, i.supplierProductCode]))).toEqual({
      UKL1: "64972360", UKL2: "65445619", KMFY1: "DOVBB0032", UDV1: "709246", WEET1: null, MARS1: "397657", UP1: "32446826",
      BIC1: "502418", TPL1: "1259", TPL2: null, BIC2: null, NES1: "N-77", BIC3: "S-1",
    });
  });

  it("serves both SAP sources: Supplier Product Code from SuppCatNum (then the brand's field) and the BP Catalog Number", () => {
    const rows: Partial<SapItemMasterRow>[] = [
      { ItemCode: "NES1", SuppCatNum: "N-77", BpCatalogNum: "SUP-1", BpCatalogCardCode: "S-0058" },
      { ItemCode: "NES2", BpCatalogNum: " SUP-2 ", BpCatalogCardCode: " S-0058 " },
      { ItemCode: "MARS1", BpCatalogNum: "OSCN-9", BpCatalogCardCode: "S-0124", U_ZrepCode: "397657" },
      { ItemCode: "NES3", BpCatalogCardCode: "S-0058" },
    ];
    const sapCodes = new Set(rows.map((r) => r.ItemCode!.toUpperCase()));
    const items = buildSapItems(rows.map((over) => sapRow(over)), new Date());
    expect(Object.fromEntries(items.map((i) => [i.itemCode, [i.supplierProductCode, i.bpCatalogNumber, i.bpCatalogSupplierCode]]))).toEqual({
      NES1: ["N-77", "SUP-1", "S-0058"], NES2: [null, "SUP-2", "S-0058"], MARS1: ["397657", "OSCN-9", "S-0124"], NES3: [null, null, null],
    });
    expect(rows.map((r) => supplierProductCodeWithSource(sapRow(r), sapCodes)?.field ?? null)).toEqual(["SuppCatNum", null, "U_ZrepCode", null]);
    const data: ProductMasterData = { items: items as unknown as SapItem[], principals: new Map(), lastReceipts: new Map(), syncedAt: null };
    expect(productMasterCsv(data, ["Item Code", "Supplier Product Code", "BP Catalog Number", "BP Catalog Supplier Code"]).split("\r\n")[2]).toBe("NES2,,SUP-2,S-0058");
    expect(PRODUCT_MASTER_FEED.defaultColumns).not.toContain("SuppCatNum");
    expect(PRODUCT_MASTER_FEED.defaultColumns).toEqual(expect.arrayContaining(["Supplier Product Code", "BP Catalog Number", "BP Catalog Supplier Code"]));
    expect(powerQueryScript({ baseUrl: "https://pinefrostdb.com", feed: PRODUCT_MASTER_FEED, key: "pfk_abc" })).toContain('{"BP Catalog Number", type text}');
  });

  it("serves the supplier product code as text, in the feed and the script", () => {
    const [item] = buildSapItems([sapRow({ U_ZrepCode: "0397657" })], new Date()) as unknown as SapItem[];
    const data: ProductMasterData = { items: [item], principals: new Map(), lastReceipts: new Map(), syncedAt: null };
    expect(productMasterCsv(data, ["Item Code", "Supplier Product Code"]).split("\r\n")).toEqual(["Item Code,Supplier Product Code", "MARS001,0397657"]);
    expect(PRODUCT_MASTER_FEED.defaultColumns).toContain("Supplier Product Code");
    expect(powerQueryScript({ baseUrl: "https://pinefrostdb.com", feed: PRODUCT_MASTER_FEED, key: "pfk_abc" })).toContain('{"Supplier Product Code", type text}');
  });

  it("writes a script with no period, the supplier inputs requested and the prefix list embedded", () => {
    const script = powerQueryScript({ baseUrl: "https://pinefrostdb.com", feed: PRODUCT_MASTER_FEED, key: "pfk_abc" });
    expect(script).not.toContain("Period");
    expect(script).toContain("Raw = Table.PromoteHeaders(Source, [PromoteAllScalars = true]),");
    expect(script).toContain('Promoted = Table.TransformColumnNames(Raw, each Text.Trim(Text.Replace(_, Character.FromNumber(65279), ""))),');
    expect(script).toContain('RelativePath = "api/feeds/product-master",');
    expect(script).toContain('Query = [columns = Text.Combine(Requested, "|"), principals = Text.Combine(Principals, "|")],');
    expect(script).toContain('Requested = List.Distinct(List.RemoveItems(Columns, {"Supplier Code", "Supplier", "Supplier Code Source"}) & {"Item Code", "Preferred Supplier Code"');
    expect(script).toContain('{"UP", "S-0046", "Upfield", true}');
    expect(script).toContain('{"HCM", "S-0230", "Highchem", false}');
    for (const row of ['{"TR", "S-0229", "Trade Roots", false}', '{"WEET", "S-0099", "Weetabix", false}', '{"MEGA", "S-0079", "Mega Wholesalers", false}', '{"UDV", "S-0074", "UDV (Kenya)", false}']) expect(script).toContain(row);
    expect(script.match(/\{"[A-Z]+", "S-\d{4}", "[^"]+", (true|false)\}/g)).toHaveLength(PRODUCT_SUPPLIER_PREFIXES.length);
    expect(PRODUCT_SUPPLIER_PREFIXES.filter((p) => p.overridesSap).map((p) => p.prefix).sort()).toEqual(["GDJ", "MOV", "SUN", "UP"]);
    expect(script).toContain('{"MOV", "S-0092", "Movit", true}');
    // Order: the prefix rows that override SAP, SAP's preferred supplier, the prefix list, then the last goods receipt (a receipt can be a freight vendor).
    const order = ['Source = "Prefix list (overrides SAP)"', 'Source = "SAP preferred supplier"', 'Source = "Prefix list"]', 'Source = "SAP last goods receipt"', 'Source = "Not found"'].map((s) => script.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(script).toContain("Selected = Table.SelectColumns(Suppliers, Columns, MissingField.UseNull),");
    expect(script).toContain("Renamed = Table.RenameColumns(Selected, Renames, MissingField.Ignore),");
    expect(script).toContain('Blanks = Table.ReplaceValue(Renamed, "", null, Replacer.ReplaceValue, {"Item Group Code", "Manufacturer Code",');
    expect(script).toContain("Typed = Table.TransformColumnTypes(Blanks, {");
    expect(script).toContain('{"Created Date", type date}');
    expect(script).toContain('{"On Hand Qty", type number}');
    expect(script).toContain('{"Supplier Code", type text}');
  });

  it("lists every prefix once", () => {
    const prefixes = PRODUCT_SUPPLIER_PREFIXES.map((p) => p.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});
