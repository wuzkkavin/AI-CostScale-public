/** 「預算告警」頁的畫面計算。純函式，方便測試。 */

const DAY_MS = 86_400_000;
const TPE_MS = 8 * 3_600_000;

export type Forecast =
  /** 已經超過，不必預測。 */
  | { kind: "over" }
  /** 這個月還沒有花費，沒有速度可以推。 */
  | { kind: "none" }
  /** 照目前速度，這個月不會超過。 */
  | { kind: "safe"; monthTotal: number }
  /** 照目前速度，哪一天會超過（台北日期 YYYY-MM-DD）。 */
  | { kind: "hit"; day: string; monthTotal: number };

/**
 * 什麼時候會超過。用總覽「整期預估」同一套算法（lib/db/usage.ts 的 getSpendTrend）：
 * 已發生的花費 ÷ 已過天數（今天算一天）＝每天平均，再往後推。
 */
export function forecast(spend: number, limit: number, from: Date, to: Date, now: Date): Forecast {
  if (spend >= limit) return { kind: "over" };
  if (spend <= 0) return { kind: "none" };
  const daysTotal = Math.max(1, Math.round((to.getTime() - from.getTime()) / DAY_MS));
  const daysElapsed = Math.max(1, Math.ceil((now.getTime() - from.getTime()) / DAY_MS));
  const perDay = spend / daysElapsed;
  const monthTotal = perDay * daysTotal;
  if (monthTotal < limit) return { kind: "safe", monthTotal };
  // 第幾天累計會到上限；除不盡時的浮點誤差先去掉，才不會多算一天。
  const nth = Math.min(daysTotal, Math.ceil(limit / perDay - 1e-9));
  const day = new Date(from.getTime() + (nth - 1) * DAY_MS + TPE_MS).toISOString().slice(0, 10);
  return { kind: "hit", day, monthTotal };
}

/** 「12 月 25 日」。 */
export function dayText(day: string): string {
  return `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;
}

/** 門檻欄位旁的白話：填 80 的意思是花到多少就通知。上限還沒填時只講百分比。給匯率就寫台幣。 */
export function thresholdHint(raw: number | null, limit: number | null, fallback: number, twdRate: number | null = null): string {
  const pct = raw !== null && Number.isInteger(raw) && raw >= 1 && raw <= 100 ? raw : fallback;
  const amount =
    limit !== null && limit > 0
      ? `，也就是${
          twdRate
            ? `約 NT$${Math.round((limit * pct * twdRate) / 100).toLocaleString("en-US")}`
            : ` US$${((limit * pct) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        }，`
      : "";
  return `填 ${pct} 的意思是：這個月花到上限的 ${pct}%${amount || " "}就通知。`;
}

export type BudgetLevelView = "ok" | "warn" | "critical" | "over";

export const LEVEL_TEXT: Record<BudgetLevelView, string> = {
  ok: "正常",
  warn: "接近上限",
  critical: "快用完",
  over: "已超過",
};

export const LEVEL_CLASS: Record<BudgetLevelView, string> = {
  ok: "k-free",
  warn: "k-warn",
  critical: "k-crit",
  over: "k-over",
};

/** 沒取名字時用範圍當名稱，要和待處理事項、提醒信的叫法一樣。 */
export function budgetName(b: { scope: string; app_name: string | null; label: string | null }): string {
  if (b.label) return b.label;
  return b.scope === "global" ? "全部軟體合計" : (b.app_name ?? "（軟體已刪除）");
}

/** settings 裡記「定時檢查最後一次執行時間」的鍵。 */
export const CHECKED_AT_KEY = "budget_checked_at";
/** 每小時一次，漏一次可以是主機剛好在重開；超過三小時就是停了。 */
const CHECK_STALE_MS = 3 * 3_600_000;

/**
 * 主機的定時檢查有沒有在跑。off＝通行碼沒填；unknown＝讀不到；
 * never＝從來沒跑過（剛更新到這一版時，要等下一個整點）；stopped＝停了。
 */
export type CheckState =
  | { kind: "off" }
  | { kind: "unknown" }
  | { kind: "never" }
  | { kind: "running"; at: string }
  | { kind: "stopped"; at: string };

export function checkState(enabled: boolean, raw: string | undefined, failed: boolean, now: Date): CheckState {
  if (!enabled) return { kind: "off" };
  if (failed) return { kind: "unknown" };
  const t = Date.parse(raw ?? "");
  if (Number.isNaN(t)) return { kind: "never" };
  return { kind: now.getTime() - t > CHECK_STALE_MS ? "stopped" : "running", at: new Date(t).toISOString() };
}

/**
 * 到了門檻卻不會寄信的原因；會寄就回 null。
 * 沒有定時檢查時連通知紀錄都不會寫，影響比沒設定寄信大，所以先說這個。
 */
export function mailGap(autoCheck: boolean, mailReady: boolean): { title: string; body: string } | null {
  if (!autoCheck) {
    return {
      title: "還沒啟用自動檢查，超過預算不會寄信",
      body: `到了門檻只會出現在頁面上方的待處理事項，不會寄信，也不會留下通知紀錄。要啟用，請設定「定時檢查的通行碼」${mailReady ? "" : "和「寄信功能」"}`,
    };
  }
  if (!mailReady) {
    return {
      title: "還沒設定寄信，超過預算不會寄信",
      body: "到了門檻會出現在頁面上方的待處理事項，也會留下通知紀錄。要收信，請設定「寄信功能」和「提醒信的收件人」",
    };
  }
  return null;
}
