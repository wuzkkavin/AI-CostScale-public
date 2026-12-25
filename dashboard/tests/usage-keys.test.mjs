// 單一軟體花費要含換掉的舊金鑰。執行：node --test "tests/usage-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { spendOfApp } from "../lib/usage-keys.ts";

const spend = new Map([["new", 1], ["old1", 2], ["old2", 4], ["other", 100]]);

test("現行金鑰加舊金鑰", () => {
  assert.equal(spendOfApp(spend, { vkey_id: "new", retired_vkey_ids: ["old1", "old2"] }), 7);
});

test("重複的金鑰只算一次", () => {
  assert.equal(spendOfApp(spend, { vkey_id: "new", retired_vkey_ids: ["new", "old1"] }), 3);
});

test("沒有現行金鑰時仍算舊金鑰；找不到軟體是 0", () => {
  assert.equal(spendOfApp(spend, { vkey_id: null, retired_vkey_ids: ["old2"] }), 4);
  assert.equal(spendOfApp(spend, undefined), 0);
});
