import { test } from "node:test";
import assert from "node:assert/strict";
import { sumAppCost } from "../lib/apps-cost.ts";

const costs = { now: { spend: 1, tokens: 10 }, old1: { spend: 2, tokens: 20 }, old2: { spend: 4, tokens: 40 } };

test("現行加全部舊金鑰的花費與 token", () => {
  assert.deepEqual(sumAppCost(costs, "now", ["old1", "old2"]), { spend: 7, tokens: 70 });
});

test("重複的金鑰只算一次，沒有金鑰仍算舊金鑰", () => {
  assert.deepEqual(sumAppCost(costs, "now", ["now"]), { spend: 1, tokens: 10 });
  assert.deepEqual(sumAppCost(costs, null, ["old1"]), { spend: 2, tokens: 20 });
  assert.deepEqual(sumAppCost(costs, null, undefined), { spend: 0, tokens: 0 });
});
