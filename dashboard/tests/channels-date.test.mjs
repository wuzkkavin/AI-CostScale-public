import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultCustomRange } from "../lib/channels-date.ts";

test("UTC 16:00 之後已經是台北的隔天", () => {
  assert.deepEqual(defaultCustomRange(new Date("2026-12-21T16:00:00Z")), { from: "2026-12-01", to: "2026-12-22" });
  assert.deepEqual(defaultCustomRange(new Date("2026-12-21T15:59:59Z")), { from: "2026-12-01", to: "2026-12-21" });
});

test("台北每月 1 日凌晨，起始日不會落在上個月", () => {
  assert.deepEqual(defaultCustomRange(new Date("2026-12-31T23:00:00Z")), { from: "2027-01-01", to: "2027-01-01" });
});
