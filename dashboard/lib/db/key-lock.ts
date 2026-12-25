/** 金鑰名稱鎖：同一個名稱，新增、重新簽發、封存、清理殘留金鑰，一次只做一件。 */
import type { PoolClient } from "pg";
import { getLockPool } from "./core";

/** 等不到鎖。這時什麼都還沒有寫進資料庫。 */
export class KeyLockBusyError extends Error {
  constructor() {
    super("等不到金鑰名稱鎖");
    this.name = "KeyLockBusyError";
  }
}

const ignore = () => {};

/**
 * 沒有這個鎖的話：清理的那一邊查到沒有軟體指著它、正要刪，另一邊剛好把它寫進資料庫，
 * 資料庫就會指向一把已經刪掉的金鑰。封存對重新簽發也是同樣的問題。
 *
 * 鎖跟著交易走，所以一定會放開：正常結束時 COMMIT；work 丟錯時直接關掉連線，資料庫會取消交易；
 * 程式整個停掉或網路斷掉時，資料庫自己會收回（時限見 core.ts 的 getLockPool）。
 * 使用者關掉畫面不影響，伺服器會把這次做完。
 *
 * waitMs：最多等鎖多久，不給就用 core.ts 設的 5 秒。
 * 握著鎖的時候會呼叫閘道，所以用另一組連線，不會占掉各頁讀資料用的那一組。
 */
export async function withKeyNameLock<T>(
  name: string,
  work: (client: PoolClient) => Promise<T>,
  waitMs?: number
): Promise<T> {
  const client = await getLockPool()
    .connect()
    .catch((err: unknown) => {
      // 這句是連線都借出去了；資料庫連不上是另一種錯誤
      const full = err instanceof Error && err.message === "timeout exceeded when trying to connect";
      throw full ? new KeyLockBusyError() : err;
    });
  // 連線在等閘道的時候斷掉會發出 error 事件，沒有人接的話整個網站會停掉。
  client.on("error", ignore);
  let done = false;
  try {
    await client.query("BEGIN");
    if (waitMs !== undefined) await client.query("SELECT set_config('lock_timeout', $1, true)", [String(Math.trunc(waitMs))]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`costscale-key:${name}`]);
    const result = await work(client);
    // 交易裡有查詢失敗過的話，COMMIT 不會報錯，但實際上是取消。
    const { command } = await client.query("COMMIT");
    if (command === "ROLLBACK") throw new Error("交易已經取消，沒有寫入");
    done = true;
    return result;
  } catch (err) {
    // 55P03＝等鎖超過時限
    throw (err as { code?: unknown } | null)?.code === "55P03" ? new KeyLockBusyError() : err;
  } finally {
    client.removeListener("error", ignore);
    client.release(!done);
  }
}
