export type DayPoint = { date: string; spend: number };

const DAY_MS = 86_400_000;

/**
 * 把第一天到最後一天之間沒有資料的日子補成 0。
 * 折線圖是按「第幾筆」等距排的，不補的話沒花費的日子會消失、時間軸被壓縮。
 * 日期不是 YYYY-MM-DD 就原樣回傳，不猜。
 */
export function fillDays(daily: DayPoint[]): DayPoint[] {
  if (daily.length < 2 || !daily.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date))) return daily;
  const byDate = new Map(daily.map((d) => [d.date, d.spend]));
  const times = daily.map((d) => Date.parse(`${d.date}T00:00:00Z`));
  const last = Math.max(...times);
  const out: DayPoint[] = [];
  for (let t = Math.min(...times); t <= last; t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push({ date, spend: byDate.get(date) ?? 0 });
  }
  return out;
}
