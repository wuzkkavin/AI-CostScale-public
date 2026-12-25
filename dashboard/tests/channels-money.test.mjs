import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount } from "../lib/channels-money.ts";

test("空字串、空白、非數字、負數一律不是金額", () => {
  for (const v of ["", "   ", "NT$", "abc", "-1", -5, null, undefined, [], true, "1e3", "0x10", "Infinity"]) {
    assert.equal(parseAmount(v), null, `輸入 ${JSON.stringify(v)}`);
  }
});

test("控制台複製來的寫法與 0 可以收", () => {
  assert.equal(parseAmount("1,739.16"), 1739.16);
  assert.equal(parseAmount("NT$ 1,739.16"), 1739.16);
  assert.equal(parseAmount("0"), 0);
  assert.equal(parseAmount(12.345), 12.35);
});
