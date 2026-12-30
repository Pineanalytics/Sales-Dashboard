// Joins a month's SAP lines, field sales, calls and targets into the SAP vs SFA report. Pure: facts.ts reads, this adds up.
import { normalizePrincipalKey } from "@/lib/normalize";
import { allocatePrincipal, UNALLOCATED_PRINCIPAL } from "@/lib/principalRules";
import { changesOver, sellsForDistributor, vanOf } from "./assignments";
import { daysOfMonth, isSellingDay } from "./calendar";
import type { MonthFacts, FieldFact } from "./facts";
import { canonicalPrincipal, locationOf, nameKey, OFFICE_ACCOUNT, repKey, rosterRep, salesRepOf, type Roster, type RosterEntry } from "./names";
import { DAILY_LINE, dayFigures, WHOLE_LINE } from "./targetTable";
import type { ClassRow, CompareRow, CoverageRow, DailyRow, DailyVisitRow, FieldSystem, FocusRow, MonthCalendar, RepReport, SalesRow, TargetLine, UnmappedProduct } from "./types";

export interface BuildInput {
  facts: MonthFacts[];
  calendars: MonthCalendar[];
  targets: TargetLine[];
  roster: Roster;
  /** The principals asked for, and those the session may see. */
  keepPrincipal: (principal: string) => boolean;
  /** Whether the session may see a sales rep: their SAP name and the SFA names behind it. */
  keepRep: (names: string[]) => boolean;
}

const UNASSIGNED = "Unassigned";
const isSecondary = (role: string) => /^secondary/i.test(role.trim());
const add = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);
const heaviest = (weights: Map<string, number> | undefined): string | null => {
  if (!weights) return null;
  let best: string | null = null;
  for (const [name, weight] of weights) if (best === null || weight > weights.get(best)!) best = name;
  return best;
};
const weigh = (map: Map<string, Map<string, number>>, key: string, name: string, weight: number) => {
  const inner = map.get(key) ?? map.set(key, new Map()).get(key)!;
  inner.set(name, (inner.get(name) ?? 0) + weight);
};

interface FieldRep {
  system: FieldSystem;
  name: string;
  entry: RosterEntry | null;
  salesRep: string;
}

/** The sales group shown for a rep: a van is a van whatever the roster's work group says. */
function groupOf(salesRep: string, entry: RosterEntry | null): string {
  if (OFFICE_ACCOUNT.test(salesRep)) return "Office";
  if (/\bvan\b|_van_/i.test(salesRep)) return "Van";
  return entry?.workGroup?.trim() || UNASSIGNED;
}

