import { beforeEach, describe, expect, it, vi } from "vitest";

interface Stored { id: string; month: Date; userId: string; repName: string; principal: string; lineItem: string; value: number | null; volume: number | null; [key: string]: unknown }
const store = vi.hoisted(() => ({ targets: [] as Stored[], audit: [] as Record<string, unknown>[] }));

vi.mock("@/lib/db", () => {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([key, want]) => {
      if (want === undefined) return true;
      if (key === "OR") return (want as Record<string, unknown>[]).some((w) => matches(row, w));
      if (want instanceof Date) return (row[key] as Date).getTime() === want.getTime();
      if (want && typeof want === "object") {
        const op = want as { in?: unknown[]; equals?: string };
        return op.in ? op.in.includes(row[key]) : String(row[key]).toLowerCase() === op.equals!.toLowerCase();
      }
      return row[key] === want;
    });
  const db = {
    repTarget: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => store.targets.filter((t) => matches(t, where)),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => store.targets.find((t) => matches(t, where)) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(store.targets.find((t) => t.id === where.id)!, data),
      create: async ({ data }: { data: Stored }) => store.targets.push({ ...data, id: `new${store.targets.length}` }),
      createMany: async ({ data }: { data: Stored[] }) => data.forEach((d) => store.targets.push({ ...d, id: `new${store.targets.length}` })),
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => void (store.targets = store.targets.filter((t) => !matches(t, where))),
    },
    repTargetAuditLog: {
      createMany: async ({ data }: { data: Record<string, unknown>[] }) => void store.audit.push(...data),
      findMany: async ({ where }: { where: Record<string, unknown> }) => store.audit.filter((a) => matches(a, where)),
    },
    employeeMaster: { findUnique: async ({ where }: { where: { employeeCode: string } }) => (where.employeeCode === "631" ? { pineName: "Angela  Ngina" } : null) },
  };
  return { prisma: { ...db, $transaction: async (work: unknown) => (typeof work === "function" ? work(db) : Promise.all(work as Promise<unknown>[])) } };
});

import { workingDaysOf } from "@/lib/repReport/calendar";
import { buildRoster } from "@/lib/repReport/names";
import { editsReplacedBy, replaceTargets, sapCodesByName, saveTargetEdits, targetIdentity, type TargetRosterEntry } from "@/lib/repReport/targetAdmin";
import { dayFigures, editedSinceUpload, formatFigure, lineLabel, parseFigure, readTargetEdits, TargetEditError } from "@/lib/repReport/targetTable";
import type { TargetLine } from "@/lib/repReport/types";

const DEC = new Date("2026-12-01T00:00:00Z");
const empty = { volume: null, value: null, lppc: null, dropSize: null, coverage: null, productivity: null };
const stored = (over: Partial<Stored>): Stored => ({ ...empty, id: "a", month: DEC, userId: "631", repName: "Angela Ngina", principal: "Suntory-Nairobi", lineItem: "MTD", value: 1000, inferred: true, ...over });
const line = (over: Partial<TargetLine>): TargetLine => ({ ...empty, month: "2026-12", userId: "631", repName: "Angela Ngina", principal: "Suntory-Nairobi", lineItem: "MTD", value: 5, inferred: false, ...over });
const edits = (over: object) => readTargetEdits({ updates: [], removes: [], ...over });

beforeEach(() => {
  store.targets = [stored({}), stored({ id: "b", lineItem: "PET", value: 200 }), stored({ id: "c", principal: "Bidco-Nyeri", value: 300 })];
  store.audit = [];
});

