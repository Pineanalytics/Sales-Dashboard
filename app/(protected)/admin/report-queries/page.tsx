import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AdminPage } from "@/components/admin/AdminPage";
import { ReportQueries } from "@/components/admin/ReportQueries";
import { getKnownPrincipals } from "@/lib/adminReference";
import { OUTLET_MASTER_FEED } from "@/lib/dataFeedScript";
import { feedBaseUrl } from "@/lib/dataFeeds";
import { prisma } from "@/lib/db";
import { principalBrandOptions } from "@/lib/feedPrincipals";
import { OUTLET_COLUMNS } from "@/lib/outletUniverse/frequencyExport";
import { REPORT_GROUPS, reportName } from "@/lib/reportQueries";

export const dynamic = "force-dynamic";

export default async function ReportQueriesPage({ searchParams }: { searchParams: Promise<{ report?: string | string[] }> }) {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") redirect("/");

  const { report } = await searchParams;
  const [keys, knownPrincipals] = await Promise.all([
    prisma.dataFeedKey.findMany({ orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }] }),
    getKnownPrincipals(),
  ]);

  return (
    <AdminPage
      title="Report Queries"
      description="Power Query scripts that keep Excel and SharePoint workbooks up to date from the dashboard."
      stats={[
        { label: "reports", value: REPORT_GROUPS.reduce((n, group) => n + group.reports.length, 0) },
        { label: "active keys", value: keys.filter((key) => !key.revokedAt).length },
      ]}
    >
      <ReportQueries
        initialReport={typeof report === "string" && reportName(report) ? report : REPORT_GROUPS[0].reports[0].id}
        baseUrl={feedBaseUrl()}
        extraColumns={{ [OUTLET_MASTER_FEED.id]: OUTLET_COLUMNS.map((column) => column.header) }}
        principalOptions={principalBrandOptions(knownPrincipals)}
        keys={keys.map((key) => ({
          id: key.id,
          name: key.name,
          feed: key.feed,
          keyPrefix: key.keyPrefix,
          createdBy: key.createdBy,
          createdAt: key.createdAt.toISOString(),
          lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
          revokedAt: key.revokedAt?.toISOString() ?? null,
          principals: key.principals,
        }))}
      />
    </AdminPage>
  );
}
