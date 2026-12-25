// API 共用的輸入檢查。執行：node --test "tests/api-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { readJsonObject, parseId, parseIntInRange, parseDay, requiredText, BAD_JSON, NOT_OBJECT } from "../lib/api-input.ts";

const req = (text) => new Request("http://x/", { method: "POST", body: text });

test("readJsonObject：只收 JSON 物件", async () => {
  assert.deepEqual(await readJsonObject(req('{"a":1}')), { ok: true, body: { a: 1 } });
  for (const bad of ["", "{", "abc"]) assert.deepEqual(await readJsonObject(req(bad)), { ok: false, error: BAD_JSON });
  for (const bad of ["null", "1", '"a"', "[]", "true"]) {
    assert.deepEqual(await readJsonObject(req(bad)), { ok: false, error: NOT_OBJECT }, bad);
  }
  assert.deepEqual(await readJsonObject(req("{"), "自訂訊息"), { ok: false, error: "自訂訊息" });
});

test("parseId：只收正整數", () => {
  assert.equal(parseId(3), 3);
  assert.equal(parseId("42"), 42);
  assert.equal(parseId(" 7 "), 7);
  for (const v of [0, -1, 1.5, "0", "-1", "1.5", "1e2", "0x10", "", " ", null, undefined, true, [], [3], {}, NaN, Infinity, "9007199254740993"]) {
    assert.equal(parseId(v), null, `應拒絕：${String(v)}`);
  }
});

test("parseIntInRange：上下限含端點", () => {
  assert.equal(parseIntInRange(1, 1, 28), 1);
  assert.equal(parseIntInRange("28", 1, 28), 28);
  for (const v of [0, 29, "29", "", null, true]) assert.equal(parseIntInRange(v, 1, 28), null, String(v));
});

test("parseDay：格式要對，而且是真的有那一天", () => {
  assert.equal(parseDay("2026-12-23"), "2026-12-23");
  assert.equal(parseDay("2028-02-29"), "2028-02-29");
  for (const v of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-1-1", " 2026-01-01", "2026-01-01T00:00", "", null, 20260101]) {
    assert.equal(parseDay(v), null, `應拒絕：${String(v)}`);
  }
});

test("requiredText：去掉前後空白後不可為空，只收文字", () => {
  assert.equal(requiredText("  名稱 "), "名稱");
  for (const v of ["", "   ", null, undefined, 1, true, [], {}]) assert.equal(requiredText(v), null, String(v));
});