describe("figures typed into the table", () => {
  it("reads thousands separators, and refuses what could be misread", () => {
    expect([parseFigure("1,250,000"), parseFigure(" 12.5 "), parseFigure("0"), parseFigure(".5")]).toEqual([1_250_000, 12.5, 0, 0.5]);
    expect(parseFigure("  ")).toBeNull();
    for (const bad of ["1,5", "12,34", "-3", "1e5", "ten", "1.2.3"]) expect(parseFigure(bad)).toBeUndefined();
    expect(parseFigure(formatFigure(19230.769))).toBe(19230.77);
  });
  it("names the standing lines", () => {
    expect([lineLabel("MTD"), lineLabel("DAILY"), lineLabel("PET")]).toEqual(["Whole month", "One working day", "PET"]);
  });
  it("works the day out from the month and its working days, keeping averages as they are", () => {
    expect(workingDaysOf("2026-12")).toBe(24); // 27 without Sundays, less Jamhuri Day, Christmas and Boxing Day
    expect(dayFigures({ volume: 240, value: 600_000, lppc: 3, dropSize: 4, coverage: 48, productivity: null }, 24)).toEqual({ volume: 10, value: 25_000, lppc: 3, dropSize: 4, coverage: 2, productivity: null });
  });
  it("refuses a save it cannot trust", () => {
    expect(() => readTargetEdits(null)).toThrow(TargetEditError);
    expect(() => edits({ updates: [{ id: "a", figures: { userId: 5 } }] })).toThrow(/not a target figure/);
    expect(() => edits({ updates: [{ id: "a", figures: { value: -1 } }] })).toThrow(/zero or more/);
    expect(() => edits({ updates: [{ figures: { value: 1 } }] })).toThrow(TargetEditError);
    expect(() => edits({ add: { month: "2026-13", userId: "1", principal: "x", figures: { value: 1 } } })).toThrow(TargetEditError);
    expect(() => edits({ add: { month: "2026-12", userId: "1", principal: "x", figures: {} } })).toThrow(/at least one figure/);
  });
});

describe("who a target is for", () => {
  const person = (over: Partial<TargetRosterEntry>): TargetRosterEntry => ({ employeeCode: "1", pineName: "", sapName: "", absolutePrincipal: "", salesRole: "", workGroup: null, region: null, teamLeader: null, active: true, sapSlpCode: null, ...over });
  const roster = buildRoster([
    person({ employeeCode: "631", pineName: "Angela Ngina", sapName: "Angela Ngina", sapSlpCode: 44 }),
    person({ employeeCode: "1037", pineName: "Derrick Mokaya", sapName: "Van Eagle" }),
    person({ employeeCode: "787", pineName: "Brian Mwaura", sapName: "Brian Mwaura" }),
    person({ employeeCode: "904", pineName: "Alex Kasina", sapName: "Alex Kasina" }),
    person({ employeeCode: "474", pineName: "Risper Ondimu", sapName: "Risper Ondimu", sapSlpCode: 60 }),
    person({ employeeCode: "1175", pineName: "Stella Kasyoka", sapName: "Stella Kasyoka" }),
  ]);
  const codes = sapCodesByName([["44", "Angela Ngina"], ["60", "Risper Ondimu"], ["90", "Van  Eagle"], ["71", "Brian Mwaura"], ["191", "Brian Mwaura"], ["179", "Rhodah Mwikali"]].map(([sourceKey, displayName]) => ({ sourceKey, displayName })));
  const who = (userId: string, repName: string, month = "2026-12") => targetIdentity({ month, userId, repName }, roster, codes);

  it("gives the SAP name and code the roster links", () => {
    expect(who("631", "angela ngina")).toEqual({ sfaName: "Angela Ngina", workbookName: null, onRoster: true, sapName: "Angela Ngina", sapCode: "44", distributor: null });
    expect(who("1037", "Derrick Mokaya")).toMatchObject({ sapName: "Van Eagle", sapCode: "90" });
  });
  it("follows a rep onto their van, from the first whole month", () => {
    expect(who("474", "Risper Ondimu", "2026-10")).toMatchObject({ sapName: "Risper Ondimu", sapCode: "60" });
    expect(who("474", "Risper Ondimu", "2026-11")).toMatchObject({ sapName: "Van Eagle", sapCode: "90" });
  });
  it("shows a user id the workbook and the roster disagree on, and every code of a name SAP has twice", () => {
    expect(who("787", "Brian Otieno")).toMatchObject({ sfaName: "Brian Mwaura", workbookName: "Brian Otieno", sapCode: "71, 191" });
  });
  it("does not pass a roster name off as a SAP account", () => {
    expect(who("904", "Alex Kasina")).toMatchObject({ onRoster: true, sapName: null, sapCode: null });
    expect(who("1175", "Stella Kasyoka")).toMatchObject({ sapName: null, distributor: "Almart" });
    expect(who("484", "Rhodah Mwikali")).toMatchObject({ onRoster: false, sapName: "Rhodah Mwikali", sapCode: "179" });
  });
});

