import { listQuotaCandidates, listQuotaPoolsLive } from "@/lib/keys";
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { createQuotaPool } from "@/lib/db";
import { parseQuotaLimit, readJsonObject } from "@/lib/api-input";
import { isLoadFailed } from "@/lib/load-state";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;
  const pools = await listQuotaPoolsLive();
  if (isLoadFailed(pools)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  return NextResponse.json({ pools });
}

/** 新增一個免費額度項目。供應商與金鑰把數從閘道設定讀，不收使用者填的。 */
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { modelName, limitRpd = null, limitTpd = null } = parsed.body;

  const rpd = parseQuotaLimit(limitRpd, "每日請求上限");
  if (rpd !== null && typeof rpd === "object") return NextResponse.json({ error: rpd.error }, { status: 400 });
  const tpd = parseQuotaLimit(limitTpd, "每日 token 上限");
  if (tpd !== null && typeof tpd === "object") return NextResponse.json({ error: tpd.error }, { status: 400 });

  const { items, error } = await listQuotaCandidates();
  if (error) return NextResponse.json({ error: `現在不能新增：${error}` }, { status: 503 });
  const model = items.find((c) => c.modelName === modelName);
  if (!model) return NextResponse.json({ error: "閘道上沒有這個模型，請重新整理再選一次" }, { status: 400 });

  const result = await createQuotaPool({ ...model, limitRpd: rpd, limitTpd: tpd });
  if (result === "exists") {
    return NextResponse.json({ error: "這個模型已經在清單裡了，要改數字請按「改上限」" }, { status: 409 });
  }
  return result === "ok"
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "沒有存進去，請稍後再按一次" }, { status: 503 });
}
