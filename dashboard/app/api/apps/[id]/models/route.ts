import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { withAppLock } from "@/lib/app-lock";
import { getKeyModelSettings, VERTEX_PASSTHROUGH_PATTERN, type AppForLimit } from "@/lib/db";
import { refused } from "@/lib/issue-key";
import { listDisabledModelNames } from "@/lib/keys";
import { isLoadFailed } from "@/lib/load-state";
import { resolveAllowedBase } from "@/lib/acl";
import { setKeyModelsAndAliases, LiteLlmError, DEFAULT_ALIAS } from "@/lib/litellm";
import { readJsonObject, parseId } from "@/lib/api-input";

export const dynamic = "force-dynamic";

/**
 * 設定某個軟體「可以用哪些模型」與「預設模型」（2026-09-21）。
 *
 * body：
 *   { "allowed": ["gemini-fast", "groq-fast"] | null, "defaultModel": "gemini-smart" | null }
 *   allowed = null   → 回到預設：閘道上所有非訂閱模型都放行
 *   defaultModel     → 寫成這把金鑰專屬的別名 `default`，專案送 `default` 就打到它
 *
 * 三件不能省的事：
 *
 * 1. **訂閱通道要原樣留著。** `sub-*` 是逐一授權過的（「訂閱橋接」面板那一關），
 *    這裡重算白名單時若沒把它們帶上，等於默默撤銷授權，那個專案下次打訂閱模型就 403。
 * 2. **Vertex 直通樣式要留著。** 有些軟體開了 `vertex_ai/*`，那是刻意的。
 * 3. **別名本身要列進 models。** LiteLLM 的權限檢查跑在別名解析之前，
 *    只設 aliases 會被自己的白名單擋掉（2026-09-21 實測 403）。
 *
 * 順序是先改閘道、再回報。這裡不寫資料庫：模型設定的真相就在閘道那把金鑰上，
 * 存第二份只會有兩邊不一致的風險（同「重新同步白名單」的設計）。
 * 讀現況與寫入都在金鑰名稱鎖裡做，不會寫到正在被換掉的舊金鑰。
 */

export async function PUT(request: NextRequest, ctx: RouteContext<"/api/apps/[id]/models">) {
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

  const allowedIn =
    body.allowed === null || body.allowed === undefined
      ? null
      : Array.isArray(body.allowed)
        ? body.allowed.map((m) => String(m))
        : undefined;
  if (allowedIn === undefined) {
    return NextResponse.json({ error: "allowed 要是模型名稱陣列，或 null（代表全部放行）" }, { status: 400 });
  }
  const defaultModel =
    body.defaultModel === null || body.defaultModel === undefined ? null : String(body.defaultModel);

  const locked = await withAppLock(appId, (app) => apply(app, allowedIn, defaultModel));
  if ("refused" in locked) {
    return NextResponse.json({ error: locked.refused.error }, { status: locked.refused.status });
  }
  return locked.value;
}

async function apply(app: AppForLimit, allowedIn: string[] | null, defaultModel: string | null) {
  if (app.status !== "active") {
    return NextResponse.json({ error: "這個軟體已封存，金鑰已撤銷，不能再設定可用模型" }, { status: 400 });
  }
  if (!app.vkey_id) {
    return NextResponse.json({ error: "這個軟體沒有金鑰，請先「重新簽發金鑰」再設定模型" }, { status: 400 });
  }

  // 閘道現在有哪些非訂閱模型：這是可選範圍，也是驗證輸入的依據
  const base = await resolveAllowedBase({ vertexPassthrough: false });
  // 讀不到真正的清單時 base 是萬用樣式的退路清單，拿它當「全部」寫回去會放寬權限。
  if (base.usedFallback) {
    return NextResponse.json({ error: "讀不到閘道的模型清單，現在不能修改。" }, { status: 503 });
  }
  const gatewayModels = base.models;

  const nonSub = allowedIn ?? gatewayModels;
  const unknown = nonSub.filter((m) => !gatewayModels.includes(m));
  if (unknown.length > 0) {
    return NextResponse.json(
      { error: `閘道上沒有這些模型名稱：${unknown.join("、")}。可選的有：${gatewayModels.join("、")}` },
      { status: 400 }
    );
  }
  if (nonSub.length === 0) {
    return NextResponse.json(
      { error: "至少要留一個模型。全部取消勾選等於讓這個軟體打不到任何東西。" },
      { status: 400 }
    );
  }
  if (defaultModel && !nonSub.includes(defaultModel)) {
    return NextResponse.json(
      { error: `預設模型 ${defaultModel} 不在這個軟體的可用清單裡，請先勾選它。` },
      { status: 400 }
    );
  }

  // 原本就有的訂閱通道與 Vertex 直通樣式要原樣帶過去，不能被這次的重算洗掉
  const settings = await getKeyModelSettings([app.vkey_id]);
  // 讀不到現況就不寫：當成空清單處理的話，已授權的訂閱通道會被默默撤掉。
  if (isLoadFailed(settings)) {
    return NextResponse.json({ error: "讀不到這把金鑰目前的設定，現在不能修改。" }, { status: 503 });
  }
  const cur = settings[app.vkey_id];
  if (!cur) {
    return NextResponse.json(
      { error: "這個軟體的金鑰已經不在閘道上，所以可用模型沒有變動。請先重新簽發金鑰，再設定可用模型" },
      { status: 409 }
    );
  }
  // 萬用樣式（例如 openrouter-*）與停用中的模型不在勾選清單裡，一樣要留著
  const disabled = await listDisabledModelNames();
  // 讀不到設定檔時，閘道上沒有的名稱一律留著：分不出是停用中還是不存在，留著沒有害處
  const parked = (m: string) => (disabled ? disabled.includes(m) : !gatewayModels.includes(m) && m !== DEFAULT_ALIAS);
  const keep = cur.models.filter(
    (m) => m.startsWith("sub-") || m === VERTEX_PASSTHROUGH_PATTERN || m.includes("*") || parked(m)
  );

  const models = [...new Set([...nonSub, ...keep, ...(defaultModel ? [DEFAULT_ALIAS] : [])])];
  const aliases: Record<string, string> = defaultModel ? { [DEFAULT_ALIAS]: defaultModel } : {};

  try {
    await setKeyModelsAndAliases({ key: app.vkey_id, models, aliases });
  } catch (err) {
    // 逾時、斷線時閘道晚幾秒還是會做，不能說它沒有接受。
    if (err instanceof LiteLlmError && !refused(err)) {
      console.warn("[models] 閘道沒有正常回應:", err.message);
      return NextResponse.json(
        {
          error:
            "閘道沒有正常回應，不確定可用模型有沒有改成，剛才那次設定有晚幾秒才生效的情形。" +
            "請過一分鐘重新整理，核對可用模型，再按一次「儲存可用模型」。",
        },
        { status: 503 }
      );
    }
    const detail = err instanceof LiteLlmError ? err.message : String(err);
    return NextResponse.json({ error: `閘道沒有接受這次設定：${detail}` }, { status: 503 });
  }

  return NextResponse.json({
    ok: true,
    allowed: nonSub,
    defaultModel,
    keptSubModels: keep,
    aliasName: DEFAULT_ALIAS,
    usedFallback: base.usedFallback,
    fallbackReason: base.reason,
  });
}
