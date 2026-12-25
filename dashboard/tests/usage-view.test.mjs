// 「用量明細」頁的純函式：分段、網址、分頁換算、清單收合。
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterSummary, groupByProvider, pageWindow, parseUsageView, rangeText, requestsHref, splitTop, twdText, usageViewHref, usdText, viewOfAnchor } from "../lib/usage-view.ts";

test("分段參數：沒寫、寫錯、重複給都回到用量", () => {
  assert.equal(parseUsageView(undefined), "usage");
  assert.equal(parseUsageView("status"), "status");
  assert.equal(parseUsageView("saving"), "saving");
  assert.equal(parseUsageView("STATUS"), "usage");
  assert.equal(parseUsageView(["status", "saving"]), "usage");
});

test("切換分段保留日期區間，預設分段不寫進網址", () => {
  assert.equal(usageViewHref("usage", {}), "/usage");
  assert.equal(usageViewHref("status", { range: "last" }), "/usage?view=status&range=last");
  assert.equal(
    usageViewHref("saving", { from: "2026-11-01", to: "2026-11-30" }),
    "/usage?view=saving&from=2026-11-01&to=2026-11-30",
  );
});

test("分頁換算：每頁 25 筆、查詢每次 50 筆，逐頁接起來不漏也不重複", () => {
  const all = Array.from({ length: 130 }, (_, i) => i);
  const seen = [];
  for (let p = 1; p <= 6; p++) {
    const w = pageWindow(String(p), 25, 50, 2000);
    const server = all.slice((w.serverPage - 1) * 50, w.serverPage * 50);
    seen.push(...server.slice(w.offset, w.offset + 25));
  }
  assert.deepEqual(seen, all);
});

test("分頁換算：不合法的頁碼回第 1 頁，超過上限停在最後一頁", () => {
  for (const bad of [undefined, "", "0", "-3", "abc", "1.5", ["2"]]) {
    assert.deepEqual(pageWindow(bad, 25, 50, 2000), { page: 1, serverPage: 1, offset: 0 });
  }
  assert.deepEqual(pageWindow("9999999", 25, 50, 2000), { page: 4000, serverPage: 2000, offset: 25 });
});

test("清單收合：只多一項時不收", () => {
  assert.deepEqual(splitTop([1, 2, 3], 2), { top: [1, 2, 3], rest: [] });
  assert.deepEqual(splitTop([1, 2, 3, 4], 2), { top: [1, 2], rest: [3, 4] });
});

test("範圍兩端相同時只寫一個", () => {
  assert.equal(rangeText("US$0.01", "US$0.01"), "US$0.01");
  assert.equal(rangeText("US$0.01", "US$0.05"), "US$0.01～US$0.05");
});

test("依供應商分組：多的排前面，沒有供應商歸其他", () => {
  const g = groupByProvider([
    { name: "a", providers: ["Groq"] },
    { name: "b", providers: ["Vertex AI"] },
    { name: "c", providers: ["Vertex AI"] },
    { name: "d", providers: [] },
  ]);
  assert.deepEqual(g.map((x) => [x.provider, x.items.map((i) => i.name)]), [
    ["Vertex AI", ["b", "c"]],
    ["Groq", ["a"]],
    ["其他", ["d"]],
  ]);
});

test("請求紀錄的網址：保留日期，預設值不寫，一律跳到逐筆紀錄", () => {
  assert.equal(requestsHref({}, {}), "/usage/requests#request-log");
  assert.equal(requestsHref({}, { app: "all", tag: "", status: "all", sort: "time", page: 1 }), "/usage/requests#request-log");
  assert.equal(
    requestsHref({ from: "2026-12-01", to: "2026-12-02" }, { app: "3", tag: "feature:a&b", status: "failure", sort: "spend", page: 2 }),
    "/usage/requests?from=2026-12-01&to=2026-12-02&app=3&tag=feature%3Aa%26b&status=failure&sort=spend&page=2#request-log"
  );
});

test("舊錨點對應到現在的分段", () => {
  assert.equal(viewOfAnchor("#model-swap"), "saving");
  assert.equal(viewOfAnchor("#thinking-share"), "saving");
  assert.equal(viewOfAnchor("#setup"), "usage");
  for (const h of ["", "#", "#toString", "#別的"]) assert.equal(viewOfAnchor(h), null);
});

test("金額：符號後不空格、有千分位、極小的金額不會變成 0", () => {
  assert.deepEqual([usdText(1234.5), usdText(0.004), usdText(0)], ["US$1,234.50", "US$0.0040", "US$0.00"]);
  assert.deepEqual([twdText(3089.4), twdText(0.32), twdText(0)], ["NT$3,089", "NT$0.32", "NT$0"]);
});

test("目前條件寫成一句話，都是預設值時是空的", () => {
  const base = { app: "all", tag: "", status: "all", sort: "time" };
  assert.equal(filterSummary(base), "");
  assert.equal(filterSummary({ ...base, status: "failure", sort: "spend" }), "結果：失敗，花費高的在前");
  assert.equal(
    filterSummary({ app: "3", tag: "feature:chat", status: "success", sort: "time" }, "客服機器人"),
    "軟體：客服機器人，標籤：feature:chat，結果：成功"
  );
  assert.equal(filterSummary({ ...base, app: "none" }), "軟體：未歸戶");
});
