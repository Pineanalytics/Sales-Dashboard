// Loads a month's targets as given by the business: the full month, each week and each day, per principal.
//
//   npx tsx scripts/import-guided-targets.ts plan.json            DRY RUN: does everything, prints it, rolls it back
//   npx tsx scripts/import-guided-targets.ts plan.json --apply    the same, committed (then recomputes daily targets)
//
// The plan file holds { year, month, zeroPrincipals: [], lines: [{ principal, mission, weeks: [], days: {} }] }. It is
// not kept in the repository. In one transaction:
//   - Target.valueTarget is set to the mission (other fields untouched); principals in zeroPrincipals are set to 0;
//   - WeeklyTarget gets the weekly figures for the grid's weeks of the month, split over the team leaders who hold the
//     principal in the proportions the month already has (a key-accounts row keeps its fixed monthly amount), or by the
//     roster where the principal has no weeks yet;
//   - PrincipalDailyTarget holds the day figures.
// Every changed monthly and weekly figure is written to the target audit logs, so the old values can be read back.
import { readFileSync } from "node:fs";
import { prisma } from "../lib/db";
import { checkGuidedLine, splitWeeksByLeader, type GuidedLine, type LeaderWeight } from "../lib/guidedTargets";
import { recomputeDailyTargets, resolveRepSharePct } from "../lib/repContribution";
import { normalizeTeamLeaderKind } from "../lib/teamLeaderKind";
import { CANONICAL_MONTHS } from "../lib/timeIntelligence";
import { KEY_ACCOUNT_MONTHLY_TARGETS } from "../lib/weeklyRebuild";
import { getWeeksInMonth } from "../lib/weeklyTargets";

interface Plan {
  year: string;
  month: string;
  zeroPrincipals: string[];
  lines: GuidedLine[];
}

const file = process.argv[2];
const apply = process.argv.includes("--apply");
class DryRunRollback extends Error {}

