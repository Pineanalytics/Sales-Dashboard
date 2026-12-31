import { describe, expect, it } from "vitest";
import { buildRepReport, type BuildInput } from "@/lib/repReport/build";
import { isSellingDay, monthCalendar } from "@/lib/repReport/calendar";
import type { FieldFact, MonthFacts, SapFact } from "@/lib/repReport/facts";
import { changesOver, sellsForDistributor, vanOf } from "@/lib/repReport/assignments";
import { visibility } from "@/lib/repReport/load";
import { DATA_FEEDS, feedsForKey, powerQueryScript } from "@/lib/dataFeedScript";
import { repFeedCsv, resolveRepFeedPeriod } from "@/lib/repReport/feed";
import { REP_REPORT_FEEDS, REP_REPORT_PACK } from "@/lib/repReport/feedDefinitions";
import { compareMetrics, coverageMetrics, salesMetrics, sumCompare, sumTargets } from "@/lib/repReport/metrics";
import { buildRoster, canonicalPrincipal, repKey, salesRepOf, type RosterEntry } from "@/lib/repReport/names";
import { coverageByRep } from "@/lib/repReport/repCoverage";
import { readRepReportQuery } from "@/lib/repReport/request";
import { summarizeClasses, summarizeDays } from "@/lib/repReport/summary";
import { parseMonth, parseRepTargetRows, RepTargetsParseError } from "@/lib/repReport/targets";
import type { TargetLine } from "@/lib/repReport/types";

const person = (over: Partial<RosterEntry>): RosterEntry => ({ employeeCode: "1", pineName: "", sapName: "", absolutePrincipal: "Suntory-Nairobi", salesRole: "Primary Sales", workGroup: "TDR", region: "Nairobi", teamLeader: "Lead", active: true, ...over });
const roster = buildRoster([
  person({ employeeCode: "631", pineName: "Angela Ngina", sapName: "Angela Ngina" }),
  person({ employeeCode: "10", pineName: "Tonny Juma", sapName: "Van Ostrich", workGroup: "FSR" }),
  person({ employeeCode: "11", pineName: "Michael Mwendwa", sapName: "Van Ostrich", workGroup: "FSR" }),
  person({ employeeCode: "Tonny Juma", pineName: "Tonny Juma", sapName: "Tonny Juma" }),
  person({ employeeCode: "20", pineName: "Indirect Rep", sapName: "Admin Nairobi", salesRole: "Secondary Sales", absolutePrincipal: "Mars-Nairobi" }),
  person({ employeeCode: "1037", pineName: "Derrick Mokaya", sapName: "Van Eagle", region: "Eastern" }),
  person({ employeeCode: "474", pineName: "Risper Ondimu", sapName: "Risper Ondimu", workGroup: "KAMs" }),
  person({ employeeCode: "1244", pineName: "Innocent Matara", sapName: "Innocent Matara" }),
  person({ employeeCode: "1175", pineName: "Stella Kasyoka", sapName: "Stella Kasyoka", salesRole: "Secondary Sales", absolutePrincipal: "Weetabix-Nairobi" }),
  person({ employeeCode: "PFL031", pineName: "PFL031-ISAAC", sapName: "PFL031-ISAAC", absolutePrincipal: "EABL-Nyahururu" }),
]);

const sap = (over: Partial<SapFact>): SapFact => ({ date: "2026-09-01", salesperson: "Angela Ngina", principal: "Suntory-Nairobi", itemCode: null, itemName: null, classification: null, credit: false, cases: 10, value: 1000, ...over });
const field = (over: Partial<FieldFact>): FieldFact => ({ level: "month", system: "PINE", rep: "Angela Ngina", brand: "Suntory", date: null, classification: null, channel: null, segment: null, region: null, territory: null, outlets: 4, buyingCalls: 5, lines: 12, cases: 12, value: 1200, vanValue: 0, notInSapOrders: 0, notInSapValue: 0, ...over });
const target = (over: Partial<TargetLine>): TargetLine => ({ month: "2026-09", userId: "631", repName: "angela ngina", principal: "Suntory-Nairobi", lineItem: "MTD", volume: 20, value: 2600, lppc: 3, dropSize: 4, coverage: 40, productivity: 30, inferred: false, ...over });
const facts = (over: Partial<MonthFacts>): MonthFacts => ({ month: "2026-09", sap: [], field: [], visits: [], logGaps: {}, placed: [], matches: [], noSaleOutlets: [], ...over });
const build = (month: Partial<MonthFacts>, over: Partial<BuildInput> = {}) => buildRepReport({ facts: [facts(month)], calendars: [monthCalendar("2026-09", "2026-09-30", "2026-12-29")], targets: [], roster, keepPrincipal: () => true, keepRep: () => true, ...over });

