// 期間接在中文前後時，數字和中文之間要有空格。
import { test } from "node:test";
import assert from "node:assert/strict";
import { periodText } from "../lib/period-text.ts";

test("自訂日期前後補空格，「本月」「上月」不補", () => {
  assert.equal(`把${periodText("2026-12-01 至 2026-12-15")}在訂閱裡`, "把 2026-12-01 至 2026-12-15 在訂閱裡");
  assert.equal(`把${periodText("本月")}在訂閱裡`, "把本月在訂閱裡");
});
