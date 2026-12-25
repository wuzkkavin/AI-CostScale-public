import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { withAppLock } from "@/lib/app-lock";
import {
  NON_SUB_MODEL_PATTERNS,
  VERTEX_PASSTHROUGH_PATTERN,
  getKeyModelSettings,
  listAppSubscriptions,
  markAclSynced,
} from "@/lib/db";
import { expandSubModels, resyncNonSubModels } from "@/lib/key-models";
import { listDisabledModelNames } from "@/lib/keys";
import { isLoadFailed } from "@/lib/load-state";
import { listGatewayModelNames, listGatewaySubModelNames, LiteLlmError, setKeyAllowedModels } from "@/lib/litellm";

export const dynamic = "force-dynamic";

/**
 * 把所有軟體的金鑰白名單整理後重新推一次到閘道。
 *
 * 什麼時候要按：**閘道把模型改名或移除之後**，或簽發時出現「白名單沒套上」的警告。
 * 保留各軟體目前勾選的模型，**不會開放新模型**（規則見 lib/key-models.ts）。
 * 新模型要到該軟體的「模型」逐一勾選。
 *
 * 逐一推送、逐一記結果——一個軟體失敗不影響其他軟體。
 * 全部成功才回 ok，有失敗要明確列出是哪幾個：
 * 「設定看起來對但實際沒生效」是最危險的狀態。
 *
 * 一個軟體拿一次金鑰名稱鎖，在鎖裡重新讀它現在的金鑰與設定再推，不會整批鎖住。
 * 正在被別的操作處理的軟體等一秒就跳過，列在失敗名單裡。
 *
 * 閘道連續沒有回應時提早停：每個要等 8 秒，軟體一多會等好幾分鐘，而結果都一樣。
 */
const LOCK_WAIT_MS = 1_000;
const MAX_SILENT = 2;

export async function POST() {
  const guard = await requireSession();
  if (guard) return guard;

  let gatewayModels: string[];
  let gatewaySubNames: string[];
  try {
    gatewayModels = await listGatewayModelNames();
    gatewaySubNames = await listGatewaySubModelNames();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `取不到閘道的模型清單，沒有推送任何軟體：${msg}` },
      { status: 503 }
    );
  }

  if (gatewayModels.length === 0) {
    // 空清單推下去等於把所有軟體斷線。寧可不做。
    return NextResponse.json(
      { error: "閘道回了空的模型清單，為避免把所有軟體鎖死，這次不推送。" },
      { status: 503 }
    );
  }

  // 整批讀不到時什麼都不做：回「同步 0 個、失敗 0 個」會被看成已經完成。
  const unread = (what: string) =>
    NextResponse.json({ error: `暫時讀不到${what}，沒有更動任何軟體。請稍後再試` }, { status: 503 });
  const apps = await listAppSubscriptions();
  if (isLoadFailed(apps)) return unread("軟體清單");
  const all = await getKeyModelSettings(apps.flatMap((a) => (a.vkey_id ? [a.vkey_id] : [])));
  if (isLoadFailed(all)) return unread("各軟體目前的可用模型");
  const disabled = await listDisabledModelNames();
  const ok: string[] = [];
  const failed: { name: string; error: string }[] = [];
  const removed: { name: string; models: string[] }[] = [];
  /** 閘道連續幾次沒有回應。有回應（含拒絕）就重新算。 */
  let silent = 0;

  /** 整理並推送一個軟體。呼叫時已經握著它的鎖。 */
  async function syncOne(appId: number) {
    const fresh = await listAppSubscriptions();
    const app = fresh.find((a) => a.id === appId);
    // 剛剛被封存的不用同步
    if (!app?.vkey_id) {
      if (isLoadFailed(fresh)) throw new Error("暫時讀不到這個軟體的資料");
      return;
    }
    const current = await getKeyModelSettings([app.vkey_id]);
    // 閘道上沒有這把金鑰就不推。當成空清單處理的話，這把金鑰會被開成閘道全部模型。
    const setting = current[app.vkey_id];
    if (!setting) {
      const msg = isLoadFailed(current)
        ? "讀不到這把金鑰目前的設定，這次沒有更動"
        : "這把金鑰已經不在閘道上，請先重新簽發金鑰";
      await markAclSynced(app.id, msg);
      failed.push({ name: app.name, error: msg });
      return;
    }
    const { models, removed: gone } = resyncNonSubModels(
      setting.models,
      gatewayModels,
      VERTEX_PASSTHROUGH_PATTERN,
      // 讀不到設定檔時一個都不拿掉，留著不存在的名稱沒有害處
      disabled ?? setting.models
    );
    const base = [...models];
    if (app.vertex_passthrough) base.push(VERTEX_PASSTHROUGH_PATTERN);
    try {
      await setKeyAllowedModels({
        key: app.vkey_id,
        nonSubPatterns: base,
        subModels: expandSubModels(app.subs ?? [], gatewaySubNames),
      });
      silent = 0;
      await markAclSynced(app.id);
      ok.push(app.name);
      if (gone.length > 0) removed.push({ name: app.name, models: gone });
    } catch (err) {
      silent = err instanceof LiteLlmError && err.status === null ? silent + 1 : 0;
      const msg = err instanceof Error ? err.message : String(err);
      await markAclSynced(app.id, msg);
      failed.push({ name: app.name, error: msg });
    }
  }

  for (const { id, name, vkey_id } of apps) {
    if (!vkey_id) continue;
    if (silent >= MAX_SILENT) {
      failed.push({ name, error: "閘道連續沒有回應，這個還沒有試，設定沒有變動。請等閘道恢復後再按一次" });
      continue;
    }
    const locked = await withAppLock(id, () => syncOne(id), LOCK_WAIT_MS);
    if ("refused" in locked) failed.push({ name, error: `這次沒同步到。${locked.refused.error}` });
  }

  return NextResponse.json({
    models: gatewayModels,
    fallbackUsed: false,
    synced: ok,
    failed,
    removed,
    // 退路清單只在 listGatewayModelNames 失敗時才會用到，這裡帶出來是為了
    // 讓呼叫端知道「正常路徑」與「退路」的差別，不是給它挑的。
    fallbackPatterns: NON_SUB_MODEL_PATTERNS,
  });
}
