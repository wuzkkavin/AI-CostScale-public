/** 台灣沒有日光節約，固定 +8。 */
const TPE_MS = 8 * 3_600_000;

/**
 * 自訂日期面板的預設值：台北的本月 1 日到今天。
 * 不能直接用 toISOString()，那是 UTC 日期，台北早上 8 點前會少一天。
 */
export function defaultCustomRange(now: Date): { from: string; to: string } {
  const to = new Date(now.getTime() + TPE_MS).toISOString().slice(0, 10);
  return { from: `${to.slice(0, 8)}01`, to };
}
