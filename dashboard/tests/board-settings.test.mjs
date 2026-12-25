import { test } from "node:test";
import assert from "node:assert/strict";
import { planSettingsWrite } from "../lib/board-settings.ts";

const keys = { tracked: "board_tracked", categories: "board_categories", apps: "board_apps" };

test("B7 任一欄不合格就整批不寫", () => {
  const r = planSettingsWrite({ tracked: ["a/b"], categories: "錯的" }, keys);
  assert.equal(r.rows, undefined);
  assert.match(r.error, /軟體分類清單/);
});

test("B7 只寫有帶的欄位，去空白去重複", () => {
  const r = planSettingsWrite({ apps: [" x ", "x", ""] }, keys);
  assert.deepEqual(r.rows, [{ field: "apps", key: "board_apps", value: '["x"]' }]);
});

test("B7 body 不是物件時回錯誤", () => {
  assert.match(planSettingsWrite(null, keys).error, /格式/);
});
