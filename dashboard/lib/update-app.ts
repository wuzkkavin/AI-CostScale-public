import type { PoolClient } from "pg";
import { findAppLiveKeys, KeyLockBusyError, patchApp, withKeyNameLock, type AppRow } from "@/lib/db";
import { appAfterFailedWrite, CHECK_SERVICES_HELP, issueTiming, keyBusyText, refused } from "@/lib/issue-key";
import { deleteVirtualKey } from "@/lib/litellm";
import type { AppPatch } from "@/lib/apps-patch";

/** 中途停下：交易取消，狀態不會改成封存。 */
class Stop extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * 改名稱或封存。整段握著金鑰名稱鎖，所以停用的一定是當下的金鑰，不是畫面打開時的那一把。
 *
 * 封存的順序：先在交易裡把狀態改成封存（還沒生效），再停用名下全部金鑰並讀回確認，都沒有了才讓狀態生效。
 * 有任何一把停用不了，狀態就維持原樣，所以不會有「顯示已封存、金鑰卻還能用」的軟體。
 */
export async function updateApp(
  id: number,
  name: string,
  patch: AppPatch
): Promise<{ app: AppRow } | { error: string; status: number }> {
  const archiving = patch.status === "archived";
  const progress = { asked: false, revoked: false };
  try {
    const app = await withKeyNameLock(name, async (client) => {
      const row = await patchApp(client, id, name, patch);
      if (!row) throw new Stop(409, "這個軟體剛剛被另一次操作改過，所以這次沒有更新。請重新整理這一頁再看。");
      if (archiving) await revokeAllKeys(client, row, name, progress);
      return row;
    });
    return { app };
  } catch (err) {
    if (err instanceof Stop) return { error: err.message, status: err.status };
    if (err instanceof KeyLockBusyError) return { error: `沒有${archiving ? "封存" : "更新"}：${keyBusyText}`, status: 409 };
    console.warn("[update-app] 更新失敗:", err instanceof Error ? err.message : err);

    // 最後一步斷線時可能其實存進去了，以讀回為準。
    const { app: now } = await appAfterFailedWrite(id, name);
    const saved =
      now && (patch.name === undefined || now.name === patch.name) && (patch.status === undefined || now.status === patch.status);
    if (saved && (!archiving || progress.revoked)) return { app: now };
    const error = !archiving
      ? "沒有更新成功，資料庫暫時沒有回應。請過一分鐘重新整理這一頁再看。"
      : progress.revoked
        ? "金鑰已經全部停用，這個軟體不能再連線；但資料庫沒有回應，不確定封存有沒有存進去。請過一分鐘重新整理這一頁，還顯示使用中的話，再按一次封存。"
        : progress.asked
          ? "沒有封存：資料庫沒有回應，不確定金鑰有沒有停用。請過一分鐘重新整理這一頁，再按一次封存。"
          : "沒有封存：資料庫沒有回應，金鑰沒有動，照常可用。請過一分鐘再按一次封存。";
    return { error, status: 503 };
  }
}

async function revokeAllKeys(
  client: PoolClient,
  app: AppRow,
  name: string,
  progress: { asked: boolean; revoked: boolean }
) {
  const live = await findAppLiveKeys(client, app, name);
  // 剛發出來、還沒存好的那一把：現在請閘道刪掉、閘道卻晚點才刪的話，會刪到別人剛拿到的金鑰。
  if (live.some((k) => k.issuing)) {
    throw new Stop(
      409,
      "沒有封存：這個軟體剛剛按過重新簽發，還在處理，或是沒有完成。金鑰沒有動。請等兩分鐘，重新整理這一頁再按一次封存。"
    );
  }
  if (live.length > 0) {
    const tokens = live.map((k) => k.token);
    let failure: unknown = null;
    progress.asked = true;
    try {
      await deleteVirtualKey(tokens);
    } catch (err) {
      failure = err;
    }
    // 逾時也會有其實已經停用的，以讀回為準。
    let left = tokens;
    for (const ms of failure && !refused(failure) ? issueTiming.waitsMs : [0]) {
      if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
      const now = await findAppLiveKeys(client, app, name);
      left = tokens.filter((t) => now.some((k) => k.token === t));
      if (left.length === 0) break;
    }
    if (left.length > 0) throw new Stop(503, notRevokedText(app.vkey_id, left, failure));
  }
  progress.revoked = true;
}

function notRevokedText(current: string | null, left: string[], failure: unknown): string {
  const currentLeft = current !== null && left.includes(current);
  const others = left.length - (currentLeft ? 1 : 0);
  return [
    "沒有封存：閘道沒有把金鑰全部停用。",
    currentLeft
      ? "現在使用的這一把仍然有效。"
      : current === null
        ? "這個軟體現在沒有自己的金鑰。"
        : "現在使用的這一把已經停用，這個軟體不能再連線。",
    others > 0 ? `還有 ${others} 把以前的金鑰仍然有效。` : "",
    failure && !refused(failure) ? "閘道剛才沒有正常回應，它晚一點處理完的話，這些金鑰也會失效。" : "",
    `請過一分鐘再按一次封存；一直不行的話，請照${CHECK_SERVICES_HELP}做。`,
  ].join("");
}
