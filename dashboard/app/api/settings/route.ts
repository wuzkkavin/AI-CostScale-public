import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { getSettings, updateSetting } from "@/lib/db";
import { checkSetting } from "@/lib/subs-validate";
import { readJsonObject } from "@/lib/api-input";
import { isLoadFailed } from "@/lib/load-state";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;

  const settings = await getSettings();
  if (isLoadFailed(settings)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  return NextResponse.json({ settings });
}

export async function PATCH(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;

  if (typeof body.key !== "string" || !body.key || body.value === undefined) {
    return NextResponse.json({ error: "key 與 value 為必填" }, { status: 400 });
  }

  const checked = checkSetting(body.key, body.value);
  if (!checked.ok) {
    return NextResponse.json({ error: checked.error }, { status: 400 });
  }

  const ok = await updateSetting(body.key, checked.value);
  if (!ok) {
    return NextResponse.json({ error: "寫入失敗（資料庫無法連線）" }, { status: 500 });
  }

  const settings = await getSettings();
  return NextResponse.json({ settings });
}
