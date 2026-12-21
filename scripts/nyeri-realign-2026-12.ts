// One-off: put the Nyeri principals under the right people (December 2026).
//
//   npx tsx scripts/nyeri-realign-2026-12.ts                   DRY RUN of the org step: does everything, prints it, rolls it back
//   npx tsx scripts/nyeri-realign-2026-12.ts --apply           the same, committed
//   npx tsx scripts/nyeri-realign-2026-12.ts --suntory-reps    DRY RUN of the Suntory-Nyeri rep step (run after the sales are restated)
//   npx tsx scripts/nyeri-realign-2026-12.ts --suntory-reps --apply
//
// Org step. Milkah Wambui took Unilever-Nyeri and Bidco-Nyeri over from Sarah, but she is on the roster only as a "supervisor's direct team"
// Team Leader row with no Sales Supervisor row behind it. So the reps moved to her carry no supervisor, she cannot be picked as a supervisor
// for her login, and the Head of Sales (Alexander Muhoro) sees none of it. This:
//   1. creates her Sales Supervisor row (under the Head of Sales her roster row reported to) and links her roster row and her login to it,
//      giving the reps already moved to her the supervisor they lacked (lib/supervisorEnsure.ts);
//   2. moves the Bidco-Nyeri reps from Sarah to her, the way the Employee Roster's "Home Team Leader" change does (lib/rosterMove.ts);
//   3. points the Unilever-Nyeri and Bidco-Nyeri principals at her;
//   4. adds the Suntory-Nyeri principal (Suntory sold from the Nyeri warehouse used to be folded into Suntory-Nairobi), under Eve Theuri's
//      Suntory team. Do this BEFORE the code that stops folding it goes live: a sale whose principal is not Active is dropped by the sync.
//
// Suntory-Nyeri rep step (--suntory-reps). Visibility comes from rep assignment rows only (lib/teamLeaderScope.ts), so once Suntory-Nyeri has
// sales, the reps who sold it are assigned to Eve's Suntory team under that principal.
//
// Both steps are idempotent and each runs in one transaction.
import { prisma } from "../lib/db";
import { ensureSupervisorForLogin } from "../lib/supervisorEnsure";
import { moveRepToTeamLeader } from "../lib/rosterMove";
import { recomputeRosterDerived } from "../lib/rosterAssignment";

const apply = process.argv.includes("--apply");
const suntoryRepsStep = process.argv.includes("--suntory-reps");
class DryRunRollback extends Error {}
const log = (message: string) => console.log(message);

