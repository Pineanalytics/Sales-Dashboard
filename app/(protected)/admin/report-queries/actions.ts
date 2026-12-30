"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { dataFeedById } from "@/lib/dataFeedScript";
import { feedKeyPrefix, generateFeedKey, hashFeedKey } from "@/lib/dataFeeds";
import { getKnownPrincipals } from "@/lib/adminReference";
import { principalBrandOptions } from "@/lib/feedPrincipals";

const PAGE = "/admin/report-queries";

async function requireAdmin() {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") throw new Error("Admins only.");
  return session.user;
}

export type CreateFeedKeyResult = { ok: true; key: string; principals: string[] } | { ok: false; error: string };

/** Creates a feed key and returns it once; the page writes the script that uses it. Only the key's hash is kept. `principals` (brand keys)
 *  limits the key to those principal brands for good; empty = every principal. */
export async function createFeedKeyAction(input: { name: string; feed: string; principals?: string[] }): Promise<CreateFeedKeyResult> {
  const user = await requireAdmin();
  const name = input.name.trim().slice(0, 80);
  const feed = dataFeedById(input.feed);
  if (!name) return { ok: false, error: "Give the key a name, e.g. “SharePoint Outlet Master”." };
  if (!feed) return { ok: false, error: "Unknown report." };
  // Only known brands, and only on a feed that has more than one principal.
  const options = feed.principalFilter === false ? [] : principalBrandOptions(await getKnownPrincipals());
  const principals = options.map((option) => option.key).filter((key) => (input.principals ?? []).includes(key));
  // A limit that matches no known brand must not turn into a key for every principal.
  if (feed.principalFilter !== false && input.principals?.length && principals.length === 0) return { ok: false, error: "Those principals are no longer on the list. Reload the page and choose again." };
  const key = generateFeedKey();
  await prisma.dataFeedKey.create({
    data: { name, feed: feed.id, keyHash: hashFeedKey(key), keyPrefix: feedKeyPrefix(key), createdBy: user.email ?? "admin", principals },
  });
  revalidatePath(PAGE);
  return { ok: true, key, principals };
}

/** Stops a key at once: every workbook using it fails its next refresh. */
export async function revokeFeedKeyAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (id) await prisma.dataFeedKey.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  revalidatePath(PAGE);
}
