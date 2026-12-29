// Reads and saves the sales team's monthly targets for /admin/sales-team-targets. Server only.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { normalizeRepName } from "@/lib/repDirectoryBuild";
import { distributorOf, vanOf } from "./assignments";
import { monthStart, nextMonth } from "./calendar";
import { buildRoster, canonicalPrincipal, nameKey, salesRepOf, type Roster, type RosterEntry } from "./names";
import { compareTargetRows, DAILY_LINE, editedSinceUpload, figureChanges, TargetEditError, WHOLE_LINE, type TargetEdits, type TargetFigures, type TargetTableRow } from "./targetTable";
import type { TargetLine } from "./types";

export interface TargetRosterEntry extends RosterEntry {
  sapSlpCode: number | null;
}

/** SAP's salespeople by name: each name's codes. SAP has a few names twice. */
export type SapCodes = Map<string, string[]>;

export function sapCodesByName(entries: { sourceKey: string; displayName: string }[]): SapCodes {
  const codes: SapCodes = new Map();
  for (const entry of entries) {
    const key = normalizeRepName(entry.displayName);
    codes.set(key, [...(codes.get(key) ?? []), entry.sourceKey]);
  }
  return codes;
}

/** Who a target is for, in the field system and in SAP: the report's own rules, so that the page shows the name the target will be set against. */
export function targetIdentity(target: { month: string; userId: string; repName: string }, roster: Roster, sapCodes: SapCodes): Pick<TargetTableRow, "sfaName" | "workbookName" | "onRoster" | "sapName" | "sapCode" | "distributor"> {
  const entry = (roster.byCode.get(target.userId.toLowerCase()) ?? roster.byPineName.get(nameKey(target.repName)) ?? null) as TargetRosterEntry | null;
  const sfaName = entry?.pineName.trim().replace(/\s+/g, " ") || target.repName;
  const sapName = salesRepOf(roster, vanOf(entry, target.month) ?? (entry?.sapName.trim() || sfaName));
  const linked = entry?.sapSlpCode != null && nameKey(entry.sapName) === nameKey(sapName) ? [String(entry.sapSlpCode)] : null;
  const codes = linked ?? sapCodes.get(normalizeRepName(sapName)) ?? [];
  return {
    sfaName,
    workbookName: target.repName && nameKey(target.repName) !== nameKey(sfaName) ? target.repName : null,
    onRoster: entry !== null,
    sapName: codes.length > 0 ? sapName : null,
    sapCode: codes.length > 0 ? codes.join(", ") : null,
    distributor: distributorOf(entry),
  };
}

const monthOf = (date: Date) => date.toISOString().slice(0, 7);

/** The months to choose from, latest first, and the one to open. This month and the next are always there, so that a new month's targets have
 *  somewhere to go. */
export async function loadTargetMonths(asked: string | undefined, now = new Date()): Promise<{ months: string[]; month: string }> {
  const loaded = (await prisma.repTarget.findMany({ distinct: ["month"], select: { month: true }, orderBy: { month: "desc" } })).map((r) => monthOf(r.month));
  const current = monthOf(new Date(now.getTime() + 3 * 3_600_000)); // Nairobi
  const months = [...new Set([...loaded, current, nextMonth(current)])].sort().reverse();
  return { months, month: asked && months.includes(asked) ? asked : loaded.includes(current) ? current : (loaded[0] ?? current) };
}

export interface TargetPerson {
  userId: string;
  name: string;
}

export async function loadTargetTable(month: string): Promise<{ rows: TargetTableRow[]; people: TargetPerson[] }> {
  const [targets, employees, sap] = await Promise.all([
    prisma.repTarget.findMany({ where: { month: monthStart(month), lineItem: WHOLE_LINE } }),
    prisma.employeeMaster.findMany({
      select: { employeeCode: true, pineName: true, sapName: true, absolutePrincipal: true, salesRole: true, workGroup: true, region: true, teamLeader: true, active: true, sapSlpCode: true },
    }),
    prisma.repDirectoryEntry.findMany({ where: { source: "SAP" }, select: { sourceKey: true, displayName: true } }),
  ]);
  const roster = buildRoster(employees);
  const sapCodes = sapCodesByName(sap);
  const rows = targets
    .map((t) => ({
      id: t.id,
      userId: t.userId,
      ...targetIdentity({ month, userId: t.userId, repName: t.repName }, roster, sapCodes),
      principal: t.principal,
      volume: t.volume,
      value: t.value,
      lppc: t.lppc,
      dropSize: t.dropSize,
      coverage: t.coverage,
      productivity: t.productivity,
      inferred: t.inferred,
    }))
    .sort(compareTargetRows);
  // Who a target can be added for: the active roster, and anyone this month already has a target for.
  const people = new Map(rows.map((r) => [r.userId, r.sfaName]));
  for (const e of employees) if (e.active && e.pineName.trim() && !people.has(e.employeeCode)) people.set(e.employeeCode, e.pineName.trim().replace(/\s+/g, " "));
  return { rows, people: [...people].map(([userId, name]) => ({ userId, name })).sort((a, b) => a.name.localeCompare(b.name)) };
}

const isDuplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Saves hand edits together, or none of them, with a history row for each. Removing a rep's whole-month target also removes their product
 *  lines (PET and the like) for that principal, which the page does not list and nobody could reach otherwise. */
export async function saveTargetEdits(edits: TargetEdits, userEmail: string): Promise<{ updated: number; removed: number; added: number; productLines: number }> {
  const removes = new Set(edits.removes);
  const updates = edits.updates.filter((u) => !removes.has(u.id));
  const ids = [...new Set([...updates.map((u) => u.id), ...removes])];
  try {
    return await prisma.$transaction(
      async (tx) => {
        const stored = new Map((await tx.repTarget.findMany({ where: { id: { in: ids } } })).map((t) => [t.id, t]));
        if (stored.size < ids.length) throw new TargetEditError("Some of these targets were replaced or removed since you opened the page. Reload it and make the change again.");
        const audit: Prisma.RepTargetAuditLogCreateManyInput[] = [];
        const log = (action: string, t: { month: Date; principal: string; userId: string; repName: string; lineItem: string }, before: TargetFigures | null, after: Partial<TargetFigures> | null) =>
          audit.push({ userEmail, action, month: t.month, principal: t.principal, userId: t.userId, repName: t.repName, lineItem: t.lineItem, changes: figureChanges(before, after) });
        let updated = 0;
        for (const { id, figures } of updates) {
          const target = stored.get(id)!;
          if (Object.keys(figureChanges(target, figures)).length === 0) continue;
          log("UPDATE", target, target, figures);
          await tx.repTarget.update({ where: { id }, data: { ...figures, inferred: false } });
          updated += 1;
        }
        let productLines = 0;
        if (removes.size > 0) {
          const gone = await tx.repTarget.findMany({ where: { OR: [...removes].map((id) => stored.get(id)!).map((t) => ({ month: t.month, userId: t.userId, principal: t.principal })) } });
          for (const line of gone) if (line.lineItem !== DAILY_LINE) log("DELETE", line, line, null);
          productLines = gone.filter((line) => line.lineItem !== DAILY_LINE && line.lineItem !== WHOLE_LINE).length;
          await tx.repTarget.deleteMany({ where: { id: { in: gone.map((line) => line.id) } } });
        }
        if (edits.add) {
          const { month, userId, principal, figures } = edits.add;
          const person = await tx.employeeMaster.findUnique({ where: { employeeCode: userId }, select: { pineName: true } });
          const repName = person?.pineName.trim().replace(/\s+/g, " ") || (await tx.repTarget.findFirst({ where: { userId }, orderBy: { month: "desc" }, select: { repName: true } }))?.repName;
          if (!repName) throw new TargetEditError("That rep is not on the roster. Choose one from the list.");
          const row = { month: monthStart(month), userId, repName, principal: canonicalPrincipal(principal), lineItem: WHOLE_LINE };
          if (await tx.repTarget.findFirst({ where: { ...row, repName: undefined }, select: { id: true } })) throw new TargetEditError(`${repName} already has a target for ${row.principal}. Change it in the table.`);
          await tx.repTarget.create({ data: { ...row, ...figures, uploadedBy: userEmail } });
          log("CREATE", row, null, figures);
        }
        if (audit.length > 0) await tx.repTargetAuditLog.createMany({ data: audit });
        return { updated, removed: removes.size, added: edits.add ? 1 : 0, productLines };
      },
      { timeout: 30_000 },
    );
  } catch (error) {
    if (isDuplicate(error)) throw new TargetEditError("That rep already has a target for this principal. Change it in the table.");
    throw error;
  }
}

/** The months and principals a workbook holds. */
const pairsOf = (rows: TargetLine[]) => [...new Map(rows.map((r) => [`${r.month}|${r.principal}`, { month: monthStart(r.month), principal: r.principal }])).values()];

/** The hand edits a workbook would overwrite. */
export async function editsReplacedBy(rows: TargetLine[]) {
  const history = await prisma.repTargetAuditLog.findMany({ where: { OR: pairsOf(rows) }, orderBy: { timestamp: "asc" }, select: { action: true, month: true, principal: true, userId: true, repName: true, lineItem: true } });
  return editedSinceUpload(history.map((h) => ({ ...h, month: monthOf(h.month) })));
}

/** Puts a workbook's targets in place of what its months and principals held. */
export async function replaceTargets(rows: TargetLine[], userEmail: string): Promise<void> {
  const pairs = pairsOf(rows);
  await prisma.$transaction([
    prisma.repTarget.deleteMany({ where: { OR: pairs } }),
    prisma.repTarget.createMany({ data: rows.map(({ month, ...r }) => ({ ...r, month: monthStart(month), uploadedBy: userEmail })) }),
    prisma.repTargetAuditLog.createMany({
      data: pairs.map((p) => ({ ...p, userEmail, action: "UPLOAD", changes: { rows: rows.filter((r) => r.principal === p.principal && monthStart(r.month).getTime() === p.month.getTime()).length } })),
    }),
  ]);
}

export async function loadTargetHistory(month: string) {
  return prisma.repTargetAuditLog.findMany({ where: { month: monthStart(month) }, orderBy: { timestamp: "desc" }, take: 25 });
}