describe("names", () => {
  it("spells the workbook's principals as the dashboard does", () => {
    expect(canonicalPrincipal("Afripop-Nyeri")).toBe("Bidco-Nyeri");
    expect(canonicalPrincipal("Ukl-Intl.-Nairobi")).toBe("Ukl-Intl-Nairobi");
    expect(canonicalPrincipal("Suntory")).toBe("Suntory-Nairobi");
    expect(canonicalPrincipal(" suntory - nyeri")).toBe("Suntory-Nyeri");
  });
  it("matches an EABL rep on the code at the start of the name", () => {
    expect(repKey("EABL", "PFL031-ISAAC NJOROGE")).toBe(repKey("EABL", "pfl31 Isaac"));
    expect(repKey("PINE", " Tonny  JUMA")).toBe("PINE|tonny juma");
  });
  it("puts a van rep's own invoices under the van", () => {
    expect(salesRepOf(roster, "Tonny Juma")).toBe("Van Ostrich");
    expect(salesRepOf(roster, "Van Ostrich")).toBe("Van Ostrich");
    expect(salesRepOf(roster, "Indirect Rep")).toBe("Indirect Rep");
    expect(salesRepOf(roster, "Someone New")).toBe("Someone New");
  });
});

describe("calendar", () => {
  it("counts Monday to Saturday and leaves holidays out", () => {
    expect(isSellingDay("2026-09-05")).toBe(true);
    expect(isSellingDay("2026-09-06")).toBe(false);
    expect(isSellingDay("2026-12-25")).toBe(false);
    expect(monthCalendar("2026-09", null, "2026-12-29")).toMatchObject({ workingDays: 26, worked: 26, toGo: 0, inProgress: false });
  });
  it("counts an open month up to the last day SAP holds", () => {
    const c = monthCalendar("2026-12", "2026-12-28", "2026-12-29");
    expect(c.inProgress).toBe(true);
    expect(c.worked + c.toGo).toBe(c.workingDays);
    expect(c.toGo).toBe(3);
    expect(monthCalendar("2027-01", "2026-12-28", "2026-12-29").worked).toBe(0);
  });
});

