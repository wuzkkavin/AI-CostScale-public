import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { patchQuotaPool } from "@/lib/db";
import { readJsonObject, parseId, parseIntInRange, parseQuotaLimit } from "@/lib/api-input";

export const dynamic = "force-dynamic";

export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const guard = await requireSession();
  if (guard) return guard;

  const id = parseId((await ctx.params).id);
  if (id === null) {
    return NextResponse.json({ error: "金鑰池編號（id）不合法" }, { status: 400 });
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;

  const patch: Parameters<typeof patchQuotaPool>[1] = {};

  if (body.keyCount !== undefined) {
    const v = parseIntInRange(body.keyCount, 1, Number.MAX_SAFE_INTEGER);
    if (v === null) {
      return NextResponse.json({ error: "金鑰把數必須是 1 以上的整數" }, { status: 400 });
    }
    patch.keyCount = v;
  }
  for (const [key, label] of [["limitRpd", "每日請求上限"], ["limitTpd", "每日 token 上限"]] as const) {
    if (body[key] === undefined) continue;
    const parsed = parseQuotaLimit(body[key], label);
    if (parsed !== null && typeof parsed === "object") {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    patch[key] = parsed;
  }
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
  if (typeof body.note === "string") patch.note = body.note.trim() || null;

  if (!Object.keys(patch).length) {
    return NextResponse.json({ error: "沒有任何要更新的欄位" }, { status: 400 });
  }

  const updated = await patchQuotaPool(id, patch);
  if (!updated) return NextResponse.json({ error: "更新失敗或該金鑰池不存在" }, { status: 400 });
  return NextResponse.json({ pool: updated });
}
