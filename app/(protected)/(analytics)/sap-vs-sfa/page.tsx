import { auth } from "@/auth";
import { RepReportView } from "@/components/repReport/RepReportView";
import { canSeeRepReport } from "@/lib/repReport/load";

export const dynamic = "force-dynamic";

// Built per request (/api/sap-vs-sfa) for the period and principals in the global filter bar. A restricted login gets its own principals and reps.
export default async function SapVsSfaPage() {
  const session = await auth();
  if (!canSeeRepReport(session?.user)) return null;
  return <RepReportView canEditTargets={session?.user?.role === "ADMIN"} />;
}
