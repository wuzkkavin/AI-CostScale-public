import { test } from "node:test";
import assert from "node:assert/strict";
import { fillDays } from "../lib/channels-chart.ts";

test("中間沒花費的日子補 0，跨月也連續", () => {
  const got = fillDays([
    { date: "2026-02-27", spend: 1 },
    { date: "2026-03-02", spend: 2 },
  ]);
  assert.deepEqual(got, [
    { date: "2026-02-27", spend: 1 },
    { date: "2026-02-28", spend: 0 },
    { date: "2026-03-01", spend: 0 },
    { date: "2026-03-02", spend: 2 },
  ]);
});

test("空陣列、單一天、認不得的日期格式原樣回傳", () => {
  assert.deepEqual(fillDays([]), []);
  assert.deepEqual(fillDays([{ date: "2026-03-02", spend: 2 }]), [{ date: "2026-03-02", spend: 2 }]);
  const odd = [{ date: "3/1", spend: 1 }, { date: "3/5", spend: 1 }];
  assert.deepEqual(fillDays(odd), odd);
});
