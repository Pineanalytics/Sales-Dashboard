import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { editsReplacedBy, replaceTargets, saveTargetEdits } from "@/lib/repReport/targetAdmin";
import { parseRepTargetsWorkbook, RepTargetsParseError } from "@/lib/repReport/targets";
import { lineLabel, readTargetEdits, TargetEditError } from "@/lib/repReport/targetTable";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 15 * 1024 * 1024;

const refuse = (error: string, status: number) => NextResponse.json({ error }, { status });

async function admin() {
  const session = await auth();
  return session?.user?.role === "ADMIN" ? session.user : null;
}

/** Loads the sales team's monthly targets from the Target Management workbook (form field "file"). Admin only. The months and principals in the
 *  file replace what was there for them; everything else stays. If that would undo targets changed by hand, it answers 409 with the list and
 *  loads nothing, unless the form also has "replaceEdits". */
export async function POST(req: NextRequest) {
  const user = await admin();
  if (!user) return refuse("Only an admin can load targets.", 403);
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return refuse("Choose the targets workbook.", 400);
  if (file.size > MAX_BYTES) return refuse("The file is over 15 MB.", 400);

  try {
    const { rows, warnings } = parseRepTargetsWorkbook(Buffer.from(await file.arrayBuffer()));
    if (!form!.get("replaceEdits")) {
      const edits = await editsReplacedBy(rows);
      if (edits.length > 0) return NextResponse.json({ error: "This workbook would replace targets changed by hand.", edits: edits.map((e) => `${e.repName}, ${e.principal}, ${lineLabel(e.lineItem ?? "")}, ${e.month}`) }, { status: 409 });
    }
    await replaceTargets(rows, user.email ?? "unknown");
    return NextResponse.json({ rows: rows.length, reps: new Set(rows.map((r) => r.userId)).size, months: [...new Set(rows.map((r) => r.month))].sort(), warnings });
  } catch (error) {
    if (error instanceof RepTargetsParseError) return refuse(error.message, 400);
    console.error("Failed to load the sales team targets", error);
    return refuse("The targets could not be saved.", 500);
  }
}

/** Saves targets changed, removed or added by hand: `{ updates, removes, add }` (see readTargetEdits). Admin only. */
export async function PATCH(req: NextRequest) {
  const user = await admin();
  if (!user) return refuse("Only an admin can change targets.", 403);
  try {
    return NextResponse.json(await saveTargetEdits(readTargetEdits(await req.json().catch(() => null)), user.email ?? "unknown"));
  } catch (error) {
    if (error instanceof TargetEditError) return refuse(error.message, 400);
    console.error("Failed to save the sales team targets", error);
    return refuse("The targets could not be saved.", 500);
  }
}
