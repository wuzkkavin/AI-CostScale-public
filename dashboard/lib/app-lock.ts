import { findAppForLimit, KeyLockBusyError, withKeyNameLock, type AppForLimit } from "@/lib/db";
import { keyBusyText } from "@/lib/issue-key";

export type Refusal = { status: number; error: string };

/**
 * 改一個軟體的金鑰設定（上限、可用模型、訂閱額度）時用：握著金鑰名稱鎖，並把鎖內重新讀到的軟體交給 work，
 * 這樣寫到的一定是現在的金鑰。重新簽發存檔時會在同一把鎖裡核對設定有沒有變（lib/db/apps.ts 的 retireAppVkey），
 * 所以不會有「說改好了，換出來的新金鑰卻沒有套到」的情形。
 *
 * waitMs：最多等鎖多久，不給就用連線的預設值。
 */
export async function withAppLock<T>(
  appId: number,
  work: (app: AppForLimit) => Promise<T>,
  waitMs?: number
): Promise<{ value: T } | { refused: Refusal }> {
  const unread = { status: 503, error: "暫時讀不到資料，這次沒有更動。請稍後再試" };
  const missing = { status: 404, error: "找不到這個軟體" };
  const busy = { status: 409, error: `這次沒有更動：${keyBusyText}` };

  const first = await findAppForLimit(appId);
  if (first.failed) return { refused: unread };
  if (!first.app) return { refused: missing };
  const { name } = first.app;

  const done: { result: { value: T } | null } = { result: null };
  try {
    const refused = await withKeyNameLock(
      name,
      async () => {
        const { app, failed } = await findAppForLimit(appId);
        if (failed) return unread;
        if (!app) return missing;
        // 排隊時被改了名稱，手上的鎖已經不是它的
        if (app.name !== name) return busy;
        done.result = { value: await work(app) };
        return null;
      },
      waitMs
    );
    if (refused) return { refused };
  } catch (err) {
    if (err instanceof KeyLockBusyError) return { refused: busy };
    console.warn("[app-lock] 失敗:", err instanceof Error ? err.message : err);
  }
  // 事情做完了、只是最後放鎖時斷線，照實際結果回報
  return done.result ?? { refused: unread };
}
