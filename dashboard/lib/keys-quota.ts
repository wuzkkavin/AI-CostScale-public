/** 免費額度池「改上限」要送出的內容。不匯入任何東西，方便直接測。 */

type Limits = { limitRpd: number | null; limitTpd: number | null; keyCount: number };

/**
 * 只送使用者改過的欄位。兩個視窗同時開著時，沒動到的欄位不會拿舊值蓋掉別人剛存的。
 * null＝沒有任何東西要送。
 *
 * confirmDefault：上限還是未確認的預設值。原樣按儲存代表「我核對過，數字是對的」，
 * 這時送出上限本身，後端才會把它記成使用者確認過。
 */
export function quotaPatch(before: Limits, after: Partial<Limits>, confirmDefault: boolean): Partial<Limits> | null {
  const changed = Object.fromEntries(
    Object.entries(after).filter(([k, v]) => v !== before[k as keyof Limits])
  ) as Partial<Limits>;
  if (Object.keys(changed).length > 0) return changed;
  return confirmDefault ? { limitRpd: before.limitRpd } : null;
}
