// 訂閱頁的換算、下次扣款日、表單檢查。
import test from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const v = await import("../lib/subs-view.ts");

const fx = { rate: 32.48, base: 32, markupPct: 1.5, day: "2026-12-22", stale: false };
const sub = {
  id: 1, service: "甲", plan: null, fee: "100", tax_pct: "5.000", currency: "USD", billing_cycle: "monthly",
  billing_day: 5, billing_month: null, status: "active", note: null, review_at: null, overseas: true,
};

test("每月台幣：外幣含稅與手續費、年繳折月、台幣只有確認過才加服務費", () => {
  assert.equal(Math.round(v.monthlyTwd(sub, fx)), 3410);
  assert.equal(Math.round(v.monthlyTwd({ ...sub, billing_cycle: "yearly" }, fx)), 284);
  const twd = { ...sub, fee: "690", tax_pct: "0", currency: "TWD" };
  assert.equal(Math.round(v.monthlyTwd(twd, fx)), 700);
  assert.equal(v.monthlyTwd({ ...twd, overseas: null }, fx), 690);
  assert.equal(v.monthlyTwd({ ...twd, overseas: false }, fx), 690);
});

test("匯率讀不到：要換算的回 null，總數也不給；純台幣照算", () => {
  assert.equal(v.monthlyTwd(sub, null), null);
  assert.equal(v.monthlyTwd({ ...sub, currency: "TWD", overseas: true }, null), null);
  assert.equal(v.monthlyTwd({ ...sub, currency: "TWD", overseas: null, tax_pct: 0 }, null), 100);
});

test("下次扣款日：當天算今天、跨月、跨年", () => {
  const m = { billing_cycle: "monthly", billing_day: 5, billing_month: null };
  assert.equal(v.nextBilling(m, "2026-12-05"), "12/5（今天）");
  assert.equal(v.nextBilling(m, "2026-12-23"), "1/5（13 天後）");
  const y = { billing_cycle: "yearly", billing_day: 1, billing_month: 3 };
  assert.equal(v.nextBilling(y, "2026-02-27"), "3/1（2 天後）");
  assert.equal(v.nextBilling(y, "2026-03-02"), "3/1（364 天後）");
});

test("複查日 14 天內與逾期要醒目", () => {
  assert.deepEqual(v.reviewText("2026-12-20", "2026-12-23"), { text: "複查日 2026-12-20（已過 3 天，還沒處理）", urgent: true });
  assert.equal(v.reviewText("2027-03-01", "2026-12-23").urgent, false);
});

test("扣款統計：合計用當時的金額，反推手續費只看已對帳的外幣", () => {
  const usd = { fee: "100", tax_pct: "5", currency: "USD", fx_rate: "30", markup_pct: "1.5", amount_twd: "3197.25", actual_twd: null };
  const twd = { fee: "690", tax_pct: "0", currency: "TWD", fx_rate: "1", markup_pct: "0", amount_twd: "690", actual_twd: "700" };
  const a = v.chargeStats([usd, twd], fx);
  assert.equal(a.total, 3197 + 690);
  assert.equal(a.atToday, Math.round(105 * 32 * 1.015) + 690);
  assert.equal(a.impliedPct, null);
  assert.equal(v.chargeStats([usd], null).atToday, null);
  const b = v.chargeStats([{ ...usd, actual_twd: String(105 * 30 * 1.02) }], fx);
  assert.ok(Math.abs(b.impliedPct - 2) < 1e-9);
});

test("新增時的預設幣別：只有一種就沿用，沒有或混用就留空", () => {
  assert.equal(v.defaultCurrency([{ currency: "TWD" }, { currency: "TWD" }]), "TWD");
  assert.equal(v.defaultCurrency([{ currency: "TWD" }, { currency: "USD" }]), "");
  assert.equal(v.defaultCurrency([]), "");
});

test("表單：空白逐欄指出，不會變成 0 元", () => {
  const { errors } = v.checkDraft(v.draftOf(null, ""));
  assert.deepEqual(Object.keys(errors).sort(), ["currency", "day", "fee", "service"]);
  assert.ok(v.checkDraft({ ...v.draftOf(null, "TWD"), cycle: "yearly" }).errors.month);
  assert.ok(v.checkDraft({ ...v.draftOf(sub, ""), fee: "-1" }).errors.fee);
  assert.ok(v.checkDraft({ ...v.draftOf(sub, ""), tax: "abc" }).errors.tax);
});

test("表單：編輯沒改任何欄位時，送出的內容與原本相同", () => {
  const { errors, body } = v.checkDraft(v.draftOf({ ...sub, plan: "20x", overseas: null }, ""));
  assert.deepEqual(errors, {});
  assert.deepEqual(body, {
    service: "甲", plan: "20x", billingCycle: "monthly", currency: "USD", fee: 100, taxPct: 5,
    overseas: null, billingDay: 5, reviewAt: "", note: "",
  });
  assert.equal(v.checkDraft({ ...v.draftOf(sub, ""), fee: "1,200" }).body.fee, 1200);
});

test("扣款合計等於各筆顯示的整數相加；匯率沒變時，換成今天的匯率不會有差額", () => {
  const usd = { fee: "100", tax_pct: "5", currency: "USD", fx_rate: "32", markup_pct: "1.5", amount_twd: "3410.40", actual_twd: null };
  const twd = { fee: "690", tax_pct: "0", currency: "TWD", fx_rate: "1", markup_pct: "1.5", amount_twd: "700.35", actual_twd: null };
  const s = v.chargeStats([usd, twd], fx);
  assert.equal(s.total, 4110);
  assert.equal(s.atToday, 4110);
  assert.equal(s.drift, 0);
});

test("編輯只送改過的欄位", () => {
  const before = v.draftOf({ ...sub, plan: "20x", overseas: true, note: "舊" }, "");
  assert.deepEqual(v.editBody(before, before), {});
  assert.deepEqual(v.editBody(before, { ...before, fee: "100.0" }), {});
  assert.deepEqual(v.editBody(before, { ...before, fee: "120" }), { fee: 120 });
  assert.deepEqual(v.editBody(before, { ...before, note: "" }), { note: "" });
});

test("改成年繳要連月份一起送，改幣別要連國外交易服務費一起送", () => {
  const before = v.draftOf({ ...sub, overseas: true }, "");
  assert.deepEqual(v.editBody(before, { ...before, cycle: "yearly", month: "6" }), { billingCycle: "yearly", billingMonth: 6 });
  assert.deepEqual(v.editBody(before, { ...before, currency: "TWD" }), { currency: "TWD", overseas: true });
  const yearly = v.draftOf({ ...sub, billing_cycle: "yearly", billing_month: 6 }, "");
  assert.deepEqual(v.editBody(yearly, { ...yearly, month: "9" }), { billingMonth: 9 });
  assert.deepEqual(v.editBody(yearly, { ...yearly, cycle: "monthly" }), { billingCycle: "monthly" });
});
