// 排行與模型組成的「其他」列。執行：node --test "tests/usage-*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { foldTop, roundPercents } from "../lib/usage-rank.ts";

const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({ name: `a${i + 1}`, spend: n - i, tokens: 10 }));
const sum = (list, key) => list.reduce((s, r) => s + r[key], 0);

test("超過上限：第 9 名起併成「其他」，合計守恆", () => {
  const input = rows(11);
  const { top, other } = foldTop(input, 8);
  assert.equal(top.length, 8);
  assert.equal(other.count, 3);
  assert.deepEqual(other.rows.map((r) => r.name), ["a9", "a10", "a11"]);
  assert.equal(sum(top, "spend") + other.spend, sum(input, "spend"));
  assert.equal(sum(top, "tokens") + other.tokens, sum(input, "tokens"));
});

test("剛好等於上限：不產生「其他」", () => {
  const { top, other } = foldTop(rows(8), 8);
  assert.equal(top.length, 8);
  assert.equal(other, null);
});

test("空陣列", () => {
  assert.deepEqual(foldTop([], 8), { top: [], other: null });
});

test("依花費由高到低取前幾名，不改到原陣列", () => {
  const input = [{ spend: 1, tokens: 0 }, { spend: 3, tokens: 0 }, { spend: 2, tokens: 0 }];
  assert.deepEqual(foldTop(input, 2).top.map((r) => r.spend), [3, 2]);
  assert.deepEqual(input.map((r) => r.spend), [1, 3, 2]);
});

test("百分比加起來剛好 100", () => {
  assert.equal(roundPercents([1, 1, 1]).reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(roundPercents([50, 50]), [50, 50]);
});

test("總額為 0 時全部是 0%", () => {
  assert.deepEqual(roundPercents([0, 0]), [0, 0]);
  assert.deepEqual(roundPercents([]), []);
});
