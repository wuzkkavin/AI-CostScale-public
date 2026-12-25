import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTaipei } from "../lib/format.ts";

// 伺服器與瀏覽器的 ICU 版本不同時，zh-TW 的日期與時間之間會是不同的空白字元，
// 兩邊字串不同就會引發 React 的 hydration 錯誤。這裡要求固定成一般半形空格。
test("台北時間字串固定用半形空格，不依賴執行環境的地區資料", () => {
  assert.equal(formatTaipei("2026-12-11T10:11:00Z"), "2026/12/11 18:11");
  assert.equal(formatTaipei(new Date("2026-12-11T10:11:07Z"), true), "2026/12/11 18:11:07");
});

test("跨日與午夜：00 時不寫成 24 時", () => {
  assert.equal(formatTaipei("2026-12-31T16:00:00Z"), "2027/01/01 00:00");
});

test("空值與壞值", () => {
  assert.equal(formatTaipei(null), "—");
  assert.equal(formatTaipei("不是日期"), "—");
});
