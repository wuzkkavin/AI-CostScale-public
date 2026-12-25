/** 連線池與跨領域共用的 SQL 片段。全部查詢共用這一個連線池。 */
import { Pool } from "pg";

/**
 * 一個軟體名下的全部金鑰（現行的加換掉的舊金鑰），SQL 陣列；costscale.apps 的別名固定是 a。
 * 只比 vkey_id 的話，換過鑰的軟體舊花費會變成沒有主人。
 */
export const APP_VKEYS_SQL = `array_append(COALESCE(a.retired_vkey_ids, '{}'), a.vkey_id)`;

/**
 * 寄通知前先占位（寫下紀錄），寄成功才記為已通知，寄失敗就釋放占位，下一輪再寄。
 * 占位之後既沒有成功也沒有失敗的紀錄，代表寄到一半程式中斷，或信已寄出但結果寫不進資料庫；
 * 兩者分不出來，所以過了這段時間才重新寄。
 * 取捨：最壞情況是 6 小時後多收到一封同樣的信，不會每小時重寄，也不會永遠漏掉。
 */
export const MAIL_CLAIM_TIMEOUT = "6 hours";

/**
 * 全域連線池。任何呼叫方都不得假設連線一定成功——本機開發環境的
 * PostgreSQL 服務可能未啟動、埠號被占用、或帳密不符，所有查詢函式
 * 一律包在 try/catch 內，失敗時降級為空結果，不得讓頁面或 API 500。
 */
let pool: Pool | null = null;
let lockPool: Pool | null = null;

/** 環境變數要是範圍內的整數才採用，其餘一律用預設值，設錯不會讓整站連不上資料庫。 */
function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim() ?? "";
  if (raw === "") return fallback;
  const value = Number(raw);
  if (Number.isInteger(value) && value >= min && value <= max) return value;
  console.warn(`[db] ${name} 要是 ${min} 到 ${max} 的整數，改用預設值 ${fallback}`);
  return fallback;
}

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // 一頁有 15 到 35 個查詢，都在這裡排隊；等超過 DB_POOL_TIMEOUT_MS 畫面就會顯示讀取失敗。
      // 資料庫總共只收 100 條連線，閘道也要用，上限不要調到 30 以上。
      max: envInt("DB_POOL_MAX", 10, 1, 50),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: envInt("DB_POOL_TIMEOUT_MS", 10_000, 500, 60_000),
    });
    pool.on("error", (err) => {
      // 閒置連線發生錯誤時不要讓 process 崩潰
      console.warn("[db] pool idle client error:", err.message);
    });
  }
  return pool;
}

/**
 * 金鑰名稱鎖專用的連線，跟上面那一組分開：握著鎖的時候會等閘道回應（最久 8 秒），
 * 共用的話，同時處理 10 個軟體就會把各頁讀資料的連線占光。平常沒有人用，閒置 10 秒就關掉。
 */
export function getLockPool(): Pool {
  if (!lockPool) {
    lockPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 10_000,
      // 等連線、等鎖都最多 5 秒，超過就請使用者晚點再按
      connectionTimeoutMillis: 5_000,
      lock_timeout: 5_000,
      // 網路斷掉時：這一端最多等 15 秒；資料庫那一端發現 60 秒沒有動靜就放掉鎖
      // （握著鎖設上限時會連續呼叫閘道三次，每次最久 8 秒，不能設得比那個短）
      query_timeout: 15_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    lockPool.on("error", (err) => console.warn("[db] lock pool idle client error:", err.message));
  }
  return lockPool;
}
