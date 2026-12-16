import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";
import { monthWindow } from "@/lib/jpAdherence";
import { getRoutePlanDetail } from "@/lib/jpRoutePlan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_DAY_NAMES = new Set(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);

// One rep's route for the month, outlet by outlet (due, visited, missed,
// outside the route), opened from the Route Plan Adherence table.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }

  const month = req.nextUrl.searchParams.get("month");
  const employeeCode = req.nextUrl.searchParams.get("employeeCode")?.trim();
  if (!month || !/^\d{4}-\d{2}$/.test(month) || !employeeCode) {
    return NextResponse.json({ error: "month (YYYY-MM) and employeeCode are required." }, { status: 400 });
  }
  const dateRaw = req.nextUrl.searchParams.get("date");
  if (dateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
    return NextResponse.json({ error: '"date" must be a YYYY-MM-DD value.' }, { status: 400 });
  }
  const dayNames = (req.nextUrl.searchParams.get("dayNames") ?? "")
    .split(",")
    .map((d) => d.trim())
    .filter(Boolean);
  if (!dayNames.every((d) => VALID_DAY_NAMES.has(d))) {
    return NextResponse.json({ error: '"dayNames" must be a comma-separated list of day names.' }, { status: 400 });
  }

  const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
  if (scope && !scope.employeeCodes.includes(employeeCode)) {
    return NextResponse.json({ error: "That rep isn't on your team." }, { status: 403 });
  }

  try {
    const [year, mon] = month.split("-");
    const detail = await getRoutePlanDetail(monthWindow(year, Number(mon) - 1), employeeCode, {
      principalKey: null,
      date: dateRaw ? new Date(`${dateRaw}T00:00:00.000Z`) : null,
      dayNames: dayNames.length > 0 ? dayNames : null,
      roleFilter: "all",
      employeeCode,
      teamLeader: null,
    });
    return NextResponse.json({ detail });
  } catch (err) {
    console.error("Failed to load route plan detail", err);
    return NextResponse.json({ error: "Failed to load route plan detail." }, { status: 500 });
  }
}
