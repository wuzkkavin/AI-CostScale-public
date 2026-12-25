import { monthlyTwdOf, type FxRate, type SubscriptionRow } from "@/lib/db";

/**
 * 使用中的訂閱與每月台幣。年繳先折成每月；入稅、換匯、國外交易服務費全在 monthlyTwdOf 裡，不要自己拆開算。
 * 讀不到匯率、又有訂閱要用到匯率時，呼叫的地方要先擋下，不可以顯示這裡的結果。
 */
export function monthlyFees(subscriptions: SubscriptionRow[], fx: FxRate | null) {
  return subscriptions
    .filter((s) => s.status === "active")
    .map((s) => ({
      service: s.service,
      monthlyTwd: monthlyTwdOf({
        fee: Number(s.fee) || 0,
        taxPct: Number(s.tax_pct) || 0,
        cycle: s.billing_cycle,
        currency: s.currency,
        overseas: s.overseas,
        fxWithMarkup: fx?.rate ?? 0,
        markupPct: fx?.markupPct ?? 0,
      }),
    }));
}
