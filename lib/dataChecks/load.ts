import { prisma } from "@/lib/db";
import type { ProductAdded, ProductCheck, ProductUpdated, SalesCheck } from "./types";

export type ProductChange = ({ at: string } & ProductAdded & { field?: undefined }) | ({ at: string } & ProductUpdated);

export interface DataChecksView {
  ranAt: string;
  products: ProductCheck;
  sales: SalesCheck;
  /** What the check added and updated over the last 30 days, newest first. */
  changes: ProductChange[];
}

/** The latest daily check, or null before the first one. */
export async function getDataChecks(now = new Date()): Promise<DataChecksView | null> {
  const [latest, recent] = await Promise.all([
    prisma.dataCheckRun.findFirst({ orderBy: { ranAt: "desc" } }),
    prisma.dataCheckRun.findMany({ where: { ranAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } }, orderBy: { ranAt: "desc" }, select: { ranAt: true, products: true } }),
  ]);
  if (!latest) return null;
  return {
    ranAt: latest.ranAt.toISOString(),
    products: latest.products as unknown as ProductCheck,
    sales: latest.sales as unknown as SalesCheck,
    changes: recent.flatMap((run) => {
      const at = run.ranAt.toISOString();
      const { added, updated } = run.products as unknown as ProductCheck;
      return [...added.map((a) => ({ at, ...a })), ...updated.map((u) => ({ at, ...u }))];
    }),
  };
}
