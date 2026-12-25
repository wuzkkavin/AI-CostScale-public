/**
 * 分辨「沒有資料」與「讀不到資料」。
 *
 * lib/db 的查詢失敗時仍回原本的形狀（空陣列、空物件、0），並在這裡登記那一個回傳值。
 *
 * 呼叫端要檢查查詢函式直接回傳的那個物件：展開、map、filter、slice 或經 JSON 傳給
 * 瀏覽器端元件之後就是另一個物件，登記不會跟著過去。在伺服器端先檢查，再把結果往下傳。
 */
const failed = new WeakSet<object>();

/** 登記後原樣回傳。每次失敗都要傳新建的值，不可以傳共用的常數。 */
export function markLoadFailed<T>(value: T): T {
  if (typeof value === "object" && value !== null) failed.add(value);
  return value;
}

export function isLoadFailed(value: unknown): boolean {
  return typeof value === "object" && value !== null && failed.has(value);
}

export function anyLoadFailed(...values: unknown[]): boolean {
  return values.some(isLoadFailed);
}
