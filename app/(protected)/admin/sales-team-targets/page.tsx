import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AdminBadge, AdminDisclosure, AdminPage, adminTable } from "@/components/admin/AdminPage";
import { SalesTeamTargets } from "@/components/admin/SalesTeamTargets";
import { getKnownPrincipals } from "@/lib/adminReference";
import { workingDaysOf } from "@/lib/repReport/calendar";
import { canonicalPrincipal } from "@/lib/repReport/names";
import { loadTargetHistory, loadTargetMonths, loadTargetTable } from "@/lib/repReport/targetAdmin";
import { formatFigure, lineLabel, TARGET_FIELDS } from "@/lib/repReport/targetTable";

export const dynamic = "force-dynamic";

const ACTIONS: Record<string, string> = { CREATE: "Added", UPDATE: "Changed", DELETE: "Removed", UPLOAD: "Workbook loaded" };
const when = (date: Date) => date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" });

export default async function SalesTeamTargetsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") redirect("/");

  const { months, month } = await loadTargetMonths((await searchParams).month);
  const [{ rows, people }, history, known] = await Promise.all([loadTargetTable(month), loadTargetHistory(month), getKnownPrincipals()]);
  const principals = [...new Set([...rows.map((r) => r.principal), ...known.filter((p) => p.trim()).map(canonicalPrincipal)])].sort();
  const noSap = new Set(rows.filter((r) => r.sapName === null && !r.distributor).map((r) => r.userId)).size;

  return (
    <AdminPage
      title="Sales team targets"
      description={
        <>
          Each rep&apos;s monthly targets by principal, used by the <Link href="/sap-vs-sfa" className="underline hover:text-white">SAP vs SFA report</Link>. A principal&apos;s own target is set in <Link href="/admin/targets" className="underline hover:text-white">Monthly targets</Link>, and a rep&apos;s SAP name in the <Link href="/admin/employee-master" className="underline hover:text-white">Employee roster</Link>.
        </>
      }
      stats={[
        { label: "reps", value: new Set(rows.map((r) => r.userId)).size },
        { label: "principals", value: new Set(rows.map((r) => r.principal)).size },
        ...(noSap > 0 ? [{ label: "reps without an SAP account", value: noSap }] : []),
      ]}
    >
      <SalesTeamTargets month={month} months={months} rows={rows} people={people} principals={principals} workingDays={workingDaysOf(month)} />

      <AdminDisclosure title="Change history" badge={<AdminBadge>{history.length}</AdminBadge>} description="The last 25 changes to this month's targets.">
        <div className="-mx-5 -mb-5 overflow-x-auto">
          <table className={adminTable.table}>
            <thead className={adminTable.head}>
              <tr>
                {["When", "User", "Action", "Target", "Changes"].map((h) => <th key={h} className={adminTable.th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {history.map((h) => {
                const changes = h.changes as Record<string, { old: number | null; new: number | null }> & { rows?: number };
                return (
                  <tr key={h.id}>
                    <td className={`${adminTable.td} whitespace-nowrap`}>{when(h.timestamp)}</td>
                    <td className={adminTable.td}>{h.userEmail}</td>
                    <td className={adminTable.td}>{ACTIONS[h.action] ?? h.action}</td>
                    <td className={adminTable.td}>{h.action === "UPLOAD" ? h.principal : `${h.repName}, ${h.principal}, ${lineLabel(h.lineItem ?? "")}`}</td>
                    <td className={adminTable.td}>
                      {h.action === "UPLOAD"
                        ? `${changes.rows ?? 0} targets`
                        : TARGET_FIELDS.filter(({ field }) => changes[field]).map(({ field, label }) => (
                            <span key={field} className="block text-[13px]"><span className="text-muted">{label}:</span> {formatFigure(changes[field].old) || "none"} → {formatFigure(changes[field].new) || "none"}</span>
                          ))}
                    </td>
                  </tr>
                );
              })}
              {history.length === 0 ? <tr><td colSpan={5} className={adminTable.empty}>No changes recorded yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </AdminDisclosure>
    </AdminPage>
  );
}