describe("targets workbook", () => {
  const header = ["RowID", "UserID", "Name", "Principal", "LineItem", "MTD_Vol", "MTD_Value", "LPPC", "Dropsize", "Coverage", "Productivity", "Inferred", "TargetMonth"];
  const nov = 46327; // 1 Nov 2026
  const read = (...rows: unknown[][]) => parseRepTargetRows([{ name: "Other", rows: [["UserID", "Name"]] }, { name: "TargetsRaw", rows: [header, ...rows] }]);
  it("reads the month in each form it is typed", () => {
    expect(parseMonth(nov)).toBe("2026-11");
    expect(parseMonth("2026-12-01")).toBe("2026-12");
    expect(parseMonth("Dec 2026")).toBe("2026-12");
    expect(parseMonth("soon")).toBeNull();
  });
  it("keeps the user id, the dashboard's principal and an empty figure as empty", () => {
    const { rows, warnings } = read([1, 631, " Angela  Ngina ", "Afripop-Nairobi", "mtd", 10, "1,500", null, "", 40, null, false, nov], [2, 631, "Angela Ngina", "Afripop-Nairobi", "PET", 3, 200, 1, 1, 1, 1, false, nov]);
    expect(warnings).toEqual([]);
    expect(rows[0]).toEqual({ month: "2026-11", userId: "631", repName: "Angela Ngina", principal: "Bidco-Nairobi", lineItem: "MTD", volume: 10, value: 1500, lppc: null, dropSize: null, coverage: 40, productivity: 30, inferred: false });
    expect(rows[1].lineItem).toBe("PET");
  });
  it("takes the larger of two DAILY rows as the month when MTD is missing", () => {
    const { rows, warnings } = read([1, 1223, "F", "Weetabix-Nairobi", "DAILY", 15000, 8000000, 3, 4, 60, 45, false, nov], [2, 1223, "F", "Weetabix-Nairobi", "DAILY", 600, 320000, 3, 4, 10, 7, false, nov]);
    expect(rows.map((r) => [r.lineItem, r.value])).toEqual([["MTD", 8000000]]);
    expect(warnings).toHaveLength(1);
  });
  it("leaves out a DAILY row that has its month", () => {
    const { rows, warnings } = read([1, 5, "F", "Weetabix-Nairobi", "MTD", 25, 2500, 3, 4, 10, 7, false, nov], [2, 5, "F", "Weetabix-Nairobi", "DAILY", 1, 90, 3, 4, 10, 7, false, nov]);
    expect(rows.map((r) => [r.lineItem, r.value])).toEqual([["MTD", 2500]]);
    expect(warnings).toEqual([]);
  });
  it("works the month out from a lone DAILY row", () => {
    const { rows } = read([1, 5, "F", "Weetabix-Nairobi", "DAILY", 1, 100, 3, 4, 10, 7, false, nov]);
    expect(rows.find((r) => r.lineItem === "MTD")).toMatchObject({ value: 2500, inferred: true, lppc: 3 });
  });
  it("refuses a file without the sheet", () => {
    expect(() => parseRepTargetRows([{ name: "Sheet1", rows: [["a"]] }])).toThrow(RepTargetsParseError);
  });
});

