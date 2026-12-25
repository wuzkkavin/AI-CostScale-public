/**
 * 只留下改過的欄位。before 是打開表單時的內容，after 是現在要送的內容。
 * 沒改的不送，兩個視窗同時編輯同一筆時，後存的才不會把先存的蓋回舊值。
 */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(after).filter(([k, v]) => v !== before[k]));
}
