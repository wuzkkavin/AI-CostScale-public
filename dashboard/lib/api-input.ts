/**
 * API 共用的輸入檢查：請求內容、整數編號、日期、必填文字。
 * 純函式，不引用其他檔案。帶小數的金額用 lib/subs-validate.ts 的 parseNumberInput。
 * 不合格一律回 null（或 ok: false），錯誤訊息由呼叫端寫，才講得出是哪一欄。
 */

export const BAD_JSON = "請求 body 不是合法 JSON";
export const NOT_OBJECT = "請求 body 要是一個 JSON 物件";

/** 讀請求內容。解析失敗，或內容不是物件（null、陣列、數字）都回 ok: false。 */
export async function readJsonObject(
  request: { json(): Promise<unknown> },
  invalidMessage: string = BAD_JSON
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, error: invalidMessage };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: NOT_OBJECT };
  return { ok: true, body: body as Record<string, unknown> };
}

/** 整數，含上下限。只收數字或純數字字串；空字串、true、"1e2"、"0x10" 都不算。 */
export function parseIntInRange(value: unknown, min: number, max: number): number | null {
  const n =
    typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** 資料編號：1 以上的整數。 */
export function parseId(value: unknown): number | null {
  return parseIntInRange(value, 1, Number.MAX_SAFE_INTEGER);
}

/** YYYY-MM-DD，而且日曆上真的有這一天（2026-02-30 不算）。 */
export function parseDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
}

/** 必填文字：回去掉前後空白的字串；不是文字或空白回 null。 */
export function requiredText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

/** 免費額度的每日上限。null 與空字串代表「未設定」；沒有給這一欄（undefined）由呼叫端自己判斷。 */
export function parseQuotaLimit(raw: unknown, label: string): number | null | { error: string } {
  if (raw === null || raw === "") return null;
  const v = parseIntInRange(raw, 1, Number.MAX_SAFE_INTEGER);
  if (v === null) return { error: `${label}必須是大於 0 的整數，或留空代表未設定` };
  return v;
}
