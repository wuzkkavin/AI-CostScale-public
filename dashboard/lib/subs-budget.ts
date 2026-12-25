/** 預算新增表單的預設值。純函式，保證「畫面顯示的」與「送出的」是同一個。 */

type Scope = "global" | "app";

/** 下拉只列還沒設預算的軟體；送出值一定要在這份清單裡，否則退到第一個。 */
export function pickBudgetAppId(selected: string, available: { id: number }[]): string {
  if (available.some((a) => String(a.id) === selected)) return selected;
  return available.length > 0 ? String(available[0].id) : "";
}

/** chosen 是使用者手動選的範圍（null＝還沒選）。選不了的範圍自動換到另一個。 */
export function effectiveScope(chosen: Scope | null, hasGlobal: boolean, availableCount: number): Scope {
  if (hasGlobal) return "app";
  if (chosen === "app" && availableCount > 0) return "app";
  return "global";
}

/** 「新增預算」現在不能按的原因；可以按就回 null。 */
export function addBlockedReason(hasGlobal: boolean, availableCount: number, appsReadable: boolean): string | null {
  if (!hasGlobal || availableCount > 0) return null;
  return appsReadable
    ? "每個軟體都已經有預算了。要調整金額，請按那一筆的「編輯」。"
    : "暫時讀不到軟體清單，請重新整理頁面再試。";
}
