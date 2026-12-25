import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { listBudgets, patchBudget, deleteBudget } from "@/lib/db";
import { parseNumberInput, thresholdError } from "@/lib/subs-validate";
import { readJsonObject, parseId, parseIntInRange } from "@/lib/api-input";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const guard = await requireSession();
  if (guard) return guard;

  const id = parseId((await ctx.params).id);
  if (id == null) return NextResponse.json({ error: "預算編號（id）不合法" }, { status: 400 });

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body as {
    label?: string | null;
    monthlyLimit?: number | string;
    warnPct?: number | string;
    criticalPct?: number | string;
    includeGcp?: boolean;
    enabled?: boolean;
  };

  const patch: Parameters<typeof patchBudget>[1] = {};
  if (body.label !== undefined) patch.label = body.label?.trim() || null;
  if (body.monthlyLimit !== undefined) {
    const limit = parseNumberInput(body.monthlyLimit);
    if (limit === null || limit <= 0) {
      return NextResponse.json({ error: "每月預算必須大於 0" }, { status: 400 });
    }
    patch.monthlyLimit = limit;
  }
  for (const [key, label] of [["warnPct", "第一次通知"], ["criticalPct", "第二次通知"]] as const) {
    const raw = body[key];
    if (raw === undefined) continue;
    const v = parseIntInRange(raw, 1, 100);
    if (v === null) {
      return NextResponse.json({ error: `${label}必須是 1 到 100 的整數` }, { status: 400 });
    }
    patch[key] = v;
  }
  if (body.includeGcp !== undefined) patch.includeGcp = Boolean(body.includeGcp);
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);

  if (!Object.keys(patch).length) {
    return NextResponse.json({ error: "沒有任何要更新的欄位" }, { status: 400 });
  }

  // 只改其中一段門檻時，要拿另一段的現值來比。
  if (patch.warnPct !== undefined || patch.criticalPct !== undefined) {
    const current = (await listBudgets()).find((b) => b.id === id);
    if (!current) {
      return NextResponse.json(
        { error: "讀不到這筆預算，請重新整理頁面再試" },
        { status: 404 }
      );
    }
    const problem = thresholdError(
      patch.warnPct ?? current.warn_pct,
      patch.criticalPct ?? current.critical_pct
    );
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }

  const updated = await patchBudget(id, patch);
  if (!updated) return NextResponse.json({ error: "更新失敗或該預算不存在" }, { status: 400 });
  if ("unread" in updated) {
    return NextResponse.json({ budget: null, warning: "已儲存，但暫時讀不到最新清單，請重新整理" });
  }
  return NextResponse.json({ budget: updated });
}

export async function DELETE(
  _request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const guard = await requireSession();
  if (guard) return guard;

  const id = parseId((await ctx.params).id);
  if (id == null) return NextResponse.json({ error: "預算編號（id）不合法" }, { status: 400 });

  const ok = await deleteBudget(id);
  if (!ok) return NextResponse.json({ error: "刪除失敗" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
