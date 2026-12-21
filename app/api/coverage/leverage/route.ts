import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getLeverageMonthlyCoverageRollup } from "@/lib/jpAdherence";
import { resolveScopeForSession, restrictToPrincipal, UNILEVER_PRINCIPAL } from "@/lib/teamLeaderScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Unilever/Leverage's monthly outlet coverage for the Coverage & Productivity
 * page's own dedicated section — kept out of the shared dataset/monthlyCoverage
 * pipeline on purpose (see getLeverageMonthlyCoverageRollup's doc comment for
 * why: no strike rate is possible from this source, unlike Pine/EABL/Upfield). */
export async function GET() {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  try {
    const scope = restrictToPrincipal(await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId), UNILEVER_PRINCIPAL);
    const rows = await getLeverageMonthlyCoverageRollup();
    // Scoped viewers keep only their own vans (the rollup names each van with its distributor suffix, as the roster does).
    return NextResponse.json({ rows: scope ? rows.filter((row) => scope.normalizedNames.has(row.employeeName.trim().toLowerCase())) : rows });
  } catch (error) {
    console.error("Failed to load Leverage monthly coverage", error);
    return NextResponse.json({ error: "Failed to load Leverage coverage." }, { status: 500 });
  }
}
