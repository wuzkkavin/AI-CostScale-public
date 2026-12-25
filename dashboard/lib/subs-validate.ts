/**
 * 訂閱、設定表、預算門檻的數值驗證。前後端共用，不依賴任何其他模組（測試直接 import）。
 *
 * 為什麼不直接用 Number()：Number("") 與 Number(null) 都是 0，
 * 「沒填」會通過「0 以上」的檢查，存成 0 元訂閱或 0 匯率。
 */

/** 只收十進位數字（或已經是有限數字）。其餘一律回 null，包含空字串。 */
export function parseNumberInput(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

type SettingRule = { valid: (n: number) => boolean; error: string };

/**
 * 可以寫進設定表的 key。清單外一律拒絕——設定表裡還有看板等其他資料，
 * 它們各有自己的 API 與格式檢查，不能從這個通用入口改。
 */
const SETTING_RULES = new Map<string, SettingRule>([
  ["fx_usd_twd", { valid: (n) => n > 0 && n <= 1000, error: "匯率要填大於 0、不超過 1000 的數字" }],
  ["fx_markup_pct", { valid: (n) => n >= 0 && n <= 100, error: "手續費要填 0 到 100 的數字（不用加 %）" }],
  ["spike_multiplier", { valid: (n) => n > 1 && n <= 100, error: "倍數要大於 1、不超過 100" }],
  ["spike_min_usd", { valid: (n) => n > 0, error: "最低金額要大於 0" }],
]);

export const SETTING_KEYS: readonly string[] = [...SETTING_RULES.keys()];

export function checkSetting(
  key: string,
  value: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const rule = SETTING_RULES.get(key);
  if (!rule) return { ok: false, error: "這個設定項目不能從這裡修改" };
  const n = parseNumberInput(value);
  if (n === null || !rule.valid(n)) return { ok: false, error: rule.error };
  return { ok: true, value: String(n) };
}

/** 兩段門檻的先後關係。資料庫也有同一條限制，但那邊只會回一個看不懂的失敗。 */
export function thresholdError(warnPct: number, criticalPct: number): string | null {
  if (criticalPct > warnPct) return null;
  return `第二次通知（${criticalPct}%）必須大於第一次通知（${warnPct}%）`;
}
