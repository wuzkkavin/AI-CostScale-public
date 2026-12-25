// 「專案看板」的純函式：需要注意、花費文字、移動、編輯初值、設定只送改過的。
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const v = await import("../lib/board-view.ts");

const card = (over = {}) => ({
  id: "draft:x", name: "x", owner: "", title: "X", status: "in-progress", category: "", host: "", path: "", apps: [],
  links: [], summary: "", cycles: [], progress: "", notes: "", tags: [], updatedAt: "", hasStatusFile: true,
  source: "draft", url: "", lastActivity: "", staleDays: null, lastPushedAt: "", reactivated: false, sortKey: 0,
  spendGatewayTwd: null, spendBillingGrossTwd: null, spendBillingNetTwd: null, ...over,
});
const hits = (p) => v.ATTENTION.filter((a) => a.test(p)).map((a) => a.key);

test("需要注意：五種條件各自成立", () => {
  assert.deepEqual(hits(card({ path: "D:/x" })), []);
  assert.deepEqual(hits(card({ path: "D:/x", staleDays: 30 })), ["stale"]);
  assert.deepEqual(hits(card({ path: "D:/x", staleDays: 90, status: "done" })), []);
  assert.deepEqual(hits(card({ path: "D:/x", source: "pushed", lastPushedAt: "2020-01-01T00:00:00Z" })), ["nopush"]);
  assert.deepEqual(hits(card({ path: "D:/x", source: "pushed", lastPushedAt: "" })), [], "沒有推送時間不算失聯");
  assert.deepEqual(hits(card({ path: "D:/x", reactivated: true })), ["reopened"]);
  assert.deepEqual(hits(card({ source: "github", hasStatusFile: false })), ["nostatus"]);
  assert.deepEqual(hits(card()), ["nohost"]);
  assert.deepEqual(hits(card({ links: [{ label: "", url: "u" }] })), []);
});

test("花費：兩個來源分開列；沒對應到軟體和沒花錢不同", () => {
  assert.deepEqual(v.spendLines(card({ spendGatewayTwd: 1941.6, spendBillingGrossTwd: 300, spendBillingNetTwd: 0 })), [
    { label: "閘道", text: "NT$ 1,942", net: null },
    { label: "GCP 帳單", text: "NT$ 300", net: "NT$ 0" },
  ]);
  assert.deepEqual(v.spendLines(card({ spendGatewayTwd: 0 })), []);
  assert.equal(v.noSpendText(card({ spendGatewayTwd: 0 })), "沒有花費");
  assert.equal(v.noSpendText(card()), "還沒對應到軟體");
});

test("移動：待設計要走編輯視窗，其餘有單獨的動作", () => {
  assert.deepEqual(v.STATUSES.map((s) => v.moveAction(s.key)), ["edit", "reopen", "complete"]);
});

test("開啟網址：路徑與工具都要編碼", () => {
  assert.equal(v.openHref({ path: "D:\\專案 a", apps: [] }), `apphub://open?path=${encodeURIComponent("D:\\專案 a")}`);
  assert.match(v.openHref({ path: "x", apps: ["A", "B"] }), /&apps=A%2CB$/);
});

test("編輯初值帶齊全部欄位，內容和卡片一樣", () => {
  const p = card({ notes: "備註", tags: ["a"], cycles: [{ start: "2026-01-01", end: "", note: "" }], apps: ["A"] });
  const e = v.toEditable(p);
  assert.deepEqual(Object.keys(e).sort(), ["id", ...Object.keys(v.EMPTY_CARD)].sort());
  // 連結與週期多帶一個 from（第幾項），儲存時才知道動了哪一項。
  const numbered = (list) => list.map((x, from) => ({ ...x, from }));
  for (const k of Object.keys(e)) assert.deepEqual(e[k], ["links", "cycles"].includes(k) ? numbered(p[k]) : p[k], k);
});

test("分得出 GitHub 卡片", () => {
  assert.equal(v.isGithubCard("owner/repo"), true);
  for (const id of [undefined, "draft:a/b", "push:a/b", "x"]) assert.equal(v.isGithubCard(id), false);
});

test("設定只送改過的清單；追蹤清單只是順序不同不算改過", () => {
  const a = { tracked: ["o/a", "o/b"], categories: ["x"], apps: [] };
  assert.deepEqual(v.changedLists(a, { ...a, tracked: ["o/b", "o/a"] }), {});
  assert.deepEqual(v.changedLists(a, { ...a, categories: ["x", "y"] }), { categories: ["x", "y"] });
  assert.deepEqual(v.changedLists(a, { tracked: [], categories: ["x"], apps: ["z"] }), { tracked: [], apps: ["z"] });
});
