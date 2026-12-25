import { test } from "node:test";
import assert from "node:assert/strict";
import { checkForm, errorText, initialValues, isDate, nameMatches, parseNumber } from "../lib/ui-form.ts";

test("parseNumber 收得下千分位、貨幣符號、全形數字，其餘一律 null", () => {
  assert.equal(parseNumber("1,739.16"), 1739.16);
  assert.equal(parseNumber("NT$ 300"), 300);
  assert.equal(parseNumber("US$10"), 10);
  assert.equal(parseNumber("１２"), 12);
  assert.equal(parseNumber("-5"), -5);
  assert.equal(parseNumber(".5"), 0.5);
  for (const bad of ["", " ", "abc", "1,2", "12px", "1.2.3", "1e5", "-", "."]) assert.equal(parseNumber(bad), null, bad);
});

test("isDate 只收真的存在的日期", () => {
  assert.equal(isDate("2026-02-28"), true);
  assert.equal(isDate("2026-02-30"), false);
  assert.equal(isDate("2026/02/28"), false);
});

const fields = [
  { name: "limit", label: "上限", type: "number", required: true, min: 0, max: 100, integer: true },
  { name: "note", label: "備註", type: "text" },
  { name: "day", label: "日期", type: "date", required: true },
  { name: "kind", label: "種類", type: "select", options: [{ value: "a", label: "甲" }] },
  { name: "agree", label: "同意", type: "checkbox", required: true },
];

test("initialValues：沒給預設值時，下拉取第一個選項，其餘是空的", () => {
  assert.deepEqual(initialValues(fields), { limit: "", note: "", day: "", kind: "a", agree: false });
  assert.equal(initialValues([{ name: "n", label: "n", type: "number", defaultValue: 0 }]).n, "0");
});

test("checkForm：必填、範圍、整數、日期各有對應的錯誤", () => {
  const empty = checkForm(fields, initialValues(fields)).errors;
  assert.deepEqual(empty, { limit: "請填寫「上限」。", day: "請選擇「日期」。", agree: "要勾選這一項才能繼續。" });
  const limit = (v) => checkForm(fields, { limit: v, note: "", day: "2026-01-01", kind: "a", agree: true }).errors.limit;
  assert.equal(limit("-1"), "不能小於 0。");
  assert.equal(limit("101"), "不能大於 100。");
  assert.equal(limit("1.5"), "這裡要填整數，不能有小數點。");
  assert.equal(limit("x"), "這裡要填數字，例如 100。");
  assert.equal(limit("0"), undefined);
});

test("checkForm：值轉成正確型別、文字去頭尾空白、選填數字留空是 null 不是 0", () => {
  const r = checkForm(fields, { limit: "1", note: " 甲 ", day: "2026-01-01", kind: "a", agree: true });
  assert.deepEqual(r, { values: { limit: 1, note: "甲", day: "2026-01-01", kind: "a", agree: true }, errors: {} });
  assert.equal(checkForm([{ name: "n", label: "n", type: "number" }], { n: "" }).values.n, null);
});

test("checkForm：自訂檢查看得到其他欄位，基本檢查沒過時不執行", () => {
  const two = [
    { name: "warn", label: "警示", type: "number", required: true },
    { name: "crit", label: "嚴重", type: "number", required: true, validate: (v, all) => (v > all.warn ? null : "要比警示大。") },
  ];
  assert.deepEqual(checkForm(two, { warn: "80", crit: "70" }).errors, { crit: "要比警示大。" });
  assert.deepEqual(checkForm(two, { warn: "80", crit: "" }).errors, { crit: "請填寫「嚴重」。" });
});

test("nameMatches：不計較頭尾空白與全形半形，其餘要一字不差", () => {
  assert.equal(nameMatches(" 客服機器人 ", "客服機器人"), true);
  assert.equal(nameMatches("ＡＢＣ", "ABC"), true);
  assert.equal(nameMatches("abc", "ABC"), false);
  assert.equal(nameMatches("", ""), false);
});

test("errorText：自己丟的訊息照顯示，瀏覽器的英文錯誤換成白話", () => {
  assert.equal(errorText(new Error("上限太低")), "上限太低");
  assert.match(errorText(new TypeError("Failed to fetch")), /連不上/);
  assert.match(errorText(undefined), /送出失敗/);
});
