// S1 之外的數值驗證：訂閱月費（S2a）、設定表允許清單（S2b）、預算門檻（S5）。
// 執行：node --test "tests/subs-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { parseNumberInput, checkSetting, SETTING_KEYS, thresholdError } from "../lib/subs-validate.ts";

test("S2a：留空與非數字不可以變成 0", () => {
  for (const v of ["", "   ", undefined, null, false, true, [], {}, "abc", "1,200", "0x10", NaN, Infinity]) {
    assert.equal(parseNumberInput(v), null, `應拒絕：${String(v)}`);
  }
});

test("S2a：正常數字照收", () => {
  assert.equal(parseNumberInput("0"), 0);
  assert.equal(parseNumberInput(" 19.99 "), 19.99);
  assert.equal(parseNumberInput(100), 100);
  assert.equal(parseNumberInput(".5"), 0.5);
});

test("S2b：清單外的 key 一律拒絕", () => {
  for (const key of ["board_tracked", "anything", "__proto__", "toString", ""]) {
    assert.equal(checkSetting(key, "1").ok, false, key);
  }
  assert.deepEqual([...SETTING_KEYS].sort(), ["fx_markup_pct", "fx_usd_twd", "spike_min_usd", "spike_multiplier"]);
});

test("S2b：匯率大於 0、手續費 0 到 100", () => {
  assert.deepEqual(checkSetting("fx_usd_twd", " 32.5 "), { ok: true, value: "32.5" });
  for (const v of ["", "0", "-1", "abc", "1001"]) assert.equal(checkSetting("fx_usd_twd", v).ok, false, `匯率 ${v}`);
  assert.deepEqual(checkSetting("fx_markup_pct", "0"), { ok: true, value: "0" });
  assert.deepEqual(checkSetting("fx_markup_pct", 100), { ok: true, value: "100" });
  for (const v of ["", "-0.1", "100.1", "1.5%"]) assert.equal(checkSetting("fx_markup_pct", v).ok, false, `手續費 ${v}`);
});

test("S2b：暴增門檻沿用原本的範圍", () => {
  assert.equal(checkSetting("spike_multiplier", "1").ok, false);
  assert.equal(checkSetting("spike_multiplier", "101").ok, false);
  assert.equal(checkSetting("spike_multiplier", "3").ok, true);
  assert.equal(checkSetting("spike_min_usd", "0").ok, false);
  assert.equal(checkSetting("spike_min_usd", "0.5").ok, true);
});

test("S5：第二次通知必須大於第一次通知", () => {
  assert.equal(thresholdError(80, 95), null);
  assert.match(thresholdError(95, 95), /大於第一次通知/);
  assert.match(thresholdError(96, 95), /95%.*96%|96%.*95%/);
});
