import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import {
  listAppSubscriptions,
  setAppSubscriptions,
  patchAppMeta,
  markAclSynced,
  getKeyModelSettings,
  VERTEX_PASSTHROUGH_PATTERN,
} from "@/lib/db";
import { withAppLock } from "@/lib/app-lock";
import { listGatewaySubModelNames, setKeyAllowedModels } from "@/lib/litellm";
import { resolveAllowedBase } from "@/lib/acl";
import { expandSubModels } from "@/lib/key-models";
import { isLoadFailed } from "@/lib/load-state";
import { readJsonObject, parseId, parseDay } from "@/lib/api-input";

export const dynamic = "force-dynamic";

// sub-agy-claude（2026-08-29）：Antigravity 訂閱附的 Claude 額度，
// 與 sub-claude（Claude Code 訂閱）是兩個不同的池。
const VALID_SUBS = new Set([
  "sub-claude",
  "sub-codex",
  "sub-gemini",
  "sub-imagegen",
  "sub-agy-claude",
]);

export async function GET() {
  const guard = await requireSession();
  if (guard) return guard;
  const apps = await listAppSubscriptions();
  if (isLoadFailed(apps)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  return NextResponse.json({ apps });
}

export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const body = parsed.body as {
    appId?: number | string;
    subs?: unknown;
    note?: string | null;
    reviewAt?: string | null;
    boardProjectName?: string | null;
    billingClientIds?: string | string[] | null;
  };

  const appId = parseId(body.appId);
  if (appId === null) {
    return NextResponse.json({ error: "軟體編號（appId）不合法" }, { status: 400 });
  }

  if (
    body.note !== undefined ||
    body.reviewAt !== undefined ||
    body.boardProjectName !== undefined ||
    body.billingClientIds !== undefined
  ) {
    const reviewAt =
      body.reviewAt === undefined
        ? undefined
        : body.reviewAt === null || body.reviewAt === ""
          ? null
          : String(body.reviewAt);
    if (reviewAt && !parseDay(reviewAt)) {
      return NextResponse.json({ error: "複查日（reviewAt）要是 YYYY-MM-DD 格式的有效日期" }, { status: 400 });
    }
    // 空字串一律存成 NULL：「填了空白」與「沒填」在下游是同一件事，
    // 留著空字串會讓 billing_client_id 去比對到不存在的標籤。
    const blankToNull = (v: string | null | undefined) =>
      v === undefined ? undefined : String(v ?? "").trim() || null;
    const saved = await patchAppMeta(appId, {
      note: blankToNull(body.note),
      reviewAt,
      boardProjectName: blankToNull(body.boardProjectName),
      // 介面用逗號分隔輸入（一個軟體可能有多個歷史帳單標籤）。
      // 空字串一律變成空陣列而不是 [""]，否則會去比對一個不存在的標籤。
      billingClientIds:
        body.billingClientIds === undefined
          ? undefined
          : (Array.isArray(body.billingClientIds)
              ? body.billingClientIds
              : String(body.billingClientIds ?? "").split(",")
            )
              .map((v) => v.trim())
              .filter(Boolean),
    });
    if (!saved) {
      return NextResponse.json({ error: "資料沒有存進去，資料庫暫時連不上。請稍後再按一次。" }, { status: 503 });
    }
  }

  // subs 沒帶就只是改備註／複查日，不動允許清單，也不必重新同步閘道。
  if (body.subs === undefined) {
    const apps = await listAppSubscriptions();
    // 已經存好、只是讀不回清單。畫面用「清單裡有沒有這個軟體」判斷有沒有存進去，所以至少把它列出來。
    return NextResponse.json(isLoadFailed(apps) ? { apps: [{ id: appId }], unread: true } : { apps });
  }

  if (!Array.isArray(body.subs)) {
    return NextResponse.json({ error: "subs 必須是陣列" }, { status: 400 });
  }
  const subs = [...new Set(body.subs.map(String))];
  const bad = subs.filter((s) => !VALID_SUBS.has(s));
  if (bad.length) {
    return NextResponse.json(
      { error: `不認得的訂閱模型：${bad.join("、")}` },
      { status: 400 }
    );
  }

  // 讀現況、儲存、推送都在金鑰名稱鎖裡做，不會推到正在被換掉的舊金鑰。
  const locked = await withAppLock(appId, () => applySubs(appId, subs));
  if ("refused" in locked) {
    return NextResponse.json({ error: `沒有儲存訂閱額度。${locked.refused.error}` }, { status: locked.refused.status });
  }
  return locked.value;
}

