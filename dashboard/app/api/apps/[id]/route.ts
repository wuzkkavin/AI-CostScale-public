import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { findAppById } from "@/lib/db";
import { parseAppId, validateAppPatch, reactivationError } from "@/lib/apps-patch";
import { updateApp } from "@/lib/update-app";

export const dynamic = "force-dynamic";

export async function PATCH(request: NextRequest, ctx: RouteContext<"/api/apps/[id]">) {
  const guard = await requireSession();
  if (guard) return guard;

  const { id } = await ctx.params;
  const appId = parseAppId(id);
  if (appId === null) {
    return NextResponse.json({ error: "id 要是正整數" }, { status: 400 });
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "請求 body 不是合法 JSON" }, { status: 400 });
  }

  const checked = validateAppPatch(raw);
  if ("error" in checked) {
    return NextResponse.json({ error: checked.error }, { status: 400 });
  }
  const body = checked.patch;

  const { app: existing, failed } = await findAppById(appId);
  if (failed) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  if (!existing) {
    return NextResponse.json({ error: "找不到這個軟體" }, { status: 404 });
  }
  const blocked = reactivationError(existing.status, body.status);
  if (blocked) return NextResponse.json({ error: blocked }, { status: 400 });

  const result = await updateApp(appId, existing.name, body);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ app: result.app });
}
