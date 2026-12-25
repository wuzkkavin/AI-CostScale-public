/** 「訂閱」頁的畫面計算與欄位檢查。純函式，伺服器與瀏覽器都能用，方便測試。 */
import { changedFields } from "@/lib/changed-fields";
import { sumShown } from "@/lib/money-sum";
import { parseNumber } from "@/lib/ui-form";

export type SubView = {
  id: number;
  service: string;
  plan: string | null;
  /** 該週期的未稅定價：月繳是月費、年繳是年費。實付要再加稅。 */
  fee: string | number;
  tax_pct: string | number;
  currency: string;
  billing_cycle: "monthly" | "yearly";
  billing_day: number;
  billing_month: number | null;
  status: string;
  note: string | null;
  review_at: string | null;
  /** 帳單上有沒有另一行國外交易服務費。null 是「還沒確認」，不是「沒有」。 */
  overseas: boolean | null;
};

/** 已發生的扣款，每一欄都是扣款當下的快照。 */
export type ChargeView = {
  id: number;
  sub_id: number;
  service: string;
  charged_on: string;
  fee: string | number;
  currency: string;
  fx_rate: string | number;
  fx_source: string;
  markup_pct: string | number;
  amount_twd: string | number;
  actual_twd: string | number | null;
  source: string;
  note: string | null;
  tax_pct: string | number;
  /** 扣款當下的方案。不可以改抓訂閱現在的方案，升級後舊扣款會顯示成新方案。 */
  plan: string | null;
};

/** 換算用的匯率。null 代表讀不到，不可以拿備用值頂替。 */
export type FxView = {
  /** 已含手續費。 */
  rate: number;
  /** 未加手續費的牌告匯率，跟扣款當天的匯率比較時用。 */
  base: number;
  markupPct: number;
  day: string | null;
  stale: boolean;
} | null;

/** 未稅定價換成原幣實付。與 lib/db/subscriptions.ts 的 payableFee 同一條算式。 */
export function payable(fee: number, taxPct: number): number {
  return fee * (1 + (taxPct || 0) / 100);
}

export function needsFx(s: { currency: string; overseas: boolean | null }): boolean {
  return s.currency !== "TWD" || s.overseas === true;
}

/**
 * 每月等值的台幣。與 lib/db/subscriptions.ts 的 monthlyTwdOf 同一條算式。
 * 外幣的匯率已經含手續費；台幣計價只有確認過有國外交易服務費才加。
 * 要用到匯率或手續費率、但讀不到時回 null。
 */
export function monthlyTwd(
  s: Pick<SubView, "fee" | "tax_pct" | "currency" | "billing_cycle" | "overseas">,
  fx: FxView
): number | null {
  const due = payable(Number(s.fee) || 0, Number(s.tax_pct) || 0);
  const perMonth = s.billing_cycle === "yearly" ? due / 12 : due;
  if (!needsFx(s)) return perMonth;
  if (!fx) return null;
  return s.currency !== "TWD" ? perMonth * fx.rate : perMonth * (1 + fx.markupPct / 100);
}

/** 扣款歷史上方的統計。 */
export function chargeStats(charges: ChargeView[], fx: FxView) {
  const total = sumShown(charges.map((c) => Number(c.amount_twd)));
  // 只把匯率換成今天的，差額才只反映匯率：手續費率沿用扣款當時的，台幣扣款沒有換匯，金額不變。
  const atToday = sumShown(
    charges.map((c) => {
      if (c.currency === "TWD") return Number(c.amount_twd);
      return fx ? payable(Number(c.fee), Number(c.tax_pct) || 0) * fx.base * (1 + Number(c.markup_pct) / 100) : null;
    })
  );
  // 台幣扣款沒有換匯，放進來會把平均拉低。
  const checked = charges.filter((c) => c.currency !== "TWD" && c.actual_twd != null && Number(c.fx_rate) > 0);
  const impliedPct =
    checked.length === 0
      ? null
      : (checked.reduce((sum, c) => {
          const base = payable(Number(c.fee), Number(c.tax_pct) || 0) * Number(c.fx_rate);
          return sum + (Number(c.actual_twd) / base - 1);
        }, 0) /
          checked.length) *
        100;
  return {
    total,
    atToday,
    drift: atToday === null ? null : atToday - total,
    impliedPct,
    checkedCount: checked.length,
    assumedPct: charges.length > 0 ? Number(charges[0].markup_pct) : null,
  };
}

/** YYYY-MM-DD 相差幾天。 */
export function dayDiff(day: string, today: string): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

const inDays = (n: number) => (n === 0 ? "今天" : `${n} 天後`);

