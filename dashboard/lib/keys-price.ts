/** 模型單價的顯示。不匯入任何東西，伺服器與瀏覽器都能用。 */

/** 每 token 換算成每百萬 token 時會出現 0.09999999999999999 這種尾數，先收掉。輸入框帶入值用這個。 */
export function tidyPrice(n: number): string {
  return String(Number(n.toPrecision(10)));
}

/** 畫面上的單價：1,250.00。比一分錢還細的照實顯示（0.075），不四捨五入。 */
export function showPrice(n: number): string {
  return Number(tidyPrice(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 10 });
}

export type PriceView =
  /** 問不到閘道。 */
  | { kind: "unknown" }
  /** 訂閱，不照 token 計費。 */
  | { kind: "subscription" }
  /** 閘道不知道單價，花費會被記成 0。 */
  | { kind: "zero" }
  | { kind: "ok"; input: string; output: string; custom: boolean };

export function priceView(d: {
  inputPerMTok: number | null;
  effInputPerMTok: number | null;
  effOutputPerMTok: number | null;
  pricing: string;
}): PriceView {
  if (d.effInputPerMTok == null) return { kind: "unknown" };
  const output = d.effOutputPerMTok ?? 0;
  if (d.effInputPerMTok === 0 && output === 0) return { kind: d.pricing === "subscription" ? "subscription" : "zero" };
  return { kind: "ok", input: showPrice(d.effInputPerMTok), output: showPrice(output), custom: d.inputPerMTok != null };
}