describe("report", () => {
  it("nets credit notes off the actual sales and sets them against the target", () => {
    const r = build({ sap: [sap({}), sap({ credit: true, cases: -2, value: -200 })] }, { targets: [target({}), target({ lineItem: "DAILY", volume: 1, value: 90 })] });
    expect(r.sales).toHaveLength(1);
    expect(r.targets.map((t) => [t.lineItem, t.value])).toEqual([["MTD", 2600], ["DAILY", 100]]);
    expect(r.sales[0]).toMatchObject({ salesRep: "Angela Ngina", userIds: ["631"], actualCases: 8, actualValue: 800, targetValue: 2600, dailyTargetValue: 100 });
    expect(r.compare[0]).toMatchObject({ invoicedValue: 1000, creditValue: -200, sapValue: 800 });
  });
  it("adds a van's two reps and their targets on the van's line, and keeps their coverage apart", () => {
    const r = build(
      { sap: [sap({ salesperson: "Van Ostrich" }), sap({ salesperson: "Tonny Juma", value: 50, cases: 1 })], field: [field({ rep: "Tonny Juma", value: 600, vanValue: 600 }), field({ rep: "Michael Mwendwa", value: 500, vanValue: 500 })] },
      { targets: [target({ userId: "10", repName: "Tonny Juma" }), target({ userId: "11", repName: "Michael Mwendwa" })] },
    );
    expect(r.sales).toHaveLength(1);
    expect(r.sales[0]).toMatchObject({ salesRep: "Van Ostrich", group: "Van", reps: ["Michael Mwendwa", "Tonny Juma"], actualValue: 1050, targetValue: 5200 });
    expect(r.compare[0]).toMatchObject({ sfaValue: 1100, vanValue: 1100, sapValue: 1050 });
    expect(r.coverage.map((c) => [c.rep, c.targetCoverage])).toEqual([["Michael Mwendwa", 40], ["Tonny Juma", 40]]);
  });
  it("keeps indirect sales out of the comparison", () => {
    const r = build({ field: [field({ rep: "Indirect Rep", brand: "Mars", value: 900 })] });
    expect(r.compare[0]).toMatchObject({ principal: "Mars-Nairobi", sfaValue: 0, indirectValue: 900, group: "Office" });
    expect(compareMetrics(r.compare[0]).status).toBe("Indirect only");
  });
  it("compares only what an SFA holds that month", () => {
    const r = build({ sap: [sap({}), sap({ salesperson: "Van Ostrich", value: 500, cases: 5 }), sap({ principal: "EABL-Nyeri", value: 9000, cases: 9 })], field: [field({})] });
    const by = (principal: string, rep: string) => r.compare.find((c) => c.principal === principal && c.salesRep === rep)!;
    expect(compareMetrics(by("EABL-Nyeri", "Angela Ngina"))).toMatchObject({ status: "No SFA data", valueGap: null, valuePct: null });
    expect(compareMetrics(by("Suntory-Nairobi", "Van Ostrich"))).toMatchObject({ status: "SAP only", casesGap: 5, valueGap: 500 });
    expect(compareMetrics(sumCompare(r.compare))).toMatchObject({ valueGap: 300, valuePct: 125, casesGap: 3, casesPct: 125 });
  });
  it("places a brand where the rep's documents were invoiced", () => {
    const r = build({ field: [field({})], matches: [{ system: "PINE", rep: "Angela Ngina", salesperson: "Angela Ngina", principal: "Suntory-Nyeri", documents: 3 }] });
    expect(r.compare[0].principal).toBe("Suntory-Nyeri");
  });
  it("places a product missing from Product Master by its code, and lists it", () => {
    const r = build({ field: [field({ brand: "?SUN00049|Afripop Lemonade", cases: null, value: 70 })] });
    expect(r.compare[0]).toMatchObject({ principal: "Bidco-Nairobi", sfaValue: 70, sfaCases: null });
    expect(r.unmapped).toEqual([{ code: "SUN00049", name: "Afripop Lemonade", principal: "Bidco", sfaValue: 70, sapValue: 0 }]);
  });
  it("leaves out SAP lines no principal fits, and says what they are worth", () => {
    const r = build({ sap: [sap({}), sap({ principal: "Unallocated", itemCode: "SAF0008", itemName: "Lip care", value: 40 })] });
    expect(r.sales.map((s) => s.actualValue)).toEqual([1000]);
    expect(r.unmapped).toEqual([{ code: "SAF0008", name: "Lip care", principal: null, sfaValue: 0, sapValue: 40 }]);
  });
  it("uses the call log, and estimates coverage only for a month without one", () => {
    const month = { field: [field({}), field({ level: "rep", brand: null, outlets: 6 })], noSaleOutlets: [{ rep: "Angela Ngina", outlets: 9 }] };
    expect(build(month).coverage[0]).toMatchObject({ visited: 15, visitedEstimated: true, visits: null });
    expect(build({ ...month, visits: [{ system: "PINE", rep: "Angela Ngina", date: null, outlets: 20, visits: 31 }] }).coverage[0]).toMatchObject({ visited: 20, visitedEstimated: false, visits: 31 });
  });
  it("says when days are missing from the call log", () => {
    const visits = [{ system: "PINE" as const, rep: "Angela Ngina", date: null, outlets: 20, visits: 31 }];
    const { csv } = repFeedCsv("sap-sfa-coverage", build({ field: [field({})], visits, logGaps: { PINE: 2 } }), ["SFA Rep", "Name", "Coverage Basis"], () => true)!;
    expect(csv.split("\r\n")[1]).toBe("Angela Ngina,Angela Ngina,Call log (2 days missing)");
  });
  it("lists products placed by their code, whose sales are already under a principal", () => {
    const r = build({ field: [field({ brand: "Bidco" })], placed: [{ code: "SUN00049", name: "Afripop Lemonade 12 x 300ml", value: 300 }] });
    expect(r.unmapped).toEqual([{ code: "SUN00049", name: "Afripop Lemonade 12 x 300ml", principal: "Bidco", sfaValue: 300, sapValue: 0 }]);
    expect(r.coverage).toHaveLength(1);
  });
  it("counts a rep's calls and outlets once over all their principals", () => {
    const r = build({
      field: [field({ outletIds: [1, 2, 3, 4], callIds: [11, 12, 13, 14, 15] }), field({ brand: "Weetabix", outlets: 2, buyingCalls: 2, lines: 3, value: 100, outletIds: [4, 5], callIds: [15, 16] })],
      visits: [{ system: "PINE", rep: "Angela Ngina", date: null, outlets: 20, visits: 30 }],
    });
    expect(r.coverage.map((c) => c.visits)).toEqual([30, 30]);
    expect(coverageByRep(r)).toEqual([expect.objectContaining({ rep: "Angela Ngina", principals: ["Suntory-Nairobi", "Weetabix-Nairobi"], visits: 30, visited: 20, bought: 5, buyingCalls: 6, lines: 15, value: 1300 })]);
    const only = repFeedCsv("sap-sfa-coverage-reps", r, ["SFA Rep", "Sales Rep (SAP)", "Principals", "Total Calls", "Buying Calls", "Strike Rate", "SFA Value"], (p) => p.startsWith("Weetabix"))!;
    expect(only.csv.split("\r\n")[1]).toBe("Angela Ngina,Angela Ngina,Weetabix-Nairobi,30,2,6.6667,100");
  });
  it("sets a daily target on each day worked, sold or not", () => {
    const r = build({ sap: [sap({})] }, { targets: [target({})] });
    const days = summarizeDays(r, null);
    expect(days).toHaveLength(26);
    expect(days[0]).toMatchObject({ date: "2026-09-01", sapValue: 1000, targetValue: 100 });
    expect(days[1]).toMatchObject({ sapValue: 0, targetValue: 100 });
    expect(summarizeDays(r, "Nobody")).toEqual([]);
  });
  it("sets targets against the sales of the reps who have one", () => {
    const r = build({ sap: [sap({}), sap({ salesperson: "Van Ostrich", value: 9000 })] }, { targets: [target({})] });
    expect(r.sales.map((s) => [s.salesRep, s.targetedValue])).toEqual([["Angela Ngina", 1000], ["Van Ostrich", null]]);
    expect(summarizeDays(r, null)[0]).toMatchObject({ sapValue: 10000, targetValue: 100, targetedValue: 1000 });
  });
  it("sets a focus line's sales against its own target", () => {
    const r = build({ sap: [sap({ classification: "PET", value: 300, cases: 3 })], field: [field({ level: "line", classification: "PET", outlets: 2 })] }, { targets: [target({ lineItem: "PET", volume: 6, value: 600 })] });
    expect(r.focus).toHaveLength(1);
    expect(r.focus[0]).toMatchObject({ lineItem: "PET", targetValue: 600, actualValue: 300, bought: 2 });
  });
  it("averages customer classes over the months", () => {
    const r = build({ field: [field({ level: "class", channel: "GT", segment: "Kiosk", region: "Nairobi", territory: "CBD" })] });
    const other = { ...r.classes[0], month: "2026-10", outlets: 6 };
    expect(summarizeClasses([r.classes[0], other]).find((c) => c.kind === "class")).toMatchObject({ first: "GT", second: "Kiosk", outlets: 5, value: 2400 });
  });
});