/** 下次扣款日。今天就是扣款日時回今天，不跳到下一期。today 是台北的日期。 */
export function nextBilling(
  s: Pick<SubView, "billing_cycle" | "billing_day" | "billing_month">,
  today: string
): string {
  const [y, m] = today.split("-").map(Number);
  const at = (year: number, month: number) =>
    new Date(Date.UTC(year, month - 1, s.billing_day)).toISOString().slice(0, 10);
  const yearly = s.billing_cycle === "yearly";
  let next = at(y, yearly ? (s.billing_month ?? 1) : m);
  if (next < today) next = yearly ? at(y + 1, s.billing_month ?? 1) : at(y, m + 1);
  return `${Number(next.slice(5, 7))}/${Number(next.slice(8, 10))}（${inDays(dayDiff(next, today))}）`;
}

export function reviewText(day: string, today: string): { text: string; urgent: boolean } {
  const d = dayDiff(day, today);
  const when = d < 0 ? `已過 ${-d} 天，還沒處理` : d === 0 ? "就是今天" : inDays(d);
  return { text: `複查日 ${day}（${when}）`, urgent: d <= 14 };
}

/** 幣別的寫法：US$、NT$，其他幣別直接寫代號。 */
export function moneySign(currency: string): string {
  return currency === "USD" ? "US$" : currency === "TWD" ? "NT$" : `${currency} `;
}

/** 新增時預設的幣別：現有的都是同一種就用那一種，否則留空讓人自己選，選錯幣別金額會差三十倍。 */
export function defaultCurrency(subs: { currency: string }[]): string {
  const kinds = new Set(subs.map((s) => s.currency));
  return kinds.size === 1 ? [...kinds][0] : "";
}

/** 表單上正在填的內容，全部是字串。 */
export type SubDraft = {
  service: string;
  plan: string;
  cycle: "monthly" | "yearly";
  currency: string;
  fee: string;
  tax: string;
  /** "true"、"false"、""（還沒確認）。 */
  overseas: string;
  month: string;
  day: string;
  review: string;
  note: string;
};

export function draftOf(s: SubView | null, currency: string): SubDraft {
  return {
    service: s?.service ?? "",
    plan: s?.plan ?? "",
    cycle: s?.billing_cycle ?? "monthly",
    currency: s?.currency ?? currency,
    fee: s ? String(Number(s.fee)) : "",
    tax: s && Number(s.tax_pct) > 0 ? String(Number(s.tax_pct)) : "",
    overseas: s ? (s.overseas === null ? "" : String(s.overseas)) : "",
    month: s?.billing_month ? String(s.billing_month) : "",
    day: s ? String(s.billing_day) : "",
    review: s?.review_at ?? "",
    note: s?.note ?? "",
  };
}

const numberIn = (raw: string, min: number, max: number) => {
  const n = parseNumber(raw);
  return n !== null && n >= min && n <= max ? n : null;
};

/** 檢查整張表單。errors 是空物件就可以送出，body 是要送給伺服器的內容。 */
export function checkDraft(d: SubDraft): { errors: Partial<Record<keyof SubDraft, string>>; body: Record<string, unknown> } {
  const errors: Partial<Record<keyof SubDraft, string>> = {};
  const feeName = d.cycle === "yearly" ? "年費" : "月費";
  const fee = numberIn(d.fee, 0, Number.MAX_SAFE_INTEGER);
  const tax = d.tax.trim() === "" ? 0 : numberIn(d.tax, 0, 99.999);
  if (!d.service.trim()) errors.service = "請填服務名稱。";
  if (!d.currency) errors.currency = "請選帳單上的幣別。";
  if (fee === null) errors.fee = `請填${feeName}，0 以上的數字。`;
  if (tax === null) errors.tax = "稅率要填 0 到 99 的數字，沒有另外加稅就留空。";
  if (d.cycle === "yearly" && !d.month) errors.month = "請選扣款月份。";
  if (!d.day) errors.day = "請選扣款日。";
  return {
    errors,
    body: {
      service: d.service.trim(),
      plan: d.plan.trim(),
      billingCycle: d.cycle,
      currency: d.currency,
      fee,
      taxPct: tax,
      overseas: d.overseas === "" ? null : d.overseas === "true",
      ...(d.cycle === "yearly" ? { billingMonth: Number(d.month) } : {}),
      billingDay: Number(d.day),
      reviewAt: d.review,
      note: d.note.trim(),
    },
  };
}

/** 編輯時要送的內容：只有改過的欄位。空物件代表什麼都沒改。 */
export function editBody(before: SubDraft, after: SubDraft): Record<string, unknown> {
  const next = checkDraft(after).body;
  const out = changedFields(checkDraft(before).body, next);
  // 這兩組要一起送：只送「年繳」時伺服器會把月份設成 1；換了幣別，國外交易服務費的答案也跟著換。
  if ("billingCycle" in out && "billingMonth" in next) out.billingMonth = next.billingMonth;
  if ("currency" in out) out.overseas = next.overseas;
  return out;
}