const MILKAH_LOGIN = "milkah.wambui@pinefrost.co.ke";
const MILKAH_TEAM = "Milkah Wambui";
const AUDIT_EMAIL = "nyeri-realign-2026-12 script";
const NYERI_PRINCIPALS = ["Unilever-Nyeri", "Bidco-Nyeri"];
const EVE_TEAM = "Eve Theuri";
const SUNTORY_NYERI = { principal: "Suntory-Nyeri", mainPrincipal: "Suntory", location: "Nyeri" };

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function orgStep(tx: Tx) {
  const login = await tx.user.findUnique({ where: { email: MILKAH_LOGIN }, select: { id: true, name: true, email: true, role: true, supervisorId: true } });
  if (!login) throw new Error(`Login ${MILKAH_LOGIN} not found.`);
  if (login.role !== "SUPERVISOR") throw new Error(`${MILKAH_LOGIN} is a ${login.role}, not a SUPERVISOR; not changing anything.`);

  // 1. Her Sales Supervisor row, her roster row's link to it, and her login.
  const ensured = await ensureSupervisorForLogin(tx, { name: login.name, email: login.email });
  log(`${ensured.created ? "created" : "found"} Sales Supervisor "${ensured.name}"; gave ${ensured.assignmentsFixed} assignment(s) and ${ensured.employeesFixed} roster entr${ensured.employeesFixed === 1 ? "y" : "ies"} the supervisor they lacked.`);
  if (login.supervisorId !== ensured.supervisorId) {
    await tx.user.update({ where: { id: login.id }, data: { supervisorId: ensured.supervisorId } });
    log(`linked login ${login.email} to the supervisor.`);
  }
  const team = await tx.teamLeader.findUnique({ where: { name: MILKAH_TEAM }, select: { id: true, name: true, supervisorId: true } });
  if (!team) throw new Error(`Roster row "${MILKAH_TEAM}" not found.`);

  // 2. The Bidco-Nyeri reps move to her.
  const bidcoReps = await tx.employeeMaster.findMany({ where: { absolutePrincipal: "Bidco-Nyeri", active: true }, select: { employeeCode: true, pineName: true, teamLeaderId: true } });
  for (const rep of bidcoReps) {
    if (rep.teamLeaderId === team.id) continue;
    const moved = await moveRepToTeamLeader({ employeeCode: rep.employeeCode, toTeamLeaderName: team.name, userEmail: AUDIT_EMAIL }, tx);
    log(`moved ${rep.pineName} (${rep.employeeCode}) from ${moved.fromTeamLeader ?? "no team leader"} to ${moved.toTeamLeader}; ${moved.assignmentsChanged} assignment(s) changed.`);
  }
  // The roster's plain-text supervisor name follows the supervisor row for everyone on her team.
  const named = await tx.employeeMaster.updateMany({ where: { teamLeaderId: team.id, NOT: { supervisor: ensured.name } }, data: { supervisor: ensured.name, supervisorId: ensured.supervisorId } });
  if (named.count > 0) log(`set the supervisor name on ${named.count} roster entr${named.count === 1 ? "y" : "ies"}.`);

  // 3. The Nyeri principals point at her.
  for (const principal of NYERI_PRINCIPALS) {
    const row = await tx.principal.findUnique({ where: { principal }, select: { id: true, teamLeaderId: true, supervisorId: true } });
    if (!row) throw new Error(`Principal ${principal} not found.`);
    if (row.teamLeaderId !== team.id || row.supervisorId !== ensured.supervisorId) {
      await tx.principal.update({ where: { id: row.id }, data: { teamLeaderId: team.id, supervisorId: ensured.supervisorId } });
      log(`${principal} now belongs to ${team.name} (supervisor ${ensured.name}).`);
    }
  }

  // 4. Suntory-Nyeri, under Eve.
  const eve = await tx.teamLeader.findUnique({ where: { name: EVE_TEAM }, select: { id: true, supervisorId: true } });
  if (!eve) throw new Error(`Roster row "${EVE_TEAM}" not found.`);
  const nairobi = await tx.principal.findUnique({ where: { principal: "Suntory-Nairobi" }, select: { status: true } });
  if (!nairobi) throw new Error("Principal Suntory-Nairobi not found.");
  const nyeriWarehouse = await tx.warehouse.findFirst({ where: { location: "Nyeri" }, select: { locationCode: true } });
  const existing = await tx.principal.findFirst({ where: { principal: { equals: SUNTORY_NYERI.principal, mode: "insensitive" } }, select: { id: true, status: true } });
  if (!existing) {
    await tx.principal.create({
      data: { ...SUNTORY_NYERI, locationCode: nyeriWarehouse?.locationCode ?? "2", status: "Active", teamLeaderId: eve.id, supervisorId: eve.supervisorId },
    });
    log(`added principal ${SUNTORY_NYERI.principal} (Active) under ${EVE_TEAM}.`);
  } else if (existing.status !== "Active") {
    await tx.principal.update({ where: { id: existing.id }, data: { status: "Active", teamLeaderId: eve.id, supervisorId: eve.supervisorId } });
    log(`reactivated principal ${SUNTORY_NYERI.principal} under ${EVE_TEAM}.`);
  }

  const under = await tx.supervisor.findMany({ where: { directHodId: { not: null } }, select: { name: true, directHodId: true } });
  const hod = await tx.hod.findMany({ select: { id: true, name: true } });
  log(`\nHead of Sales ${hod.map((h) => `${h.name}: ${under.filter((s) => s.directHodId === h.id).map((s) => s.name).join(", ") || "none"}`).join(" | ")}.`);
  if (!apply) throw new DryRunRollback();
}

