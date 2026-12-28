// Who may download the Customer extracts, and which principals their selection covers. Shared by the Excel extract
// (app/api/reports/brand-customer-extract) and the raw data CSV (app/api/reports/customer-raw-lines).
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { principalMatcher } from "@/lib/principalSelection";
import { resolveScopeForSession } from "@/lib/teamLeaderScope";
import type { MonthRef } from "@/lib/sfaPortfolio";

export function requestPeriods(request: NextRequest, name: string): MonthRef[] {
  return request.nextUrl.searchParams.getAll(name).flatMap((value) => {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
    return match ? [{ year: match[1], monthIndex: Number(match[2]) - 1 }] : [];
  });
}

export function fileSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60) || "all";
}

/** The refusal to send, or a test for "this principal is in the viewer's scope and in the selection". */
export async function customerExtractAccess(request: NextRequest): Promise<{ refusal: NextResponse } | { inScope: (principal: string) => boolean }> {
  const session = await auth();
  if (!session?.user) return { refusal: NextResponse.json({ error: "Sign in required." }, { status: 401 }) };
  if (session.user.role !== "ADMIN" && !(session.user.allowedPages ?? []).includes("customers")) {
    return { refusal: NextResponse.json({ error: "You do not have access to Customers & Brands." }, { status: 403 }) };
  }
  const names = request.nextUrl.searchParams.getAll("principal");
  const requested = names.length > 0 ? principalMatcher(names) : null;
  const scope = await resolveScopeForSession(session.user.role, session.user.teamLeaderId, session.user.allowedPrincipals, session.user.supervisorId);
  const allowed = scope ? principalMatcher(scope.principals) : null;
  return {
    inScope: (principal) => (!allowed || allowed(principal)) && (!requested || requested(principal)),
  };
}
