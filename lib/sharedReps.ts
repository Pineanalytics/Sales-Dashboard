/** Reps two Team Leaders share (Admin > Team Leaders > Shared reps). A rep belongs to their own Team Leader only, unless
 *  a link here also puts them under another one. The link works both ways: both of the pair see the rep. */
import { prisma } from "@/lib/db";

/** The one order a pair of Team Leaders is stored in, so a link can't be entered twice. */
export function sharedPair(a: string, b: string): { firstTeamLeaderId: string; secondTeamLeaderId: string } {
  return a < b ? { firstTeamLeaderId: a, secondTeamLeaderId: b } : { firstTeamLeaderId: b, secondTeamLeaderId: a };
}

/** Employee codes of the reps a Team Leader shares with any other. */
export async function sharedRepCodes(teamLeader: { id: string } | { name: string }): Promise<string[]> {
  const where = "id" in teamLeader ? { id: teamLeader.id } : { name: { equals: teamLeader.name.trim(), mode: "insensitive" as const } };
  const links = await prisma.teamLeaderSharedRep.findMany({
    where: { OR: [{ firstTeamLeader: where }, { secondTeamLeader: where }] },
    select: { employeeCode: true },
  });
  return Array.from(new Set(links.map((link) => link.employeeCode)));
}

/** employeeCode → the names of the Team Leaders who share that rep. */
export async function sharedTeamLeadersByRep(): Promise<Map<string, string[]>> {
  const links = await prisma.teamLeaderSharedRep.findMany({
    select: { employeeCode: true, firstTeamLeader: { select: { name: true } }, secondTeamLeader: { select: { name: true } } },
  });
  const byRep = new Map<string, Set<string>>();
  for (const link of links) {
    const names = byRep.get(link.employeeCode) ?? new Set<string>();
    names.add(link.firstTeamLeader.name).add(link.secondTeamLeader.name);
    byRep.set(link.employeeCode, names);
  }
  return new Map(Array.from(byRep, ([code, names]) => [code, Array.from(names)]));
}