describe("reps the roster alone cannot place", () => {
  const monthly = (month: string, over: Partial<MonthFacts>, more: Partial<BuildInput> = {}) => build({}, { facts: [facts({ month, ...over })], calendars: [monthCalendar(month, "2026-12-28", "2026-12-29")], ...more });
  const line = (r: ReturnType<typeof build>, rep: string) => r.compare.find((c) => c.salesRep === rep);

  it("moves a rep to the van on the day they started on it", () => {
    const risper = { employeeCode: "474" };
    expect([vanOf(risper, "2026-10-21"), vanOf(risper, "2026-10-22"), vanOf(risper, "2026-10"), vanOf(risper, "2026-11")]).toEqual([null, "Van Eagle", null, "Van Eagle"]);
    expect([changesOver(risper, "2026-10"), changesOver(risper, "2026-11"), changesOver({ employeeCode: "1244" }, "2026-10")]).toEqual([true, false, false]);
    expect(vanOf({ employeeCode: "631" }, "2026-11")).toBeNull();
    expect([sellsForDistributor({ employeeCode: "1175" }), sellsForDistributor(risper), sellsForDistributor(null)]).toEqual([true, false, false]);
  });
  it("splits the month of the change by day, and loses or repeats nothing", () => {
    const r = monthly("2026-10", {
      sap: [sap({ date: "2026-10-05", salesperson: "Risper Ondimu", value: 700, cases: 7 }), sap({ date: "2026-10-28", salesperson: "Van Eagle", value: 500, cases: 5 })],
      field: [
        field({ rep: "Risper Ondimu", value: 1000, cases: 10, vanValue: 300, notInSapOrders: 1, notInSapValue: 50 }),
        field({ rep: "Risper Ondimu", level: "day", date: "2026-10-05", value: 700, cases: 7, notInSapOrders: 1, notInSapValue: 50 }),
        field({ rep: "Risper Ondimu", level: "day", date: "2026-10-22", value: 300, cases: 3, vanValue: 300 }),
        field({ rep: "Derrick Mokaya", value: 250, cases: 2, vanValue: 250 }),
        field({ rep: "Derrick Mokaya", level: "day", date: "2026-10-22", value: 250, cases: 2, vanValue: 250 }),
      ],
      visits: [{ system: "PINE", rep: "Risper Ondimu", date: "2026-10-05", outlets: 3, visits: 3 }, { system: "PINE", rep: "Risper Ondimu", date: "2026-10-22", outlets: 4, visits: 4 }],
    }, { targets: [target({ month: "2026-10", userId: "474", repName: "Risper Ondimu", value: 1400 })] });
    expect(line(r, "Risper Ondimu")).toMatchObject({ sfaValue: 700, sfaCases: 7, vanValue: 0, notInSapOrders: 1, notInSapValue: 50, sapValue: 700 });
    expect(line(r, "Van Eagle")).toMatchObject({ sfaValue: 550, sfaCases: 5, vanValue: 550, sapValue: 500, reps: ["Derrick Mokaya", "Risper Ondimu"], mainLocation: "Eastern" });
    expect(r.sales.find((s) => s.salesRep === "Risper Ondimu")).toMatchObject({ targetValue: 1400, targetedValue: 700 });
    expect(r.sales.find((s) => s.salesRep === "Van Eagle")!.targetValue).toBeNull();
    expect(r.coverage.find((c) => c.rep === "Risper Ondimu")).toMatchObject({ salesRep: "Risper Ondimu", value: 1000 });
    expect(r.daily.filter((d) => d.date === "2026-10-22" && d.sfaValue > 0).map((d) => [d.salesRep, d.sfaValue])).toEqual([["Van Eagle", 550]]);
    expect(r.dailyVisits.map((v) => [v.date, v.salesRep, v.visits])).toEqual([["2026-10-05", "Risper Ondimu", 3], ["2026-10-22", "Van Eagle", 4]]);
  });
  it("counts a whole month's sales, target and coverage on the van", () => {
    const r = monthly("2026-11", { sap: [sap({ date: "2026-11-03", salesperson: "Van Falcon" })], field: [field({ rep: "Innocent Matara", value: 900, vanValue: 900 })] }, { targets: [target({ month: "2026-11", userId: "1244", repName: "Innocent Matara" })] });
    expect(r.sales).toHaveLength(1);
    expect(r.sales[0]).toMatchObject({ salesRep: "Van Falcon", group: "Van", userIds: ["1244"], targetValue: 2600, targetedValue: 1000 });
    expect(r.coverage[0]).toMatchObject({ rep: "Innocent Matara", salesRep: "Van Falcon" });
  });
  it("works a van's day target out from its reps' months, whatever day target was stored", () => {
    const of = (userId: string, repName: string, over: Partial<TargetLine> = {}) => target({ month: "2026-11", userId, repName, value: 2500, volume: 25, ...over });
    const r = monthly("2026-11", {}, { targets: [of("1037", "Derrick Mokaya"), of("1037", "Derrick Mokaya", { lineItem: "DAILY", value: 120, volume: 1 }), of("474", "Risper Ondimu"), of("474", "Risper Ondimu", { lineItem: "DAILY", value: 0, volume: null })] });
    expect(r.sales[0]).toMatchObject({ salesRep: "Van Eagle", targetValue: 5000, dailyTargetValue: 200, dailyTargetCases: 2 });
  });
  it("measures a distributor's rep on SFA sales, and keeps them out of the total", () => {
    const weetabix = { principal: "Weetabix-Nairobi" };
    const r = monthly("2026-11", {
      sap: [sap({ ...weetabix, date: "2026-11-02", value: 600 })],
      field: [field({ rep: "Stella Kasyoka", brand: "Weetabix", value: 400, cases: 4 }), field({ rep: "Stella Kasyoka", brand: "Weetabix", level: "day", date: "2026-11-02", value: 400, cases: 4 })],
    }, { targets: [target({ ...weetabix, month: "2026-11", value: 1200 }), target({ ...weetabix, month: "2026-11", userId: "1175", repName: "Stella Kasyoka", value: 1000 })] });
    const stella = r.sales.find((s) => s.salesRep === "Stella Kasyoka")!;
    expect(stella).toMatchObject({ targetBasis: "SFA", actualValue: 0, targetedValue: 400, targetedCases: 4 });
    expect(salesMetrics(stella, r.months[0])).toMatchObject({ valuePct: 40, valueGap: -600, projectedValue: 400 });
    expect(sumTargets(r.sales)).toMatchObject({ targetValue: 1200, targetedValue: 600, valuePct: 50 });
    expect(sumTargets(r.sales, "SFA")).toMatchObject({ targetValue: 1000, targetedValue: 400 });
    expect(line(r, "Stella Kasyoka")).toMatchObject({ sfaValue: 0, indirectValue: 400 });
    expect(summarizeDays(r, null)[0]).toMatchObject({ targetValue: 48, targetedValue: 600, sfaValue: 0 });
    expect(summarizeDays(r, "Stella Kasyoka")[0]).toMatchObject({ targetValue: 40, targetedValue: 400, sfaValue: 400 });
    const { csv } = repFeedCsv("sap-sfa-sales", r, ["Sales Rep (SAP)", "Actual Value", "Value Achieved %", "Target Measured On", "Value Counted To Target"], () => true)!;
    expect(csv).toContain("Stella Kasyoka,0,40,SFA,400");
    expect(csv).toContain("Angela Ngina,600,50,SAP,600");
  });
});

