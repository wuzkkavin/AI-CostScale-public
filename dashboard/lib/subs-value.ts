/** 「訂閱划不划算」的計算與判斷。純函式，總覽與大屏共用，兩邊才不會講不同的話。 */
import { sumShown } from "@/lib/money-sum";

export type ValueRow = { provider: string; noDataReason: string | null; apiTwd: number; feeTwd: number };
export type UnknownSub = { name: string; feeTwd: number; reason: string };

/**
 * empty：沒有訂閱可以比。unknown：全部算不出用量，不可以下結論。
 * save／over：全部月費算進來是省下／多付。
 * flip：全部月費算進來是多付，但只看算得出用量的是省下，畫面要兩個數字都寫。
 */
export type SubsVerdict = "empty" | "unknown" | "save" | "over" | "flip";

/** 走 API 要付的減掉月費，用畫面上顯示的整數算。正數是省下，負數是多付。 */
export const savedOf = (s: { apiTwd: number; feeTwd: number }) => Math.round(s.apiTwd) - Math.round(s.feeTwd);

/** 走 API 的金額是月費的幾倍。太小時不寫 0.0，看起來會像沒有用。 */
export function timesText(s: { apiTwd: number; feeTwd: number }): string {
  const times = s.apiTwd / s.feeTwd;
  return times < 0.1 ? "不到月費的 0.1 倍" : `月費的 ${times.toFixed(1)} 倍`;
}

/** 用量從電腦送進來的訂閱，和它在比較表裡的名字。 */
const MEASURED_AS: Record<string, string> = { Claude: "Claude Code", ChatGPT: "Codex" };
export const NO_USAGE_YET = "還沒收到這個訂閱的用量，算不出來";

/**
 * 合計的月費含全部訂閱，連算不出用量的也算，所以省下的金額偏保守。
 * 不可以把算不出用量的月費拿掉：以前這樣做過，省下的金額被高估，也看不出少了一個訂閱。
 *
 * rows 是 getSubscriptionSavings 的結果；active 是 monthlyFees 的結果，
 * 用來補上「登記了、但還沒收到用量」的訂閱。讀取失敗要由呼叫的地方先擋下。
 * 有用量但沒有月費的放在 noFee，不算進合計，才不會把整筆用量當成省下。
 */
export function compareSubscriptions<T extends ValueRow>(rows: T[], active: { service: string; monthlyTwd: number }[]) {
  const seen = new Set(rows.map((r) => r.provider));
  const measured = rows.filter((r) => !r.noDataReason && r.feeTwd > 0);
  const unknown: UnknownSub[] = [
    ...active
      .filter((s) => MEASURED_AS[s.service] && !seen.has(MEASURED_AS[s.service]) && s.monthlyTwd > 0)
      .map((s) => ({ name: s.service, feeTwd: s.monthlyTwd, reason: NO_USAGE_YET })),
    ...rows
      .filter((r) => r.noDataReason)
      .map((r) => ({
        name: r.provider,
        feeTwd: r.feeTwd,
        // 查詢給的通用原因是程式名詞，換成看得懂的；有寫明特定原因的照原文。
        reason: r.noDataReason!.includes("遙測") ? NO_USAGE_YET : r.noDataReason!,
      })),
  ];
  const noFee = rows.filter((r) => !r.noDataReason && r.feeTwd <= 0).map((r) => r.provider);
  const api = sumShown(measured.map((r) => r.apiTwd));
  const unknownFee = sumShown(unknown.map((u) => u.feeTwd));
  const fee = sumShown(measured.map((r) => r.feeTwd)) + unknownFee;
  const saved = api - fee;
  /** 只看算得出用量的訂閱。 */
  const savedMeasured = saved + unknownFee;
  let verdict: SubsVerdict;
  if (measured.length > 0) verdict = saved >= 0 ? "save" : savedMeasured > 0 ? "flip" : "over";
  else verdict = unknown.length + noFee.length > 0 ? "unknown" : "empty";
  return { measured, unknown, noFee, api, fee, unknownFee, saved, savedMeasured, verdict };
}
