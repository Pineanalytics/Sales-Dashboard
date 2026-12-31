import Link from "next/link";
import type { ReactNode } from "react";
import { AdminBadge, AdminCard, AdminDisclosure, adminTable, searchText } from "@/components/admin/AdminPage";
import { AdminTableSearch } from "@/components/admin/AdminTableSearch";
import type { DataChecksView } from "@/lib/dataChecks/load";
import type { ProductReviewKind, SalesFinding, SalesMonthCheck, TableFinding } from "@/lib/dataChecks/types";

export const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", month: "short", year: "numeric" });
const dayLabel = (value: string) => new Date(value).toLocaleDateString("en-GB", { timeZone: "Africa/Nairobi", day: "numeric", month: "short" });
const money = (n: number) => (Math.abs(n) < 0.5 ? "–" : Math.round(n).toLocaleString("en-KE"));
const link = "font-semibold text-secondary-blue underline-offset-2 hover:underline";

const REASONS: Record<SalesFinding["reason"], string> = {
  PRODUCT: "Item not mapped",
  BRANCH: "No principal for the branch",
  RECON: "Differs from SAP",
  ADDED: "Item just added",
  OFF: "Principal switched off",
  WAREHOUSE: "Unknown warehouse",
  GROUPING: "Principal looks wrong",
};
const COLUMNS = ["PRODUCT", "BRANCH", "RECON", "ADDED", "OFF"] as const;

/** Needs nobody: it resolves by itself, or was decided. */
const settled = (finding: SalesFinding, running: boolean) => finding.reason === "ADDED" || finding.reason === "OFF" || (finding.reason === "RECON" && running);

function nextStep(finding: SalesFinding, running: boolean): ReactNode {
  switch (finding.reason) {
    case "PRODUCT":
      return <Link href={`/admin/products?add=${encodeURIComponent(finding.key)}`} className={link}>Map the item</Link>;
    case "BRANCH":
      return <Link href="/admin/principals" className={link}>Add it under Principals</Link>;
    case "WAREHOUSE":
      return <Link href="/admin/warehouses" className={link}>Add the warehouse</Link>;
    case "GROUPING":
      return <Link href={`/admin/products?q=${encodeURIComponent(finding.key)}`} className={link}>Check its principal</Link>;
    case "ADDED":
      return "None. The next sales refresh counts it";
    case "OFF":
      return "None, if it was switched off on purpose";
    case "RECON":
      return running ? "None yet. A problem only if it is still here tomorrow" : "Reload the month: an item was mapped, or SAP was changed, after it closed";
  }
}

const REVIEW: Record<ProductReviewKind, string> = {
  NO_PRINCIPAL: "Which principal?",
  PACK_DIFFERS: "Pack size",
  OTHER_PRINCIPAL: "Principal",
  NOT_IN_SAP: "Not in SAP",
};

