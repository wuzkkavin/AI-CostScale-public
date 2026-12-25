/**
 * 金額欄位：台幣或美金輸入都可以，送出的一律是美金。純函式，方便測試。
 * 台幣顯示成整數，換回美金會差幾分錢，所以沒改過數字時保留原本的美金（exact）。
 */
import { otherAmount } from "@/lib/apps-view";
import { parseNumber } from "@/lib/ui-form";

export type Currency = "twd" | "usd";
export type MoneyDraft = {
  cur: Currency;
  input: string;
  /** 這串數字代表的美金。使用者一打字就清成 null，改由 input 換算。 */
  exact: number | null;
};

const show = (usd: number, cur: Currency, rate: number | null) =>
  cur === "twd" && rate ? String(Math.round(usd * rate)) : String(usd);

/** 匯率讀不到時只能用美金填。 */
export function startMoney(usd: number | null, rate: number | null): MoneyDraft {
  const cur: Currency = rate ? "twd" : "usd";
  return { cur, input: usd == null ? "" : show(usd, cur, rate), exact: usd };
}

/** 現在代表多少美金，取到分。空白、不是數字、不大於 0，或換算後不到 1 分錢，都回 null。 */
export function moneyUsd(d: MoneyDraft, rate: number | null): number | null {
  if (d.exact != null) return d.exact;
  const typed = parseNumber(d.input);
  const usd = d.cur === "twd" ? otherAmount(typed, "twd", rate) : typed;
  if (usd == null || !(usd > 0)) return null;
  const cents = Math.round(usd * 100) / 100;
  return cents > 0 ? cents : null;
}

export function switchMoney(d: MoneyDraft, cur: Currency, rate: number | null): MoneyDraft {
  if (cur === d.cur || !rate) return d;
  const usd = moneyUsd(d, rate);
  return { cur, input: usd == null ? d.input : show(usd, cur, rate), exact: usd };
}