describe("what a session sees", () => {
  const scope = { principals: ["Suntory-Nairobi"], normalizedNames: new Set(["tonny juma", "admin nairobi"]), teamLeaderId: "t", supervisorId: null } as never;
  it("keeps a team leader to their principals and reps, and off the shared office account", () => {
    const v = visibility(scope, []);
    expect(v.keepPrincipal("Suntory-Nairobi")).toBe(true);
    expect(v.keepPrincipal("Mars-Nairobi")).toBe(false);
    expect(v.keepRep(["Van Ostrich", "Tonny Juma"])).toBe(true);
    expect(v.keepRep(["Admin Nairobi", "Someone Else"])).toBe(false);
  });
  it("drops the targets, days and classes of reps out of scope", () => {
    const r = build({ sap: [sap({}), sap({ salesperson: "Van Ostrich" })], field: [field({}), field({ level: "class", channel: "GT", segment: "Kiosk" })] }, { targets: [target({})], ...visibility(scope, []) });
    expect(r.sales.map((s) => s.salesRep)).toEqual(["Van Ostrich"]);
    expect(r.compare.map((s) => s.salesRep)).toEqual(["Van Ostrich"]);
    expect(r.targets).toEqual([]);
    expect(r.coverage).toEqual([]);
    expect(r.classes).toEqual([]);
    expect(r.daily.every((d) => d.salesRep === "Van Ostrich")).toBe(true);
  });
});

