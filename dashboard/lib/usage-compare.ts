/**
 * 「較上一期」要比哪兩段時間。
 *
 * 本期還沒過完時，只能拿「已經過的那一段」去比上一期的同一段——
 * 拿本月 1 號到今天去比上個月整月，月初必定顯示大幅下降。
 *
 * 不匯入任何別的模組，讓 node:test 能直接載入。
 */

const DAY_MS = 86_400_000;
/** 台北與 UTC 的時差。台灣沒有日光節約，固定 +8。 */
const TPE_MS = 8 * 3_600_000;

export type CompareRanges = {
  /** 本期實際拿來比的區間 [from, to) */
  current: { from: Date; to: Date };
  /** 上一期對應的區間 [from, to) */
  previous: { from: Date; to: Date };
  /** 本期還沒過完 */
  partial: boolean;
  /** false＝本期還沒開始，沒有東西可比，畫面不該再接百分比與金額 */
  comparable: boolean;
  /** 畫面上的說明文字：比的是哪一段 */
  label: string;
};

/** 台北的 MM/DD */
function monthDay(ms: number): string {
  return new Date(ms + TPE_MS).toISOString().slice(5, 10).replace("-", "/");
}

/** 台北某年某月 1 日 00:00 的時間戳；month 超出 0..11 會自動跨年。 */
function monthStart(year: number, month: number): number {
  return Date.UTC(year, month, 1) - TPE_MS;
}

export function compareRanges(from: Date, to: Date, now: Date): CompareRanges {
  const start = from.getTime();
  const end = to.getTime();
  const tp = new Date(start + TPE_MS);
  const year = tp.getUTCFullYear();
  const month = tp.getUTCMonth();
  // 整個日曆月要對上一個日曆月；直接往前推同樣毫秒數，31 天的月會多吃一天。
  const isMonth = start === monthStart(year, month) && end === monthStart(year, month + 1);
  const prevStart = isMonth ? monthStart(year, month - 1) : start - (end - start);

  const partial = end > now.getTime();
  const currentEnd = partial ? Math.max(start, now.getTime()) : end;
  const elapsed = currentEnd - start;
  // 上一期的月份比較短時（3 月 30 日對 2 月），最多比到上一期結束，不吃到本期。
  const capped = partial && prevStart + elapsed > start;
  const prevEnd = partial && !capped ? prevStart + elapsed : start;

  const days = Math.ceil(elapsed / DAY_MS);
  const span = `${monthDay(prevStart)} 至 ${monthDay(prevEnd - 1)}`;
  let label: string;
  if (elapsed <= 0) label = "這段期間還沒開始，無從比較";
  else if (isMonth && capped) label = `與上月整月（${span}）相比`;
  else if (isMonth && partial) label = `與上月同期（前 ${days} 天，${span}）相比`;
  else if (isMonth) label = `與前一個月整月（${span}）相比`;
  else if (partial) label = `與前一段期間的前 ${days} 天（${span}）相比`;
  else label = `與前面同樣 ${days} 天（${span}）相比`;

  return {
    current: { from, to: new Date(currentEnd) },
    previous: { from: new Date(prevStart), to: new Date(elapsed <= 0 ? prevStart : prevEnd) },
    partial,
    comparable: elapsed > 0,
    label,
  };
}
