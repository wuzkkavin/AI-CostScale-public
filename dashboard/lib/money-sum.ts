/**
 * 畫面上的台幣合計：先把每一筆四捨五入到整數，再相加。
 * 列出 3,410 和 700，合計就是 4,110，和使用者自己加的一樣；不會因為小數多 1 元。
 * 只給畫面用。預算、告警、對帳照原本的小數算，不要用這支。
 * 其中一筆是 null（讀不到或算不出來）時，合計也是 null，不可以當成 0。
 */
export function sumShown(values: readonly number[]): number;
export function sumShown(values: readonly (number | null)[]): number | null;
export function sumShown(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    total += Math.round(v);
  }
  return total;
}
