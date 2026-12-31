import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AdminPage } from "@/components/admin/AdminPage";
import { DataChecks, monthLabel } from "@/components/admin/DataChecks";
import { RefreshSyncButton } from "@/components/admin/RefreshSyncButton";
import { getDataChecks } from "@/lib/dataChecks/load";

export const dynamic = "force-dynamic";

export default async function DataChecksPage({ searchParams }: { searchParams: Promise<{ month?: string | string[] }> }) {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") redirect("/");

  const [{ month }, checks] = await Promise.all([searchParams, getDataChecks()]);
  const latest = checks?.sales.months[0];
  const undecided = checks?.products.review.filter((r) => r.kind === "NO_PRINCIPAL" && (Math.abs(r.sales) >= 1 || r.onHand > 0)).length ?? 0;
  const unmapped = latest ? latest.missing.PRODUCT + latest.missing.BRANCH : 0;

  return (
    <AdminPage
      title="Data checks"
      description="Once a day, Product Master is matched to SAP's item list and SAP's sales are compared with the dashboard's."
      stats={
        checks && latest
          ? [
              { label: `not mapped in ${monthLabel(latest.month)}`, value: `KES ${Math.round(unmapped).toLocaleString("en-KE")}`, tone: Math.abs(unmapped) >= 1 ? "attention" : "default" },
              { label: "new products added at the last check", value: checks.products.added.length },
              ...(undecided > 0 ? [{ label: "products need a principal", value: undecided, tone: "attention" as const }] : []),
              { label: "checked", value: new Date(checks.ranAt).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) },
            ]
          : undefined
      }
      actions={<div className="rounded-xl bg-surface px-3 py-2"><RefreshSyncButton job="data-check" label="Product and sales check" /></div>}
    >
      <DataChecks checks={checks} month={typeof month === "string" ? month : undefined} />
    </AdminPage>
  );
}
