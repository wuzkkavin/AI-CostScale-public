/** 系統設定值與匯率。 */
import { isLoadFailed, markLoadFailed } from "@/lib/load-state";
import { perRequest } from "@/lib/request-cache";
import { getPool } from "./core";

export const getSettings = perRequest(async (): Promise<Record<string, string>> => {
  try {
    const client = getPool();
    const result = await client.query<{ key: string; value: string }>(
      `SELECT key, value FROM costscale.settings`
    );
    const map: Record<string, string> = {};
    for (const row of result.rows) map[row.key] = row.value;
    return map;
  } catch (err) {
    console.warn("[db] getSettings failed, degrading to empty map:", err instanceof Error ? err.message : err);
    return markLoadFailed({});
  }
});

export type FxRate = {
  /** 已含手續費的實際換算率。畫面上要換算台幣一律用這個值。 */
  rate: number;
  /** 未加手續費的牌告值，顯示用。 */
  baseRate: number;
  markupPct: number;
  /** 'open.er-api' / 'currency-api' / 'manual'（fx_rates 沒資料時退回 settings） */
  source: string;
  /** 匯率的日期。manual 時為 null。 */
  day: string | null;
  /** 自動匯率超過兩天沒更新。介面要標示，否則會拿舊匯率當今天的算而不自知。 */
  stale: boolean;
};

const MANUAL_FX_FALLBACK = 32.5;

/**
 * 取目前該用的匯率。優先讀 fx_rates 的最新一筆（由 scripts/fetch-fx.py 每日寫入），
 * 取不到才退回手動填的 settings.fx_usd_twd。
 *
 * 注意這個值只適用「未發生的預估」。已發生的訂閱扣款要用
 * subscription_charges 裡凍結的 fx_rate，不能用這裡的最新值重算，
 * 否則歷史台幣金額會隨匯率浮動，跟信用卡帳單對不起來。
 */
export async function getFxRate(): Promise<FxRate> {
  const settings = await getSettings();
  const markupPct = Number(settings.fx_markup_pct) || 0;
  const manual = Number(settings.fx_usd_twd) || MANUAL_FX_FALLBACK;

  // 資料表是空的也走退回手動值那條路，但那不是讀取失敗。
  let noRows = false;
  try {
    const client = getPool();
    const result = await client.query<{ rate: string; source: string; day: string }>(
      // day 是 DATE，在 SQL 就轉成字串：讓驅動轉成日期物件的話，node 不在 UTC 時會早一天。
      `SELECT rate, source, to_char(day, 'YYYY-MM-DD') AS day FROM costscale.fx_rates
        WHERE base = 'USD' AND quote = 'TWD'
        ORDER BY fx_rates.day DESC LIMIT 1`
    );
    const row = result.rows[0];
    if (!row) {
      noRows = true;
      throw new Error("fx_rates 尚無資料");
    }

    const baseRate = Number(row.rate);
    const day = row.day;
    const ageDays = Math.floor((Date.now() - new Date(day).getTime()) / 86_400_000);
    const fx: FxRate = {
      rate: baseRate * (1 + markupPct / 100),
      baseRate,
      markupPct,
      source: row.source,
      day,
      stale: ageDays > 2,
    };
    // 讀不到設定值時手續費率被當成 0，算出來的匯率不能當真。
    return isLoadFailed(settings) ? markLoadFailed(fx) : fx;
  } catch (err) {
    console.warn("[db] getFxRate failed, degrading to manual rate:", err instanceof Error ? err.message : err);
    // 退回手動值時不加手續費：手動填的那個數字是使用者自己認定的最終匯率。
    const fallback: FxRate = { rate: manual, baseRate: manual, markupPct: 0, source: "manual", day: null, stale: true };
    return noRows && !isLoadFailed(settings) ? fallback : markLoadFailed(fallback);
  }
}

export async function updateSetting(key: string, value: string): Promise<boolean> {
  try {
    const client = getPool();
    await client.query(
      `INSERT INTO costscale.settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, value]
    );
    return true;
  } catch (err) {
    console.warn("[db] updateSetting failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** settings.fx_markup_pct，取不到當 0。上面那支算台幣海外交易時要用。 */
export async function getMarkupPct(): Promise<number> {
  const settings = await getSettings();
  return Number(settings.fx_markup_pct) || 0;
}
