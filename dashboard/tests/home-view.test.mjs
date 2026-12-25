// 「總覽」頁的純函式：排行彙整、和上期比、圖表刻度、免費額度、訂閱額度說明。
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./ts-hooks.mjs";

installHooks();
const { rankApps, subscriptionUse, comparison, chartTicks, tickText, shortDay, freeQuota, quotaNotes, splitQuota } = await import(
  "../lib/home-view.ts"
);
const { isSubModel } = await import("../lib/key-models.ts");

const app = (id, status = "active", retired = []) => ({
  id, name: `app${id}`, description: null, status, vkey_id: `k${id}`, retired_vkey_ids: retired,
});

test("排行：舊金鑰併回同一個軟體，封存與不在清單裡的各併一列，總和不變", () => {
  const keys = [
    { apiKey: "k1", spend: 3, tokens: 10 },
    { apiKey: "old1", spend: 4, tokens: 20 },
    { apiKey: "k2", spend: 5, tokens: 1 },
    { apiKey: "k3", spend: 1, tokens: 1 },
    { apiKey: "k9", spend: 2, tokens: 7 },
    { apiKey: "x", spend: 0.5, tokens: 2 },
    { apiKey: "y", spend: 0.25, tokens: 3 },
  ];
  const r = rankApps([app(1, "active", ["old1"]), app(2), app(3), app(9, "archived")], keys, 2);
  assert.deepEqual(r.top.map((x) => [x.name, x.spend, x.tokens]), [["app1", 7, 30], ["app2", 5, 1]]);
  assert.deepEqual([r.other.count, r.other.spend], [1, 1]);
  assert.deepEqual([r.archived.count, r.archived.spend, r.archived.tokens], [1, 2, 7]);
  assert.deepEqual([r.unknown.count, r.unknown.spend, r.unknown.tokens], [2, 0.75, 5]);
  const total = r.top.reduce((n, x) => n + x.spend, 0) + r.other.spend + r.archived.spend + r.unknown.spend;
  assert.equal(total, keys.reduce((n, k) => n + k.spend, 0));
  assert.equal(r.max, 7);
});

test("排行：完全沒有用量時 empty，最大值不是 0（長條寬度要拿它當除數）", () => {
  const r = rankApps([app(1)], [], 8);
  assert.equal(r.empty, true);
  assert.ok(r.max > 0);
});

test("和上期比：多、少、差不多、沒有上期、還沒開始", () => {
  const base = { comparable: true, label: "與上月同期相比", previous: "NT$ 1,121" };
  assert.deepEqual(comparison({ ...base, deltaPct: 175.6 }), {
    tone: "up", text: "比上期多 176%", detail: "與上月同期相比，那段花了 NT$ 1,121",
  });
  assert.equal(comparison({ ...base, deltaPct: -12.4 }).text, "比上期少 12%");
  assert.equal(comparison({ ...base, deltaPct: 0.3 }).tone, "same");
  assert.equal(comparison({ ...base, deltaPct: null }).tone, "none");
  assert.equal(comparison({ ...base, comparable: false, deltaPct: 5 }).detail, "");
  assert.equal(comparison({ ...base, deltaPct: 5, previous: null }).detail, "與上月同期相比");
});

test("縱軸刻度：從 0 開始、蓋過最大值、文字位數一致", () => {
  assert.deepEqual(chartTicks(56.1), [0, 20, 40, 60]);
  assert.deepEqual(chartTicks(1.5), [0, 0.5, 1, 1.5]);
  assert.deepEqual(chartTicks(0), [0, 1]);
  for (const max of [0.0003, 0.07, 1, 3.3, 9.99, 100, 2501, 1e6]) {
    const t = chartTicks(max);
    assert.ok(t[0] === 0 && t.at(-1) >= max * 0.999999 && t.length <= 6, `${max} → ${t}`);
  }
  assert.equal(tickText(20, [0, 20, 40]), "20");
  assert.equal(tickText(1, [0, 0.5, 1]), "1.0");
  assert.equal(tickText(0.25, [0, 0.25, 0.5]), "0.25");
});

test("日期短寫", () => {
  assert.equal(shortDay("2026-12-05"), "12/5");
  assert.equal(shortDay("沒有"), "沒有");
});