export function buildRepReport({ facts, calendars, targets, roster, keepPrincipal, keepRep }: BuildInput): RepReport {
  const report: RepReport = { months: calendars, sales: [], coverage: [], coverageIds: new Map(), compare: [], focus: [], classes: [], daily: [], dailyVisits: [], targets: [], unmapped: [] };
  const unmapped = new Map<string, UnmappedProduct>();
  const calendarOf = new Map(calendars.map((c) => [c.month, c]));

  for (const month of facts) {
    const monthTargets = targets.filter((t) => t.month === month.month);
    const calendar = calendarOf.get(month.month)!;

    // ---- Who the field reps are in SAP, and where their brands belong --------------------------------------
    const matchedRep = new Map<string, Map<string, number>>();
    const matchedPrincipal = new Map<string, Map<string, number>>();
    for (const m of month.matches) {
      const key = repKey(m.system, m.rep);
      weigh(matchedRep, key, m.salesperson, m.documents);
      weigh(matchedPrincipal, `${key}|${normalizePrincipalKey(m.principal)}`, m.principal, m.documents);
    }
    const repCache = new Map<string, FieldRep>();
    /** Without a date: the name the rep's month as a whole goes under. */
    const fieldRep = (system: FieldSystem, name: string, date: string | null = null): FieldRep => {
      const key = repKey(system, name);
      const entry = repCache.get(key)?.entry ?? rosterRep(roster, system, name);
      const van = system === "PINE" ? vanOf(entry, date ?? month.month) : null;
      const cacheKey = van ? `${key}|${van}` : key;
      const known = repCache.get(cacheKey);
      if (known) return known;
      const invoicedAs = heaviest(matchedRep.get(key));
      // Pine's reps are linked on the roster. The other systems' names reach SAP on the invoices themselves, which is surer.
      const sapName = van ?? (system === "PINE" ? entry?.sapName.trim() || invoicedAs || name : invoicedAs ?? (entry?.sapName.trim() || name));
      const rep = { system, name, entry, salesRep: salesRepOf(roster, sapName) };
      repCache.set(cacheKey, rep);
      return rep;
    };

    /** A principal for a product SAP or Pine sold without one in Product Master: placed by its code, and listed for the admin. */
    const ruled = (code: string, name: string, sfaValue: number, sapValue: number): string => {
      const { principal } = allocatePrincipal(code, name);
      const row = unmapped.get(code) ?? unmapped.set(code, { code, name, principal: principal === UNALLOCATED_PRINCIPAL ? null : principal, sfaValue: 0, sapValue: 0 }).get(code)!;
      row.sfaValue += sfaValue;
      row.sapValue += sapValue;
      return principal;
    };

    for (const p of month.placed) ruled(p.code, p.name, p.value, 0);

    // ---- SAP ----------------------------------------------------------------------------------------------
    const sapLocations = new Map<string, Map<string, number>>(); // salesRep|brand -> principal by sales
    for (const f of month.sap) {
      if (f.principal.toLowerCase().startsWith("unallocated")) continue;
      weigh(sapLocations, `${nameKey(salesRepOf(roster, f.salesperson))}|${normalizePrincipalKey(f.principal)}`, f.principal, Math.abs(f.value));
    }
    const placeBrand = (salesRep: string, brand: string, entry: RosterEntry | null, key?: string): string => {
      const brandKey = normalizePrincipalKey(brand);
      const own = entry?.absolutePrincipal ?? "";
      return (
        (key ? heaviest(matchedPrincipal.get(`${key}|${brandKey}`)) : null) ??
        heaviest(sapLocations.get(`${nameKey(salesRep)}|${brandKey}`)) ??
        (normalizePrincipalKey(own) === brandKey ? own : canonicalPrincipal(`${brand}-${locationOf(own) ?? "Nairobi"}`))
      );
    };

    // One entry per sales rep and principal, holding everything the sales, compare and focus rows need.
    interface Unit {
      principal: string;
      salesRep: string;
      reps: Map<string, RosterEntry | null>;
      userIds: Set<string>;
      sales: SalesRow;
      compare: CompareRow;
      /** Sales of an indirect team in cases. */
      indirectCases: number | null;
      hasSales: boolean;
      hasField: boolean;
      hasTarget: boolean;
    }
    const units = new Map<string, Unit>();
    const focus = new Map<string, FocusRow>();
    const daily = new Map<string, DailyRow>();
    const unitOf = (principal: string, salesRep: string): Unit => {
      const key = `${principal.toLowerCase()}|${nameKey(salesRep)}`;
      const known = units.get(key);
      if (known) return known;
      const shared = { month: month.month, principal, salesRep, reps: [], userIds: [], group: UNASSIGNED, mainLocation: UNASSIGNED, teamLeader: UNASSIGNED };
      const unit: Unit = {
        principal,
        salesRep,
        reps: new Map(),
        userIds: new Set(),
        sales: { ...shared, targetCases: null, targetValue: null, dailyTargetCases: null, dailyTargetValue: null, actualCases: 0, actualValue: 0, targetBasis: "SAP", targetedCases: null, targetedValue: null },
        compare: { ...shared, sfaCases: null, sfaValue: 0, vanValue: 0, indirectValue: 0, notInSapOrders: 0, notInSapValue: 0, invoicedCases: 0, invoicedValue: 0, creditCases: 0, creditValue: 0, sapCases: 0, sapValue: 0, comparedSapCases: null, comparedSapValue: null },
        indirectCases: null,
        hasSales: false,
        hasField: false,
        hasTarget: false,
      };
      units.set(key, unit);
      return unit;
    };
    const focusOf = (unit: Unit, lineItem: string): FocusRow => {
      const key = `${unit.principal.toLowerCase()}|${nameKey(unit.salesRep)}|${lineItem.toLowerCase()}`;
      return focus.get(key) ?? focus.set(key, { ...unit.sales, lineItem, targetCases: null, targetValue: null, actualCases: 0, actualValue: 0, bought: 0 }).get(key)!;
    };
    const dayOf = (unit: Unit, date: string): DailyRow => {
      const key = `${date}|${unit.principal.toLowerCase()}|${nameKey(unit.salesRep)}`;
      return daily.get(key) ?? daily.set(key, { date, principal: unit.principal, salesRep: unit.salesRep, targetValue: null, targetBasis: "SAP", indirectValue: 0, sapCases: 0, sapValue: 0, sfaCases: null, sfaValue: 0, buyingCalls: 0, lines: 0 }).get(key)!;
    };

    for (const f of month.sap) {
      const salesRep = salesRepOf(roster, f.salesperson);
      let principal = f.principal;
      if (principal.toLowerCase().startsWith("unallocated")) {
        const brand = ruled(f.itemCode ?? "", f.itemName ?? "", 0, f.value);
        if (brand === UNALLOCATED_PRINCIPAL) continue;
        principal = placeBrand(salesRep, brand, roster.bySapName.get(nameKey(salesRep))?.[0] ?? null);
      }
      if (!keepPrincipal(principal)) continue;
      const unit = unitOf(principal, salesRep);
      unit.hasSales = true;
      unit.sales.actualCases += f.cases;
      unit.sales.actualValue += f.value;
      const c = unit.compare;
      c.sapCases += f.cases;
      c.sapValue += f.value;
      if (f.credit) {
        c.creditCases += f.cases;
        c.creditValue += f.value;
      } else {
        c.invoicedCases += f.cases;
        c.invoicedValue += f.value;
      }
      const day = dayOf(unit, f.date);
      day.sapCases += f.cases;
      day.sapValue += f.value;
      if (f.classification && f.classification !== "General") {
        const line = focusOf(unit, f.classification);
        line.actualCases += f.cases;
        line.actualValue += f.value;
      }
    }

    // ---- Field sales ----------------------------------------------------------------------------------------
    const calls = new Map(month.visits.filter((v) => v.date === null).map((v) => [repKey(v.system, v.rep), v]));
    const systemsWithCalls = new Set(month.visits.map((v) => v.system));
    const noSale = new Map(month.noSaleOutlets.map((r) => [nameKey(r.rep), r.outlets]));
    const boughtAnything = new Map<string, number>();
    for (const f of month.field) if (f.level === "rep") boughtAnything.set(repKey(f.system, f.rep), f.outlets);
    const visitedBy = (system: FieldSystem, name: string): Pick<CoverageRow, "visited" | "visitedEstimated" | "visits" | "logGapDays"> => {
      const logged = calls.get(repKey(system, name));
      if (logged) return { visited: logged.outlets, visitedEstimated: false, visits: logged.visits, logGapDays: month.logGaps[system] ?? 0 };
      const without = noSale.get(nameKey(name));
      if (systemsWithCalls.has(system) || without === undefined) return { visited: null, visitedEstimated: false, visits: null, logGapDays: 0 };
      return { visited: (boughtAnything.get(repKey(system, name)) ?? 0) + without, visitedEstimated: true, visits: null, logGapDays: 0 };
    };

    const coverage = new Map<string, CoverageRow>();
    const coverageOf = (rep: FieldRep, principal: string): CoverageRow => {
      const key = `${repKey(rep.system, rep.name)}|${principal.toLowerCase()}`;
      return (
        coverage.get(key) ??
        coverage
          .set(key, {
            month: month.month,
            principal,
            rep: rep.name,
            userId: rep.entry?.employeeCode ?? null,
            salesRep: rep.salesRep,
            group: groupOf(rep.salesRep, rep.entry),
            role: rep.entry?.salesRole || UNASSIGNED,
            mainLocation: rep.entry?.region?.trim() || UNASSIGNED,
            teamLeader: rep.entry?.teamLeader?.trim() || UNASSIGNED,
            system: rep.system,
            ...visitedBy(rep.system, rep.name),
            bought: 0,
            buyingCalls: 0,
            lines: 0,
            cases: null,
            value: 0,
            targetCoverage: null,
            targetProductive: null,
            targetLppc: null,
            targetDropSize: null,
          })
          .get(key)!
      );
    };

    // Brands an SFA holds this month, and those it holds in cases as well.
    const recorded = { value: new Set<string>(), cases: new Set<string>() };
    const addCompare = (unit: Unit, rep: FieldRep, f: FieldFact, indirect: boolean) => {
      unit.reps.set(rep.name, rep.entry);
      unit.hasField = true;
      const c = unit.compare;
      if (indirect) {
        c.indirectValue += f.value;
        unit.indirectCases = add(unit.indirectCases, f.cases);
        return;
      }
      recorded.value.add(normalizePrincipalKey(unit.principal));
      if (f.cases !== null) recorded.cases.add(normalizePrincipalKey(unit.principal));
      c.sfaCases = add(c.sfaCases, f.cases);
      c.sfaValue += f.value;
      c.vanValue += f.vanValue;
      c.notInSapOrders += f.notInSapOrders;
      c.notInSapValue += f.notInSapValue;
    };
    const classes = new Map<string, ClassRow>();
    for (const f of month.field) {
      if (f.level === "rep" || f.brand === null) continue;
      const rep = fieldRep(f.system, f.rep, f.level === "day" ? f.date : null);
      let brand = f.brand;
      if (brand.startsWith("?")) {
        const cut = brand.indexOf("|");
        brand = ruled(brand.slice(1, cut), brand.slice(cut + 1), f.level === "month" ? f.value : 0, 0);
        if (brand === UNALLOCATED_PRINCIPAL) continue;
      }
      const principal = placeBrand(rep.salesRep, brand, rep.entry, repKey(f.system, f.rep));
      if (!keepPrincipal(principal)) continue;
      const indirect = isSecondary(rep.entry?.salesRole ?? "") || sellsForDistributor(rep.entry);
      // A month with a change-over is compared day by day; the outlets, classes and targets of that month stay with the first name.
      const byDay = changesOver(rep.entry, month.month);
      if (f.level === "month") {
        const row = coverageOf(rep, principal);
        addSales(row, f);
        const ids = report.coverageIds.get(row) ?? report.coverageIds.set(row, { outlets: new Set(), calls: new Set() }).get(row)!;
        for (const id of f.outletIds ?? []) ids.outlets.add(id);
        for (const id of f.callIds ?? []) ids.calls.add(id);
        if (!byDay) addCompare(unitOf(principal, rep.salesRep), rep, f, indirect);
      } else if (f.level === "day" && f.date) {
        const unit = unitOf(principal, rep.salesRep);
        if (byDay) addCompare(unit, rep, f, indirect);
        const day = dayOf(unit, f.date);
        day.buyingCalls += f.buyingCalls;
        day.lines += f.lines;
        if (indirect) day.indirectValue += f.value;
        else {
          day.sfaCases = add(day.sfaCases, f.cases);
          day.sfaValue += f.value;
        }
      } else if (f.level === "line" && f.classification) {
        focusOf(unitOf(principal, rep.salesRep), f.classification).bought += f.outlets;
      } else if (f.level === "class") {
        const where = [f.channel, f.segment, f.region, f.territory].map((v) => v?.trim() || "Unclassified");
        const key = [repKey(f.system, f.rep), principal.toLowerCase(), ...where.map((v) => v.toLowerCase())].join("|");
        const row =
          classes.get(key) ??
          classes
            .set(key, {
              month: month.month,
              principal,
              rep: rep.name,
              salesRep: rep.salesRep,
              userId: rep.entry?.employeeCode ?? null,
              mainLocation: rep.entry?.region?.trim() || UNASSIGNED,
              channel: where[0],
              segment: where[1],
              region: where[2],
              territory: where[3],
              outlets: 0,
              buyingCalls: 0,
              lines: 0,
              cases: null,
              value: 0,
            })
            .get(key)!;
        row.outlets += f.outlets;
        row.buyingCalls += f.buyingCalls;
        row.lines += f.lines;
        row.cases = add(row.cases, f.cases);
        row.value += f.value;
      }
    }

    // ---- Targets --------------------------------------------------------------------------------------------
    for (const t of monthTargets) {
      if (t.lineItem === DAILY_LINE || !keepPrincipal(t.principal)) continue; // a day is worked out below, whatever an old upload stored
      const entry = roster.byCode.get(t.userId.toLowerCase()) ?? roster.byPineName.get(nameKey(t.repName)) ?? null;
      const name = entry?.pineName.trim() || t.repName;
      const rep = fieldRep("PINE", name);
      const unit = unitOf(t.principal, rep.salesRep);
      unit.reps.set(rep.name, rep.entry);
      unit.userIds.add(t.userId);
      report.targets.push(t);
      if (t.lineItem === WHOLE_LINE) {
        report.targets.push({ ...t, ...dayFigures(t, calendar.workingDays), lineItem: DAILY_LINE, inferred: true });
        if (sellsForDistributor(rep.entry)) unit.sales.targetBasis = "SFA";
        unit.hasTarget = unit.hasTarget || Boolean(t.volume || t.value || t.coverage);
        unit.sales.targetCases = add(unit.sales.targetCases, t.volume);
        unit.sales.targetValue = add(unit.sales.targetValue, t.value);
        const row = t.coverage || t.volume || t.value ? coverageOf(rep, t.principal) : coverage.get(`${repKey(rep.system, rep.name)}|${t.principal.toLowerCase()}`);
        if (row) {
          row.userId ??= t.userId;
          row.targetCoverage = t.coverage;
          row.targetProductive = t.productivity;
          row.targetLppc = t.lppc;
          row.targetDropSize = t.dropSize;
        }
      } else if (t.volume || t.value) {
        const line = focusOf(unit, t.lineItem);
        line.targetCases = add(line.targetCases, t.volume);
        line.targetValue = add(line.targetValue, t.value);
      }
    }

    // ---- Finish: names, groups, what the session may see -----------------------------------------------------
    const visible = new Set<string>();
    for (const unit of units.values()) {
      const members = [...unit.reps.entries()];
      // A van takes its place and team leader from the reps the roster puts on it, before any linked to it here.
      const entries = members.flatMap(([, e]) => (e ? [e] : []));
      const entry = entries.find((e) => nameKey(e.sapName) === nameKey(unit.salesRep)) ?? entries[0] ?? roster.bySapName.get(nameKey(unit.salesRep))?.[0] ?? null;
      for (const [, e] of members) if (e) unit.userIds.add(e.employeeCode);
      const office = OFFICE_ACCOUNT.test(unit.salesRep);
      const shared = {
        reps: members.map(([name]) => name).sort((a, b) => a.localeCompare(b)),
        userIds: [...unit.userIds].sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
        group: groupOf(unit.salesRep, entry),
        mainLocation: office ? UNASSIGNED : entry?.region?.trim() || UNASSIGNED,
        teamLeader: office ? UNASSIGNED : entry?.teamLeader?.trim() || UNASSIGNED,
      };
      Object.assign(unit.sales, shared);
      Object.assign(unit.compare, shared);
      // The roster's reps count too: a van with SAP sales and no field sales that month is still its reps' (the office account is nobody's).
      const onRoster = office ? [] : (roster.bySapName.get(nameKey(unit.salesRep)) ?? []).map((e) => e.pineName);
      if (!keepRep([unit.salesRep, ...shared.reps, ...onRoster])) continue;
      visible.add(`${unit.principal.toLowerCase()}|${nameKey(unit.salesRep)}`);
      const s = unit.sales;
      const spread = (month: number | null) => (month === null || calendar.workingDays === 0 ? null : month / calendar.workingDays);
      s.dailyTargetCases = spread(s.targetCases);
      s.dailyTargetValue = spread(s.targetValue);
      const onSfa = s.targetBasis === "SFA";
      if (s.targetCases) s.targetedCases = onSfa ? (unit.indirectCases ?? 0) : s.actualCases;
      if (s.targetValue) s.targetedValue = onSfa ? unit.compare.indirectValue : s.actualValue;
      if (unit.hasSales || unit.hasTarget) report.sales.push(s);
      const c = unit.compare;
      const brand = normalizePrincipalKey(unit.principal);
      if (recorded.value.has(brand)) c.comparedSapValue = c.sapValue;
      if (recorded.cases.has(brand)) {
        c.sfaCases ??= 0;
        c.comparedSapCases = c.sapCases;
      }
      if (unit.hasSales || unit.hasField) report.compare.push(c);
    }
    const isVisible = (row: { principal: string; salesRep: string }) => visible.has(`${row.principal.toLowerCase()}|${nameKey(row.salesRep)}`);
    for (const row of focus.values()) {
      const unit = units.get(`${row.principal.toLowerCase()}|${nameKey(row.salesRep)}`)!;
      if (isVisible(row)) report.focus.push({ month: row.month, principal: row.principal, salesRep: row.salesRep, reps: unit.sales.reps, userIds: unit.sales.userIds, group: unit.sales.group, mainLocation: unit.sales.mainLocation, teamLeader: unit.sales.teamLeader, lineItem: row.lineItem, targetCases: row.targetCases, targetValue: row.targetValue, actualCases: row.actualCases, actualValue: row.actualValue, bought: row.bought });
    }
    // A target runs on every selling day worked, sold or not, so those days get a row even with nothing on them.
    const sellingDays = daysOfMonth(month.month).filter(isSellingDay).slice(0, calendar.worked);
    for (const unit of units.values()) if (unit.sales.dailyTargetValue) {
      for (const date of sellingDays) Object.assign(dayOf(unit, date), { targetValue: unit.sales.dailyTargetValue, targetBasis: unit.sales.targetBasis });
    }
    report.daily.push(...[...daily.values()].filter(isVisible));
    report.coverage.push(...[...coverage.values()].filter((row) => keepRep([row.salesRep, row.rep])));
    report.classes.push(...[...classes.values()].filter((row) => keepRep([row.salesRep, row.rep])));

    // Calls are the rep's, so they are shown for the reps that appear in the principals chosen.
    const shownReps = new Set(report.coverage.filter((row) => row.month === month.month).map((row) => repKey(row.system, row.rep)));
    const perDay = new Map<string, DailyVisitRow>();
    for (const v of month.visits) {
      if (v.date === null || !shownReps.has(repKey(v.system, v.rep))) continue;
      const { salesRep } = fieldRep(v.system, v.rep, v.date);
      const key = `${v.date}|${nameKey(salesRep)}`;
      const row = perDay.get(key) ?? perDay.set(key, { date: v.date, salesRep, visits: 0 }).get(key)!;
      row.visits += v.visits;
    }
    report.dailyVisits.push(...perDay.values());
  }

  const visibleUsers = new Set([...report.sales, ...report.compare].flatMap((row) => row.userIds));
  report.targets = report.targets.filter((t) => visibleUsers.has(t.userId));
  report.unmapped = [...unmapped.values()].filter((p) => p.code).sort((a, b) => b.sfaValue + b.sapValue - a.sfaValue - a.sapValue);
  const order = (a: { month: string; principal: string }, b: { month: string; principal: string }) => a.month.localeCompare(b.month) || a.principal.localeCompare(b.principal);
  const inGroup = (a: SalesRow | CompareRow | CoverageRow, b: SalesRow | CompareRow | CoverageRow) => order(a, b) || a.group.localeCompare(b.group) || a.salesRep.localeCompare(b.salesRep);
  report.sales.sort(inGroup);
  report.compare.sort(inGroup);
  report.coverage.sort((a, b) => inGroup(a, b) || a.rep.localeCompare(b.rep));
  report.focus.sort((a, b) => order(a, b) || a.lineItem.localeCompare(b.lineItem) || a.salesRep.localeCompare(b.salesRep));
  report.classes.sort((a, b) => order(a, b) || a.rep.localeCompare(b.rep) || b.value - a.value);
  report.daily.sort((a, b) => a.date.localeCompare(b.date) || a.principal.localeCompare(b.principal) || a.salesRep.localeCompare(b.salesRep));
  report.dailyVisits.sort((a, b) => a.date.localeCompare(b.date) || a.salesRep.localeCompare(b.salesRep));
  return report;
}

function addSales(row: CoverageRow, f: FieldFact): void {
  row.bought += f.outlets;
  row.buyingCalls += f.buyingCalls;
  row.lines += f.lines;
  row.cases = add(row.cases, f.cases);
  row.value += f.value;
}
