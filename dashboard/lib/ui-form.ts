/** 共用對話框與表單的純邏輯（不匯入任何東西，方便直接測）。 */

export type FieldValue = string | number | boolean | null;
export type FieldValues = Record<string, FieldValue>;
/** 使用者正在填的原始內容：核取是布林，其餘都是字串。 */
export type RawValues = Record<string, string | boolean>;

type FieldBase = {
  /** 送出時的鍵名，同一張表單內不可重複。 */
  name: string;
  /** 欄位標籤，畫面上看得到的那幾個字。 */
  label: string;
  /** 欄位下方的說明。 */
  hint?: string;
  required?: boolean;
  /** 額外檢查：有問題回錯誤文字，沒問題回 null。第二個參數是整張表單的值。 */
  validate?: (value: FieldValue, all: FieldValues) => string | null;
};

export type FormField =
  | (FieldBase & {
      type: "text" | "textarea" | "date";
      defaultValue?: string | null;
      placeholder?: string;
    })
  | (FieldBase & {
      type: "number";
      defaultValue?: number | string | null;
      placeholder?: string;
      min?: number;
      max?: number;
      /** 只收整數。 */
      integer?: boolean;
      /** 寫在輸入框後面的單位，例如「天」。 */
      unit?: string;
      /** 寫在輸入框前面的單位，例如「US$」。 */
      prefix?: string;
    })
  | (FieldBase & {
      type: "select";
      defaultValue?: string | null;
      options: readonly { value: string; label: string }[];
    })
  | (FieldBase & { type: "checkbox"; defaultValue?: boolean });

/** 一個欄位送出時的型別：數字欄選填且留空時是 null。 */
type ValueOf<F> = F extends { type: "checkbox" }
  ? boolean
  : F extends { type: "number"; required: true }
    ? number
    : F extends { type: "number" }
      ? number | null
      : string;

/** 整張表單送出時的型別，由欄位清單推出來。 */
export type ValuesOf<Fs extends readonly FormField[]> = {
  [F in Fs[number] as F["name"]]: ValueOf<F>;
};

/** 收「1,739.16」「NT$ 300」「１２」這類寫法；空白或不是數字回 null。 */
export function parseNumber(raw: string): number | null {
  const s = raw
    .normalize("NFKC")
    .replace(/NT\$|US\$|\$/gi, "")
    .trim();
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d*)?$|^-?\.\d+$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** YYYY-MM-DD，而且真的有這一天（2 月 30 日不算）。 */
export function isDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const d = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === raw;
}

export function initialValues(fields: readonly FormField[]): RawValues {
  const out: RawValues = {};
  for (const f of fields) {
    if (f.type === "checkbox") out[f.name] = f.defaultValue ?? false;
    else if (f.type === "select") out[f.name] = f.defaultValue ?? f.options[0]?.value ?? "";
    else out[f.name] = f.defaultValue == null ? "" : String(f.defaultValue);
  }
  return out;
}

function checkOne(f: FormField, raw: string | boolean): { value: FieldValue; error: string | null } {
  if (f.type === "checkbox") {
    const value = raw === true;
    return { value, error: f.required && !value ? "要勾選這一項才能繼續。" : null };
  }
  const text = String(raw).trim();
  if (text === "") {
    const verb = f.type === "select" || f.type === "date" ? "選擇" : "填寫";
    return { value: f.type === "number" ? null : "", error: f.required ? `請${verb}「${f.label}」。` : null };
  }
  if (f.type === "number") {
    const n = parseNumber(text);
    if (n === null) return { value: null, error: "這裡要填數字，例如 100。" };
    if (f.integer && !Number.isInteger(n)) return { value: n, error: "這裡要填整數，不能有小數點。" };
    if (f.min !== undefined && n < f.min) return { value: n, error: `不能小於 ${f.min}。` };
    if (f.max !== undefined && n > f.max) return { value: n, error: `不能大於 ${f.max}。` };
    return { value: n, error: null };
  }
  if (f.type === "date" && !isDate(text)) return { value: text, error: "日期格式不對，例如 2026-01-31。" };
  return { value: text, error: null };
}

/** 檢查整張表單。errors 是空物件就代表可以送出。文字欄送出前會去掉頭尾空白。 */
export function checkForm(
  fields: readonly FormField[],
  raw: RawValues
): { values: FieldValues; errors: Record<string, string> } {
  const values: FieldValues = {};
  const errors: Record<string, string> = {};
  for (const f of fields) {
    const r = checkOne(f, raw[f.name] ?? (f.type === "checkbox" ? false : ""));
    values[f.name] = r.value;
    if (r.error) errors[f.name] = r.error;
  }
  for (const f of fields) {
    if (errors[f.name] || !f.validate) continue;
    const e = f.validate(values[f.name], values);
    if (e) errors[f.name] = e;
  }
  return { values, errors };
}

/** 「輸入名稱才能刪除」的比對：頭尾空白與全形半形不計較，其餘要一字不差。 */
export function nameMatches(typed: string, expected: string): boolean {
  const norm = (s: string) => s.normalize("NFKC").trim();
  return norm(expected) !== "" && norm(typed) === norm(expected);
}

/** 送出失敗時給使用者看的話。瀏覽器自己丟的英文錯誤（TypeError）換成白話。 */
export function errorText(e: unknown): string {
  if (typeof e === "string" && e.trim()) return e;
  if (e instanceof Error && !(e instanceof TypeError) && !(e instanceof SyntaxError) && e.message.trim()) return e.message;
  return "送出失敗，連不上 AI CostScale。請確認網路後再按一次，剛才填的內容都還在。";
}