async function applySubs(appId: number, subs: string[]) {
  // 儲存之前先讀這把金鑰現在能用哪些模型。讀不到就整個不做：
  // 當成「沒有清單」的話，下面會改用基底，等於把閘道全部模型開給它。
  const unread = () =>
    NextResponse.json({ error: "暫時讀不到這個軟體目前的設定，所以沒有儲存訂閱額度。請稍後再試" }, { status: 503 });
  const before = await listAppSubscriptions();
  if (isLoadFailed(before)) return unread();
  const app = before.find((a) => a.id === appId);
  const settings = app?.vkey_id ? await getKeyModelSettings([app.vkey_id]) : {};
  if (isLoadFailed(settings)) return unread();

  if (!(await setAppSubscriptions(appId, subs))) {
    return NextResponse.json({ error: "訂閱額度沒有存進去，資料庫暫時連不上。請稍後再按一次。" }, { status: 503 });
  }

  // 寫進資料庫只是「意圖」，真正擋人的是閘道的金鑰白名單。
  // 推送失敗要明確回報——「設定看起來對但實際沒生效」是最危險的狀態。
  if (!app?.vkey_id) {
    await markAclSynced(appId, "這個軟體沒有金鑰，設定送不到閘道。請先「重新簽發金鑰」");
    return NextResponse.json({
      apps: await listAppSubscriptions(),
      warning: "設定已儲存，但這個軟體沒有金鑰，還沒生效",
    });
  }

  try {
    // 白名單的基底改由閘道實際部署名決定（2026-08-26），
    // 三個呼叫點共用 resolveAllowedBase，避免各自算出不同的清單。
    const base = await resolveAllowedBase({ vertexPassthrough: app.vertex_passthrough });
    // 開關訂閱只該動訂閱（2026-10-31）。原本會把非訂閱部分整份重算，
    // 「可用模型」手動取消的項目、萬用樣式、default 別名都會被這一勾洗掉。
    // 金鑰上還沒有清單時才用基底；基底也讀不到時不推，免得把萬用樣式開給它。
    const cur = settings[app.vkey_id];
    if (!cur) throw new Error("在閘道上找不到這把金鑰。請先重新簽發金鑰，勾好的訂閱額度會一起套到新金鑰上");
    const curNonSub = cur.models.filter((m) => !m.startsWith("sub-") && m !== VERTEX_PASSTHROUGH_PATTERN);
    if (curNonSub.length === 0 && base.unreadable) throw new Error(base.reason ?? "讀不到閘道的模型清單");
    const nonSub =
      curNonSub.length > 0
        ? [...curNonSub, ...(app.vertex_passthrough ? [VERTEX_PASSTHROUGH_PATTERN] : [])]
        : base.models;
    await setKeyAllowedModels({
      key: app.vkey_id,
      nonSubPatterns: nonSub,
      subModels: expandSubModels(subs, await listGatewaySubModelNames()),
    });
    await markAclSynced(appId, base.usedFallback ? `已推送，但用的是退路清單：${base.reason}` : undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markAclSynced(appId, msg);
    return NextResponse.json(
      { apps: await listAppSubscriptions(), warning: `設定已儲存，但推送到閘道失敗：${msg}` },
      { status: 200 }
    );
  }

  return NextResponse.json({ apps: await listAppSubscriptions() });
}