describe("ratios", () => {
  it("projects the month and what each day left must bring", () => {
    const c = { month: "2026-12", workingDays: 25, worked: 20, toGo: 5, inProgress: true };
    expect(salesMetrics({ targetBasis: "SAP", targetCases: 100, targetValue: 1000, targetedCases: 50, targetedValue: 700, actualValue: 700 }, c)).toMatchObject({ casesPct: 50, valuePct: 70, timePct: 80, neededPerDay: 60, projectedValue: 875, pace: "Behind" });
    expect(salesMetrics({ targetBasis: "SAP", targetCases: null, targetValue: null, targetedCases: null, targetedValue: null, actualValue: 7 }, c)).toMatchObject({ pace: "No target", neededPerDay: null });
  });
  it("divides lines and cases by the outlets that bought", () => {
    expect(coverageMetrics({ visited: 40, visits: 80, bought: 10, buyingCalls: 20, lines: 30, cases: 50, value: 5000 })).toEqual({ strikePct: 25, productivityPct: 25, lppc: 3, lppcPerCall: 1.5, dropCases: 5, dropCasesPerCall: 2.5, dropValue: 500 });
    expect(coverageMetrics({ visited: null, visits: null, bought: 0, buyingCalls: 0, lines: 0, cases: null, value: 0 }).lppc).toBeNull();
  });
});

