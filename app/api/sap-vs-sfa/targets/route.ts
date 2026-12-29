import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/db";
import { monthStart } from "@/lib/repReport/calendar";
import { parseRepTargetsWorkbook, RepTargetsParseError } from "@/lib/repReport/targets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 15 * 1024 * 1024;

/** Loads the reps' monthly targets from the Target Management workbook (form field "file"). Admin only. The months and principals in the file
 *  replace what was loaded for them; everything else stays. */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (session?.user?.role !== "ADMIN") return NextResponse.json({ error: "Only an admin can load targets." }, { status: 403 });
  const file = (await req.formData().catch(() => null))?.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose the targets workbook." }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "The file is over 15 MB." }, { status: 400 });

  try {
    const { rows, warnings } = parseRepTargetsWorkbook(Buffer.from(await file.arrayBuffer()));
    const pairs = [...new Map(rows.map((r) => [`${r.month}|${r.principal}`, { month: monthStart(r.month), principal: r.principal }])).values()];
    const uploadedBy = session.user.email ?? null;
    await prisma.$transaction([
      prisma.repTarget.deleteMany({ where: { OR: pairs } }),
      prisma.repTarget.createMany({ data: rows.map(({ month, ...r }) => ({ ...r, month: monthStart(month), uploadedBy })) }),
    ]);
    return NextResponse.json({ rows: rows.length, reps: new Set(rows.map((r) => r.userId)).size, months: [...new Set(rows.map((r) => r.month))].sort(), principals: [...new Set(rows.map((r) => r.principal))].sort(), warnings });
  } catch (error) {
    if (error instanceof RepTargetsParseError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("Failed to load the rep targets", error);
    return NextResponse.json({ error: "The targets could not be saved." }, { status: 500 });
  }
}
