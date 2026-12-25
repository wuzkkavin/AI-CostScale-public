import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { withAppLock } from "@/lib/app-lock";
import { findGatewayKeys, setAppHardLimitUsd, type AppForLimit } from "@/lib/db";
import { applyHardLimit, HardLimitError } from "@/lib/hard-limit";
import { readJsonObject, parseId } from "@/lib/api-input";
import { parseNumberInput } from "@/lib/subs-validate";

export const dynamic = "force-dynamic";

/**
 * 設定或解除某個軟體的每月硬上限（2026-09-10）。
 *
 * body：`{ "usd": 5 }` 設上限（美元）、`{ "usd": null }` 解除。
 *
 * **只收美元。** 閘道記帳與比對都用美元，台幣是畫面上按當下匯率換算的參考值——
 * 如果這裡收台幣再換算，匯率一動，存進去的上限就不是使用者當初看到的那個數字了。
 * 畫面負責把使用者輸入的台幣換成美元，並把兩個數字都顯示給他確認。
 *
 * 順序是**先改閘道、再改資料庫**：閘道失敗就什麼都不動、回 503；
 * 閘道成功而資料庫失敗時，上限其實已經生效，只是換鑰時不會跟過去——要講出來。
 * 兩步都在金鑰名稱鎖裡做，不會寫到正在被換掉的舊金鑰。
 */
export async function PUT(request: NextRequest, ctx: RouteContext<"/api/apps/[id]/hard-limit">) {
  const guard = await requireSession();
  if (guard) return guard;

  const { id } = await ctx.params;
  const appId = parseId(id);
  if (appId === null) {
    return NextResponse.json({ error: "軟體編號（id）不合法" }, { status: 400 });
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body;

  let usd: number | null;
  if (body.usd === null) {
    usd = null;
  } else {
    const n = parseNumberInput(body.usd);
    if (n === null || n < 0.01 || n > 100_000) {
      return NextResponse.json(
        { error: "上限要是 US$0.01 到 US$100,000 之間的數字。要取消上限請按「解除上限」。" },
        { status: 400 }
      );
    }
    usd = Math.round(n * 10_000) / 10_000;
  }

  const locked = await withAppLock(appId, (app) => apply(app, usd));
  if ("refused" in locked) {
    return NextResponse.json({ error: locked.refused.error }, { status: locked.refused.status });
  }
  return locked.value;
}

async function apply(app: AppForLimit, usd: number | null) {
  if (app.status !== "active") {
    return NextResponse.json({ error: "這個軟體已封存，金鑰已撤銷，沒有東西可以設上限" }, { status: 400 });
  }
  if (!app.vkey_id) {
    return NextResponse.json({ error: "這個軟體沒有金鑰，請先重新簽發金鑰，再設定上限" }, { status: 400 });
  }
  const onGateway = await findGatewayKeys({ token: app.vkey_id });
  if (onGateway.failed) {
    return NextResponse.json({ error: "暫時讀不到這把金鑰的狀態，上限沒有變動。請稍後再試" }, { status: 503 });
  }
  if (onGateway.keys.length === 0) {
    return NextResponse.json(
      { error: "這個軟體的金鑰已經不在閘道上，所以上限沒有變動。請先重新簽發金鑰，再設定上限" },
      { status: 409 }
    );
  }

  let applied;
  try {
    applied = await applyHardLimit({
      vkey: app.vkey_id,
      retiredVkeys: app.retired_vkey_ids,
      usd,
      previousUsd: app.hard_limit_usd,
    });
  } catch (err) {
    if (!(err instanceof HardLimitError)) console.warn("[hard-limit] 失敗:", err);
    const msg = err instanceof HardLimitError ? err.message : "處理時發生錯誤。請過一分鐘重新整理這一頁再看。";
    return NextResponse.json({ error: `沒有設定成功：${msg}` }, { status: 503 });
  }

  const saved = await setAppHardLimitUsd(app.id, usd);
  return NextResponse.json({
    ok: true,
    usd,
    periodStart: applied.periodStart?.toISOString() ?? null,
    resetAt: applied.resetAt?.toISOString() ?? null,
    seededSpendUsd: applied.seededSpendUsd,
    warning: saved
      ? null
      : "閘道已經套用這個上限，但資料庫沒記到。之後重新簽發這個軟體的金鑰時，上限不會跟到新金鑰。請再按一次「儲存上限」。",
  });
}