export function DataChecks({ checks, month: asked }: { checks: DataChecksView | null; month?: string }) {
  if (!checks) return <AdminCard title="Not checked yet">The first check runs tonight at 22:00. Use Refresh now to run it at once.</AdminCard>;
  const { products, sales, changes } = checks;
  const month = sales.months.find((m) => m.month === asked) ?? sales.months[0];
  const running = month?.to !== null;
  const found = month ? sales.findings.filter((f) => f.month === month.month) : [];
  const findings = [...found.filter((f) => !settled(f, running)), ...found.filter((f) => settled(f, running))];
  const reps = month ? sales.reps.filter((r) => r.month === month.month) : [];
  const review = products.review.filter((r) => Math.abs(r.sales) >= 1 || r.onHand > 0);
  const quiet = products.review.length - review.length;
  const undecided = review.filter((r) => r.kind === "NO_PRINCIPAL").length;

  return (
    <>
      <AdminCard title="SAP sales against the dashboard" description="KES, net of credit notes. Pick a month to see what makes up its difference." flush>
        <div className="overflow-x-auto">
          <table className={adminTable.table}>
            <thead className={adminTable.head}>
              <tr>
                <th className={adminTable.th}>Month</th>
                <th className={adminTable.thRight}>SAP</th>
                <th className={adminTable.thRight}>Dashboard</th>
                <th className={adminTable.thRight}>Difference</th>
                {COLUMNS.map((reason) => <th key={reason} className={adminTable.thRight}>{REASONS[reason]}</th>)}
              </tr>
            </thead>
            <tbody>
              {sales.months.map((m) => <MonthRow key={m.month} month={m} selected={m === month} />)}
              {sales.months.length === 0 ? <tr><td colSpan={9} className={adminTable.empty}>No SAP invoice lines are held yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </AdminCard>

      {sales.tables ? <TablesInStep tables={sales.tables} running={sales.months.find((m) => m.to !== null)?.month} /> : null}

      {month ? (
        <AdminCard title={`What makes up ${monthLabel(month.month)}`} description={month.to ? `Compared up to ${dayLabel(month.to)}, the last full day in the SAP lines.` : undefined} flush>
          <div className="overflow-x-auto">
            <table className={adminTable.table}>
              <thead className={adminTable.head}>
                <tr>
                  <th className={adminTable.th}>Reason</th>
                  <th className={adminTable.th}>Item or principal</th>
                  <th className={adminTable.th}>Branch</th>
                  <th className={adminTable.thRight}>KES</th>
                  <th className={adminTable.th}>What to do</th>
                </tr>
              </thead>
              <tbody>
                {findings.map((f) => (
                  <tr key={`${f.reason}|${f.key}|${f.principal}`}>
                    <td className={`${adminTable.td} whitespace-nowrap`}><AdminBadge tone={settled(f, running) ? "default" : "attention"}>{REASONS[f.reason]}</AdminBadge></td>
                    <td className={adminTable.td}>
                      <span className="font-semibold text-foreground">{f.key}</span> <span className="text-muted-strong">{f.name}</span>
                      {f.principal && f.principal !== f.key ? <span className="block text-xs text-muted">{f.principal}</span> : null}
                    </td>
                    <td className={adminTable.td}>{f.branches.join(", ") || "–"}</td>
                    <td className={`${adminTable.tdRight} tabular-nums`}>{money(f.amount)}</td>
                    <td className={adminTable.td}>{nextStep(f, running)}</td>
                  </tr>
                ))}
                {findings.length === 0 ? <tr><td colSpan={5} className={adminTable.empty}>Every SAP sale of the month is on the dashboard.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </AdminCard>
      ) : null}

      {reps.length > 0 ? (
        <AdminDisclosure title="Sales under no rep on the roster" badge={<AdminBadge tone="attention">{reps.length}</AdminBadge>} description="Counted for the principal, but for no rep, because the SAP name is not on the Employee roster.">
          <div className="overflow-x-auto">
            <table className={adminTable.table}>
              <thead className={adminTable.head}><tr><th className={adminTable.th}>SAP name</th><th className={adminTable.th}>Principals</th><th className={adminTable.thRight}>KES</th><th className={adminTable.th}>What to do</th></tr></thead>
              <tbody>
                {reps.map((r) => (
                  <tr key={r.sapName}>
                    <td className={`${adminTable.td} font-semibold`}>{r.sapName}</td>
                    <td className={adminTable.td}>{r.principals.join(", ")}</td>
                    <td className={`${adminTable.tdRight} tabular-nums`}>{money(r.amount)}</td>
                    <td className={adminTable.td}><Link href={`/admin/rep-directory?source=SAP&q=${encodeURIComponent(r.sapName)}`} className={link}>Link the rep</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </AdminDisclosure>
      ) : null}

      <AdminCard
        title="Products that need a decision"
        description={<>
          {undecided > 0 ? `${undecided} SAP items have no principal the check can be sure of. ` : ""}Pack sizes that differ from SAP are kept as they are here.
          {quiet > 0 ? ` ${quiet} more have no sales or stock and are left out.` : ""}
        </>}
        actions={<AdminTableSearch target="product-review" placeholder="Search items…" />}
        flush
      >
        <div className="max-h-[32rem] overflow-auto">
          <table className={adminTable.table}>
            <thead className={`${adminTable.head} sticky top-0`}>
              <tr><th className={adminTable.th}>Item</th><th className={adminTable.th}>Question</th><th className={adminTable.th}>Why</th><th className={adminTable.thRight}>Sales, {sales.months.length} months</th><th className={adminTable.thRight}>In stock</th><th className={adminTable.th}><span className="sr-only">Open</span></th></tr>
            </thead>
            <tbody data-filter-root="product-review">
              {review.map((r) => (
                <tr key={`${r.kind}|${r.itemNo}`} data-search={searchText(r.itemNo, r.name, r.detail, REVIEW[r.kind])}>
                  <td className={adminTable.td}><span className="font-semibold">{r.itemNo}</span> <span className="text-muted-strong">{r.name}</span></td>
                  <td className={`${adminTable.td} whitespace-nowrap`}><AdminBadge tone={r.kind === "NO_PRINCIPAL" ? "attention" : "default"}>{REVIEW[r.kind]}</AdminBadge></td>
                  <td className={adminTable.td}>{r.detail}</td>
                  <td className={`${adminTable.tdRight} tabular-nums`}>{money(r.sales)}</td>
                  <td className={`${adminTable.tdRight} tabular-nums`}>{money(r.onHand)}</td>
                  <td className={`${adminTable.td} whitespace-nowrap`}>
                    {r.kind === "NO_PRINCIPAL" ? <Link href={`/admin/products?${r.sales ? `add=${encodeURIComponent(r.itemNo)}` : "new=1"}`} className={link}>Map</Link> : <Link href={`/admin/products?q=${encodeURIComponent(r.itemNo)}`} className={link}>Open</Link>}
                  </td>
                </tr>
              ))}
              {review.length === 0 ? <tr><td colSpan={6} className={adminTable.empty}>Nothing to decide.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </AdminCard>

      <AdminCard
        title="Added and updated by the check"
        description={products.skipped ? `Nothing was changed at the last check: ${products.skipped}.` : `Last 30 days. SAP has ${products.sapItems.toLocaleString("en-KE")} items and Product Master ${products.products.toLocaleString("en-KE")}.`}
        flush
      >
        <div className="max-h-[32rem] overflow-auto">
          <table className={adminTable.table}>
            <thead className={`${adminTable.head} sticky top-0`}><tr><th className={adminTable.th}>Day</th><th className={adminTable.th}>Item</th><th className={adminTable.th}>Change</th></tr></thead>
            <tbody>
              {changes.map((c, i) => (
                <tr key={`${c.at}|${c.itemNo}|${c.field ?? ""}|${i}`}>
                  <td className={`${adminTable.td} whitespace-nowrap`}>{dayLabel(c.at)}</td>
                  <td className={adminTable.td}><Link href={`/admin/products?q=${encodeURIComponent(c.itemNo)}`} className={link}>{c.itemNo}</Link> <span className="text-muted-strong">{c.name}</span></td>
                  <td className={adminTable.td}>{c.field === undefined ? <>Added under <span className="font-semibold">{c.principal}</span>. {c.why}</> : <>{c.field}: {c.from || "blank"} → {c.to}</>}</td>
                </tr>
              ))}
              {changes.length === 0 ? <tr><td colSpan={3} className={adminTable.empty}>No changes in the last 30 days.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </AdminCard>
    </>
  );
}

/** The daily, rep and customer tables are views of the same sales, so each must add up to the main one. */
function TablesInStep({ tables, running }: { tables: TableFinding[]; running?: string }) {
  if (tables.length === 0) return <AdminCard title="Sales tables">Daily, rep and customer sales, SFA customer sales and invoice lines all add up to the main sales figures, for every month.</AdminCard>;
  return (
    <AdminCard title="Sales tables" description="These tables do not add up to the main sales figures. KES above or below them." flush>
      <div className="max-h-96 overflow-auto">
        <table className={adminTable.table}>
          <thead className={`${adminTable.head} sticky top-0`}>
            <tr><th className={adminTable.th}>Month</th><th className={adminTable.th}>Table</th><th className={adminTable.th}>Principal</th><th className={adminTable.thRight}>Sales</th><th className={adminTable.thRight}>Profit</th><th className={adminTable.th}>What to do</th></tr>
          </thead>
          <tbody>
            {tables.map((t) => (
              <tr key={`${t.month}|${t.table}|${t.principal}`}>
                <td className={`${adminTable.td} whitespace-nowrap`}>{monthLabel(t.month)}</td>
                <td className={`${adminTable.td} whitespace-nowrap font-semibold`}>{t.table}</td>
                <td className={adminTable.td}>{t.principal}</td>
                <td className={`${adminTable.tdRight} tabular-nums`}>{money(t.sales)}</td>
                <td className={`${adminTable.tdRight} tabular-nums`}>{money(t.profit)}</td>
                <td className={adminTable.td}>{t.month === running ? "None yet. The next sales refresh replaces the month" : "Reload the month"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminCard>
  );
}

function MonthRow({ month, selected }: { month: SalesMonthCheck; selected: boolean }) {
  const right = `${adminTable.tdRight} tabular-nums`;
  return (
    <tr className={selected ? "bg-accent-blue-soft/60" : ""}>
      <td className={`${adminTable.td} whitespace-nowrap`}>
        <Link href={`/admin/data-checks?month=${month.month}`} scroll={false} aria-current={selected ? "true" : undefined} className={link}>{monthLabel(month.month)}</Link>
        {month.to ? <span className="ml-2 text-xs text-muted">to {dayLabel(month.to)}</span> : null}
      </td>
      <td className={right}>{money(month.sap)}</td>
      <td className={right}>{money(month.dashboard)}</td>
      <td className={`${right} font-semibold`}>{money(month.sap - month.dashboard)}</td>
      {COLUMNS.map((reason) => <td key={reason} className={right}>{money(month.missing[reason])}</td>)}
    </tr>
  );
}
