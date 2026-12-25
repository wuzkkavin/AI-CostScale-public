/** 排行與組成圖共用：只列前幾名，其餘併成「其他」，合計不能少。 */

export function foldTop<T extends { spend: number; tokens: number }>(items: T[], limit: number) {
  const sorted = [...items].sort((a, b) => b.spend - a.spend);
  const rows = sorted.slice(limit);
  return {
    top: sorted.slice(0, limit),
    other:
      rows.length > 0
        ? {
            rows,
            count: rows.length,
            spend: rows.reduce((s, r) => s + r.spend, 0),
            tokens: rows.reduce((s, r) => s + r.tokens, 0),
          }
        : null,
  };
}

/**
 * 整數百分比，加起來剛好 100（最大餘數法）。
 * 各自四捨五入的話，三等分會顯示成 33＋33＋33。
 */
export function roundPercents(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (total <= 0) return values.map(() => 0);
  const exact = values.map((v) => (v / total) * 100);
  const out = exact.map(Math.floor);
  let rest = 100 - out.reduce((s, v) => s + v, 0);
  const order = exact.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; rest > 0; k++, rest--) out[order[k][1]] += 1;
  return out;
}
