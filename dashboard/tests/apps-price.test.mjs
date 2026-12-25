import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePricePair } from "../lib/apps-price.ts";

test("任一欄留空或不是數字都擋下", () => {
  for (const [i, o] of [["", "3"], ["1", ""], ["  ", "3"], [null, "3"], ["a", "3"], ["1", "-2"]]) {
    assert.ok("error" in parsePricePair(i, o), JSON.stringify([i, o]));
  }
});

test("兩欄都是有效數字才通過", () => {
  assert.deepEqual(parsePricePair(" 0.75 ", "3.75"), { input: 0.75, output: 3.75 });
  assert.deepEqual(parsePricePair(0, 0), { input: 0, output: 0 });
});
