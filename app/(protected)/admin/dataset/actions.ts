"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { dataFeedById, powerQueryScript } from "@/lib/dataFeedScript";
import { feedBaseUrl, feedKeyPrefix, generateFeedKey, hashFeedKey } from "@/lib/dataFeeds";
import { getKnownPrincipals } from "@/lib/adminReference";
import { principalBrandOptions } from "@/lib/feedPrincipals";

const PAGE = "/admin/dataset";

async function requireAdmin() {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") throw new Error("Admins only.");
  return session.user;
}

export type CreateFeedKeyResult =
  | { ok: true; key: string; script: string; feedLabel: string; scripts: { label: string; script: string }[] }
  | { ok: false; error: string };

/** Creates a feed key and returns it once, with the Power Query script that uses it. Only the key's hash is kept. `principals` (brand
 *  keys) limits the key to those principal brands for good; empty = every principal. */
export async function createFeedKeyAction(input: { name: string; feed: string; period: string; principals?: string[] }): Promise<CreateFeedKeyResult> {
  const user = await requireAdmin();
  const name = input.name.trim().slice(0, 80);
  const feed = dataFeedById(input.feed);
  if (!name) return { ok: false, error: "Give the key a name, e.g. “SharePoint Outlet Master”." };
  if (!feed) return { ok: false, error: "Unknown feed." };
  const period = feed.periods.some((option) => option.value === input.period) ? input.period : feed.defaultPeriod;
  // Only known brands, and only on a feed that has more than one principal.
  const options = feed.principalFilter === false ? [] : principalBrandOptions(await getKnownPrincipals());
  const chosen = options.filter((option) => (input.principals ?? []).includes(option.key));
  const key = generateFeedKey();
  await prisma.dataFeedKey.create({
    data: { name, feed: feed.id, keyHash: hashFeedKey(key), keyPrefix: feedKeyPrefix(key), createdBy: user.email ?? "admin", principals: chosen.map((option) => option.key) },
  });
  revalidatePath(PAGE);
  const principalLabels = chosen.map((option) => option.label);
  // A pack gives one script per table, all with the same key; each table without a period ignores it.
  const parts = (feed.bundle ?? [feed.id])
    .map((id) => dataFeedById(id))
    .filter((part): part is NonNullable<typeof part> => part !== null)
    .map((part) => ({
      label: part.label,
      script: powerQueryScript({ baseUrl: feedBaseUrl(), feed: part, key, period: part.periods.some((p) => p.value === period) ? period : part.defaultPeriod, principals: principalLabels }),
    }));
  const script = parts.length === 1 ? parts[0].script : parts.map((part) => `// ===== Query: ${part.label} =====\n${part.script}`).join("\n\n");
  return { ok: true, key, feedLabel: feed.label, script, scripts: parts };
}

/** Stops a key at once: every workbook using it fails its next refresh. */
export async function revokeFeedKeyAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (id) await prisma.dataFeedKey.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  revalidatePath(PAGE);
}
