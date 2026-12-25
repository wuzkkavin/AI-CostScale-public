// S1：預算表單送出的軟體與範圍，必須和畫面上看到的一致。
import test from "node:test";
import assert from "node:assert/strict";
import { pickBudgetAppId, effectiveScope, addBlockedReason } from "../lib/subs-budget.ts";

const apps = [{ id: 1, name: "甲" }, { id: 2, name: "乙" }];

test("第一個軟體已設過預算時，送出的是下拉實際顯示的那一個", () => {
  assert.equal(pickBudgetAppId("1", [apps[1]]), "2");
  assert.equal(pickBudgetAppId("", [apps[1]]), "2");
});

test("使用者選過而且還在選項裡，就保留", () => {
  assert.equal(pickBudgetAppId("2", apps), "2");
});

test("沒有可選的軟體時回空字串", () => {
  assert.equal(pickBudgetAppId("1", []), "");
});

test("已有全域預算時預設改成單一軟體", () => {
  assert.equal(effectiveScope(null, true, 2), "app");
  assert.equal(effectiveScope("global", true, 2), "app");
  assert.equal(addBlockedReason(true, 2, true), null);
});

test("沒有全域預算時預設全域；手動選單一軟體要保留", () => {
  assert.equal(effectiveScope(null, false, 2), "global");
  assert.equal(effectiveScope("app", false, 2), "app");
  assert.equal(addBlockedReason(false, 0, true), null);
  assert.equal(effectiveScope("app", false, 0), "global");
});

test("都設完或讀不到軟體時，說明為什麼不能新增", () => {
  assert.match(addBlockedReason(true, 0, true), /都已經有預算/);
  assert.match(addBlockedReason(true, 0, false), /讀不到軟體清單/);
});
