import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { evaluateSpikes, updateSetting } from "@/lib/db";
import { checkSetting } from "@/lib/subs-validate";
import { readJsonObject } from "@/lib/api-input";
import { isLoadFailed } from "@/lib/load-state";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;
  const spikes = await evaluateSpikes();
  if (isLoadFailed(spikes)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  return NextResponse.json(spikes);
}

/** 改門檻。兩個都要是正數：倍數 ≤ 1 等於「比平常多一點就報」，會天天響，響久了就沒人看。 */
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;

  if (body.multiplier !== undefined) {
    const checked = checkSetting("spike_multiplier", String(body.multiplier));
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
    if (!(await updateSetting("spike_multiplier", checked.value))) {
      return NextResponse.json({ error: "寫入失敗" }, { status: 500 });
    }
  }
  if (body.minUsd !== undefined) {
    // 使用者常把單位一起貼進來（US$1,000），先清掉再驗。
    const checked = checkSetting("spike_min_usd", String(body.minUsd).replace(/[,\s$US]/g, ""));
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
    if (!(await updateSetting("spike_min_usd", checked.value))) {
      return NextResponse.json({ error: "寫入失敗" }, { status: 500 });
    }
  }
  return NextResponse.json({ ok: true });
}
