// One-off: link the Leverage (Unilever) vans to the Employee Roster (December 2026).
//
//   npx tsx scripts/leverage-roster-link-2026-12.ts           DRY RUN: does everything, prints it, rolls it back
//   npx tsx scripts/leverage-roster-link-2026-12.ts --apply   the same, committed
//
// Leverage names a van "NY_VAN_A_OB" in its activity feed and "NY_VAN_A_OB_18058585" (name, then branch code) in its invoice feed and in SAP,
// and the roster holds the SAP spelling. Until now nothing joined the two, so a Leverage van never had a Team Leader. The pages now read the
// roster by that spelling (lib/teamLeaderScope.ts leverageRosterName); this script finishes the data side:
//   1. Nairobi vans A1 (TRD) and D1 (MSA RD) trade and carry SAP sales but were never on the roster. They are added beside the Nairobi vans already
//      there (B1, C1, E1), copying that van's Team Leader, supervisor and attributes.
//   2. Every Leverage identity in the rep directory is linked to the roster employee whose SAP name is that van (EmployeeRepLink, source
//      LEVERAGE), so the Rep Directory shows it as on the roster. A van no roster row names (the sampling unit) is listed, not guessed.
//
// Idempotent; one transaction.
import { prisma } from "../lib/db";
import { leverageRosterName } from "../lib/teamLeaderScope";
import { recomputeRosterDerived } from "../lib/rosterAssignment";

const apply = process.argv.includes("--apply");
class DryRunRollback extends Error {}
const log = (message: string) => console.log(message);

const AUDIT = "leverage-roster-link-2026-12 script";
const TEMPLATE_CODE = "VAN B1_OB (TOTAL)_18048241";
const MISSING_NAIROBI_VANS = ["VAN A1_OB (TRD)_18048241", "VAN D1_OB (MSA RD)_18048241"];

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function run(tx: Tx) {
  // 1. The two Nairobi vans missing from the roster.
  const template = await tx.employeeMaster.findUnique({ where: { employeeCode: TEMPLATE_CODE }, include: { contributions: true } });
  const templateAssignment = await tx.teamLeaderAssignment.findFirst({ where: { employeeCode: TEMPLATE_CODE, active: true } });
  if (!template || !templateAssignment) throw new Error(`Template van ${TEMPLATE_CODE} (roster row and assignment) not found; not changing anything.`);
  for (const code of MISSING_NAIROBI_VANS) {
    if (await tx.employeeMaster.findUnique({ where: { employeeCode: code }, select: { id: true } })) {
      log(`roster already has ${code}.`);
      continue;
    }
    const { id: _id, createdAt: _c, updatedAt: _u, importedAt: _i, contributions: _contributions, ...fields } = template;
    void _id; void _c; void _u; void _i; void _contributions;
    await tx.employeeMaster.create({
      data: { ...fields, employeeCode: code, pineName: code, sapName: code, sapSlpCode: null, pineUserId: null, contributions: { create: { principal: template.absolutePrincipal, salesRole: template.salesRole, contributionPct: 1 } } },
    });
    const { id: _aid, createdAt: _ac, updatedAt: _au, ...assignment } = templateAssignment;
    void _aid; void _ac; void _au;
    await tx.teamLeaderAssignment.create({ data: { ...assignment, employeeCode: code, employeeName: code, sapName: code, contributionPct: 0, sourceContributionPct: 0 } });
    log(`added roster van ${code} under ${template.teamLeader} (${template.supervisor}), principal ${template.absolutePrincipal}.`);
  }

  // 2. Link every Leverage identity to its roster van.
  const identities = await tx.repDirectoryEntry.findMany({ where: { source: "LEVERAGE" }, select: { sourceKey: true, displayName: true, branch: true } });
  const roster = await tx.employeeMaster.findMany({ select: { employeeCode: true, pineName: true, sapName: true, teamLeader: true, absolutePrincipal: true } });
  const bySap = new Map<string, typeof roster>();
  for (const employee of roster) {
    const key = employee.sapName.trim().toLowerCase();
    bySap.set(key, [...(bySap.get(key) ?? []), employee]);
  }
  let linked = 0;
  for (const identity of identities) {
    const wanted = leverageRosterName(identity.displayName, identity.branch ?? "").toLowerCase();
    const matches = bySap.get(wanted) ?? [];
    if (matches.length === 0) {
      log(`NOT LINKED ${identity.displayName} (${identity.sourceKey}): no roster row has that SAP name.`);
      continue;
    }
    if (matches.length > 1) {
      log(`NOT LINKED ${identity.displayName} (${identity.sourceKey}): ${matches.length} roster rows claim that SAP name (${matches.map((m) => m.employeeCode).join(", ")}).`);
      continue;
    }
    const employee = matches[0];
    const held = await tx.employeeRepLink.findUnique({ where: { employeeCode_source: { employeeCode: employee.employeeCode, source: "LEVERAGE" } } });
    if (held?.sourceKey === identity.sourceKey) {
      log(`already linked ${identity.displayName} -> ${employee.pineName}.`);
      continue;
    }
    await tx.employeeRepLink.upsert({
      where: { employeeCode_source: { employeeCode: employee.employeeCode, source: "LEVERAGE" } },
      create: { employeeCode: employee.employeeCode, source: "LEVERAGE", sourceKey: identity.sourceKey, linkedBy: AUDIT },
      update: { sourceKey: identity.sourceKey, linkedBy: AUDIT, linkedAt: new Date() },
    });
    await tx.employeeRepLinkChange.create({
      data: { employeeCode: employee.employeeCode, source: "LEVERAGE", action: held ? "RELINK" : "LINK", fromKey: held?.sourceKey ?? null, toKey: identity.sourceKey, toName: identity.displayName, changedBy: AUDIT },
    });
    linked += 1;
    log(`linked ${identity.displayName} -> ${employee.pineName} (${employee.teamLeader ?? "no team leader"}, ${employee.absolutePrincipal}).`);
  }
  log(`${linked} link(s) written.`);
}

async function main() {
  try {
    await prisma.$transaction(
      async (tx) => {
        await run(tx);
        if (!apply) throw new DryRunRollback();
      },
      { timeout: 120_000 }
    );
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
    log("DRY RUN: nothing was saved. Re-run with --apply to save.");
    return;
  }
  log("saved. Recomputing roster-derived figures...");
  await recomputeRosterDerived();
  log("done.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