test("免費額度：停用的不算，沒填上限的只算用量", () => {
  const p = (enabled, poolLimitRpd, usedRequests, failedRequests, key_count = 1) => ({ enabled, poolLimitRpd, usedRequests, failedRequests, key_count });
  assert.deepEqual(freeQuota([p(true, 100, 30, 2), p(true, null, 5, 1), p(false, 50, 9, 9)]), {
    measurable: true, limit: 100, used: 30, remaining: 70, usedAll: 35, failed: 3, unsetCount: 1, noKeyCount: 0,
  });
  // 沒有金鑰的那一組不是「沒填上限」
  const q = freeQuota([p(true, 100, 30, 0), p(true, null, 0, 0, 0)]);
  assert.deepEqual([q.remaining, q.unsetCount, q.noKeyCount], [70, 0, 1]);
  assert.equal(freeQuota([p(true, null, 5, 0)]).measurable, false);
});

test("訂閱額度說明：算不出速度就不寫，舊資料要標明", () => {
  const u = { usedPercent: 37.4, limitReached: false, burnPerDay: null, projectedAtReset: null, stale: false, ageMinutes: 3 };
  assert.deepEqual(quotaNotes(u, null), ["已用 37%"]);
  assert.deepEqual(quotaNotes({ ...u, burnPerDay: 0.2, projectedAtReset: 40 }, "12/28"), ["已用 37%，12/28 重置"]);
  assert.match(quotaNotes({ ...u, burnPerDay: 9, projectedAtReset: 100 }, null)[1], /約用掉 9%，照這樣重置前會用完/);
  assert.match(quotaNotes({ ...u, burnPerDay: 9, projectedAtReset: 61.6 }, null)[1], /約到 62%/);
  assert.deepEqual(quotaNotes({ ...u, limitReached: true, stale: true, ageMinutes: 1324 }, null).slice(1), [
    "已達上限", "這是 22 小時前的資料，請確認訂閱橋接有在執行",
  ]);
});

test("訂閱額度過期：重置時間到了就不算現況，沒有重置時間的不算過期", () => {
  const now = new Date("2026-12-25T04:00:00Z");
  const row = (id, offsetMs) => ({ id, resetAt: offsetMs === null ? null : new Date(now.getTime() + offsetMs) });
  const ids = (rows) => splitQuota(rows, now).current.map((r) => r.id);
  const gone = (rows) => splitQuota(rows, now).expired.map((r) => r.id);
  const mixed = [row("剛好", 0), row("早於", -1), row("晚於", 1), row("沒有", null)];
  assert.deepEqual(ids(mixed), ["晚於", "沒有"]);
  assert.deepEqual(gone(mixed), ["剛好", "早於"]);
  const all = [row("a", -86_400_000), row("b", 0)];
  assert.deepEqual(ids(all), []);
  assert.deepEqual(gone(all), ["a", "b"]);
  assert.deepEqual(splitQuota([], now), { current: [], expired: [] });
});

test("軟體用掉的訂閱：新舊金鑰與同一種訂閱的各個模型併成一列，對不到軟體的不會不見", () => {
  const calls = [
    { apiKey: "k1", model: "sub-imagegen", calls: 3, tokens: 100 },
    { apiKey: "old1", model: "sub-imagegen", calls: 2, tokens: 50 },
    { apiKey: "k1", model: "sub-codex-gpt-6-luna", calls: 1, tokens: 20 },
    { apiKey: "k1", model: "sub-codex", calls: 1, tokens: 10 },
    { apiKey: "k9", model: "sub-agy-gemini-4-argon", calls: 1, tokens: 5 },
    { apiKey: "x", model: "sub-新的", calls: 1, tokens: 4 },
    { apiKey: "y", model: "sub-新的", calls: 1, tokens: 3 },
  ];
  const rows = subscriptionUse([app(1, "active", ["old1"]), app(9, "archived")], calls);
  assert.deepEqual(rows.map((r) => [r.app, r.source, r.calls, r.tokens]), [
    ["app1", "產圖（Codex）", 5, 150],
    ["app1", "Codex", 2, 30],
    ["未歸戶", "sub-新的", 2, 7],
    ["app9（已封存）", "Gemini", 1, 5],
  ]);
  assert.deepEqual(subscriptionUse([], []), []);
});

test("走訂閱的模型：有沒有供應商前綴都認得，名稱中間有 sub- 的不算", () => {
  assert.deepEqual(
    ["openai/sub-imagegen", "sub-claude", "gemini-sub-x", "vertex_ai/gemini-3.1-flash-lite"].map(isSubModel),
    [true, true, false, false]
  );
});
