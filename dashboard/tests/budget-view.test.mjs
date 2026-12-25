// 預算頁：什麼時候會超過、門檻的白話說明。
import test from "node:test";
import assert from "node:assert/strict";
import { checkState, forecast, dayText, mailGap, thresholdHint } from "../lib/budget-view.ts";

test("自動檢查的狀態：三小時沒有動靜就算停了，讀不到與沒跑過分開", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const kind = (enabled, raw, failed = false) => checkState(enabled, raw, failed, now).kind;
  assert.equal(kind(true, "2026-12-23T09:00:00Z"), "running");
  assert.equal(kind(true, "2026-12-23T08:59:59Z"), "stopped");
  assert.equal(kind(true, undefined), "never");
  assert.equal(kind(true, "亂寫"), "never");
  assert.equal(kind(true, undefined, true), "unknown");
  assert.equal(kind(false, "2026-12-23T11:00:00Z"), "off");
});

const from = new Date("2026-12-01T00:00:00+08:00");
const to = new Date("2027-01-01T00:00:00+08:00");
const at = (s) => new Date(`${s}+08:00`);

test("照每天平均往後推，跟總覽的整期預估同一套算法", () => {
  // 第 10 天、已花 50，每天 5，整月 155；上限 100 在第 20 天到。
  const r = forecast(50, 100, from, to, at("2026-12-10T12:00:00"));
  assert.equal(r.kind, "hit");
  assert.equal(r.day, "2026-12-20");
  assert.equal(r.monthTotal, 155);
});

test("不會超過、已超過、沒有花費", () => {
  const now = at("2026-12-10T12:00:00");
  assert.deepEqual(forecast(10, 100, from, to, now), { kind: "safe", monthTotal: 31 });
  assert.equal(forecast(100, 100, from, to, now).kind, "over");
  assert.equal(forecast(0, 100, from, to, now).kind, "none");
});

test("預測日不會早於今天，也不會跑到下個月", () => {
  // 最後一天還沒到上限，這個月就不會超過。
  assert.equal(forecast(99.9, 100, from, to, at("2026-12-31T23:00:00")).kind, "safe");
  assert.equal(forecast(97, 100, from, to, at("2026-12-30T23:00:00")).day, "2026-12-31");
  const first = forecast(99, 100, from, to, at("2026-12-01T01:00:00"));
  assert.equal(first.day, "2026-12-02");
});

test("日期與門檻寫成白話", () => {
  assert.equal(dayText("2026-12-05"), "12 月 5 日");
  assert.equal(thresholdHint(80, 50, 80), "填 80 的意思是：這個月花到上限的 80%，也就是 US$40.00，就通知。");
  assert.equal(thresholdHint(80, 50, 80, 32), "填 80 的意思是：這個月花到上限的 80%，也就是約 NT$1,280，就通知。");
  assert.equal(thresholdHint(null, null, 95), "填 95 的意思是：這個月花到上限的 95% 就通知。");
});

test("不會寄信的原因：沒有定時檢查先說，兩樣都有才不提醒", () => {
  assert.equal(mailGap(true, true), null);
  assert.match(mailGap(true, false).title, /還沒設定寄信/);
  assert.match(mailGap(false, true).title, /還沒啟用自動檢查，超過預算不會寄信/);
  assert.doesNotMatch(mailGap(false, true).body, /寄信功能/);
  assert.match(mailGap(false, false).body, /定時檢查的通行碼.*寄信功能/);
});