const money = (n: number) => Math.round(n).toLocaleString("en-US");
const r2 = (n: number) => Math.round(n * 100) / 100;
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function run(tx: Tx, plan: Plan) {
  const { year, month } = plan;
  const monthIndex = CANONICAL_MONTHS.indexOf(month);
  const editor = `${month} ${year} targets import`;
  const weeks = getWeeksInMonth(Number(year), monthIndex);
  const weekStarts = weeks.map((w) => w.weekStartDate);
  const zero = plan.zeroPrincipals.filter((p) => !plan.lines.some((l) => l.principal === p));
  const principals = [...plan.lines.map((l) => l.principal), ...zero];

  const [known, targets, allMonthTargets, weekly, leaders, assignments, contributions] = await Promise.all([
    tx.principal.findMany({ select: { principal: true, teamLeaderId: true } }),
    tx.target.findMany({ where: { year, month } }),
    tx.target.findMany({ where: { principal: { in: principals }, mainPrincipal: { not: null } }, select: { principal: true, mainPrincipal: true } }),
    tx.weeklyTarget.findMany({ where: { principal: { in: principals }, weekStartDate: { in: weekStarts } } }),
    tx.teamLeader.findMany({ select: { id: true, name: true, kind: true } }),
    tx.teamLeaderAssignment.findMany({ where: { active: true, salesRole: "PRIMARY", principal: { in: principals } }, select: { teamLeaderId: true, principal: true, employeeCode: true, contributionPct: true } }),
    tx.repContribution.findMany({ where: { principal: { in: principals } }, select: { principal: true, employeeCode: true, sharePct: true } }),
  ]);

  const unknown = plan.lines.filter((l) => !known.some((p) => p.principal === l.principal)).map((l) => l.principal);
  if (unknown.length > 0) throw new Error(`Not in the principal list: ${unknown.join(", ")}`);
  const problems = plan.lines.flatMap((l) => checkGuidedLine(l, Number(year), monthIndex));
  if (problems.length > 0) throw new Error(`The plan does not add up:\n${problems.join("\n")}`);

  const nameById = new Map(leaders.map((l) => [l.id, l.name]));
  const kindById = new Map(leaders.map((l) => [l.id, normalizeTeamLeaderKind(l.kind)]));
  const share = new Map(contributions.map((c) => [`${c.principal}|${c.employeeCode}`, c.sharePct]));

  // ---- monthly ----
  console.log(`\n${month} ${year} monthly targets (old -> new)`);
  const missionByPrincipal = new Map<string, number>([...plan.lines.map((l) => [l.principal, r2(l.mission)] as const), ...zero.map((p) => [p, 0] as const)]);
  for (const [principal, value] of missionByPrincipal) {
    const existing = targets.find((t) => t.principal === principal);
    console.log(`  ${principal.padEnd(22)} ${(existing?.valueTarget == null ? "-" : money(existing.valueTarget)).padStart(14)} -> ${money(value).padStart(14)}`);
    if (existing && existing.valueTarget === value) continue;
    if (!existing && value === 0) continue;
    await tx.target.upsert({
      where: { year_month_principal: { year, month, principal } },
      update: { valueTarget: value },
      create: { year, month, monthIndex, principal, mainPrincipal: allMonthTargets.find((t) => t.principal === principal)?.mainPrincipal ?? null, valueTarget: value, grossMarginTargetPct: 0.1 },
    });
    await tx.targetAuditLog.create({ data: { userEmail: editor, action: existing ? "UPDATE" : "CREATE", year, month, principal, changes: { valueTarget: { old: existing?.valueTarget ?? null, new: value } } } });
  }

  // ---- weekly ----
  console.log(`\nWeekly split (weeks starting ${weekStarts.map((d) => d.toISOString().slice(5, 10)).join(", ")})`);
  for (const [principal, mission] of missionByPrincipal) {
    const line = plan.lines.find((l) => l.principal === principal);
    const rows = weekly.filter((w) => w.principal === principal);

    // Who holds the principal: the month's own weeks first (a week starting in the month before is that month's plan).
    const held = new Map<string, number>();
    for (const row of rows) {
      if (row.monthLabel === month && row.targetValue > 0) held.set(row.teamLeaderId, (held.get(row.teamLeaderId) ?? 0) + row.targetValue);
    }
    if (held.size === 0) {
      const reps = assignments.filter((a) => a.principal === principal && kindById.get(a.teamLeaderId) !== "FORMER");
      for (const rep of reps) held.set(rep.teamLeaderId, (held.get(rep.teamLeaderId) ?? 0) + resolveRepSharePct(rep.contributionPct, share.get(`${principal}|${rep.employeeCode}`), 1 / reps.length));
    }
    if (held.size === 0) {
      const owner = known.find((p) => p.principal === principal)?.teamLeaderId;
      if (owner) held.set(owner, 1);
    }
    if (held.size === 0 && mission > 0) throw new Error(`No team leader holds ${principal}; its weekly targets cannot be placed.`);

    const fixed = KEY_ACCOUNT_MONTHLY_TARGETS[principal];
    const recipients: LeaderWeight[] = [...held].map(([teamLeaderId, weight]) =>
      fixed !== undefined && kindById.get(teamLeaderId) === "KEY_ACCOUNTS" ? { teamLeaderId, weight, fixedMonthly: fixed } : { teamLeaderId, weight }
    );
    const split = line ? splitWeeksByLeader(line.weeks, recipients) : new Map<string, number[]>();

    const holders = new Set([...rows.map((r) => r.teamLeaderId), ...split.keys()]);
    for (const teamLeaderId of holders) {
      for (const [i, week] of weeks.entries()) {
        const value = split.get(teamLeaderId)?.[i] ?? 0;
        const row = rows.find((r) => r.teamLeaderId === teamLeaderId && r.weekStartDate.getTime() === week.weekStartDate.getTime());
        if (!row && value === 0) continue;
        const data = { year, monthLabel: month, weekLabel: week.weekLabel, targetValue: value, lastModifiedBy: editor };
        if (row) await tx.weeklyTarget.update({ where: { id: row.id }, data });
        else await tx.weeklyTarget.create({ data: { ...data, teamLeaderId, principal, weekStartDate: week.weekStartDate } });
        if (!row || row.targetValue !== value) {
          await tx.weeklyTargetAuditLog.create({
            data: { userEmail: editor, action: row ? "UPDATE" : "CREATE", teamLeaderId, principal, weekStartDate: week.weekStartDate, changes: { targetValue: { old: row?.targetValue ?? 0, new: value }, ...(row && row.monthLabel !== month ? { monthLabel: { old: row.monthLabel, new: month } } : {}) } },
          });
        }
      }
    }
    if (split.size > 0) {
      console.log(`  ${principal.padEnd(22)} ${[...split].map(([id, values]) => `${nameById.get(id) ?? id} ${money(values.reduce((a, b) => a + b, 0))}`).join(", ")}`);
    }
  }

  // ---- daily ----
  const monthStart = new Date(Date.UTC(Number(year), monthIndex, 1));
  const nextMonth = new Date(Date.UTC(Number(year), monthIndex + 1, 1));
  await tx.principalDailyTarget.deleteMany({ where: { principal: { in: principals }, date: { gte: monthStart, lt: nextMonth } } });
  const days = plan.lines.flatMap((l) => Object.entries(l.days).filter(([, value]) => r2(value) > 0).map(([date, value]) => ({ principal: l.principal, date: new Date(`${date}T00:00:00Z`), targetValue: r2(value) })));
  await tx.principalDailyTarget.createMany({ data: days });

  // ---- check what the database now holds, before anything is committed ----
  const [heldTargets, heldWeeks, heldDays] = await Promise.all([
    tx.target.findMany({ where: { year, month } }),
    tx.weeklyTarget.findMany({ where: { principal: { in: principals }, weekStartDate: { in: weekStarts } }, select: { principal: true, targetValue: true, weekStartDate: true } }),
    tx.principalDailyTarget.findMany({ where: { date: { gte: monthStart, lt: nextMonth } }, select: { principal: true, targetValue: true } }),
  ]);
  const off: string[] = [];
  for (const line of plan.lines) {
    const monthly = heldTargets.find((t) => t.principal === line.principal)?.valueTarget ?? 0;
    const byDay = heldDays.filter((d) => d.principal === line.principal).reduce((s, d) => s + d.targetValue, 0);
    if (Math.abs(monthly - line.mission) > 1) off.push(`${line.principal} month ${money(monthly)}`);
    if (Math.abs(byDay - line.mission) > 2) off.push(`${line.principal} days ${money(byDay)}`);
    for (const [i, week] of weeks.entries()) {
      const sum = heldWeeks.filter((w) => w.principal === line.principal && w.weekStartDate.getTime() === week.weekStartDate.getTime()).reduce((s, w) => s + w.targetValue, 0);
      if (Math.abs(sum - line.weeks[i]) > 1) off.push(`${line.principal} week ${i + 1} ${money(sum)} not ${money(line.weeks[i])}`);
    }
  }
  console.log("\nWeek totals now held:", weeks.map((w, i) => `W${i + 1} ${money(heldWeeks.filter((h) => h.weekStartDate.getTime() === w.weekStartDate.getTime()).reduce((s, h) => s + h.targetValue, 0))}`).join("  "));
  console.log(`Month total (all principals) ${money(heldTargets.reduce((s, t) => s + (t.valueTarget ?? 0), 0))}; daily rows ${days.length}; figures not matching the plan: ${off.length}`);
  for (const line of off.slice(0, 20)) console.log(`  ${line}`);
  const outside = heldTargets.filter((t) => !missionByPrincipal.has(t.principal) && (t.valueTarget ?? 0) !== 0);
  if (outside.length > 0) console.log(`Targets on principals outside the plan, left as they are: ${outside.map((t) => `${t.principal} ${money(t.valueTarget ?? 0)}`).join(", ")}`);

  if (off.length > 0) throw new Error("The stored figures do not match the plan; nothing was changed.");
  if (!apply) throw new DryRunRollback();
}

async function main() {
  if (!file) throw new Error("Give the plan file: npx tsx scripts/import-guided-targets.ts plan.json [--apply]");
  const plan = JSON.parse(readFileSync(file, "utf8")) as Plan;
  if (CANONICAL_MONTHS.indexOf(plan.month) < 0) throw new Error(`Unknown month "${plan.month}".`);
  console.log(apply ? "APPLY: changes will be committed." : "DRY RUN: everything is rolled back at the end.");
  try {
    await prisma.$transaction((tx) => run(tx, plan), { timeout: 600_000, maxWait: 60_000 });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
    console.log("\nDRY RUN finished and rolled back. Re-run with --apply to commit.");
    return;
  }
  console.log("\nCommitted. Recomputing rep daily targets...");
  console.log(JSON.stringify(await recomputeDailyTargets()));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