async function suntoryRepsStepRun(tx: Tx) {
  const eve = await tx.teamLeader.findUnique({ where: { name: EVE_TEAM }, select: { id: true, supervisorId: true } });
  if (!eve) throw new Error(`Roster row "${EVE_TEAM}" not found.`);
  const sold = await tx.dailySalesRepActual.groupBy({ by: ["sapName"], where: { principal: SUNTORY_NYERI.principal }, _sum: { revenue: true } });
  log(`${sold.length} rep(s) have ${SUNTORY_NYERI.principal} sales${sold.length ? "" : " - run the sales sync for the months first"}.`);

  let added = 0;
  const unassigned: string[] = [];
  for (const rep of sold) {
    const label = `${rep.sapName} ${Math.round(rep._sum.revenue ?? 0).toLocaleString("en-KE")}`;
    // Only a rep already on a Suntory-Nairobi assignment of Eve's team gets the Nyeri one; anyone else who sold some is listed for a decision.
    const home = await tx.teamLeaderAssignment.findFirst({
      where: { principal: "Suntory-Nairobi", active: true, teamLeaderId: eve.id, sapName: { equals: rep.sapName, mode: "insensitive" } },
    });
    if (!home) {
      unassigned.push(label);
      continue;
    }
    const existing = await tx.teamLeaderAssignment.findUnique({ where: { teamLeaderId_employeeCode_principal: { teamLeaderId: eve.id, employeeCode: home.employeeCode, principal: SUNTORY_NYERI.principal } } });
    if (existing?.active) continue;
    if (existing) {
      await tx.teamLeaderAssignment.update({ where: { id: existing.id }, data: { active: true, supervisorId: eve.supervisorId } });
    } else {
      await tx.teamLeaderAssignment.create({
        data: {
          teamLeaderId: eve.id,
          employeeCode: home.employeeCode,
          employeeName: home.employeeName,
          sapName: home.sapName,
          principal: SUNTORY_NYERI.principal,
          absolutePrincipal: home.absolutePrincipal,
          active: true,
          salesRole: home.salesRole,
          channel: home.channel,
          region: home.region,
          subRegion: home.subRegion,
          supervisorId: eve.supervisorId,
        },
      });
    }
    await tx.teamLeaderAssignmentAuditLog.create({
      data: { userEmail: AUDIT_EMAIL, action: "CREATE", teamLeaderId: eve.id, supervisorId: eve.supervisorId, principal: SUNTORY_NYERI.principal, employeeCode: home.employeeCode, changes: { created: { old: null, new: `${home.employeeName} under ${EVE_TEAM}` }, reason: { old: null, new: "Suntory sold from the Nyeri warehouse is now its own principal" } } },
    });
    added += 1;
    log(`assigned ${label} to ${SUNTORY_NYERI.principal} under ${EVE_TEAM}.`);
  }
  if (unassigned.length > 0) log(`not on Eve's Suntory team, so NOT assigned (decide who sees these): ${unassigned.join("; ")}.`);
  log(`${added} assignment(s) added.`);
  if (!apply) throw new DryRunRollback();
}

async function main() {
  log(`${apply ? "APPLY: changes will be committed." : "DRY RUN: everything is rolled back at the end."} Step: ${suntoryRepsStep ? "Suntory-Nyeri reps" : "org"}.`);
  try {
    await prisma.$transaction(suntoryRepsStep ? suntoryRepsStepRun : orgStep, { timeout: 120_000, maxWait: 30_000 });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
    log("\nDRY RUN finished and rolled back. Re-run with --apply to commit.");
    return;
  }
  // The rep contribution and daily target tables follow the assignments.
  if (suntoryRepsStep) await recomputeRosterDerived();
  log("\nCommitted.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