describe("SharePoint feeds", () => {
  const report = build(
    { sap: [sap({}), sap({ principal: "Mars-Nairobi", value: 70 })], field: [field({}), field({ level: "class", channel: "GT", segment: "Kiosk" }), field({ level: "day", date: "2026-09-01" })], visits: [{ system: "PINE", rep: "Angela Ngina", date: null, outlets: 20, visits: 31 }] },
    { targets: [target({}), target({ lineItem: "PET", volume: 6, value: 600 })] },
  );
  const all = () => true;
  it("offers every table on the pack's one key, with the same periods", () => {
    expect(feedsForKey("sap-sfa-pack")).toHaveLength(8);
    expect(REP_REPORT_PACK.bundle!.every((id) => DATA_FEEDS.some((f) => f.id === id && !f.bundle))).toBe(true);
    for (const f of REP_REPORT_FEEDS) expect(f.periods).toBe(REP_REPORT_PACK.periods);
  });
  it("serves each table with every column its script asks for", () => {
    for (const id of REP_REPORT_PACK.bundle!) {
      const definition = DATA_FEEDS.find((f) => f.id === id)!;
      expect(new Set(definition.defaultColumns).size).toBe(definition.defaultColumns.length);
      const table = repFeedCsv(id, report, definition.defaultColumns, all)!;
      const [header, first] = table.csv.split("\r\n");
      expect(header).toBe(definition.defaultColumns.join(","));
      expect(table.rows).toBeGreaterThan(0);
      for (const column of definition.dateColumns!) expect(first.split(",")[definition.defaultColumns.indexOf(column)]).toMatch(/^2026-09-\d\d$/);
      expect(table.csv).not.toMatch(/NaN|undefined|Infinity/);
    }
  });
  it("gives figures as numbers in percent units, and a key that joins the targets workbook", () => {
    const { csv } = repFeedCsv("sap-sfa-coverage", report, ["UserID", "Principal", "Strike Rate", "LPPC", "Merge Key"], all)!;
    expect(csv.split("\r\n")[1]).toBe("631,Suntory-Nairobi,16.129,3,631|Suntory-Nairobi|2026-09");
  });
  it("keeps to the key's principals", () => {
    const { csv, rows } = repFeedCsv("sap-sfa-combined", report, ["Principal"], (p) => p.startsWith("Mars"))!;
    expect(rows).toBe(1);
    expect(csv).toBe("Principal\r\nMars-Nairobi\r\n");
  });
  it("works periods out on the Nairobi day", () => {
    const now = new Date("2026-12-31T22:00:00Z"); // 1 January in Nairobi
    expect(resolveRepFeedPeriod("month", now).months).toEqual(["2027-01"]);
    expect(resolveRepFeedPeriod("lastmonth", now).months).toEqual(["2026-12"]);
    expect(resolveRepFeedPeriod("last3", now).months).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(resolveRepFeedPeriod("ytd", new Date("2026-12-29T09:00:00Z")).months).toHaveLength(12);
  });
  it("writes a script that types months as dates and leaves UserID as text", () => {
    const script = powerQueryScript({ baseUrl: "https://example.test", feed: DATA_FEEDS.find((f) => f.id === "sap-sfa-coverage")!, key: "k" });
    expect(script).toContain('{"TargetMonth", type date}');
    expect(script).toContain('{"UserID", type text}');
    expect(script).toContain('{"Strike Rate", type number}');
    expect(script).toContain('RelativePath = "api/feeds/sap-sfa-coverage"');
  });
});

it("checks the query", () => {
  expect(readRepReportQuery(new URLSearchParams("months=2026-12,2026-11&principals=Suntory-Nairobi"))).toEqual({ months: ["2026-11", "2026-12"], principals: ["Suntory-Nairobi"] });
  expect(readRepReportQuery(new URLSearchParams("months=2026-13"))).toHaveProperty("error");
});
