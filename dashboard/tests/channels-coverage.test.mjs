import { test } from "node:test";
import assert from "node:assert/strict";
import { coverageTokens } from "../lib/channels-coverage.ts";

const otel = [{ inputTokens: 1, outputTokens: 2, cacheRead: 3, cacheWrite: 4 }];

test("兩條回報路徑只取一份，不相加", () => {
  assert.equal(coverageTokens(100, otel), 100);
  assert.equal(coverageTokens(0, otel), 0);
  assert.equal(coverageTokens(null, otel), 10);
  assert.equal(coverageTokens(null, []), 0);
});
