import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTags, hasChanges, closeDecision } from "../lib/board-edit.ts";

test("B1 半形逗號、全形逗號、頓號都切得開", () => {
  for (const raw of ["甲, 乙", "甲，乙", "甲、乙", " 甲 ,, 乙 ,"]) {
    assert.deepEqual(parseTags(raw), ["甲", "乙"], raw);
  }
});

test("B1 重複的標籤只留一個，空字串得到空陣列", () => {
  assert.deepEqual(parseTags("甲,甲，乙"), ["甲", "乙"]);
  assert.deepEqual(parseTags(""), []);
});

test("B2 內容沒改視為沒有變動，改了任一欄就算有", () => {
  const a = { name: "x", links: [{ label: "", url: "u" }] };
  assert.equal(hasChanges(a, { name: "x", links: [{ label: "", url: "u" }] }), false);
  assert.equal(hasChanges(a, { name: "x", links: [{ label: "", url: "v" }] }), true);
});

test("B2 有改動時：點背景不關，按 Esc 或關閉鈕先確認", () => {
  assert.equal(closeDecision(true, "backdrop"), "stay");
  assert.equal(closeDecision(true, "button"), "confirm");
  assert.equal(closeDecision(false, "backdrop"), "close");
  assert.equal(closeDecision(false, "button"), "close");
});
