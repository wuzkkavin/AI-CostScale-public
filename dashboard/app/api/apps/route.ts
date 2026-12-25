import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import {
  createApp,
  findAppById,
  findGatewayKeys,
  listApps,
  markAclSynced,
  undoRetireAppVkey,
  withKeyNameLock,
} from "@/lib/db";
import { resolveAllowedBase } from "@/lib/acl";
import { readJsonObject, requiredText } from "@/lib/api-input";
import {
  clearAbandonedKeys,
  GATEWAY_ADMIN_HELP,
  issueKey,
  keyBusyText,
  keyExpiredText,
  keyStillThere,
  leftoverText,
  retryLaterText,
  unprovenKeyText,
} from "@/lib/issue-key";
import { isLoadFailed } from "@/lib/load-state";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;

  const apps = await listApps();
  if (isLoadFailed(apps)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  return NextResponse.json({ apps });
}

/**
 * 新增軟體並發一把金鑰。
 *
 * 金鑰發出去的同時就要有模型白名單（2026-12-23 改；原本先發再補，補失敗就是一把不受限的金鑰）。
 *
 * 沒有白名單會怎樣：/key/generate 沒帶 models 時，LiteLLM 存的是**空陣列**，
 * 而空陣列的語意是「全部放行」——新軟體一發鑰就打得到 sub-claude、
 * sub-codex、sub-gemini、sub-imagegen，也就是使用者自己的訂閱額度，
 * 完全繞過「軟體」頁那一關訂閱授權。
 * 2026-08-28 用拋棄式軟體實測確認：script 剛發的新鑰直打 sub-claude 回 200，
 * 而且 /v1/models 會把四條訂閱通道全列給它看。
 *
 * 白名單裡沒有訂閱模型：新軟體預設不得使用訂閱通道，
 * 要開放一律走「軟體」頁的訂閱授權，那裡才有額度守門的配套。
 *
 * 任何一步失敗都把這次產生的金鑰收回，不留下占住名稱的金鑰，使用者可以直接再按一次。
 * 閘道逾時之後才處理完的那種收不到，下次用同一個名稱新增時再清掉。
 */
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body as { name?: string; description?: string };

  const name = requiredText(body.name);
  if (!name) {
    return NextResponse.json({ error: "請填軟體名稱（name）" }, { status: 400 });
  }

  // 名稱在資料庫與閘道上都不能重複，發金鑰之前先查。
  const [apps, sameName] = await Promise.all([listApps(), findGatewayKeys({ alias: name })]);
  if (isLoadFailed(apps) || sameName.failed) {
    return NextResponse.json({ error: "暫時讀不到資料，所以沒有新增，也沒有產生金鑰。請稍後再試" }, { status: 503 });
  }
  if (apps.some((a) => a.name === name)) {
    return NextResponse.json({ error: "這個名稱已經用過了（已封存的也算），請換一個。" }, { status: 409 });
  }
  const taken = sameName.keys.length > 0 ? await clearAbandonedKeys(name, sameName.keys.map((k) => k.token)) : "cleared";
  const later = retryLaterText(taken, name);
  if (later) return NextResponse.json({ error: `沒有新增軟體：${later}` }, { status: 409 });
  if (taken !== "cleared") {
    return NextResponse.json(
      {
        error:
          `閘道上已經有一把叫「${name}」的金鑰，名稱不能重複，所以沒有新增。請換一個名稱；` +
          "一定要用這個名稱的話，" +
          (taken === "unproven"
            ? unprovenKeyText(name)
            : `請照${GATEWAY_ADMIN_HELP}做，確認那把金鑰沒有人在用之後刪掉它。`),
      },
      { status: 409 }
    );
  }

  const base = await resolveAllowedBase({ vertexPassthrough: false });
  const issued = await issueKey({
    name,
    metadata: { app: name },
    limits: { models: base.models, aliases: {}, maxBudgetUsd: null },
  });
  if (!issued.ok && issued.nameTaken) {
    return NextResponse.json(
      { error: `沒有新增軟體：${issued.reason}請換一個名稱，或等兩分鐘再用這個名稱按一次。` },
      { status: 409 }
    );
  }
  if (!issued.ok) {
    return NextResponse.json(
      { error: `沒有新增軟體：${issued.reason}　${leftoverText(issued.leftover, name) || "沒有留下任何金鑰，可以直接再按一次。"}` },
      { status: 503 }
    );
  }

  const saved = await createApp({
    name,
    description: body.description ?? null,
    vkeyId: issued.token,
    issuedAt: issued.issuedAt,
  });
  if (saved === "busy" || saved === "expired") {
    const reason = saved === "busy" ? keyBusyText : keyExpiredText;
    return NextResponse.json(
      { error: `沒有新增軟體：${reason}　${leftoverText(await issued.discard(), name)}`.trim() },
      { status: 409 }
    );
  }
  let app = saved;
  if (!app) {
    // 連線中斷時可能其實寫進去了，那就要繼續走完，不能把它的金鑰刪掉。等那一次寫入結束再讀。
    const after = await withKeyNameLock(name, () => listApps()).catch(() => null);
    if (!after || isLoadFailed(after)) {
      return NextResponse.json(
        { error: "不確定有沒有新增成功：資料庫沒有回應。請過一分鐘重新整理這一頁：軟體已經出現的話，請對它按重新簽發，取得金鑰；沒有出現的話，再新增一次。" },
        { status: 503 }
      );
    }
    app = after.find((a) => a.vkey_id === issued.token) ?? null;
  }
  if (!app) {
    const leftover = await issued.discard();
    return NextResponse.json(
      { error: `沒有新增軟體：資料存不進資料庫　${leftoverText(leftover, name) || "剛才產生的金鑰已經收回，可以直接再按一次。"}` },
      { status: 503 }
    );
  }

  // 交出去之前再看一次：剛存好就被封存，或金鑰被人從閘道刪掉的話，手上這把已經不能用。
  if ((await keyStillThere(issued.token)) === false) {
    if ((await findAppById(app.id)).app?.status === "archived") {
      return NextResponse.json(
        { error: `「${name}」剛新增好，就被另一次操作封存了，金鑰已經停用。要用的話，請換一個名稱重新新增。` },
        { status: 409 }
      );
    }
    await undoRetireAppVkey(app.id, name, null, issued.token);
    return NextResponse.json(
      { error: `「${name}」已經新增，但它的金鑰在存好之前被另一次操作清掉了。請重新整理這一頁，再對它按重新簽發，取得金鑰。` },
      { status: 409 }
    );
  }

  await markAclSynced(app.id, base.usedFallback ? `已推送，但用的是退路清單：${base.reason}` : undefined);

  // aclWarning 固定是 null：限制沒有確認套上就不會走到這裡。欄位留著，畫面還在讀。
  return NextResponse.json({ app, key: issued.key, aclWarning: null }, { status: 201 });
}