describe("saving", () => {
  it("changes only the figures typed, and records what moved", async () => {
    const done = await saveTargetEdits(edits({ updates: [{ id: "a", figures: { value: 1500 } }, { id: "b", figures: { value: 200 } }], removes: ["c"] }), "admin");
    expect(done).toEqual({ updated: 1, removed: 1, added: 0, productLines: 0 });
    expect(store.targets).toHaveLength(2);
    expect(store.targets[0]).toMatchObject({ value: 1500, volume: null, inferred: false });
    expect(store.targets[1]).toMatchObject({ inferred: true });
    expect(store.audit.map((a) => [a.action, a.principal, a.changes])).toEqual([
      ["UPDATE", "Suntory-Nairobi", { value: { old: 1000, new: 1500 } }],
      ["DELETE", "Bidco-Nyeri", { value: { old: 300, new: null } }],
    ]);
  });
  it("removes a rep's product lines and old daily row with their target, and nothing else", async () => {
    store.targets.push(stored({ id: "d", lineItem: "DAILY", value: 40 }), stored({ id: "e", month: new Date("2026-11-01T00:00:00Z") }), stored({ id: "f", userId: "7" }));
    expect(await saveTargetEdits(edits({ removes: ["a"] }), "admin")).toMatchObject({ removed: 1, productLines: 1 });
    expect(store.targets.map((t) => t.id)).toEqual(["c", "e", "f"]);
    expect(store.audit.map((a) => [a.action, a.lineItem])).toEqual([["DELETE", "MTD"], ["DELETE", "PET"]]);
  });
  it("refuses a target that was replaced meanwhile, saving nothing", async () => {
    await expect(saveTargetEdits(edits({ updates: [{ id: "a", figures: { value: 1 } }, { id: "gone", figures: { value: 1 } }] }), "admin")).rejects.toThrow(/Reload/);
    expect(store.targets[0].value).toBe(1000);
  });
  it("adds a target under the roster's name and the dashboard's principal, once", async () => {
    const add = { month: "2026-12", userId: "631", principal: "Afripop-Nairobi", figures: { value: 50 } };
    await saveTargetEdits(edits({ add }), "admin");
    expect(store.targets.at(-1)).toMatchObject({ repName: "Angela Ngina", principal: "Bidco-Nairobi", lineItem: "MTD", value: 50 });
    await expect(saveTargetEdits(edits({ add }), "admin")).rejects.toThrow(/already has a target/);
    await expect(saveTargetEdits(edits({ add: { ...add, principal: "Suntory-Nairobi" } }), "admin")).rejects.toThrow(/already has a target/);
    await expect(saveTargetEdits(edits({ add: { ...add, userId: "9" } }), "admin")).rejects.toThrow(/not on the roster/);
  });
});

describe("loading a workbook over hand edits", () => {
  it("lists only the edits it would undo, and none once a workbook has replaced them", async () => {
    await saveTargetEdits(edits({ updates: [{ id: "a", figures: { value: 1500 } }, { id: "c", figures: { value: 9 } }] }), "admin");
    await saveTargetEdits(edits({ updates: [{ id: "a", figures: { value: 1600 } }] }), "admin");
    expect((await editsReplacedBy([line({})])).map((e) => [e.repName, e.principal, e.lineItem, e.month])).toEqual([["Angela Ngina", "Suntory-Nairobi", "MTD", "2026-12"]]);
    await replaceTargets([line({})], "admin");
    expect(await editsReplacedBy([line({})])).toEqual([]);
    expect(store.targets.map((t) => [t.principal, t.value])).toEqual([["Bidco-Nyeri", 9], ["Suntory-Nairobi", 5]]);
    expect(store.audit.at(-1)).toMatchObject({ action: "UPLOAD", changes: { rows: 1 } });
  });
  it("keeps the months and principals apart", () => {
    const at = (action: string, month: string) => ({ action, month, principal: "Suntory-Nairobi", userId: "1", repName: "A", lineItem: "MTD" });
    expect(editedSinceUpload([at("UPDATE", "2026-11"), at("UPDATE", "2026-12"), at("UPLOAD", "2026-12")]).map((e) => e.month)).toEqual(["2026-11"]);
  });
});
