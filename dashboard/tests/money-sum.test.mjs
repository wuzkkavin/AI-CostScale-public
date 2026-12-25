// 畫面上的合計要等於各列顯示值相加。
import { test } from "node:test";
import assert from "node:assert/strict";
import { sumShown } from "../lib/money-sum.ts";

test("合計等於各列顯示的整數相加，不是小數加完才四捨五入", () => {
  const rows = [3410.4, 700.35]; // 畫面上是 3,410 和 700；小數直接加會變成 4,111
  assert.equal(Math.round(rows[0] + rows[1]), 4111);
  assert.equal(sumShown(rows), 4110);
  assert.equal(sumShown([]), 0);
  assert.equal(sumShown([-3254.4, -666.4]), -3920);
});

test("其中一筆算不出來，合計就是 null", () => {
  assert.equal(sumShown([100, null]), null);
});
